/**
 * EdgeEver ↔ Super Productivity bridge (injected into the upstream build).
 *
 * This file is NOT part of the upstream Super Productivity repository. The
 * EdgeEver bundle builder copies it to `src/app/edgeever/productivity-bridge.ts`
 * and registers `installEdgeEverProductivityBridge(appRef.injector)` at the end
 * of `src/main.ts`'s bootstrap `.then(...)` handler, right after the store and
 * data-init services exist.
 *
 * The EdgeEver shell (web/desktop iframe and Android WebView) reads checklist
 * items from notes, turns them into a task snapshot and posts it to this
 * bridge. Every note-derived task owns a deterministic Super Productivity ID
 * (`ee_<16 hex>_<occurrence>`), so applying a snapshot is idempotent and never
 * duplicates tasks. Only the EdgeEver-managed project's `ee_*` tasks are ever
 * created, updated or removed here; the rest of Super Productivity — tasks,
 * projects, tags, planner, time tracking, habits, sync — is untouched.
 *
 * Sync is one-way (notes → Super Productivity). Checking a task inside Super
 * Productivity does not write back into the note; it is only overwritten when
 * the note's checklist item itself changes.
 */
import { Injector } from '@angular/core';
import { Store } from '@ngrx/store';
import { firstValueFrom } from 'rxjs';
import { DataInitStateService } from '../core/data-init/data-init-state.service';
import { WorkContextType } from '../features/work-context/work-context.model';
import { Task, TaskWithSubTasks } from '../features/tasks/task.model';
import { TaskService } from '../features/tasks/task.service';
import { TaskSharedActions } from '../root-store/meta/task-shared.actions';
import { PlannerActions } from '../features/planner/store/planner.actions';
import { DEFAULT_PROJECT } from '../features/project/project.const';
import { addProject, updateProject } from '../features/project/store/project.actions';
import { selectProjectFeatureState } from '../features/project/store/project.selectors';
import { selectTaskEntities } from '../features/tasks/store/task.selectors';
import { TaskMultiSelectService } from '../features/tasks/task-multi-select.service';
import { TaskArchiveService } from '../features/archive/task-archive.service';
import { TaskLog } from '../core/log';
import { RootState } from '../root-store/root-state';

/* ── Contract shared with packages/shared/src/productivity-task-sync.ts ── */
const PROTOCOL = 1;
const READY_MESSAGE = 'edgeever:productivity:bridge-ready';
const SNAPSHOT_MESSAGE = 'edgeever:productivity:task-snapshot';
const APPLIED_MESSAGE = 'edgeever:productivity:task-snapshot-applied';
const NOTES_PROJECT_ID = 'EDGEEVER_NOTES_PROJECT';
const NOTES_PROJECT_TITLE = 'EdgeEver 笔记';
const MAX_TASKS = 2000;
const MAX_TITLE_LENGTH = 500;

type Priority = 1 | 2 | 3;
type SnapshotTask = {
  id: string;
  memoId: string;
  noteTitle: string;
  title: string;
  done: boolean;
  dueDay?: string;
  dueWithTime?: number;
  remindAt?: number;
  priority?: Priority;
};
type Snapshot = { version: 1; tasks: SnapshotTask[] };
type AppliedSummary = { created: number; updated: number; removed: number; unchanged: number };

