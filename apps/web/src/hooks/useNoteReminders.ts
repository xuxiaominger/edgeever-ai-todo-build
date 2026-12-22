import { useCallback, useEffect, useRef, useState } from "react";
import {
  REMINDER_REARM_INTERVAL_MS,
  ReminderScheduler,
  formatReminderBody,
  planReminderNotifications,
  type PlannedReminder,
} from "@edgeever/shared";
import { PRODUCTIVITY_MIRROR_CHANNEL } from "@/lib/productivity-workspace";
import { loadProductivityTaskMemos } from "@/lib/productivity-task-source";
import type { EdgeEverRepository } from "@/lib/repository";
import { subscribeRepositoryMutations } from "@/lib/repository-events";

/**
 * Note reminders (`[remind:: ...]`) for the web and desktop shells.
 *
 * The rules and the timer engine are shared with mobile, so a reminder fires
 * at the same instant on every platform, down to the second. Delivery uses the
 * desktop system notification when available and the Web Notification API
 * otherwise; an in-app banner is always shown so a reminder is never silently
 * lost when system notifications are blocked.
 *
 * This runs app-wide (not only on the productivity view) because a reminder is
 * useless if it requires a particular screen to stay open.
 */
const REPLAN_DEBOUNCE_MS = 350;

export type ReminderBanner = {
  id: string;
  memoId: string;
  title: string;
  body: string;
};

export type NoteReminderState = {
  banner: ReminderBanner | null;
  dismissBanner: () => void;
  openBannerNote: () => void;
  /** Number of reminders currently armed; surfaced for diagnostics/settings. */
  scheduled: number;
};

const canUseWebNotification = () =>
  typeof Notification !== "undefined" && Notification.permission === "granted";

/**
 * Ask for notification permission. Called from a user-visible entry point only
 * (a note that actually carries an upcoming reminder), never on bare launch.
 */
export const requestNoteReminderPermission = async (): Promise<NotificationPermission | "unsupported"> => {
  if (window.edgeeverDesktop?.showNotification) return "granted";
  if (typeof Notification === "undefined" || typeof Notification.requestPermission !== "function") {
    return "unsupported";
  }
  if (Notification.permission !== "default") return Notification.permission;
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
};

export const useNoteReminders = (
  scope: string,
  repository: EdgeEverRepository,
  openNote: (memoId: string) => void,
): NoteReminderState => {
  const [banner, setBanner] = useState<ReminderBanner | null>(null);
  const [scheduled, setScheduled] = useState(0);
  const schedulerRef = useRef<ReminderScheduler | null>(null);
  const openNoteRef = useRef(openNote);
  const pendingNoteRef = useRef<string | null>(null);
  const replanRef = useRef<() => void>(() => {});

  useEffect(() => {
    openNoteRef.current = openNote;
  }, [openNote]);

  const deliver = useCallback((reminder: PlannedReminder) => {
    const title = "EdgeEver";
    const body = formatReminderBody(reminder);
    pendingNoteRef.current = reminder.memoId;
    // Always show the in-app banner: system notifications may be blocked.
    setBanner({ id: reminder.id, memoId: reminder.memoId, title, body });

    if (window.edgeeverDesktop?.showNotification) {
      void window.edgeeverDesktop.showNotification({ title, body, memoId: reminder.memoId }).catch(() => {});
      return;
    }
    if (!canUseWebNotification()) return;
    try {
      const notification = new Notification(title, { body, tag: reminder.id });
      notification.onclick = () => {
        window.focus();
        openNoteRef.current(reminder.memoId);
        notification.close();
      };
    } catch {
      // The banner above already surfaced the reminder.
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    let debounceTimer = 0;
    let permissionAsked = false;

    const scheduler = new ReminderScheduler({
      deliver,
      setTimer: (callback, delayMs) => window.setTimeout(callback, delayMs),
      clearTimer: (handle) => window.clearTimeout(handle as number),
    });
    schedulerRef.current = scheduler;

    const replan = async () => {
      try {
        const memos = await loadProductivityTaskMemos(repository);
        if (cancelled) return;
        const plan = planReminderNotifications(memos);
        // Only prompt when there is something to deliver, so an empty
        // notebook never triggers a permission dialog.
        if (!permissionAsked && plan.length > 0) {
          permissionAsked = true;
          void requestNoteReminderPermission();
        }
        const result = scheduler.reconcile(plan);
        if (!cancelled) setScheduled(result.armed);
      } catch {
        // Reminder planning is best-effort; never break note editing.
      }
    };

    const trigger = () => {
      window.clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(() => { void replan(); }, REPLAN_DEBOUNCE_MS);
    };
    replanRef.current = trigger;

    void replan();

    const unsubscribe = subscribeRepositoryMutations(scope, (event) => {
      if (event.type.startsWith("note.") || event.type === "workspace.synced") trigger();
    });
    const onStorage = () => trigger();
    window.addEventListener("storage", onStorage);
    // Returning to the tab must re-check the clock: timers are throttled or
    // suspended while hidden, and the device may have slept.
    const onVisibility = () => {
      if (document.visibilityState !== "visible") return;
      scheduler.rearm();
      trigger();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", onVisibility);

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

    // Periodic safety net for clock drift and long sleeps.
    const interval = window.setInterval(() => {
      scheduler.rearm();
      void replan();
    }, REMINDER_REARM_INTERVAL_MS);

    return () => {
      cancelled = true;
      window.clearTimeout(debounceTimer);
      window.clearInterval(interval);
      unsubscribe();
      window.removeEventListener("storage", onStorage);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", onVisibility);
      channel?.close();
      scheduler.dispose();
      schedulerRef.current = null;
      replanRef.current = () => {};
    };
  }, [scope, repository, deliver]);

  const dismissBanner = useCallback(() => {
    setBanner(null);
    pendingNoteRef.current = null;
  }, []);

  const openBannerNote = useCallback(() => {
    const memoId = pendingNoteRef.current;
    setBanner(null);
    pendingNoteRef.current = null;
    if (memoId) openNoteRef.current(memoId);
  }, []);

  return { banner, dismissBanner, openBannerNote, scheduled };
};
