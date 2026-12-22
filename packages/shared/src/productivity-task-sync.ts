import {
  markdownToDoc,
  type TiptapDoc,
  type TiptapNode,
  type TiptapTextNode,
} from "./content";

/**
 * Shared contract between the EdgeEver host shells (web/desktop iframe and
 * Android WebView) and the Super Productivity bundle built from upstream.
 * The bundle stays untouched upstream code; `scripts/build-productivity-bundle.mjs`
 * injects the matching bridge into it at build time.
 *
 * Flow is one-way: EdgeEver notes (checkbox items) → Super Productivity tasks
 * in the dedicated `EDGEEVER_NOTES_PROJECT` project. Editing or completing a
 * task inside Super Productivity does not write back into the note.
 */
export const PRODUCTIVITY_TASK_BRIDGE_PROTOCOL = 1;
export const PRODUCTIVITY_BRIDGE_READY_MESSAGE = "edgeever:productivity:bridge-ready";
export const PRODUCTIVITY_TASK_SNAPSHOT_MESSAGE = "edgeever:productivity:task-snapshot";
export const PRODUCTIVITY_SNAPSHOT_APPLIED_MESSAGE = "edgeever:productivity:task-snapshot-applied";
/** Project that owns every note-derived task in Super Productivity. */
export const PRODUCTIVITY_NOTES_PROJECT_ID = "EDGEEVER_NOTES_PROJECT";
export const PRODUCTIVITY_NOTES_PROJECT_TITLE = "EdgeEver 笔记";
export const MAX_PRODUCTIVITY_SYNC_TASKS = 2000;
export const PRODUCTIVITY_MAX_TASK_TITLE_LENGTH = 500;

export type ProductivityTaskPriority = 1 | 2 | 3;

export type ProductivityTaskSnapshotTask = {
  /** Deterministic Super Productivity entity ID: `ee_<16 hex>_<occurrence>`. */
  id: string;
  memoId: string;
  noteTitle: string;
  title: string;
  done: boolean;
  /** All-day schedule (`YYYY-MM-DD`); mutually exclusive with `dueWithTime`. */
  dueDay?: string;
  /** Timed schedule as local epoch milliseconds. */
  dueWithTime?: number;
  /** Reminder as local epoch milliseconds. */
  remindAt?: number;
  priority?: ProductivityTaskPriority;
};

export type ProductivityTaskSnapshot = {
  version: 1;
  generatedAt: string;
  tasks: ProductivityTaskSnapshotTask[];
};

export type NoteTaskSourceMemo = {
  id: string;
  title?: string | null;
  contentJson?: TiptapDoc | null;
  contentMarkdown?: string | null;
  isDeleted?: boolean;
};

export type ProductivityTaskSyncSummary = {
  created: number;
  updated: number;
  removed: number;
  unchanged: number;
};

export type ProductivityTaskSyncMessage =
  | {
      type: typeof PRODUCTIVITY_BRIDGE_READY_MESSAGE;
      protocol: typeof PRODUCTIVITY_TASK_BRIDGE_PROTOCOL;
    }
  | {
      type: typeof PRODUCTIVITY_TASK_SNAPSHOT_MESSAGE;
      protocol: typeof PRODUCTIVITY_TASK_BRIDGE_PROTOCOL;
      requestId?: string;
      snapshot: ProductivityTaskSnapshot;
    }
  | {
      type: typeof PRODUCTIVITY_SNAPSHOT_APPLIED_MESSAGE;
      protocol: typeof PRODUCTIVITY_TASK_BRIDGE_PROTOCOL;
      requestId?: string;
      summary?: ProductivityTaskSyncSummary;
      error?: string;
    };

export type CollectedNoteTask = { text: string; done: boolean };

const normalizeWhitespace = (value: string) => value.replace(/\s+/g, " ").trim();
const normalizeTitleForIdentity = (title: string) => normalizeWhitespace(title).normalize("NFC").toLowerCase();

const TASK_MARKDOWN_HINT = /(?:^|\n)\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+\[[ xX]\]/;
const TASK_FIELD_PATTERN = /\[([A-Za-z][A-Za-z0-9_-]*)::\s*([^\]]*?)\s*\]/g;
const KNOWN_TASK_FIELDS = new Set(["due", "scheduled", "remind", "priority"]);
const TASK_ID_PATTERN = /^ee_([0-9a-f]{16})_(\d+)$/;
const DATE_TIME_PATTERN = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/;

const hash32 = (text: string, seed: number): string => {
  let hash = seed >>> 0;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x85ebca6b) >>> 0;
  hash ^= hash >>> 13;
  return (hash >>> 0).toString(16).padStart(8, "0");
};

