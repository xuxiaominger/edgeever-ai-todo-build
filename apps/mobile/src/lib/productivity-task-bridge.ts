import {
  MAX_PRODUCTIVITY_SYNC_TASKS,
  PRODUCTIVITY_BRIDGE_READY_MESSAGE,
  PRODUCTIVITY_SNAPSHOT_APPLIED_MESSAGE,
  PRODUCTIVITY_TASK_BRIDGE_PROTOCOL,
  PRODUCTIVITY_TASK_SNAPSHOT_MESSAGE,
  buildProductivityTaskSnapshot,
  createProductivitySnapshotMessage,
  docToMarkdown,
  getProductivityTaskSnapshotDigest,
  memoHasNoteTasks,
  type MemoDetail,
  type ProductivityTaskSnapshot,
  type ProductivityTaskSyncMessage,
  type ProductivityTaskSyncSummary,
} from "@edgeever/shared/mobile-native";
/**
 * Read every non-deleted note with checklist items from the mobile SQLite
 * mirror. When this account has never synced on this device, run one initial
 * mirror sync first so the bridge does not publish an empty snapshot that
 * would clear tasks already present in Super Productivity.
 */
/**
 * Marker injected before the WebView document loads. It tells the bundled
 * bridge that this top-level document is hosted by EdgeEver so it installs and
 * accepts snapshots through `window.__edgeeverProductivityBridge.receive`.
 */
export const EDGE_EVER_HOST_MARKER_SCRIPT = "window.__edgeeverProductivityHost=true;true;";

export type BuiltMobileProductivitySnapshot = {
  snapshot: ProductivityTaskSnapshot;
  digest: string;
  message: ProductivityTaskSyncMessage;
};

export const buildMobileProductivitySnapshot = (
  memos: MemoDetail[],
  requestId?: string,
  generatedAt?: string,
): BuiltMobileProductivitySnapshot => {
  const snapshot = buildProductivityTaskSnapshot(
    memos.map((memo) => ({
      id: memo.id,
      title: memo.title ?? "",
      contentJson: memo.contentJson,
      contentMarkdown: memo.contentMarkdown || docToMarkdown(memo.contentJson),
      isDeleted: memo.isDeleted,
    })),
    { generatedAt, maxTasks: MAX_PRODUCTIVITY_SYNC_TASKS },
  );
  return {
    snapshot,
    digest: getProductivityTaskSnapshotDigest(snapshot),
    message: createProductivitySnapshotMessage(snapshot, requestId),
  };
};

/**
 * JavaScript executed inside the Super Productivity WebView to deliver a
 * snapshot to the injected bridge receiver. The payload is JSON-encoded, so
 * note titles cannot break out into executable code.
 */
export const createProductivityBridgeInjectScript = (message: ProductivityTaskSyncMessage): string => {
  const payload = JSON.stringify(JSON.stringify(message));
  return `(function(){try{var b=window.__edgeeverProductivityBridge;if(b&&typeof b.receive==="function"){b.receive(JSON.parse(${payload}));}}catch(e){}})();true;`;
};

export type MobileProductivityBridgeEvent =
  | { type: "ready"; protocol: number }
  | { type: "applied"; protocol: number; requestId?: string; summary?: ProductivityTaskSyncSummary; error?: string }
  | { type: "ignored" };

/** Parse a message posted by the bridge through `window.ReactNativeWebView.postMessage`. */
export const parseMobileProductivityBridgeEvent = (raw: string): MobileProductivityBridgeEvent => {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return { type: "ignored" };
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return { type: "ignored" };
  const record = data as Record<string, unknown>;
  if (record.type === PRODUCTIVITY_BRIDGE_READY_MESSAGE && record.protocol === PRODUCTIVITY_TASK_BRIDGE_PROTOCOL) {
    return { type: "ready", protocol: PRODUCTIVITY_TASK_BRIDGE_PROTOCOL };
  }
  if (record.type === PRODUCTIVITY_SNAPSHOT_APPLIED_MESSAGE && record.protocol === PRODUCTIVITY_TASK_BRIDGE_PROTOCOL) {
    const summary = record.summary as Record<string, unknown> | undefined;
    const readCount = (key: string) => {
      const value = summary?.[key];
      return typeof value === "number" && Number.isFinite(value) ? value : 0;
    };
    return {
      type: "applied",
      protocol: PRODUCTIVITY_TASK_BRIDGE_PROTOCOL,
      ...(typeof record.requestId === "string" ? { requestId: record.requestId } : {}),
      ...(summary && typeof summary === "object"
        ? { summary: { created: readCount("created"), updated: readCount("updated"), removed: readCount("removed"), unchanged: readCount("unchanged") } }
        : {}),
      ...(typeof record.error === "string" ? { error: record.error } : {}),
    };
  }
  return { type: "ignored" };
};

/** Message type constant mirrored for host-side checks/tests. */
export const MOBILE_PRODUCTIVITY_SNAPSHOT_MESSAGE_TYPE = PRODUCTIVITY_TASK_SNAPSHOT_MESSAGE;
