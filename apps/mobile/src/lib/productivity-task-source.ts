import type { MobileEdgeEverClient } from "@edgeever/client/mobile";
import { memoHasNoteTasks, type MemoDetail } from "@edgeever/shared/mobile-native";
import { listLocalTodoMemos, syncMobileLocalMirror } from "./local-mirror";

export const loadMobileProductivityTaskMemos = async (
  client: MobileEdgeEverClient | null,
  scope: string,
): Promise<MemoDetail[]> => {
  const read = async () => {
    const result = await listLocalTodoMemos(scope);
    return result === null ? null : result.memos.filter((memo) => !memo.isDeleted && memoHasNoteTasks(memo));
  };
  const local = await read();
  if (local) return local;
  if (!client) throw new Error("productivity_mirror_unavailable");
  await syncMobileLocalMirror(client, scope);
  const synced = await read();
  if (synced) return synced;
  throw new Error("productivity_mirror_unavailable");
};

export {
  EDGE_EVER_HOST_MARKER_SCRIPT,
  buildMobileProductivitySnapshot,
  createProductivityBridgeInjectScript,
  parseMobileProductivityBridgeEvent,
  type BuiltMobileProductivitySnapshot,
  type MobileProductivityBridgeEvent,
} from "./productivity-task-bridge";
