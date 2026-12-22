import {
  MAX_PRODUCTIVITY_SYNC_TASKS,
  buildProductivityTaskSnapshot,
  createProductivitySnapshotMessage,
  docToMarkdown,
  getProductivityTaskSnapshotDigest,
  memoHasNoteTasks,
  type MemoDetail,
  type NoteTaskSourceMemo,
  type ProductivityTaskSnapshot,
  type ProductivityTaskSyncMessage,
} from "@edgeever/shared";
import { getPersistentDataScopeOrigin } from "@/lib/app-page-path";
import { createLocalDataScope } from "@/lib/local-mirror";
import type { EdgeEverRepository } from "@/lib/repository";

export { createLocalDataScope };

/** Resolve the same local mirror scope WorkspaceApp uses for a session. */
export const resolveProductivityDataScope = (userId?: string | null) =>
  createLocalDataScope(getPersistentDataScopeOrigin(window.location.origin), userId ?? null);

const MAX_FALLBACK_PAGES = 4;
const FALLBACK_PAGE_SIZE = 100;

/**
 * Bounded fallback for repositories without the fast todo reader (for example
 * an older desktop sidecar): page through note summaries and fetch details,
 * keeping only notes that actually contain checklist items.
 */
export const scanRepositoryForTodoMemos = async (repository: EdgeEverRepository): Promise<MemoDetail[]> => {
  const results: MemoDetail[] = [];
  let cursor: string | null = null;
  for (let pageIndex = 0; pageIndex < MAX_FALLBACK_PAGES; pageIndex += 1) {
    const page = await repository.listMemos({
      includeTotal: false,
      trash: false,
      sort: "updated-desc",
      limit: FALLBACK_PAGE_SIZE,
      cursor,
    });
    const summaries = page.memos.filter((memo) => !memo.isDeleted);
    for (let index = 0; index < summaries.length; index += 8) {
      const batch = summaries.slice(index, index + 8);
      const details = await Promise.all(
        batch.map((summary) => repository.getMemo(summary.id).then((result) => result.memo).catch(() => null)),
      );
      for (const detail of details) {
        if (detail && !detail.isDeleted && memoHasNoteTasks(detail)) results.push(detail);
      }
    }
    cursor = page.nextCursor ?? null;
    if (!cursor || summaries.length < FALLBACK_PAGE_SIZE) break;
  }
  return results;
};

/**
 * Read every non-deleted note that contains checklist tasks. A failure is
 * thrown to the caller so the host never replaces Super Productivity tasks
 * with an empty snapshot just because a read failed.
 */
export const loadProductivityTaskMemos = async (repository: EdgeEverRepository): Promise<MemoDetail[]> => {
  if (repository.listTodoMemos) {
    const { memos } = await repository.listTodoMemos();
    return memos.filter((memo) => !memo.isDeleted && memoHasNoteTasks(memo));
  }
  return scanRepositoryForTodoMemos(repository);
};

/** Convert full note details to the minimal snapshot source shape. */
export const toProductivitySourceMemos = (memos: MemoDetail[]): NoteTaskSourceMemo[] =>
  memos.map((memo) => ({
    id: memo.id,
    title: memo.title ?? "",
    contentJson: memo.contentJson,
    contentMarkdown: memo.contentMarkdown || docToMarkdown(memo.contentJson),
    isDeleted: memo.isDeleted,
  }));

export type BuiltProductivitySnapshot = {
  snapshot: ProductivityTaskSnapshot;
  digest: string;
  message: ProductivityTaskSyncMessage;
};

export const buildProductivitySnapshotFromMemos = (
  memos: MemoDetail[],
  requestId?: string,
  generatedAt?: string,
): BuiltProductivitySnapshot => {
  const snapshot = buildProductivityTaskSnapshot(toProductivitySourceMemos(memos), {
    generatedAt,
    maxTasks: MAX_PRODUCTIVITY_SYNC_TASKS,
  });
  return {
    snapshot,
    digest: getProductivityTaskSnapshotDigest(snapshot),
    message: createProductivitySnapshotMessage(snapshot, requestId),
  };
};

/**
 * Whether the host should post the snapshot to the bridge. `force` is used
 * right after the bridge announces ready (iframe reload), where the task list
 * is re-sent even if it did not change so a fresh document converges.
 */
export const shouldPostProductivitySnapshot = (
  previousDigest: string | null,
  nextDigest: string,
  force: boolean,
): boolean => force || previousDigest !== nextDigest;
