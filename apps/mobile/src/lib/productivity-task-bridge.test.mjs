import { describe, expect, test } from "bun:test";
import {
  EDGE_EVER_HOST_MARKER_SCRIPT,
  buildMobileProductivitySnapshot,
  createProductivityBridgeInjectScript,
  parseMobileProductivityBridgeEvent,
} from "./productivity-task-bridge.ts";

const memo = (overrides = {}) => ({
  id: "memo-1",
  notebookId: "nb-1",
  title: "移动端计划",
  contentJson: { type: "doc", content: [] },
  contentMarkdown: "- [ ] 移动任务 [due:: 2026-12-25] [priority:: medium]\n- [x] 已完成",
  ...overrides,
});

describe("mobile productivity task bridge", () => {
  test("builds the snapshot from markdown when the JSON copy is empty", () => {
    const built = buildMobileProductivitySnapshot([memo()], "req-m-1");
    expect(built.snapshot.tasks.map((task) => task.title)).toEqual(["移动任务", "已完成"]);
    expect(built.snapshot.tasks[0]).toMatchObject({ memoId: "memo-1", noteTitle: "移动端计划", done: false, dueDay: "2026-12-25", priority: 2 });
    expect(built.snapshot.tasks[1].done).toBe(true);
    expect(built.message).toMatchObject({ type: "edgeever:productivity:task-snapshot", protocol: 1, requestId: "req-m-1" });
  });

  test("skips deleted or task-less notes", () => {
    const built = buildMobileProductivitySnapshot([
      memo({ id: "plain", contentMarkdown: "只有文字" }),
      memo({ id: "gone", isDeleted: true, contentMarkdown: "- [ ] 已删除" }),
    ]);
    expect(built.snapshot.tasks).toEqual([]);
  });

  test("injection script delivers the exact message and cannot be broken by note text", () => {
    const built = buildMobileProductivitySnapshot([
      memo({ contentMarkdown: "- [ ] 含有');alert(1);// 的标题" }),
    ]);
    const script = createProductivityBridgeInjectScript(built.message);
    expect(script.startsWith("(function(){try{")).toBe(true);
    // The note text is JSON-encoded inside a double-quoted literal by
    // JSON.stringify, so a single quote cannot terminate it.
    expect(script).toContain("JSON.parse(");
    expect(script).toContain(JSON.stringify(JSON.stringify(built.message)));
    expect(script.endsWith("})();true;")).toBe(true);
    // Evaluate the script against a stub bridge to prove what the receiver gets.
    let received = null;
    let alerted = false;
    const fn = new Function("window", "alert", `${script};`);
    fn({ __edgeeverProductivityBridge: { receive: (m) => { received = m; return true; } } }, () => { alerted = true; });
    expect(alerted).toBe(false);
    expect(received).toEqual(JSON.parse(JSON.stringify(built.message)));
    expect(received.snapshot.tasks[0].title).toBe("含有');alert(1);// 的标题");
  });

  test("tolerates a missing receiver or a throwing bridge", () => {
    const script = createProductivityBridgeInjectScript(buildMobileProductivitySnapshot([]).message);
    expect(() => new Function("window", script)({})).not.toThrow();
    expect(() => new Function("window", script)({ __edgeeverProductivityBridge: { receive() { throw new Error("x"); } } })).not.toThrow();
  });

  test("the host marker script only sets the marker flag and cannot throw", () => {
    expect(EDGE_EVER_HOST_MARKER_SCRIPT).toBe("window.__edgeeverProductivityHost=true;true;");
    const scope = {};
    expect(() => new Function("window", EDGE_EVER_HOST_MARKER_SCRIPT)(scope)).not.toThrow();
    expect(scope).toEqual({ __edgeeverProductivityHost: true });
  });

  test("parses bridge ready/applied messages and ignores everything else", () => {
    expect(parseMobileProductivityBridgeEvent(JSON.stringify({ type: "edgeever:productivity:bridge-ready", protocol: 1 }))).toEqual({ type: "ready", protocol: 1 });
    expect(parseMobileProductivityBridgeEvent(JSON.stringify({ type: "edgeever:productivity:bridge-ready", protocol: 2 }))).toEqual({ type: "ignored" });
    expect(parseMobileProductivityBridgeEvent(JSON.stringify({
      type: "edgeever:productivity:task-snapshot-applied", protocol: 1, requestId: "r1", summary: { created: 2, updated: 1, removed: 0, unchanged: 3 },
    }))).toEqual({ type: "applied", protocol: 1, requestId: "r1", summary: { created: 2, updated: 1, removed: 0, unchanged: 3 } });
    expect(parseMobileProductivityBridgeEvent("not json")).toEqual({ type: "ignored" });
    expect(parseMobileProductivityBridgeEvent(JSON.stringify({ type: "other", protocol: 1 }))).toEqual({ type: "ignored" });
  });
});
