import { describe, expect, test } from "bun:test";
import { convertTodoSyntaxLine, parseTodoSyntax } from "./todo-syntax";

// 2026-12-21 is a Monday. Tests construct local dates, matching the parser.
const NOW = new Date(2026, 11, 21, 10, 0);

describe("local /todo syntax", () => {
  test("converts natural leading dates/times into due and removes them from the description", () => {
    expect(convertTodoSyntaxLine("/todo 明天 15:00 开会", NOW))
      .toBe("- [ ] 开会 [due:: 2026-12-22 15:00]");
    expect(convertTodoSyntaxLine("/todo 明天下午三点开会", NOW))
      .toBe("- [ ] 开会 [due:: 2026-12-22 15:00]");
    expect(convertTodoSyntaxLine("/todo 明天下午三点半开会", NOW))
      .toBe("- [ ] 开会 [due:: 2026-12-22 15:30]");
    expect(convertTodoSyntaxLine("/todo 周五前提交周报", NOW))
      .toBe("- [ ] 提交周报 [due:: 2026-12-25]");
    expect(convertTodoSyntaxLine("/todo 2026-12-25 18:00 提交周报", NOW))
      .toBe("- [ ] 提交周报 [due:: 2026-12-25 18:00]");
    expect(convertTodoSyntaxLine("/todo 12月25日 提交周报", NOW))
      .toBe("- [ ] 提交周报 [due:: 2026-12-25]");
    expect(convertTodoSyntaxLine("/todo 后天 下午3点 开会", NOW))
      .toBe("- [ ] 开会 [due:: 2026-12-23 15:00]");
    expect(convertTodoSyntaxLine("/todo 3天后 开会", NOW))
      .toBe("- [ ] 开会 [due:: 2026-12-24]");
  });

  test("handles today/tomorrow, time-only expressions, and next weekdays", () => {
    expect(convertTodoSyntaxLine("/todo 今天 09:00 复盘", NOW))
      .toBe("- [ ] 复盘 [due:: 2026-12-21 09:00]");
    expect(convertTodoSyntaxLine("/todo 下午3点开会", NOW))
      .toBe("- [ ] 开会 [due:: 2026-12-21 15:00]");
    expect(convertTodoSyntaxLine("/todo 15:00 开会", NOW))
      .toBe("- [ ] 开会 [due:: 2026-12-21 15:00]");
    expect(convertTodoSyntaxLine("/todo 15:00 开会", new Date(2026, 11, 21, 16, 0)))
      .toBe("- [ ] 开会 [due:: 2026-12-22 15:00]");
    expect(convertTodoSyntaxLine("/todo 下周一 开会", NOW))
      .toBe("- [ ] 开会 [due:: 2026-12-28]");
    // A bare weekday after its clock time has passed moves to its next occurrence.
    expect(convertTodoSyntaxLine("/todo 周一 15:00 开会", new Date(2026, 11, 21, 16, 0)))
      .toBe("- [ ] 开会 [due:: 2026-12-28 15:00]");
  });

  test("without a date or time it still creates a plain task", () => {
    expect(convertTodoSyntaxLine("/todo 买牛奶", NOW)).toBe("- [ ] 买牛奶");
    // A Chinese quantity word at the start must not be mistaken for a clock time.
    expect(convertTodoSyntaxLine("/todo 一点建议", NOW)).toBe("- [ ] 一点建议");
    expect(convertTodoSyntaxLine("/todo 明天 15:00", NOW)).toBeNull();
    expect(convertTodoSyntaxLine("not a todo line", NOW)).toBeNull();
  });

  test("applies Tasks fields locally, including trigger and execution dates", () => {
    expect(convertTodoSyntaxLine(
      "/todo 明天 15:00 开会 [remind:: 明天 14:30] [scheduled:: 明天] [start:: 今天] [repeat:: 每周一] [priority:: 高]",
      NOW,
    )).toBe("- [ ] 开会 [priority:: high] [repeat:: every week on monday] [start:: 2026-12-21] [scheduled:: 2026-12-22] [due:: 2026-12-22 15:00] [remind:: 2026-12-22 14:30]");
    expect(convertTodoSyntaxLine(
      "/todo 开会 [提醒:: 明天] [执行:: 明天] [开始:: 后天] [重复:: 每天] [优先级:: 最高]",
      NOW,
    )).toBe("- [ ] 开会 [priority:: highest] [repeat:: every day] [start:: 2026-12-23] [scheduled:: 2026-12-22] [remind:: 2026-12-22 09:00]");
  });

  test("a due field overrides a leading time phrase and other scripts still validate", () => {
    expect(convertTodoSyntaxLine("/todo 明天 15:00 开会 [due:: 2026-12-25 18:00]", NOW))
      .toBe("- [ ] 开会 [due:: 2026-12-25 18:00]");
    expect(convertTodoSyntaxLine("/todo 开会 [repeat:: every weekday]", NOW))
      .toBe("- [ ] 开会 [repeat:: every weekday]");
    expect(convertTodoSyntaxLine("/todo 开会 [repeat:: 每2天]", NOW))
      .toBe("- [ ] 开会 [repeat:: every 2 days]");
    expect(convertTodoSyntaxLine("/todo 开会 [repeat:: 每月1日]", NOW))
      .toBe("- [ ] 开会 [repeat:: every month on the 1st]");
    expect(convertTodoSyntaxLine("/todo 开会 [remind:: 下次一定]", NOW)).toBeNull();
    expect(convertTodoSyntaxLine("/todo 开会 [priority:: urgent]", NOW)).toBeNull();
  });

  test("parses the fields in a reusable form", () => {
    expect(parseTodoSyntax("明天 15:00 开会 [remind:: 明天 14:30]", NOW)).toMatchObject({
      description: "开会",
      due: "2026-12-22 15:00",
      remind: "2026-12-22 14:30",
    });
  });
});
