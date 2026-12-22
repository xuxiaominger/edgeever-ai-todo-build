/**
 * Timer engine that turns a reminder plan into fired notifications.
 *
 * Platform shells supply `deliver`; this module owns the timing rules so
 * desktop and web behave identically:
 * - one timer per upcoming reminder, armed at its exact epoch millisecond
 *   (second precision is preserved, never rounded to the minute);
 * - `setTimeout` is capped into segments because a 32-bit delay overflow would
 *   otherwise fire a far-future reminder immediately;
 * - each reminder fires at most once per plan id, so a re-plan or a clock
 *   adjustment cannot produce duplicate popups;
 * - reminders that came due while the app was closed are delivered once on
 *   reconcile, inside a bounded catch-up window.
 */
import type { PlannedReminder } from "./reminder-plan";

/** Max signed 32-bit delay accepted by setTimeout. */
export const MAX_TIMER_DELAY_MS = 2_147_483_647;
/** Reminders older than this are stale, not "missed": never pop them up. */
export const REMINDER_CATCH_UP_WINDOW_MS = 60 * 60 * 1000;
/** Re-arm cadence for far-future reminders and for clock-drift correction. */
export const REMINDER_REARM_INTERVAL_MS = 60 * 1000;

export type ReminderTimerHandle = unknown;

export type ReminderSchedulerOptions = {
  deliver: (reminder: PlannedReminder) => void | Promise<void>;
  now?: () => number;
  setTimer?: (callback: () => void, delayMs: number) => ReminderTimerHandle;
  clearTimer?: (handle: ReminderTimerHandle) => void;
  catchUpWindowMs?: number;
  onError?: (error: unknown, reminder: PlannedReminder) => void;
};

export type ReminderReconcileResult = {
  /** Reminders currently armed with a timer. */
  armed: number;
  /** Delivered during this reconcile because they came due while away. */
  caughtUp: number;
};

export class ReminderScheduler {
  private readonly deliver: (reminder: PlannedReminder) => void | Promise<void>;
  private readonly now: () => number;
  private readonly setTimer: (callback: () => void, delayMs: number) => ReminderTimerHandle;
  private readonly clearTimer: (handle: ReminderTimerHandle) => void;
  private readonly catchUpWindowMs: number;
  private readonly onError: (error: unknown, reminder: PlannedReminder) => void;
  private readonly timers = new Map<string, ReminderTimerHandle>();
  private readonly planned = new Map<string, PlannedReminder>();
  private readonly fired = new Set<string>();
  private disposed = false;

  constructor(options: ReminderSchedulerOptions) {
    this.deliver = options.deliver;
    this.now = options.now ?? (() => Date.now());
    this.setTimer = options.setTimer ?? ((callback, delayMs) => setTimeout(callback, delayMs));
    this.clearTimer = options.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
    this.catchUpWindowMs = options.catchUpWindowMs ?? REMINDER_CATCH_UP_WINDOW_MS;
    this.onError = options.onError ?? (() => {});
  }

  get armedCount(): number {
    return this.timers.size;
  }

  /** Whether this reminder id already fired in this session. */
  hasFired(id: string): boolean {
    return this.fired.has(id);
  }

  private clearReminderTimer(id: string): void {
    const handle = this.timers.get(id);
    if (handle !== undefined) {
      this.clearTimer(handle);
      this.timers.delete(id);
    }
  }

  private fire(reminder: PlannedReminder): void {
    if (this.disposed || this.fired.has(reminder.id)) return;
    this.fired.add(reminder.id);
    this.clearReminderTimer(reminder.id);
    this.planned.delete(reminder.id);
    // Keep the fired set bounded for long-running sessions.
    if (this.fired.size > 5_000) {
      const oldest = this.fired.values().next().value;
      if (oldest !== undefined) this.fired.delete(oldest);
    }
    try {
      const result = this.deliver(reminder);
      if (result && typeof (result as Promise<void>).catch === "function") {
        (result as Promise<void>).catch((error) => this.onError(error, reminder));
      }
    } catch (error) {
      this.onError(error, reminder);
    }
  }

  /** Arm (or re-arm) the timer for one reminder, segmenting long delays. */
  private arm(reminder: PlannedReminder): void {
    this.clearReminderTimer(reminder.id);
    const delay = reminder.fireAt - this.now();
    if (delay <= 0) {
      this.fire(reminder);
      return;
    }
    const wait = Math.min(delay, MAX_TIMER_DELAY_MS, REMINDER_REARM_INTERVAL_MS);
    const handle = this.setTimer(() => {
      this.timers.delete(reminder.id);
      if (this.disposed) return;
      // Re-check the clock: a sleep/wake or a manual clock change can make the
      // real remaining delay differ from what this timer was armed for.
      if (reminder.fireAt - this.now() > 0) {
        this.arm(reminder);
        return;
      }
      this.fire(reminder);
    }, wait);
    this.timers.set(reminder.id, handle);
  }

  /**
   * Replace the armed set with `plan`. Reminders that came due while the app
   * was away are delivered once, if still inside the catch-up window.
   */
  reconcile(plan: readonly PlannedReminder[]): ReminderReconcileResult {
    if (this.disposed) return { armed: 0, caughtUp: 0 };
    const now = this.now();
    const desired = new Map(plan.map((reminder) => [reminder.id, reminder]));

    for (const id of [...this.planned.keys()]) {
      if (desired.has(id)) continue;
      this.clearReminderTimer(id);
      this.planned.delete(id);
    }

    let caughtUp = 0;
    for (const reminder of plan) {
      if (this.fired.has(reminder.id)) continue;
      const previous = this.planned.get(reminder.id);
      // Re-arm only when the target instant actually moved, so a routine
      // re-plan does not churn timers.
      if (previous && previous.fireAt === reminder.fireAt && this.timers.has(reminder.id)) continue;
      this.planned.set(reminder.id, reminder);
      if (reminder.fireAt <= now) {
        if (now - reminder.fireAt <= this.catchUpWindowMs) {
          caughtUp += 1;
          this.fire(reminder);
        } else {
          // Too old to be useful; drop it instead of surprising the user.
          this.clearReminderTimer(reminder.id);
          this.planned.delete(reminder.id);
          this.fired.add(reminder.id);
        }
        continue;
      }
      this.arm(reminder);
    }

    return { armed: this.timers.size, caughtUp };
  }

  /** Re-evaluate every armed reminder against the current clock. */
  rearm(): void {
    if (this.disposed) return;
    for (const reminder of [...this.planned.values()]) this.arm(reminder);
  }

  dispose(): void {
    this.disposed = true;
    for (const id of [...this.timers.keys()]) this.clearReminderTimer(id);
    this.planned.clear();
  }
}
