import { TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state";
import { getRichTextAiSelectionReplacement } from "./ai-selection";
import { convertTodoSyntaxLine } from "./todo-syntax";

/**
 * Apply `/todo` syntax when Enter is pressed in a top-level rich-text paragraph.
 * The replacement is produced locally from `state.schema`; no AI request is made.
 */
export const applyTodoSyntaxAtSelection = (
  state: EditorState,
  dispatch: (transaction: Transaction) => void,
  now = new Date(),
): boolean => {
  const selection = state.selection;
  if (!selection.empty) return false;
  const { $from } = selection;
  if ($from.depth !== 1 || $from.parent.type.name !== "paragraph") return false;
  const converted = convertTodoSyntaxLine($from.parent.textContent, now);
  if (!converted) return false;
  const content = getRichTextAiSelectionReplacement(converted, false);
  if (!Array.isArray(content) || !content.length) return false;
  try {
    const paragraph = state.schema.nodes.paragraph?.create();
    if (!paragraph) return false;
    const nodes = [...content.map((node) => state.schema.nodeFromJSON(node)), paragraph];
    const transaction = state.tr.replaceWith($from.before($from.depth), $from.after($from.depth), nodes);
    transaction.setSelection(TextSelection.near(transaction.doc.resolve(transaction.mapping.map($from.after($from.depth))), -1));
    dispatch(transaction.scrollIntoView());
    return true;
  } catch {
    return false;
  }
};