/**
 * Stable ID derived from the note and the normalized task title, plus an
 * occurrence index for duplicate titles inside one note. Inserting or removing
 * other tasks does not renumber existing ones.
 */
export const createProductivityTaskId = (memoId: string, title: string, occurrence: number): string => {
  const key = `${memoId}\u0000${normalizeTitleForIdentity(title)}`;
  return `ee_${hash32(key, 2166136261)}${hash32(key, 33554467)}_${occurrence}`;
};

export const isProductivityTaskId = (value: unknown): value is string =>
  typeof value === "string" && TASK_ID_PATTERN.test(value);

export const docHasNoteTaskItems = (doc: TiptapDoc | null | undefined): boolean => {
  if (!doc || typeof doc !== "object" || !Array.isArray(doc.content)) return false;
  const stack: Array<TiptapNode | TiptapTextNode> = [...doc.content];
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node || typeof node !== "object") continue;
    if (node.type === "taskItem") return true;
    for (const child of childContent(node)) stack.push(child);
  }
  return false;
};

export const memoHasNoteTasks = (
  memo: Pick<NoteTaskSourceMemo, "contentJson" | "contentMarkdown">,
): boolean => docHasNoteTaskItems(memo.contentJson) || TASK_MARKDOWN_HINT.test(memo.contentMarkdown ?? "");

const childContent = (node: TiptapNode | TiptapTextNode): Array<TiptapNode | TiptapTextNode> => {
  const content = (node as TiptapNode).content;
  return Array.isArray(content) ? content : [];
};

const collectInlineText = (node: TiptapNode | TiptapTextNode | undefined): string => {
  if (!node || typeof node !== "object") return "";
  if (node.type === "text") {
    const text = (node as TiptapTextNode).text;
    return typeof text === "string" ? text : "";
  }
  if (node.type === "hardBreak") return " ";
  if (node.type === "taskList") return "";
  return childContent(node).map((child) => collectInlineText(child)).join("");
};

const isCheckedTaskItem = (item: TiptapNode): boolean => {
  const checked = item.attrs?.checked;
  return checked === true || checked === "true" || checked === 1;
};

const getTaskItemText = (item: TiptapNode): string => {
  const blocks = (item.content ?? []).filter((child) => child.type !== "taskList");
  return normalizeWhitespace(blocks.map((block) => collectInlineText(block)).join(" "));
};

const collectTaskItems = (node: TiptapNode | TiptapTextNode | undefined, items: CollectedNoteTask[]) => {
  if (!node || typeof node !== "object") return;
  if (node.type === "taskItem") {
    items.push({ text: getTaskItemText(node), done: isCheckedTaskItem(node) });
  }
  for (const child of childContent(node)) {
    collectTaskItems(child, items);
  }
};

/** Collect every checkbox item (including nested ones) in document order. */
export const extractNoteTasks = (doc: TiptapDoc | null | undefined): CollectedNoteTask[] => {
  const items: CollectedNoteTask[] = [];
  collectTaskItems(doc ?? undefined, items);
  return items;
};

const resolveMemoDoc = (memo: NoteTaskSourceMemo): TiptapDoc => {
  if (memo.contentJson && docHasNoteTaskItems(memo.contentJson)) return memo.contentJson;
  const markdown = memo.contentMarkdown ?? "";
  if (markdown.trim() && TASK_MARKDOWN_HINT.test(markdown)) {
    const parsed = markdownToDoc(markdown);
    if (docHasNoteTaskItems(parsed)) return parsed;
  }
  if (memo.contentJson && Array.isArray(memo.contentJson.content)) return memo.contentJson;
  return markdown.trim() ? markdownToDoc(markdown) : { type: "doc", content: [] };
};

export type ParsedProductivityTaskDate = {
  /** Padded local calendar day `YYYY-MM-DD`. */
  day: string;
  /** Local epoch milliseconds when a time was supplied. */
  timeMs?: number;
};

export const parseProductivityTaskDate = (value: string | undefined): ParsedProductivityTaskDate | null => {
  const match = DATE_TIME_PATTERN.exec(value?.trim() ?? "");
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const dayOfMonth = Number(match[3]);
  const date = new Date(year, month - 1, dayOfMonth);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== dayOfMonth) {
    return null;
  }
  const day = `${match[1]}-${String(month).padStart(2, "0")}-${String(dayOfMonth).padStart(2, "0")}`;
  if (match[4] === undefined || match[5] === undefined) return { day };
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] === undefined ? 0 : Number(match[6]);
  if (hour > 23 || minute > 59 || second > 59) return null;
  const timeMs = new Date(year, month - 1, dayOfMonth, hour, minute, second, 0).getTime();
  return Number.isFinite(timeMs) ? { day, timeMs } : null;
};