type EdgeEverBridgeWindow = Window & {
  __edgeeverProductivityBridge?: { installed?: boolean; protocol?: number; receive?: (message: unknown) => boolean };
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

const isValidSnapshotTaskId = (id: unknown): id is string =>
  typeof id === 'string' && /^ee_[0-9a-f]{16}_\d+$/.test(id);

const isValidDay = (value: unknown): value is string => {
  if (typeof value !== 'string') return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day;
};

const isFiniteTimestamp = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;

const isPriority = (value: unknown): value is Priority => value === 1 || value === 2 || value === 3;

/** Validate an untrusted snapshot message; reject the entire payload if malformed. */
const parseSnapshotMessage = (
  data: unknown,
): { snapshot: Snapshot; requestId?: string } | null => {
  if (!isObject(data)) return null;
  if (data.type !== SNAPSHOT_MESSAGE || data.protocol !== PROTOCOL) return null;
  if (!isObject(data.snapshot)) return null;
  const raw = data.snapshot;
  if (raw.version !== 1 || !Array.isArray(raw.tasks) || raw.tasks.length > MAX_TASKS) return null;

  const seen = new Set<string>();
  const tasks: SnapshotTask[] = [];
  for (const item of raw.tasks) {
    if (!isObject(item) || !isValidSnapshotTaskId(item.id) || seen.has(item.id)) return null;
    seen.add(item.id);
    const rawTitle = typeof item.title === 'string' ? item.title.replace(/\s+/g, ' ').trim() : '';
    if (rawTitle.length > MAX_TITLE_LENGTH) return null;
    const title = rawTitle;
    if (!title || typeof item.done !== 'boolean') return null;
    const hasTimed = isFiniteTimestamp(item.dueWithTime);
    const hasDay = isValidDay(item.dueDay);
    if (item.dueWithTime !== undefined && !hasTimed) return null;
    if (item.dueDay !== undefined && !hasDay) return null;
    if (hasTimed && hasDay) return null;
    const remindAt = item.remindAt;
    if (remindAt !== undefined && !isFiniteTimestamp(remindAt)) return null;
    if (item.priority !== undefined && !isPriority(item.priority)) return null;
    tasks.push({
      id: item.id,
      memoId: typeof item.memoId === 'string' ? item.memoId : '',
      noteTitle: typeof item.noteTitle === 'string' ? item.noteTitle : '',
      title,
      done: item.done,
      ...(hasTimed ? { dueWithTime: item.dueWithTime as number } : {}),
      ...(hasDay ? { dueDay: item.dueDay as string } : {}),
      ...(remindAt !== undefined ? { remindAt: remindAt as number } : {}),
      ...(item.priority !== undefined ? { priority: item.priority as Priority } : {}),
    });
  }
  const requestId = typeof data.requestId === 'string' ? data.requestId.slice(0, 120) : undefined;
  return { snapshot: { version: 1, tasks }, ...(requestId ? { requestId } : {}) };
};

// Read the project entity map directly: `selectProjectById` logs an error for a
// missing id, which would be a noisy console error on every first run.
const getTargetProject = async (store: Store<RootState>) =>
  firstValueFrom(store.select(selectProjectFeatureState)).then(
    (state) => state.entities[NOTES_PROJECT_ID],
  );

/**
 * Create the dedicated project on first use. If the user archived or hid it,
 * bring it back into the active project list while notes still have tasks.
 */
const ensureNotesProject = async (store: Store<RootState>): Promise<void> => {
  const existing = await getTargetProject(store);
  if (!existing) {
    store.dispatch(
      addProject({
        project: {
          ...DEFAULT_PROJECT,
          id: NOTES_PROJECT_ID,
          title: NOTES_PROJECT_TITLE,
          icon: 'list_alt',
          taskIds: [],
          backlogTaskIds: [],
          noteIds: [],
          isEnableBacklog: false,
          isArchived: false,
          isDone: false,
          isHiddenFromMenu: false,
        },
      }),
    );
    return;
  }
  if (existing.isArchived || existing.isDone || existing.isHiddenFromMenu) {
    store.dispatch(
      updateProject({
        project: {
          id: NOTES_PROJECT_ID,
          changes: { isArchived: false, isDone: false, isHiddenFromMenu: false },
        },
        isSkipSnack: true,
      }),
    );
  }
};

const canonicalDay = (value: unknown): string | undefined => (isValidDay(value) ? value : undefined);

/** Super Productivity only surfaces reminders for scheduled tasks. */
const normalizedReminder = (
  dueDay: string | undefined,
  dueWithTime: number | undefined,
  remindAt: number | undefined,
): number | undefined => {
  if (remindAt === undefined) return undefined;
  if (dueDay === undefined && dueWithTime === undefined) return undefined;
  return remindAt;
};

/**
 * Apply one validated snapshot. Runs exclusively: callers serialize through
 * `applyChain` so overlapping snapshots cannot interleave store reads/writes.
 */
const applySnapshot = async (
  injector: Injector,
  store: Store<RootState>,
  snapshot: Snapshot,
): Promise<AppliedSummary> => {
  const taskService = injector.get(TaskService);
  const multiSelect = injector.get(TaskMultiSelectService);
  const summary: AppliedSummary = { created: 0, updated: 0, removed: 0, unchanged: 0 };
  const hasTasks = snapshot.tasks.length > 0;

  // Nothing to show: leave the project exactly as the user left it.
  if (hasTasks) await ensureNotesProject(store);
  const entities = await firstValueFrom(store.select(selectTaskEntities));
  const desiredById = new Map(snapshot.tasks.map((task) => [task.id, task]));

  // Tasks the user archived in Super Productivity are no longer in the active
  // task store. Do not resurrect them when the note changes again.
  let archivedIds = new Set<string>();
  if (hasTasks) {
    try {
      const archive = await injector.get(TaskArchiveService).load();
      archivedIds = new Set<string>((Array.isArray(archive?.ids) ? archive.ids : []) as string[]);
    } catch (e) {
      TaskLog.err('[EdgeEverBridge] Could not read the task archive', e);
    }
  }

  // Only ee_* tasks inside the dedicated project that are no longer in any
  // snapshot are removed. Tasks created by hand, tasks in other projects and
  // tasks moved by the user are never touched.
  const staleIds: string[] = [];
  for (const entity of Object.values(entities)) {
    if (!entity || !isValidSnapshotTaskId(entity.id)) continue;
    if (entity.projectId === NOTES_PROJECT_ID && !desiredById.has(entity.id)) {
      staleIds.push(entity.id);
    }
  }

  // Bulk suppression avoids one snackbar/done-sound per task. All mutations
  // below are idempotent, persisted through Super Productivity's op-log and
  // therefore survive a reload and reach Super Productivity sync peers.
  multiSelect.setBulkFeedbackSuppressed(true);
  try {
    for (const desired of snapshot.tasks) {
      const current = entities[desired.id];
      const dueWithTime = desired.dueWithTime;
      const dueDay = dueWithTime === undefined ? desired.dueDay : undefined;
      const remindAt = normalizedReminder(dueDay, dueWithTime, desired.remindAt);

      if (!current) {
        if (archivedIds.has(desired.id)) {
          summary.unchanged += 1;
          continue;
        }
        const additional: Partial<Task> = {
          isDone: desired.done,
          ...(desired.done ? { doneOn: Date.now() } : {}),
          ...(desired.priority !== undefined ? { priority: desired.priority } : {}),
          ...(dueDay !== undefined ? { dueDay } : {}),
          ...(dueWithTime !== undefined ? { dueWithTime } : {}),
          ...(remindAt !== undefined ? { remindAt } : {}),
        };
        const task = taskService.createNewTaskWithDefaults({
          title: desired.title,
          id: desired.id,
          additional,
          workContextType: WorkContextType.PROJECT,
          workContextId: NOTES_PROJECT_ID,
        });
        store.dispatch(
          TaskSharedActions.addTask({
            task,
            workContextId: NOTES_PROJECT_ID,
            workContextType: WorkContextType.PROJECT,
            isAddToBacklog: false,
            isAddToBottom: true,
            isIgnoreShortSyntax: true,
          }),
        );
        summary.created += 1;
        continue;
      }

      // A valid ee_* task already exists. If the user moved it to another
      // project (or made it a subtask), respect that and leave it alone.
      if (current.projectId !== NOTES_PROJECT_ID || current.parentId) {
        summary.unchanged += 1;
        continue;
      }

      let changed = false;
      if (current.title !== desired.title) {
        taskService.update(current.id, { title: desired.title }, true);
        changed = true;
      }

      if (current.isDone !== desired.done) {
        taskService.update(
          current.id,
          desired.done ? { isDone: true, doneOn: Date.now() } : { isDone: false },
          true,
        );
        changed = true;
      }

      const currentPriority =
        current.priority === null || current.priority === undefined ? undefined : current.priority;
      if (currentPriority !== desired.priority) {
        // `null` clears priority; `undefined` would be dropped by op serialization.
        taskService.update(current.id, { priority: desired.priority ?? null }, true);
        changed = true;
      }

      const taskRef = { ...current, id: current.id, projectId: NOTES_PROJECT_ID } as Task;
      const currentDueWithTime = typeof current.dueWithTime === 'number' ? current.dueWithTime : undefined;
      const currentDueDay = canonicalDay(current.dueDay);

      if (dueWithTime !== undefined) {
        const sameSchedule =
          currentDueWithTime === dueWithTime &&
          currentDueDay === undefined &&
          (current.remindAt ?? undefined) === remindAt;
        if (!sameSchedule) {
          store.dispatch(
            TaskSharedActions.scheduleTaskWithTime({
              task: taskRef,
              dueWithTime,
              ...(remindAt !== undefined ? { remindAt } : {}),
              isMoveToBacklog: false,
            }),
          );
          changed = true;
        }
      } else if (dueDay !== undefined) {
        if (currentDueDay !== dueDay || currentDueWithTime !== undefined) {
          // planTaskForDay sets dueDay and clears dueWithTime/remindAt, and keeps
          // planner.days + TODAY_TAG in sync.
          store.dispatch(PlannerActions.planTaskForDay({ task: taskRef, day: dueDay }));
          changed = true;
          if (remindAt !== undefined) {
            // Re-apply the note reminder after planTaskForDay cleared it.
            taskService.update(current.id, { remindAt }, true);
          }
        } else if (remindAt !== undefined && current.remindAt !== remindAt) {
          taskService.update(current.id, { remindAt }, true);
          changed = true;
        } else if (remindAt === undefined && current.remindAt !== undefined && current.remindAt !== null) {
          store.dispatch(TaskSharedActions.dismissReminderOnly({ id: current.id, isSkipSnack: true }));
          changed = true;
        }
      } else if (
        currentDueDay !== undefined ||
        currentDueWithTime !== undefined ||
        (typeof current.remindAt === 'number' && Number.isFinite(current.remindAt))
      ) {
        // The note no longer schedules this task: clear dueDay, dueWithTime,
        // remindAt, planner.days entry and TODAY membership via the canonical action.
        store.dispatch(TaskSharedActions.unscheduleTask({ id: current.id, isSkipToast: true }));
        changed = true;
      }

      summary[changed ? 'updated' : 'unchanged'] += 1;
    }

    if (staleIds.length > 0) {
      const staleTasks: TaskWithSubTasks[] = staleIds
        .map((id) => entities[id])
        .filter((task): task is Task => !!task)
        .map((task) => ({ ...task, subTasks: [] }));
      for (const task of staleTasks) {
        taskService.remove(task);
        summary.removed += 1;
      }
    }
  } finally {
    multiSelect.setBulkFeedbackSuppressed(false);
  }

  return summary;
};

/**
 * Install the bridge exactly once per document. Installs only when embedded
 * in an EdgeEver host (iframe or WebView) so upstream Super Productivity
 * running standalone is unaffected.
 */
export const installEdgeEverProductivityBridge = (injector: Injector): void => {
  const win = window as EdgeEverBridgeWindow;
  if (win.__edgeeverProductivityBridge?.installed) return;
  const embedded = window.parent !== window;
  const reactNativeWebView = (
    window as unknown as { ReactNativeWebView?: { postMessage?: (value: string) => void } }
  ).ReactNativeWebView;
  // Android: the WebView document is top-level. The EdgeEver shell injects
  // `window.__edgeeverProductivityHost = true` before content load so the
  // bridge installs even when the WebView library does not expose
  // `ReactNativeWebView`; the host then pushes snapshots with `receive()`.
  const edgeEverHost =
    (window as unknown as { __edgeeverProductivityHost?: unknown }).__edgeeverProductivityHost === true;
  if (!embedded && !reactNativeWebView && !edgeEverHost) return;

  const store = injector.get(Store) as Store<RootState>;
  const dataInit = injector.get(DataInitStateService);

  let applyChain: Promise<void> = Promise.resolve();
  let pendingSnapshot: { snapshot: Snapshot; requestId?: string } | null = null;
  let draining = false;

  const postToHost = (message: unknown) => {
    try {
      if (embedded) window.parent.postMessage(message, '*');
      // React Native WebView host (Android EdgeEver shell).
      if (reactNativeWebView?.postMessage) reactNativeWebView.postMessage(JSON.stringify(message));
    } catch (e) {
      TaskLog.err('[EdgeEverBridge] Failed to post message', e);
    }
  };

  const announceReady = () => {
    // Announce as soon as the bridge is registered (before SP finishes loading
    // IndexedDB) so the host can tell an old bundle from a slow boot and queue
    // its snapshot; `drainPending` still waits for data init.
    postToHost({ type: READY_MESSAGE, protocol: PROTOCOL });
  };

  const drainPending = () => {
    if (draining || !pendingSnapshot) return;
    draining = true;
    const next = pendingSnapshot;
    pendingSnapshot = null;
    applyChain = applyChain
      .then(async () => {
        await firstValueFrom(dataInit.isAllDataLoadedInitially$);
        const summary = await applySnapshot(injector, store, next.snapshot);
        postToHost({
          type: APPLIED_MESSAGE,
          protocol: PROTOCOL,
          ...(next.requestId ? { requestId: next.requestId } : {}),
          summary,
        });
      })
      .catch((error) => {
        TaskLog.err('[EdgeEverBridge] Snapshot apply failed', error);
        postToHost({
          type: APPLIED_MESSAGE,
          protocol: PROTOCOL,
          ...(next.requestId ? { requestId: next.requestId } : {}),
          error: error instanceof Error ? error.message : String(error),
        });
      })
      .finally(() => {
        draining = false;
        if (pendingSnapshot) drainPending();
      });
  };

  const onMessage = (event: MessageEvent) => {
    // Only accept messages from the embedding host. The parent origin varies
    // for Android WebView (internal origin), so verify the source window.
    if (event.source !== window.parent) return;
    acceptMessage(event.data);
  };

  function acceptMessage(data: unknown): boolean {
    const parsed = parseSnapshotMessage(data);
    if (!parsed) return false;
    // Always serialize the latest snapshot; a superseded one is skipped when a
    // newer message arrives while an apply is in flight.
    pendingSnapshot = parsed;
    drainPending();
    return true;
  }

  window.addEventListener('message', onMessage);

  // Expose a tiny validated receiver: hosts/ReactNativeWebView can call
  // `window.__edgeeverProductivityBridge.receive(message)` directly.
  win.__edgeeverProductivityBridge = {
    installed: true,
    protocol: PROTOCOL,
    receive: (message: unknown) => acceptMessage(message),
  };

  announceReady();
  // Re-announce when the page becomes visible again in case the host missed
  // the first message or reloaded its listener while this document stayed alive.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') announceReady();
  });
};

// Module-level helpers for verification and hosts that call the bridge directly.
export const __edgeeverBridgeInternals = {
  PROTOCOL,
  READY_MESSAGE,
  SNAPSHOT_MESSAGE,
  APPLIED_MESSAGE,
  NOTES_PROJECT_ID,
  parseSnapshotMessage,
  applySnapshot,
  ensureNotesProject,
  isValidDay,
};
