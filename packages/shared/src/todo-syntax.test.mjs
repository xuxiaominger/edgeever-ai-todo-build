import { describe, expect, test } from "bun:test";
import { convertTodoSyntaxLine, parseTodoSyntax } from "./todo-syntax";

// 2026-12-21 is a Monday. Tests construct local dates, matching the parser.
const NOW = new Date(2026, 11, 21, 10, 0);

describe("local slash task syntax", () => {
  test("converts natural leading dates/times into due and removes them from the description", () => {
    expect(convertTodoSyntaxLine("/ 明天 15:00 开会", NOW))
      .toBe("- [ ] 开会 [due:: 2026-12-22 15:00]");
    expect(convertTodoSyntaxLine("/ 明天下午三点开会", NOW))
      .toBe("- [ ] 开会 [due:: 2026-12-22 15:00]");
    expect(convertTodoSyntaxLine("/ 明天下午三点半开会", NOW))
      .toBe("- [ ] 开会 [due:: 2026-12-22 15:30]");
    expect(convertTodoSyntaxLine("/ 周五前提交周报", NOW))
      .toBe("- [ ] 提交周报 [due:: 2026-12-25]");
    expect(convertTodoSyntaxLine("/ 2026-12-25 18:00 提交周报", NOW))
      .toBe("- [ ] 提交周报 [due:: 2026-12-25 18:00]");
    expect(convertTodoSyntaxLine("/ 12月25日 提交周报", NOW))
      .toBe("- [ ] 提交周报 [due:: 2026-12-25]");
    expect(convertTodoSyntaxLine("/ 后天 下午3点 开会", NOW))
      .toBe("- [ ] 开会 [due:: 2026-12-23 15:00]");
    expect(convertTodoSyntaxLine("/ 3天后 开会", NOW))
      .toBe("- [ ] 开会 [due:: 2026-12-24]");
  });

  test("handles today/tomorrow, time-only expressions, and next weekdays", () => {
    expect(convertTodoSyntaxLine("/ 今天 09:00 复盘", NOW))
      .toBe("- [ ] 复盘 [due:: 2026-12-21 09:00]");
    expect(convertTodoSyntaxLine("/ 下午3点开会", NOW))
      .toBe("- [ ] 开会 [due:: 2026-12-21 15:00]");
    expect(convertTodoSyntaxLine("/ 15:00 开会", NOW))
      .toBe("- [ ] 开会 [due:: 2026-12-21 15:00]");
    expect(convertTodoSyntaxLine("/ 15:00 开会", new Date(2026, 11, 21, 16, 0)))
      .toBe("- [ ] 开会 [due:: 2026-12-22 15:00]");
    expect(convertTodoSyntaxLine("/ 下周一 开会", NOW))
      .toBe("- [ ] 开会 [due:: 2026-12-28]");
    // A bare weekday after its clock time has passed moves to its next occurrence.
    expect(convertTodoSyntaxLine("/ 周一 15:00 开会", new Date(2026, 11, 21, 16, 0)))
      .toBe("- [ ] 开会 [due:: 2026-12-28 15:00]");
  });

  test("without a date or time it still creates a plain task", () => {
    expect(convertTodoSyntaxLine("/ 买牛奶", NOW)).toBe("- [ ] 买牛奶");
    // A Chinese quantity word at the start must not be mistaken for a clock time.
    expect(convertTodoSyntaxLine("/ 一点建议", NOW)).toBe("- [ ] 一点建议");
    expect(convertTodoSyntaxLine("/todo 明天 15:00 开会", NOW)).toBeNull();
    expect(convertTodoSyntaxLine("/ 明天 15:00", NOW)).toBeNull();
    expect(convertTodoSyntaxLine("not a todo line", NOW)).toBeNull();
  });

  test("applies Tasks fields locally, including trigger and execution dates", () => {
    expect(convertTodoSyntaxLine(
      "/ 明天 15:00 开会 [remind:: 明天 14:30] [scheduled:: 明天] [start:: 今天] [repeat:: 每周一] [priority:: 高]",
      NOW,
    )).toBe("- [ ] 开会 [priority:: high] [repeat:: every week on monday] [start:: 2026-12-21] [scheduled:: 2026-12-22] [due:: 2026-12-22 15:00] [remind:: 2026-12-22 14:30]");
    expect(convertTodoSyntaxLine(
      "/ 开会 [提醒:: 明天] [执行:: 明天] [开始:: 后天] [重复:: 每天] [优先级:: 最高]",
      NOW,
    )).toBe("- [ ] 开会 [priority:: highest] [repeat:: every day] [start:: 2026-12-23] [scheduled:: 2026-12-22] [remind:: 2026-12-22 09:00]");
  });

  test("a due field overrides a leading time phrase and other scripts still validate", () => {
    expect(convertTodoSyntaxLine("/ 明天 15:00 开会 [due:: 2026-12-25 18:00]", NOW))
      .toBe("- [ ] 开会 [due:: 2026-12-25 18:00]");
    expect(convertTodoSyntaxLine("/ 开会 [repeat:: every weekday]", NOW))
      .toBe("- [ ] 开会 [repeat:: every weekday]");
    expect(convertTodoSyntaxLine("/ 开会 [repeat:: 每2天]", NOW))
      .toBe("- [ ] 开会 [repeat:: every 2 days]");
    expect(convertTodoSyntaxLine("/ 开会 [repeat:: 每月1日]", NOW))
      .toBe("- [ ] 开会 [repeat:: every month on the 1st]");
    expect(convertTodoSyntaxLine("/ 开会 [remind:: 下次一定]", NOW)).toBeNull();
    expect(convertTodoSyntaxLine("/ 开会 [priority:: urgent]", NOW)).toBeNull();
  });

  test("parses the fields in a reusable form", () => {
    expect(parseTodoSyntax("明天 15:00 开会 [remind:: 明天 14:30]", NOW)).toMatchObject({
      description: "开会",
      due: "2026-12-22 15:00",
      remind: "2026-12-22 14:30",
    });
  });

  test("keeps second precision in reminders and due times", () => {
    // The reported case: seconds must survive, and must not leak into the title.
    expect(convertTodoSyntaxLine("/ 吃饭 [remind:: 明天下午三点四十分30秒]", NOW))
      .toBe("- [ ] 吃饭 [remind:: 2026-12-22 15:40:30]");
    expect(convertTodoSyntaxLine("/ 吃饭 [remind:: 2026-12-23 15:40:30]", NOW))
      .toBe("- [ ] 吃饭 [remind:: 2026-12-23 15:40:30]");
    expect(convertTodoSyntaxLine("/ 明天下午三点四十分30秒提醒我吃饭", NOW))
      .toBe("- [ ] 吃饭 [due:: 2026-12-22 15:40:30] [remind:: 2026-12-22 15:40:30]");
    expect(convertTodoSyntaxLine("/ 明天 15:40:30 吃饭", NOW))
      .toBe("- [ ] 吃饭 [due:: 2026-12-22 15:40:30]");
    // Chinese numerals and the 提醒 alias work with seconds too.
    expect(convertTodoSyntaxLine("/ 吃饭 [提醒:: 明天下午3点40分30秒]", NOW))
      .toBe("- [ ] 吃饭 [remind:: 2026-12-22 15:40:30]");
    expect(convertTodoSyntaxLine("/ 明天下午三点四十分三十秒 吃饭", NOW))
      .toBe("- [ ] 吃饭 [due:: 2026-12-22 15:40:30]");
    // Full-width colons are accepted like the minute form.
    expect(convertTodoSyntaxLine("/ 吃饭 [remind:: 2026-12-23 15：40：30]", NOW))
      .toBe("- [ ] 吃饭 [remind:: 2026-12-23 15:40:30]");
  });

  test("zero seconds keep the minute-only output and bad seconds are rejected", () => {
    expect(convertTodoSyntaxLine("/ 吃饭 [remind:: 2026-12-23 15:40:00]", NOW))
      .toBe("- [ ] 吃饭 [remind:: 2026-12-23 15:40]");
    expect(convertTodoSyntaxLine("/ 吃饭 [remind:: 2026-12-23 15:40:60]", NOW)).toBeNull();
    expect(convertTodoSyntaxLine("/ 吃饭 [remind:: 2026-12-23 15:40:99]", NOW)).toBeNull();
    expect(convertTodoSyntaxLine("/ 吃饭 [remind:: 2026-12-23 15:40:3]", NOW)).toBeNull();
    expect(convertTodoSyntaxLine("/ 明天下午三点四十分60秒 吃饭", NOW)).toBeNull();
  });

  test("a time-only reminder rolls to tomorrow using second precision", () => {
    // 15:40:30 already passed at 15:40:45 → next day, not silently today.
    const now = new Date(2026, 11, 21, 15, 40, 45);
    expect(convertTodoSyntaxLine("/ 15:40:30 吃饭", now))
      .toBe("- [ ] 吃饭 [due:: 2026-12-22 15:40:30]");
    // Still 15s away at 15:40:15 → stays today.
    expect(convertTodoSyntaxLine("/ 15:40:30 吃饭", new Date(2026, 11, 21, 15, 40, 15)))
      .toBe("- [ ] 吃饭 [due:: 2026-12-21 15:40:30]");
  });

  test("relative offsets keep sub-minute precision", () => {
    const now = new Date(2026, 11, 22, 13, 25, 0);
    // "提醒我" implies a reminder, so the verb is stripped from the title.
    expect(convertTodoSyntaxLine("/ 30秒后提醒我吃饭", now))
      .toBe("- [ ] 吃饭 [due:: 2026-12-22 13:25:30] [remind:: 2026-12-22 13:25:30]");
    expect(convertTodoSyntaxLine("/ 吃饭 [remind:: 30秒后]", now))
      .toBe("- [ ] 吃饭 [remind:: 2026-12-22 13:25:30]");
    expect(convertTodoSyntaxLine("/ 吃饭 [提醒:: 90秒后]", now))
      .toBe("- [ ] 吃饭 [remind:: 2026-12-22 13:26:30]");
    expect(convertTodoSyntaxLine("/ 三十秒后 吃饭", now))
      .toBe("- [ ] 吃饭 [due:: 2026-12-22 13:25:30]");
    expect(convertTodoSyntaxLine("/ 5分钟后吃饭", now))
      .toBe("- [ ] 吃饭 [due:: 2026-12-22 13:30]");
    expect(convertTodoSyntaxLine("/ 2小时后吃饭", now))
      .toBe("- [ ] 吃饭 [due:: 2026-12-22 15:25]");
    // Crossing midnight and a month boundary stays exact.
    expect(convertTodoSyntaxLine("/ 30秒后 吃饭", new Date(2026, 11, 31, 23, 59, 45)))
      .toBe("- [ ] 吃饭 [due:: 2027-01-01 00:00:15]");
    // An absurd offset is rejected rather than scheduled.
    expect(convertTodoSyntaxLine("/ 999999999秒后 吃饭", now)).toBeNull();
  });

  test("an explicit remind-me verb schedules a notification, not just a deadline", () => {
    const now = new Date(2026, 11, 22, 13, 50, 0);
    // The reported request: this must actually remind, at the exact second.
    expect(convertTodoSyntaxLine("/ 明天下午三点四十分30秒提醒我吃饭", now))
      .toBe("- [ ] 吃饭 [due:: 2026-12-23 15:40:30] [remind:: 2026-12-23 15:40:30]");
    expect(convertTodoSyntaxLine("/ 30秒后提醒我吃饭", now))
      .toBe("- [ ] 吃饭 [due:: 2026-12-22 13:50:30] [remind:: 2026-12-22 13:50:30]");
    expect(convertTodoSyntaxLine("/ 明天下午三点四十分30秒 叫我吃饭", now))
      .toBe("- [ ] 吃饭 [due:: 2026-12-23 15:40:30] [remind:: 2026-12-23 15:40:30]");
    // An explicit remind field still wins over the implied one.
    expect(convertTodoSyntaxLine("/ 明天15:00提醒我开会 [remind:: 明天 14:30]", now))
      .toBe("- [ ] 开会 [due:: 2026-12-23 15:00] [remind:: 2026-12-23 14:30]");
    // A date-only reminder keeps the 09:00 default rather than inventing a time.
    expect(convertTodoSyntaxLine("/ 明天提醒我交周报", now))
      .toBe("- [ ] 交周报 [due:: 2026-12-23]");
    // Plain tasks are untouched: no verb, no implied reminder.
    expect(convertTodoSyntaxLine("/ 明天15:00 开会", now))
      .toBe("- [ ] 开会 [due:: 2026-12-23 15:00]");
  });
});
