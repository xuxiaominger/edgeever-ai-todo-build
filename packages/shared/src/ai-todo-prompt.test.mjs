import { describe, expect, test } from "bun:test";
import { AI_TODO_INSTRUCTION_PROMPT } from "./ai-prompt-seeds";
import { renderTemplateTitle } from "./template-title";

describe("AI todo prompt", () => {
  test("uses the template date/time syntax for the current local date", () => {
    const now = new Date("2026-11-30T02:25:09.000Z");
    const instruction = renderTemplateTitle(AI_TODO_INSTRUCTION_PROMPT.instruction, {
      now,
      timeZone: "Asia/Shanghai",
      locale: "zh-CN",
      templateName: "{{title}}",
    });
    expect(instruction).toContain("当前本地日期：2026-11-30（周一）");
    expect(instruction).toContain("当前本地时间：10:25");
    expect(instruction).not.toContain("{{date}}");
    expect(instruction).not.toContain("{{time}}");
    expect(AI_TODO_INSTRUCTION_PROMPT.resultMode).toBe("replace");
    expect(AI_TODO_INSTRUCTION_PROMPT.instruction).toContain("/todo");
  });
});
