import { describe, expect, test } from "bun:test";
import {
  REMINDER_LOOKAHEAD_DAYS,
  collectMemoReminders,
  formatReminderBody,
  parseReminderDateTime,
  planReminderNotifications,
} from "./reminder-plan.ts";

const memo = (overrides = {}) => ({
  id: "memo-1",
  notebookId: "nb-1",
  title: "周计划",
  contentJson: { type: "doc", content: [] },
  contentMarkdown: "",
  ...overrides,
});

const NOW = new Date(2026, 11, 22, 9, 0, 0, 0).getTime();

describe("reminder planning", () => {
  test("parses date and date-time reminder values", () => {
    expect(parseReminderDateTime("2026-12-22 14:30")).toBe(new Date(2026, 11, 22, 14, 30).getTime());
    expect(parseReminderDateTime("2026-12-22T14:30")).toBe(new Date(2026, 11, 22, 14, 30).getTime());
    // A bare date reminds at 09:00 local time.
    expect(parseReminderDateTime("2026-12-22")).toBe(new Date(2026, 11, 22, 9, 0).getTime());
    expect(parseReminderDateTime("2026-02-30")).toBeNull();
    expect(parseReminderDateTime("2026-12-22 25:00")).toBeNull();
    expect(parseReminderDateTime("明天")).toBeNull();
    expect(parseReminderDateTime(undefined)).toBeNull();
  });

  test("keeps second precision instead of truncating to the minute", () => {
    expect(parseReminderDateTime("2026-12-23 15:40:30"))
      .toBe(new Date(2026, 11, 23, 15, 40, 30).getTime());
    expect(parseReminderDateTime("2026-12-23T15:40:30"))
      .toBe(new Date(2026, 11, 23, 15, 40, 30).getTime());
    expect(parseReminderDateTime("2026-12-23 15:40:00"))
      .toBe(new Date(2026, 11, 23, 15, 40, 0).getTime());
    // Out-of-range or malformed seconds are rejected, never silently rounded.
    expect(parseReminderDateTime("2026-12-23 15:40:60")).toBeNull();
    expect(parseReminderDateTime("2026-12-23 15:40:99")).toBeNull();
    expect(parseReminderDateTime("2026-12-23 15:40:3")).toBeNull();
  });

  test("a second-precision reminder stays upcoming within the same minute", () => {
    // 15:40:00 now, reminder at 15:40:30 → still 30s away, must not be dropped.
    const now = new Date(2026, 11, 23, 15, 40, 0).getTime();
    const planned = planReminderNotifications(
      [memo({ contentMarkdown: "- [ ] 吃饭 [remind:: 2026-12-23 15:40:30]" })],
      { now },
    );
    expect(planned).toHaveLength(1);
    expect(planned[0].fireAt).toBe(new Date(2026, 11, 23, 15, 40, 30).getTime());
    expect(planned[0].isPast).toBe(false);
  });

  test("collects reminders from unfinished checklist items only", () => {
    const reminders = collectMemoReminders(memo({
      contentMarkdown: [
        "- [ ] 开会 [due:: 2026-12-22 15:00] [remind:: 2026-12-22 14:30]",
        "- [x] 已完成 [remind:: 2026-12-22 10:00]",
        "- [ ] 没有提醒的任务",
        "- [ ] 中文键 [提醒:: 2026-12-23 08:00]",
        "* [ ] 星号列表 [remind:: 2026-12-24 09:15]",
        "- 普通列表项 [remind:: 2026-12-24 09:15]",
        "1. [ ] 数字列表 [remind:: 2026-12-25 07:45]",
      ].join("\n"),
    }));
    expect(reminders.map((item) => item.taskTitle)).toEqual(["开会", "中文键", "星号列表", "数字列表"]);
    expect(reminders[0].remindAt).toBe(new Date(2026, 11, 22, 14, 30).getTime());
    expect(reminders[1].remindAt).toBe(new Date(2026, 11, 23, 8, 0).getTime());
  });

  test("strips every known field from the task title", () => {
    const reminders = collectMemoReminders(memo({
      contentMarkdown: "- [ ]  提交  周报  [due:: 2026-12-25] [remind:: 2026-12-25 09:00] [priority:: high] [unknown:: x]",
    }));
    expect(reminders).toHaveLength(1);
    expect(reminders[0].taskTitle).toBe("提交 周报 [unknown:: x]");
  });

  test("plans only future reminders inside the lookahead window, soonest first", () => {
    const planned = planReminderNotifications([
      memo({
        id: "b",
        contentMarkdown: [
          "- [ ] 明天 [remind:: 2026-12-23 08:00]",
          "- [ ] 已过期 [remind:: 2026-12-21 08:00]",
          "- [ ] 太远 [remind:: 2027-02-01 08:00]",
        ].join("\n"),
      }),
      memo({ id: "a", contentMarkdown: "- [ ] 今天 [remind:: 2026-12-22 10:00]" }),
      memo({ id: "c", contentMarkdown: "- [ ] 被删除 [remind:: 2026-12-22 11:00]", isDeleted: true }),
    ], { now: NOW });

    expect(planned.map((item) => item.taskTitle)).toEqual(["今天", "明天"]);
    expect(planned.every((item) => item.fireAt > NOW)).toBe(true);
    expect(planned[0].memoId).toBe("a");
    // Identifiers are stable so replanning never duplicates alarms.
    const again = planReminderNotifications([
      memo({ id: "a", contentMarkdown: "- [ ] 今天 [remind:: 2026-12-22 10:00]" }),
      memo({ id: "b", contentMarkdown: "- [ ] 明天 [remind:: 2026-12-23 08:00]" }),
    ], { now: NOW });
    expect(again.map((item) => item.id)).toEqual(planned.map((item) => item.id));
  });

  test("deduplicates identical items and respects the cap", () => {
    const many = Array.from({ length: 10 }, (_, index) => `- [ ] 任务${index} [remind:: 2026-12-23 08:0${index % 10}]`).join("\n");
    const planned = planReminderNotifications([
      memo({ contentMarkdown: `${many}\n${many}` }),
    ], { now: NOW, maxScheduled: 5 });
    expect(planned).toHaveLength(5);
    expect(new Set(planned.map((item) => item.id)).size).toBe(5);
  });

  test("a reminder just outside the lookahead window is skipped", () => {
    const horizon = NOW + REMINDER_LOOKAHEAD_DAYS * 24 * 60 * 60 * 1000;
    const inside = new Date(horizon - 60_000);
    const outside = new Date(horizon + 60_000);
    const fmt = (date) =>
      `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")} ${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
    const planned = planReminderNotifications([
      memo({ contentMarkdown: `- [ ] 窗口内 [remind:: ${fmt(inside)}]\n- [ ] 窗口外 [remind:: ${fmt(outside)}]` }),
    ], { now: NOW });
    expect(planned.map((item) => item.taskTitle)).toEqual(["窗口内"]);
  });

  test("formats the notification body with the note title", () => {
    expect(formatReminderBody({ id: "x", memoId: "m", noteTitle: "周计划", taskTitle: "开会", fireAt: NOW, isPast: false })).toBe("开会 · 周计划");
    expect(formatReminderBody({ id: "x", memoId: "m", noteTitle: "", taskTitle: "开会", fireAt: NOW, isPast: false })).toBe("开会");
  });

  test("ignores malformed input without throwing", () => {
    expect(collectMemoReminders(memo({ contentMarkdown: undefined }))).toEqual([]);
    expect(planReminderNotifications([null, undefined, {}], { now: NOW })).toEqual([]);
  });
});