const PRIORITY_BY_TEXT: Record<string, ProductivityTaskPriority> = {
  highest: 3,
  high: 3,
  "最高": 3,
  "高": 3,
  medium: 2,
  normal: 2,
  "中": 2,
  "普通": 2,
  "一般": 2,
  low: 1,
  lowest: 1,
  "低": 1,
  "最低": 1,
};

const parseTaskText = (rawText: string): { title: string; fields: Record<string, string> } => {
  const fields: Record<string, string> = {};
  const title = normalizeWhitespace(
    rawText.replace(TASK_FIELD_PATTERN, (whole, rawKey: string, rawValue: string) => {
      const key = rawKey.toLowerCase();
      if (!KNOWN_TASK_FIELDS.has(key)) return whole;
      fields[key] = rawValue.trim();
      return " ";
    }),
  );
  return { title, fields };
};

/**
 * Build the complete snapshot sent to Super Productivity. Notes are sorted by
 * ID for determinism; items keep document order inside each note. Nested
 * checklist items become independent top-level tasks (Super Productivity
 * subtasks cannot be created through the same single deterministic action).
 */
export const buildProductivityTaskSnapshot = (
  memos: readonly NoteTaskSourceMemo[],
  options: { generatedAt?: string; maxTasks?: number } = {},
): ProductivityTaskSnapshot => {
  const maxTasks = Math.max(1, options.maxTasks ?? MAX_PRODUCTIVITY_SYNC_TASKS);
  const sortedMemos = [...memos]
    .filter((memo) => memo && !memo.isDeleted && typeof memo.id === "string" && memo.id.length > 0)
    .sort((left, right) => left.id.localeCompare(right.id));
  const tasks: ProductivityTaskSnapshotTask[] = [];

  for (const memo of sortedMemos) {
    if (tasks.length >= maxTasks) break;
    let items: CollectedNoteTask[] = [];
    try {
      items = extractNoteTasks(resolveMemoDoc(memo));
    } catch {
      items = [];
    }
    if (items.length === 0) continue;
    const noteTitle = normalizeWhitespace(memo.title ?? "").slice(0, PRODUCTIVITY_MAX_TASK_TITLE_LENGTH);
    const occurrences = new Map<string, number>();
    for (const item of items) {
      if (tasks.length >= maxTasks) break;
      const parsed = parseTaskText(item.text);
      const title = parsed.title.slice(0, PRODUCTIVITY_MAX_TASK_TITLE_LENGTH);
      if (!title) continue;
      const identity = normalizeTitleForIdentity(title);
      const occurrence = occurrences.get(identity) ?? 0;
      occurrences.set(identity, occurrence + 1);

      const due =
        parseProductivityTaskDate(parsed.fields.due) ?? parseProductivityTaskDate(parsed.fields.scheduled);
      const reminder = parseProductivityTaskDate(parsed.fields.remind);
      const priorityText = parsed.fields.priority?.trim().toLowerCase();
      const priority = priorityText ? PRIORITY_BY_TEXT[priorityText] : undefined;
      const remindAt = reminder ? reminder.timeMs ?? new Date(`${reminder.day}T09:00:00`).getTime() : undefined;
      // Reminders without a schedule are not surfaced by Super Productivity.
      const scheduled = due?.timeMs !== undefined || due?.day !== undefined;
      const validRemindAt =
        scheduled && typeof remindAt === "number" && Number.isFinite(remindAt) ? remindAt : undefined;

      tasks.push({
        id: createProductivityTaskId(memo.id, title, occurrence),
        memoId: memo.id,
        noteTitle,
        title,
        done: item.done,
        ...(due?.timeMs !== undefined ? { dueWithTime: due.timeMs } : due?.day ? { dueDay: due.day } : {}),
        ...(validRemindAt !== undefined ? { remindAt: validRemindAt } : {}),
        ...(priority !== undefined ? { priority } : {}),
      });
    }
  }

  return { version: 1, generatedAt: options.generatedAt ?? new Date().toISOString(), tasks };
};

/** Stable fingerprint of the task list, ignoring `generatedAt`. */
export const getProductivityTaskSnapshotDigest = (snapshot: ProductivityTaskSnapshot): string =>
  JSON.stringify({ version: snapshot.version, tasks: snapshot.tasks });

export const createProductivitySnapshotMessage = (
  snapshot: ProductivityTaskSnapshot,
  requestId?: string,
): ProductivityTaskSyncMessage => ({
  type: PRODUCTIVITY_TASK_SNAPSHOT_MESSAGE,
  protocol: PRODUCTIVITY_TASK_BRIDGE_PROTOCOL,
  ...(requestId ? { requestId } : {}),
  snapshot,
});
