import { useEffect, useRef } from "react";
import * as Notifications from "expo-notifications";

/**
 * Open the note behind a tapped reminder notification.
 *
 * `syncReminderNotifications` stores `memoId` in the notification payload; this
 * listener consumes it so tapping a reminder lands on the note instead of just
 * bringing the app to the front. Both the warm-start listener and the cold-start
 * response are handled, and each response is consumed once.
 */
export const useReminderNotificationResponse = (openNote: (memoId: string) => void): void => {
  const openNoteRef = useRef(openNote);
  const handledRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    openNoteRef.current = openNote;
  }, [openNote]);

  useEffect(() => {
    const handleResponse = (response: Notifications.NotificationResponse | null) => {
      const data = response?.notification?.request?.content?.data as
        | { memoId?: unknown }
        | undefined;
      const memoId = typeof data?.memoId === "string" ? data.memoId : null;
      if (!memoId) return;
      // A cold-start response can be delivered twice (last response + listener).
      const key = `${response?.notification?.request?.identifier ?? ""}:${memoId}`;
      if (handledRef.current.has(key)) return;
      handledRef.current.add(key);
      if (handledRef.current.size > 200) {
        const oldest = handledRef.current.values().next().value;
        if (oldest !== undefined) handledRef.current.delete(oldest);
      }
      openNoteRef.current(memoId);
    };

    const subscription = Notifications.addNotificationResponseReceivedListener(handleResponse);
    // Cold start: the app was launched by tapping a reminder.
    void Notifications.getLastNotificationResponseAsync()
      .then((response) => handleResponse(response))
      .catch(() => {});

    return () => {
      subscription.remove();
    };
  }, []);
};
