import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { useTranslation } from "react-i18next";
import { ArrowLeft, Check, Loader2, RefreshCw, TriangleAlert } from "lucide-react";
import {
  PRODUCTIVITY_SNAPSHOT_APPLIED_MESSAGE,
  PRODUCTIVITY_TASK_BRIDGE_PROTOCOL,
  type ProductivityTaskSyncMessage,
  type ProductivityTaskSyncSummary,
} from "@edgeever/shared";
import { Button } from "@/components/ui/button";
import {
  PRODUCTIVITY_APP_PATH,
  PRODUCTIVITY_MIRROR_CHANNEL,
  isProductivityAppDocument,
  isProductivityBridgeReadyMessage,
  isProductivityBundleFrameUrl,
  resolveProductivityPostTargetOrigin,
} from "@/lib/productivity-workspace";
import { subscribeRepositoryMutations } from "@/lib/repository-events";
import { createRepository } from "@/lib/repository";
import {
  buildProductivitySnapshotFromMemos,
  loadProductivityTaskMemos,
  resolveProductivityDataScope,
} from "@/lib/productivity-task-source";

/**
 * The Super Productivity bundle is a self-contained static app served from
 * /productivity/. It owns its own hash routes, persistence (IndexedDB) and
 * service worker, exactly as it does upstream. EdgeEver only provides the
 * authenticated shell, the navigation affordance and the one-way task feed
 * (note checkbox items → the dedicated "EdgeEver 笔记" project).
 */
const LOAD_CHECK_TIMEOUT_MS = 15_000;
const NOTE_SYNC_DEBOUNCE_MS = 350;
const FALLBACK_REFRESH_MS = 20_000;
const READY_RETRY_MS = 2_500;
const READY_RETRIES = 4;

type AssetState = "checking" | "available" | "missing";
type TaskSyncState = "idle" | "syncing" | "synced" | "pending" | "error";
type Summary = ProductivityTaskSyncSummary;

type ParentWindowMessage = {
  type?: string;
  protocol?: number;
  requestId?: string;
  summary?: Partial<Summary>;
  error?: string;
};

const EMPTY_SUMMARY: Summary = { created: 0, updated: 0, removed: 0, unchanged: 0 };

