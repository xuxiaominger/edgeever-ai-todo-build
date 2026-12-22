import { afterEach, describe, expect, test } from "bun:test";
import { IDBKeyRange, indexedDB } from "fake-indexeddb";
import { markdownToDoc } from "@edgeever/shared";

globalThis.indexedDB = indexedDB;
globalThis.IDBKeyRange = IDBKeyRange;

const { localDb } = await import("./local-db.ts");
const { putLocalMemo, listLocalTodoMemos, createLocalDataScope } = await import("./local-mirror.ts");

const memo = (id, markdown, overrides = {}) => ({
  id,
  notebookId: "nb-1",
  title: `Note ${id}`,
  excerpt: "",
  tags: [],
  isPinned: false,
  isArchived: false,
  isDeleted: false,
  revision: 1,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  deletedAt: null,
  contentJson: markdownToDoc(markdown),
  contentMarkdown: markdown,
  contentText: markdown,
  contentHash: `hash-${id}`,
  sourceMemoIds: [],
  mergeSourceCount: 0,
  mergedIntoMemoId: null,
  ...overrides,
});

afterEach(async () => {
  await localDb.memos.clear();
  await localDb.syncMeta.clear();
});

describe("local mirror productivity todo reader", () => {
  test("returns null before the scope has any mirror data (so hosts can fall back)", async () => {
    const scope = "https://demo.edgeever.org|user-without-mirror";
    expect(await listLocalTodoMemos(scope)).toBeNull();
  });

  test("returns only non-deleted notes with checklist items in this scope", async () => {
    const scope = createLocalDataScope("https://demo.edgeever.org", "user-1");
    await putLocalMemo(scope, memo("todo", "- [ ] 任务一\n- [x] 任务二"));
    await putLocalMemo(scope, memo("plain", "普通正文"));
    await putLocalMemo(scope, memo("deleted", "- [ ] 已删除", { isDeleted: true }));
    await putLocalMemo(scope, memo("markdown-only", "", { contentJson: { type: "doc", content: [] }, contentMarkdown: "- [ ] 仅 Markdown" }));
    await putLocalMemo(createLocalDataScope("https://demo.edgeever.org", "user-2"), memo("other-user", "- [ ] 别人的笔记"));

    const result = await listLocalTodoMemos(scope);
    expect(result).not.toBeNull();
    expect(result.memos.map((item) => item.id).sort()).toEqual(["markdown-only", "todo"]);
    // Strips the internal mirror scope column from returned details.
    expect("scope" in result.memos[0]).toBe(false);
  });
});
