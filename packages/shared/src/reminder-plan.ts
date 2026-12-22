/**
 * Shared planning layer for note reminders → local notifications.
 *
 * Notes carry Tasks-plugin style inline fields on checklist items, e.g.
 * `- [ ] 开会 [due:: 2026-12-22 15:00] [remind:: 2026-12-22 14:30:30]`.
 * This module turns those into a deterministic list of notification requests
 * that each platform shell delivers with its own native API. It never touches
 * platform APIs, so the rules stay identical everywhere and unit-testable.
 *
 * Second precision is preserved end to end: a reminder at `15:40:30` fires at
 * 15:40:30, not 15:40:00.
 */
import { MAX_PRODUCTIVITY_SYNC_TASKS } from "./productivity-task-sync";

export const REMINDER_LOOKAHEAD_DAYS = 14;
export const REMINDER_MAX_SCHEDULED = 64;
export const REMINDER_MAX_TITLE_LENGTH = 120;
export const REMINDER_MAX_BODY_LENGTH = 240;

/** Minimal note shape both the web repository and the mobile mirror provide. */
export type ReminderSourceMemo = {
  id: string;
  title?: string | null;
  contentMarkdown?: string | null;
  isDeleted?: boolean | null;
};

export type PlannedReminder = {
  /** Stable identifier: the note task id plus the reminder timestamp. */
  id: string;
  memoId: string;
  noteTitle: string;
  taskTitle: string;
  /** Epoch milliseconds when the notification should fire. */
  fireAt: number;
  /** Already-fired reminders are never rescheduled. */
  isPast: boolean;
};

const TASK_FIELD_PATTERN = /\[([\p{L}][\p{L}\p{N}_-]*)::\s*([^\]]*?)\s*\]/gu;
const TASK_LINE_PATTERN = /^\s*(?:[-*+]|\d+[.)])\s+\[([ xX])\]\s+(.*)$/;
const DATE_TIME_PATTERN = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/;
const REMIND_KEYS = new Set(["remind", "提醒"]);
const KNOWN_FIELD_KEYS = new Set(["due", "scheduled", "start", "remind", "repeat", "priority", "执行", "开始", "重复", "优先级", "提醒"]);

const normalizeWhitespace = (value: string) => value.replace(/\s+/g, " ").trim();

export const parseReminderDateTime = (value: string | undefined): number | null => {
  const match = DATE_TIME_PATTERN.exec(value?.trim() ?? "");
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const dayOfMonth = Number(match[3]);
  const date = new Date(year, month - 1, dayOfMonth);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== dayOfMonth) {
    return null;
  }
  const hour = match[4] === undefined ? 9 : Number(match[4]);
  const minute = match[5] === undefined ? 0 : Number(match[5]);
  const second = match[6] === undefined ? 0 : Number(match[6]);
  if (hour > 23 || minute > 59 || second > 59) return null;
  const time = new Date(year, month - 1, dayOfMonth, hour, minute, second, 0).getTime();
  return Number.isFinite(time) ? time : null;
};

const parseTaskLine = (rawLine: string): { title: string; remind?: string } => {
  let remind: string | undefined;
  const title = normalizeWhitespace(
    rawLine.replace(TASK_FIELD_PATTERN, (whole, rawKey: string, rawValue: string) => {
      const key = rawKey.toLowerCase();
      if (!KNOWN_FIELD_KEYS.has(key)) return whole;
      if (REMIND_KEYS.has(key)) remind = rawValue.trim();
      return " ";
    }),
  );
  return { title, ...(remind !== undefined ? { remind } : {}) };
};

/** Collect the `remind` timestamps of unfinished checklist items in one note. */
export const collectMemoReminders = (memo: ReminderSourceMemo): { taskTitle: string; remindAt: number }[] => {
  const markdown = memo.contentMarkdown ?? "";
  const results: { taskTitle: string; remindAt: number }[] = [];
  for (const rawLine of markdown.split(/\r?\n/)) {
    const line = TASK_LINE_PATTERN.exec(rawLine);
    if (!line) continue;
    // Completed items never remind again.
    if (line[1].trim().toLowerCase() === "x") continue;
    const parsed = parseTaskLine(line[2] ?? "");
    if (!parsed.title || parsed.remind === undefined) continue;
    const remindAt = parseReminderDateTime(parsed.remind);
    if (remindAt === null) continue;
    results.push({ taskTitle: parsed.title.slice(0, REMINDER_MAX_TITLE_LENGTH), remindAt });
  }
  return results;
};

export type PlanReminderOptions = {
  /** Reference "now" in epoch ms; defaults to Date.now(). */
  now?: number;
  lookaheadDays?: number;
  maxScheduled?: number;
};

/**
 * Build the notifications to schedule: unfinished note tasks with a
 * `[remind::]` inside the lookahead window, soonest first, capped.
 */
export const planReminderNotifications = (
  memos: readonly ReminderSourceMemo[],
  options: PlanReminderOptions = {},
): PlannedReminder[] => {
  const now = options.now ?? Date.now();
  const horizon = now + (options.lookaheadDays ?? REMINDER_LOOKAHEAD_DAYS) * 24 * 60 * 60 * 1000;
  const maxScheduled = Math.max(1, options.maxScheduled ?? REMINDER_MAX_SCHEDULED);
  const planned: PlannedReminder[] = [];
  const seen = new Set<string>();

  for (const memo of memos) {
    if (!memo || memo.isDeleted || typeof memo.id !== "string" || !memo.id) continue;
    const noteTitle = normalizeWhitespace(memo.title ?? "").slice(0, REMINDER_MAX_TITLE_LENGTH);
    for (const item of collectMemoReminders(memo)) {
      if (item.remindAt > horizon) continue;
      const id = `${memo.id}:${item.taskTitle}:${item.remindAt}`;
      if (seen.has(id)) continue;
      seen.add(id);
      planned.push({
        id,
        memoId: memo.id,
        noteTitle,
        taskTitle: item.taskTitle,
        fireAt: item.remindAt,
        isPast: item.remindAt <= now,
      });
    }
  }

  planned.sort((left, right) => left.fireAt - right.fireAt || left.id.localeCompare(right.id));
  const upcoming = planned.filter((item) => !item.isPast);
  return upcoming.slice(0, Math.min(maxScheduled, MAX_PRODUCTIVITY_SYNC_TASKS));
};

/** Notification body shown to the user; falls back to the note title. */
export const formatReminderBody = (reminder: PlannedReminder): string => {
  const parts = [reminder.taskTitle];
  if (reminder.noteTitle) parts.push(reminder.noteTitle);
  return parts.join(" · ").slice(0, REMINDER_MAX_BODY_LENGTH);
};
