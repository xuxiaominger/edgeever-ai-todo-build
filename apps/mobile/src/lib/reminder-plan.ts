/**
 * Note reminder planning for the mobile shell.
 *
 * The rules now live in `@edgeever/shared/reminder-plan` so desktop, web and
 * mobile schedule exactly the same reminders (including second precision).
 * This module stays as the mobile import path and re-exports the shared layer.
 */
export {
  REMINDER_LOOKAHEAD_DAYS,
  REMINDER_MAX_SCHEDULED,
  REMINDER_MAX_TITLE_LENGTH,
  REMINDER_MAX_BODY_LENGTH,
  collectMemoReminders,
  formatReminderBody,
  parseReminderDateTime,
  planReminderNotifications,
  type PlanReminderOptions,
  type PlannedReminder,
  type ReminderSourceMemo,
} from "@edgeever/shared/reminder-plan";
