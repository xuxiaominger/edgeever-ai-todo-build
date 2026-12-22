import { describe, expect, test } from "bun:test";
import {
  PRODUCTIVITY_NOTES_PROJECT_ID,
  PRODUCTIVITY_TASK_BRIDGE_PROTOCOL,
  PRODUCTIVITY_TASK_SNAPSHOT_MESSAGE,
  buildProductivityTaskSnapshot,
  createProductivitySnapshotMessage,
  createProductivityTaskId,
  docHasNoteTaskItems,
  getProductivityTaskSnapshotDigest,
  isProductivityTaskId,
  memoHasNoteTasks,
  parseProductivityTaskDate,
} from "./productivity-task-sync.ts";
import { markdownToDoc } from "./content.ts";

const memo = (overrides = {}) => ({
  id: "memo-1",
  title: "周计划",
  contentJson: markdownToDoc([
    "- [ ] 开会 [due:: 2026-12-22 15:00] [remind:: 2026-12-22 14:30] [priority:: high]",
    "  - [x] 准备资料 [scheduled:: 2026-12-21]",
    "- [x] 已完成 [due:: 2026-12-20]",
    "- [ ] 无日期 [remind:: 2026-12-22 09:00]",
  ].join("\n")),
  contentMarkdown: "",
  ...overrides,
});

