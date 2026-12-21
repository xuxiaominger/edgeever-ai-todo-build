import { describe, expect, test } from "bun:test";
import { Editor } from "@tiptap/core";
import { createEdgeEverDocumentExtensions, docToMarkdown } from "./index";
import { createEdgeEverMathematics } from "./mathematics";
import { applyTodoSyntaxAtSelection } from "./todo-syntax-editor";
import { ensureTestWindowDom } from "../../../apps/web/src/lib/restore-test-global.mjs";

const createEditor = (text) => {
  ensureTestWindowDom();
  const editor = new Editor({
    extensions: createEdgeEverDocumentExtensions({ mathematics: createEdgeEverMathematics() }),
    content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] },
  });
  return editor;
};

describe("applyTodoSyntaxAtSelection", () => {
  test("replaces a /todo paragraph with a task list and leaves a blank next paragraph", () => {
    const editor = createEditor("/todo 明天 15:00 开会 [remind:: 明天 14:30] [priority:: 高]");
    try {
      editor.commands.setTextSelection(editor.state.doc.content.size - 1);
      const changed = applyTodoSyntaxAtSelection(editor.state, editor.view.dispatch, new Date(2026, 11, 21, 10, 0));
      expect(changed).toBe(true);
      const json = editor.getJSON();
      expect(json.content?.[0]?.type).toBe("taskList");
      expect(json.content?.[1]?.type).toBe("paragraph");
      expect(docToMarkdown(json)).toContain("- [ ] 开会 [priority:: high] [due:: 2026-12-22 15:00] [remind:: 2026-12-22 14:30]");
    } finally {
      editor.destroy();
    }
  });

  test("does not touch ordinary paragraphs", () => {
    const editor = createEditor("/todo invalid [priority:: urgent]");
    try {
      editor.commands.setTextSelection(editor.state.doc.content.size - 1);
      expect(applyTodoSyntaxAtSelection(editor.state, editor.view.dispatch, new Date(2026, 11, 21, 10, 0))).toBe(false);
    } finally {
      editor.destroy();
    }
  });
});