export const ProductivityWorkspacePage = ({ userId = null }: { userId?: string | null }) => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [assetState, setAssetState] = useState<AssetState>("checking");
  const [frameLoaded, setFrameLoaded] = useState(false);
  const [taskSync, setTaskSync] = useState<TaskSyncState>("idle");
  const [taskSummary, setTaskSummary] = useState<Summary | null>(null);

  // Refs let the message listener always read the latest state without
  // re-subscribing (and dropping messages while an async read is running).
  const attemptRef = useRef(attempt);
  const bridgeProtocolRef = useRef<number | null>(null);
  const lastDigestRef = useRef<string | null>(null);
  const lastPostedRef = useRef<{ digest: string; message: ProductivityTaskSyncMessage; requestId: string } | null>(null);
  const inFlightRef = useRef<Promise<void> | null>(null);
  const syncQueuedRef = useRef(false);
  const pendingRequestIdRef = useRef<string | null>(null);
  const requestCounterRef = useRef(0);
  const readyTimersRef = useRef<number[]>([]);
  const mountedRef = useRef(true);
  const repositoryRef = useRef<ReturnType<typeof createRepository> | null>(null);
  const scopeRef = useRef<string>("");

  useEffect(() => {
    attemptRef.current = attempt;
  }, [attempt]);

  const postToBridge = useCallback((message: ProductivityTaskSyncMessage) => {
    const target = iframeRef.current?.contentWindow;
    if (!target) return;
    // The bundle is same-origin on web and desktop (edgeever-app://app); use
    // the strict origin whenever one exists, "*" only for opaque origins.
    target.postMessage(message, resolveProductivityPostTargetOrigin(window.location.origin));
  }, []);

  const startSync = useCallback(
    async (force: boolean): Promise<void> => {
      if (!mountedRef.current) return;
      if (assetState !== "available") return;
      // A forced push also runs before the bridge announced ready: the message
      // is ignored by a document without the bridge (old bundle) and queued by
      // the bridge once it exists, so a lost ready message cannot stall sync.
      if (bridgeProtocolRef.current !== PRODUCTIVITY_TASK_BRIDGE_PROTOCOL && !force) {
        // A note change is remembered by the digest comparison once ready.
        return;
      }
      const scope = scopeRef.current;
      const repository = repositoryRef.current;
      if (!scope || !repository) return;

      setTaskSync((state) => (state === "synced" && !force ? state : "syncing"));
      try {
        const memos = await loadProductivityTaskMemos(repository);
        const requestId = `ee-${attemptRef.current}-${++requestCounterRef.current}`;
        const built = buildProductivitySnapshotFromMemos(memos, requestId);
        if (!mountedRef.current) return;
        const shouldPost = force || built.digest !== lastDigestRef.current || lastDigestRef.current === null;
        if (!shouldPost) {
          setTaskSync((state) => (state === "syncing" ? "synced" : state));
          return;
        }
        lastDigestRef.current = built.digest;
        lastPostedRef.current = { digest: built.digest, message: built.message, requestId };
        pendingRequestIdRef.current = requestId;
        postToBridge(built.message);
        setTaskSummary(null);
      } catch (error) {
        if (!mountedRef.current) return;
        console.warn("[productivity] Could not load note tasks for Super Productivity", error);
        // Keep the previous snapshot (and the tasks already in Super
        // Productivity) intact; surface that a retry is needed.
        setTaskSync("error");
      }
    },
    [assetState, postToBridge],
  );

  const requestSync = useCallback(
    (force = false) => {
      // Serialize sync runs; coalesce bursts of mutation events into one read
      // of the latest mirror state.
      if (inFlightRef.current) {
        syncQueuedRef.current = true;
        return;
      }
      const run = startSync(force).finally(() => {
        inFlightRef.current = null;
        if (syncQueuedRef.current && mountedRef.current) {
          syncQueuedRef.current = false;
          requestSync(true);
        }
      });
      inFlightRef.current = run;
    },
    [startSync],
  );

  // Keep the latest callbacks reachable from long-lived listeners without
  // resubscribing them on every state change.
  const requestSyncRef = useRef(requestSync);
  useEffect(() => {
    requestSyncRef.current = requestSync;
  }, [requestSync]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Asset availability probe (unchanged behavior from the original shell).
  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), LOAD_CHECK_TIMEOUT_MS);
    setAssetState("checking");
    setFrameLoaded(false);

    void fetch(PRODUCTIVITY_APP_PATH, { credentials: "same-origin", signal: controller.signal })
      .then((response) => (response.ok ? response.text() : Promise.reject(new Error(String(response.status)))))
      .then((html) => {
        if (cancelled) return;
        setAssetState(isProductivityAppDocument(html) ? "available" : "missing");
      })
      .catch(() => {
        if (cancelled) return;
        setAssetState("missing");
      })
      .finally(() => window.clearTimeout(timeout));

    return () => {
      cancelled = true;
      controller.abort();
      window.clearTimeout(timeout);
    };
  }, [attempt]);

  // Repository for the signed-in user's local mirror scope.
  useEffect(() => {
    const scope = resolveProductivityDataScope(userId);
    scopeRef.current = scope;
    repositoryRef.current = createRepository(scope);
    lastDigestRef.current = null;
    lastPostedRef.current = null;
    bridgeProtocolRef.current = null;
    return () => {
      repositoryRef.current = null;
      scopeRef.current = "";
    };
  }, [userId]);

  // React to note edits saved from this document and to mirror updates.
  useEffect(() => {
    const scope = scopeRef.current;
    if (!scope) return;
    let debounceTimer = 0;
    const trigger = () => {
      window.clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(() => requestSyncRef.current(false), NOTE_SYNC_DEBOUNCE_MS);
    };
    const unsubscribe = subscribeRepositoryMutations(scope, (event) => {
      if (event.type.startsWith("note.") || event.type === "workspace.synced") trigger();
    });
    // Other notes tabs/cloud-synced mirror writes announce themselves.
    const onStorage = () => trigger();
    window.addEventListener("storage", onStorage);
    let channel: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== "undefined") {
      try {
        channel = new BroadcastChannel(PRODUCTIVITY_MIRROR_CHANNEL);
        channel.onmessage = (event: MessageEvent<{ scope?: string }>) => {
          if (!event.data || event.data.scope === undefined || event.data.scope === scope) trigger();
        };
      } catch {
        channel = null;
      }
    }
    return () => {
      window.clearTimeout(debounceTimer);
      unsubscribe();
      window.removeEventListener("storage", onStorage);
      channel?.close();
    };
  }, [userId, assetState]);

  // Visibility/focus and a low-frequency fallback keep the task list fresh
  // when notes changed in another tab, from AI side effects or after a sync.
  useEffect(() => {
    if (assetState !== "available") return;
    const onVisible = () => {
      if (document.visibilityState === "visible") requestSyncRef.current(false);
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") requestSyncRef.current(false);
    }, FALLBACK_REFRESH_MS);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
      window.clearInterval(timer);
    };
  }, [assetState]);

  // Message channel from the Super Productivity bridge.
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.source !== iframeRef.current?.contentWindow) return;
      // Only the bundled Super Productivity document on this origin may drive
      // the sync status; ignore unrelated frames or navigated subresources.
      if (!isProductivityBundleFrameUrl(event.origin, window.location.origin)) return;
      const data = event.data as ParentWindowMessage | null;
      if (!data || typeof data !== "object" || typeof data.type !== "string") return;
      if (isProductivityBridgeReadyMessage(data, PRODUCTIVITY_TASK_BRIDGE_PROTOCOL)) {
        bridgeProtocolRef.current = PRODUCTIVITY_TASK_BRIDGE_PROTOCOL;
        // A freshly loaded iframe needs the full snapshot even when nothing
        // changed, then queue a read right away for note edits that happened
        // while the workspace was loading.
        lastDigestRef.current = null;
        requestSyncRef.current(true);
        return;
      }
      if (data.type === PRODUCTIVITY_SNAPSHOT_APPLIED_MESSAGE) {
        if (data.protocol !== PRODUCTIVITY_TASK_BRIDGE_PROTOCOL) return;
        if (data.requestId && pendingRequestIdRef.current && data.requestId !== pendingRequestIdRef.current) return;
        if (data.error) {
          setTaskSync("error");
          return;
        }
        const summary = data.summary ?? EMPTY_SUMMARY;
        setTaskSummary({
          created: Number(summary.created ?? 0),
          updated: Number(summary.updated ?? 0),
          removed: Number(summary.removed ?? 0),
          unchanged: Number(summary.unchanged ?? 0),
        });
        setTaskSync("synced");
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  // When the iframe (re)loads, retry announcing in case the host missed the
  // first ready message. The bridge itself also re-announces on visibility.
  useEffect(() => {
    for (const timer of readyTimersRef.current) window.clearTimeout(timer);
    readyTimersRef.current = [];
    if (!frameLoaded || assetState !== "available") return;
    for (let index = 1; index <= READY_RETRIES; index += 1) {
      const timer = window.setTimeout(() => {
        if (bridgeProtocolRef.current === null) requestSyncRef.current(true);
      }, READY_RETRY_MS * index);
      readyTimersRef.current.push(timer);
    }
    return () => {
      for (const timer of readyTimersRef.current) window.clearTimeout(timer);
      readyTimersRef.current = [];
    };
  }, [frameLoaded, assetState, attempt]);

  const reload = useCallback(() => {
    bridgeProtocolRef.current = null;
    lastDigestRef.current = null;
    lastPostedRef.current = null;
    pendingRequestIdRef.current = null;
    setTaskSummary(null);
    setTaskSync("idle");
    setAttempt((value) => value + 1);
    // The iframe key change remounts it; the bridge announces ready again and
    // triggers a forced snapshot. Also schedule a retry for slow boots.
    const retry = window.setTimeout(() => requestSyncRef.current(true), 1_500);
    readyTimersRef.current.push(retry);
  }, []);
  const backToNotes = useCallback(() => navigate("/"), [navigate]);

  return (
    <div className="flex h-[100dvh] min-h-0 flex-col bg-slate-100" data-productivity-workspace>
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-slate-200 bg-card px-2 sm:px-3">
        <Button
          variant="ghost"
          size="sm"
          className="h-8 gap-1.5 px-2 text-xs text-slate-700"
          onClick={backToNotes}
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          {t("productivity.backToNotes")}
        </Button>
        <div className="mx-auto flex min-w-0 items-center gap-2 text-xs text-slate-500">
          <span className="truncate font-medium text-slate-700">{t("productivity.pageTitle")}</span>
          <span className="hidden rounded-full border border-slate-200 px-2 py-0.5 text-[10px] uppercase tracking-wide sm:inline">
            EdgeEver
          </span>
        </div>
        {assetState === "available" && taskSync !== "idle" ? (
          <span
            className="hidden max-w-[46vw] items-center gap-1 truncate rounded-full border border-slate-200 px-2 py-0.5 text-[10px] text-slate-500 md:inline-flex"
            role="status"
            aria-live="polite"
            data-task-sync-state={taskSync}
          >
            {taskSync === "synced" ? (
              <>
                <Check className="h-3 w-3 text-emerald-600" aria-hidden="true" />
                {taskSummary
                  ? t("productivity.tasksSyncedCount", {
                      count: taskSummary.created + taskSummary.updated + taskSummary.unchanged + taskSummary.removed,
                    })
                  : t("productivity.tasksSynced")}
              </>
            ) : taskSync === "syncing" ? (
              <>
                <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                {t("productivity.tasksSyncing")}
              </>
            ) : (
              <span className="text-amber-700">{t("productivity.tasksSyncFailed")}</span>
            )}
          </span>
        ) : null}
        <Button
          variant="ghost"
          size="icon"
          className="h-8 w-8 text-slate-600"
          aria-label={t("productivity.reload")}
          onClick={reload}
        >
          <RefreshCw className="h-4 w-4" aria-hidden="true" />
        </Button>
      </header>

      <div className="relative min-h-0 flex-1">
        {assetState === "available" ? (
          <>
            {!frameLoaded && (
              <div
                className="absolute inset-0 z-10 flex items-center justify-center bg-slate-50 text-slate-600"
                role="status"
                aria-live="polite"
              >
                <div className="flex flex-col items-center gap-2 text-sm">
                  <Loader2 className="h-5 w-5 animate-spin text-slate-400" aria-hidden="true" />
                  <span>{t("productivity.loading")}</span>
                </div>
              </div>
            )}
            <iframe
              key={attempt}
              ref={iframeRef}
              title={t("productivity.pageTitle")}
              src={PRODUCTIVITY_APP_PATH}
              onLoad={() => setFrameLoaded(true)}
              className="h-full w-full border-0"
              allow="clipboard-read; clipboard-write; fullscreen; notifications; microphone; camera; autoplay; geolocation"
              allowFullScreen
            />
          </>
        ) : assetState === "checking" ? (
          <div
            className="flex h-full items-center justify-center text-slate-600"
            role="status"
            aria-live="polite"
          >
            <div className="flex flex-col items-center gap-2 text-sm">
              <Loader2 className="h-5 w-5 animate-spin text-slate-400" aria-hidden="true" />
              <span>{t("productivity.loading")}</span>
            </div>
          </div>
        ) : (
          <div className="flex h-full items-center justify-center px-4" role="alert">
            <section className="w-full max-w-md rounded-xl border border-slate-200 bg-card p-6 shadow-sm">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                <TriangleAlert className="h-4 w-4 text-amber-600" aria-hidden="true" />
                {t("productivity.missingTitle")}
              </div>
              <p className="mt-2 text-sm leading-6 text-slate-600">
                {t("productivity.missingDescription")}
              </p>
              <Button className="mt-4" size="sm" variant="outline" onClick={reload}>
                {t("productivity.retry")}
              </Button>
            </section>
          </div>
        )}
      </div>
    </div>
  );
};