describe("productivity task snapshot", () => {
  test("pins the cross-runtime bridge contract", () => {
    expect(PRODUCTIVITY_TASK_BRIDGE_PROTOCOL).toBe(1);
    expect(PRODUCTIVITY_TASK_SNAPSHOT_MESSAGE).toBe("edgeever:productivity:task-snapshot");
    expect(PRODUCTIVITY_NOTES_PROJECT_ID).toBe("EDGEEVER_NOTES_PROJECT");
  });

  test("maps checklist state, due/remind/priority and nested items", () => {
    const snapshot = buildProductivityTaskSnapshot([memo()], { generatedAt: "2026-12-21T00:00:00.000Z" });
    expect(snapshot.version).toBe(1);
    expect(snapshot.generatedAt).toBe("2026-12-21T00:00:00.000Z");
    expect(snapshot.tasks.map((task) => task.title)).toEqual(["开会", "准备资料", "已完成", "无日期"]);

    const [meeting, prepare, finished, undated] = snapshot.tasks;
    expect(meeting).toMatchObject({
      memoId: "memo-1",
      noteTitle: "周计划",
      title: "开会",
      done: false,
      priority: 3,
      dueWithTime: new Date(2026, 11, 22, 15, 0).getTime(),
      remindAt: new Date(2026, 11, 22, 14, 30).getTime(),
    });
    expect(prepare).toMatchObject({ title: "准备资料", done: true, dueDay: "2026-12-21" });
    expect(finished).toMatchObject({ title: "已完成", done: true, dueDay: "2026-12-20" });
    expect(undated.done).toBe(false);
    expect(undated.dueDay).toBeUndefined();
    expect(undated.dueWithTime).toBeUndefined();
    // A reminder without any schedule is not surfaced by Super Productivity.
    expect(undated.remindAt).toBeUndefined();
    expect(isProductivityTaskId(meeting.id)).toBe(true);
    expect(buildProductivityTaskSnapshot([memo()]).tasks.map((task) => task.id))
      .toEqual(snapshot.tasks.map((task) => task.id));
    expect(getProductivityTaskSnapshotDigest(snapshot)).toBe(
      JSON.stringify({ version: snapshot.version, tasks: snapshot.tasks }),
    );
    expect(createProductivitySnapshotMessage(snapshot, "req-1")).toMatchObject({
      type: "edgeever:productivity:task-snapshot",
      protocol: 1,
      requestId: "req-1",
      snapshot,
    });
  });

  test("keeps ids stable when other tasks are inserted and disambiguates duplicates", () => {
    const original = buildProductivityTaskSnapshot([memo()]);
    const inserted = buildProductivityTaskSnapshot([
      memo({
        contentJson: markdownToDoc([
          "- [ ] 新插入",
          "- [ ] 开会 [due:: 2026-12-22 15:00] [remind:: 2026-12-22 14:30] [priority:: high]",
          "- [ ] 开会",
        ].join("\n")),
      }),
    ]);
    expect(inserted.tasks.find((task) => task.title === "开会")?.id).toBe(original.tasks[0].id);
    expect(inserted.tasks[0].id).not.toBe(inserted.tasks[1].id);
    expect(inserted.tasks[1].id).not.toBe(inserted.tasks[2].id);
    expect(createProductivityTaskId("memo-1", "开会", 1)).not.toBe(createProductivityTaskId("memo-2", "开会", 1));
    // Case/whitespace variants normalize to the same identity.
    expect(createProductivityTaskId("memo-1", " 开会 ", 0)).toBe(createProductivityTaskId("memo-1", "开会", 0));
  });

  test("falls back to the Markdown compatibility copy and skips deleted notes", () => {
    const markdownOnly = memo({
      contentJson: { type: "doc", content: [] },
      contentMarkdown: "- [ ] 只看 Markdown [due:: 2026-12-25]",
      isDeleted: false,
    });
    const snapshot = buildProductivityTaskSnapshot([
      markdownOnly,
      memo({ id: "deleted", isDeleted: true, contentJson: markdownToDoc("- [ ] 已删除") }),
    ]);
    expect(snapshot.tasks).toHaveLength(1);
    expect(snapshot.tasks[0]).toMatchObject({ title: "只看 Markdown", dueDay: "2026-12-25" });

    // A rich JSON doc that has task items wins even when the Markdown copy is stale.
    const richDoc = markdownToDoc("- [x] JSON 中的状态");
    const rich = buildProductivityTaskSnapshot([
      memo({ id: "rich", contentJson: richDoc, contentMarkdown: "- [ ] 旧 Markdown" }),
    ]);
    expect(rich.tasks).toHaveLength(1);
    expect(rich.tasks[0]).toMatchObject({ title: "JSON 中的状态", done: true });
  });

  test("skips empty titles, invalid dates and caps the task count", () => {
    const snapshot = buildProductivityTaskSnapshot([memo({
      contentJson: markdownToDoc([
        "- [ ]  [priority:: high]",
        "- [ ] 无效日期 [due:: 2026-02-30]",
        "- [ ] 第三项 [priority:: urgent]",
        "- [ ] 第四项 [scheduled:: 2026-12-24]",
      ].join("\n")),
    })], { maxTasks: 3 });
    expect(snapshot.tasks.map((task) => task.title)).toEqual(["无效日期", "第三项", "第四项"]);
    expect(snapshot.tasks[0].dueDay).toBeUndefined();
    expect(snapshot.tasks[1].priority).toBeUndefined();
    expect(snapshot.tasks[2].dueDay).toBe("2026-12-24");
  });

  test("parses dates, validates impossible dates, and detects task content", () => {
    expect(parseProductivityTaskDate("2026-12-22")).toEqual({ day: "2026-12-22" });
    expect(parseProductivityTaskDate("2026-12-22 15:05")).toEqual({
      day: "2026-12-22",
      timeMs: new Date(2026, 11, 22, 15, 5).getTime(),
    });
    expect(parseProductivityTaskDate("2026-02-30")).toBeNull();
    expect(parseProductivityTaskDate("2026-12-22 25:00")).toBeNull();
    expect(parseProductivityTaskDate("not a date")).toBeNull();

    expect(docHasNoteTaskItems(markdownToDoc("- [ ] 任务"))).toBe(true);
    expect(docHasNoteTaskItems(markdownToDoc("- 普通列表"))).toBe(false);
    expect(memoHasNoteTasks({ contentJson: { type: "doc", content: [] }, contentMarkdown: "- [x] 完成" })).toBe(true);
    expect(memoHasNoteTasks({ contentJson: { type: "doc", content: [] }, contentMarkdown: "正文" })).toBe(false);
  });

  test("sorts notes deterministically and maps plain checklists without fields", () => {
    const plain = (id, markdown) => ({
      id,
      title: id,
      contentJson: markdownToDoc(markdown),
      contentMarkdown: markdown,
    });
    const a = buildProductivityTaskSnapshot([plain("b", "- [ ] 乙"), plain("a", "- [ ] 甲")]);
    const b = buildProductivityTaskSnapshot([plain("a", "- [ ] 甲"), plain("b", "- [ ] 乙")]);
    expect(a.tasks).toEqual(b.tasks);
    expect(a.tasks.map((task) => task.memoId)).toEqual(["a", "b"]);
    expect(a.tasks[0]).toMatchObject({ title: "甲", done: false, memoId: "a", noteTitle: "a" });
    expect(a.tasks[0].dueDay).toBeUndefined();
    expect(a.tasks[0].dueWithTime).toBeUndefined();
    expect(a.tasks[0].priority).toBeUndefined();
  });
});
