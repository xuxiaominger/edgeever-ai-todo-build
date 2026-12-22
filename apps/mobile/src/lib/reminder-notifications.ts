import { Platform } from "react-native";
import * as Notifications from "expo-notifications";
import {
  REMINDER_MAX_BODY_LENGTH,
  REMINDER_MAX_TITLE_LENGTH,
  formatReminderBody,
  planReminderNotifications,
  type PlannedReminder,
} from "./reminder-plan";
import type { MemoDetail } from "@edgeever/shared/mobile-native";

/**
 * Local notifications for note reminders (`[remind:: ...]` on unfinished
 * checklist items). Everything runs on-device: no push service, no Firebase
 * and no server cron, so reminders fire even while the app is closed.
 *
 * The plan is recomputed from the local SQLite mirror whenever notes change
 * or the app returns to the foreground, and the scheduled set is replaced
 * only when it actually differs (so alarms are not churned on every sync).
 */
const CHANNEL_ID = "edgeever-reminders";
const IDENTIFIER_PREFIX = "edgeever-reminder:";
const HANDLER_FLAG = "__edgeeverReminderHandlerInstalled";

type GlobalWithFlag = typeof globalThis & { [HANDLER_FLAG]?: boolean };

export type ReminderSyncResult = {
  permission: "granted" | "denied" | "undetermined" | "unsupported";
  scheduled: number;
  cancelled: number;
  permissionRequested: boolean;
};

const ensureHandler = () => {
  const scope = globalThis as GlobalWithFlag;
  if (scope[HANDLER_FLAG]) return;
  scope[HANDLER_FLAG] = true;
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
      shouldSetBadge: false,
    }),
  });
};

const ensureAndroidChannel = async () => {
  if (Platform.OS !== "android") return;
  await Notifications.setNotificationChannelAsync(CHANNEL_ID, {
    name: "Note reminders",
    importance: Notifications.AndroidImportance.HIGH,
    vibrationPattern: [0, 250, 250, 250],
    lockscreenVisibility: Notifications.AndroidNotificationVisibility.PUBLIC,
  });
};

export const getReminderPermission = async (): Promise<ReminderSyncResult["permission"]> => {
  if (Platform.OS === "web") return "unsupported";
  const settings = await Notifications.getPermissionsAsync();
  if (settings.granted) return "granted";
  return settings.canAskAgain ? "undetermined" : "denied";
};

/**
 * Ask once. Callers should only invoke this from a user-visible entry point
 * (settings toggle, first reminder saved) so the system dialog is not shown
 * out of nowhere on launch.
 */
export const requestReminderPermission = async (): Promise<ReminderSyncResult["permission"]> => {
  if (Platform.OS === "web") return "unsupported";
  const existing = await Notifications.getPermissionsAsync();
  if (existing.granted) return "granted";
  if (!existing.canAskAgain) return "denied";
  const requested = await Notifications.requestPermissionsAsync();
  return requested.granted ? "granted" : "denied";
};

const toIdentifier = (reminder: PlannedReminder) => `${IDENTIFIER_PREFIX}${reminder.id}`;

const readScheduledIdentifiers = async (): Promise<string[]> => {
  const scheduled = await Notifications.getAllScheduledNotificationsAsync();
  return scheduled
    .map((item) => item.identifier)
    .filter((identifier): identifier is string => typeof identifier === "string" && identifier.startsWith(IDENTIFIER_PREFIX));
};

/**
 * Replace the scheduled reminders with the current plan. Returns what changed
 * so the UI can show an honest status. Never throws: a notification failure
 * must not break note sync.
 *
 * `requestPermission` defaults to true: a note that actually carries an
 * upcoming reminder is itself the user-visible intent, so the system dialog
 * is only reachable when there is something to deliver. Passing `false` keeps
 * the old passive behaviour for callers that must not prompt.
 */
export const syncReminderNotifications = async (
  memos: readonly MemoDetail[],
  options: { now?: number; requestPermission?: boolean } = {},
): Promise<ReminderSyncResult> => {
  if (Platform.OS === "web") {
    return { permission: "unsupported", scheduled: 0, cancelled: 0, permissionRequested: false };
  }
  ensureHandler();
  try {
    await ensureAndroidChannel();
    let permission = await getReminderPermission();
    let permissionRequested = false;
    const planned = planReminderNotifications(memos, { now: options.now });
    // Only ask when a reminder is actually pending, so an empty notebook never
    // triggers a permission dialog.
    if (permission === "undetermined" && (options.requestPermission ?? true) && planned.length > 0) {
      permission = await requestReminderPermission();
      permissionRequested = true;
    }

    const existing = await readScheduledIdentifiers();
    if (permission !== "granted") {
      // Without permission nothing can fire; drop stale alarms so a later
      // grant starts from the current plan instead of an old one.
      if (existing.length > 0) {
        await Promise.all(existing.map((identifier) => Notifications.cancelScheduledNotificationAsync(identifier)));
      }
      return { permission, scheduled: 0, cancelled: existing.length, permissionRequested };
    }

    const desired = new Map(planned.map((reminder) => [toIdentifier(reminder), reminder]));
    const toCancel = existing.filter((identifier) => !desired.has(identifier));
    const toSchedule = [...desired.entries()].filter(([identifier]) => !existing.includes(identifier));
    if (toCancel.length === 0 && toSchedule.length === 0) {
      return { permission, scheduled: existing.length, cancelled: 0, permissionRequested };
    }

    await Promise.all(toCancel.map((identifier) => Notifications.cancelScheduledNotificationAsync(identifier)));
    for (const [identifier, reminder] of toSchedule) {
      await Notifications.scheduleNotificationAsync({
        identifier,
        content: {
          title: "EdgeEver",
          body: formatReminderBody(reminder).slice(0, REMINDER_MAX_BODY_LENGTH),
          data: { memoId: reminder.memoId, taskTitle: reminder.taskTitle, noteTitle: reminder.noteTitle },
          sound: "default",
        },
        trigger: {
          type: Notifications.SchedulableTriggerInputTypes.DATE,
          date: new Date(reminder.fireAt),
          ...(Platform.OS === "android" ? { channelId: CHANNEL_ID } : {}),
        },
      });
    }
    return {
      permission,
      scheduled: desired.size,
      cancelled: toCancel.length,
      permissionRequested,
    };
  } catch {
    // Notifications are best-effort; never break note sync.
    return { permission: "undetermined", scheduled: 0, cancelled: 0, permissionRequested: false };
  }
};

export const cancelAllReminderNotifications = async (): Promise<number> => {
  if (Platform.OS === "web") return 0;
  try {
    const existing = await readScheduledIdentifiers();
    await Promise.all(existing.map((identifier) => Notifications.cancelScheduledNotificationAsync(identifier)));
    return existing.length;
  } catch {
    return 0;
  }
};

/** Count what would be scheduled, without touching native state. */
export const countPlannedReminders = (memos: readonly MemoDetail[], now?: number): number =>
  planReminderNotifications(memos, { now }).length;

export const REMINDER_NOTIFICATION_TITLE_MAX = REMINDER_MAX_TITLE_LENGTH;
