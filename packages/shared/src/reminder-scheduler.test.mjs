import { describe, expect, test } from "bun:test";
import {
  MAX_TIMER_DELAY_MS,
  REMINDER_CATCH_UP_WINDOW_MS,
  ReminderScheduler,
} from "./reminder-scheduler.ts";
import { planReminderNotifications } from "./reminder-plan.ts";

/** Deterministic clock + fake timers, so timing rules are testable without waiting. */
const createHarness = (startMs) => {
  const state = { now: startMs, seq: 0 };
  const timers = new Map();
  const delivered = [];
  const errors = [];
  const scheduler = new ReminderScheduler({
    deliver: (reminder) => { delivered.push({ id: reminder.id, at: state.now }); },
    now: () => state.now,
    setTimer: (callback, delayMs) => {
      const id = ++state.seq;
      timers.set(id, { callback, dueAt: state.now + delayMs, delayMs });
      return id;
    },
    clearTimer: (handle) => { timers.delete(handle); },
    onError: (error, reminder) => { errors.push({ error, id: reminder.id }); },
  });
  /** Advance the fake clock, running every timer that comes due, in order. */
  const advance = (ms) => {
    const target = state.now + ms;
    for (;;) {
      let next = null;
      for (const [id, timer] of timers) {
        if (timer.dueAt > target) continue;
        if (!next || timer.dueAt < next.timer.dueAt || (timer.dueAt === next.timer.dueAt && id < next.id)) {
          next = { id, timer };
        }
      }
      if (!next) break;
      timers.delete(next.id);
      state.now = next.timer.dueAt;
      next.timer.callback();
    }
    state.now = target;
  };
  return { state, timers, delivered, errors, scheduler, advance };
};

const reminder = (overrides = {}) => ({
  id: "memo-1:吃饭:1",
  memoId: "memo-1",
  noteTitle: "日记",
  taskTitle: "吃饭",
  fireAt: 1_000_000,
  isPast: false,
  ...overrides,
});

const T0 = 1_000_000;

describe("reminder scheduler", () => {
  test("fires exactly at the target instant, keeping second precision", () => {
    const h = createHarness(T0);
    // 30 seconds away: the whole point of second precision.
    h.scheduler.reconcile([reminder({ fireAt: T0 + 30_000 })]);
    expect(h.scheduler.armedCount).toBe(1);

    h.advance(29_999);
    expect(h.delivered).toHaveLength(0);
    h.advance(1);
    expect(h.delivered).toEqual([{ id: "memo-1:吃饭:1", at: T0 + 30_000 }]);
    expect(h.scheduler.armedCount).toBe(0);
  });

  test("never fires the same reminder twice across re-plans", () => {
    const h = createHarness(T0);
    const plan = [reminder({ fireAt: T0 + 30_000 })];
    h.scheduler.reconcile(plan);
    h.advance(30_000);
    // A later sync replans the same note; it must not pop again.
    h.scheduler.reconcile(plan);
    h.scheduler.reconcile(plan);
    h.advance(60_000);
    expect(h.delivered).toHaveLength(1);
  });

  test("re-arming is skipped when the instant is unchanged, and moves when it changes", () => {
    const h = createHarness(T0);
    h.scheduler.reconcile([reminder({ fireAt: T0 + 120_000 })]);
    const firstHandle = [...h.timers.keys()][0];
    h.scheduler.reconcile([reminder({ fireAt: T0 + 120_000 })]);
    expect([...h.timers.keys()]).toEqual([firstHandle]);

    // Editing the reminder to a new second re-arms it.
    h.scheduler.reconcile([reminder({ fireAt: T0 + 45_000 })]);
    expect(h.timers.has(firstHandle)).toBe(false);
    h.advance(45_000);
    expect(h.delivered).toHaveLength(1);
  });

  test("a removed reminder is cancelled and never fires", () => {
    const h = createHarness(T0);
    h.scheduler.reconcile([reminder({ fireAt: T0 + 30_000 })]);
    h.scheduler.reconcile([]);
    expect(h.scheduler.armedCount).toBe(0);
    h.advance(120_000);
    expect(h.delivered).toHaveLength(0);
  });

  test("segments long delays instead of overflowing setTimeout", () => {
    const h = createHarness(T0);
    // ~20 days out: far beyond the 32-bit delay limit.
    h.scheduler.reconcile([reminder({ fireAt: T0 + 20 * 24 * 60 * 60 * 1000 })]);
    for (const timer of h.timers.values()) {
      expect(timer.delayMs).toBeLessThanOrEqual(MAX_TIMER_DELAY_MS);
      expect(timer.delayMs).toBeGreaterThan(0);
    }
    // Nothing fires early even after a long stretch.
    h.advance(24 * 60 * 60 * 1000);
    expect(h.delivered).toHaveLength(0);
    expect(h.scheduler.armedCount).toBe(1);
  });

  test("delivers a reminder missed while away, once, inside the catch-up window", () => {
    const h = createHarness(T0);
    // Came due 10 minutes ago (app was closed).
    h.scheduler.reconcile([reminder({ fireAt: T0 - 10 * 60 * 1000 })]);
    expect(h.delivered).toHaveLength(1);
    expect(h.scheduler.armedCount).toBe(0);
    // Reconciling again must not repeat it.
    h.scheduler.reconcile([reminder({ fireAt: T0 - 10 * 60 * 1000 })]);
    expect(h.delivered).toHaveLength(1);
  });

  test("drops reminders older than the catch-up window instead of surprising the user", () => {
    const h = createHarness(T0);
    const stale = reminder({ fireAt: T0 - REMINDER_CATCH_UP_WINDOW_MS - 1 });
    const result = h.scheduler.reconcile([stale]);
    expect(h.delivered).toHaveLength(0);
    expect(result.caughtUp).toBe(0);
    expect(h.scheduler.armedCount).toBe(0);
  });

  test("rearm() corrects a clock jump so the reminder still fires on time", () => {
    const h = createHarness(T0);
    h.scheduler.reconcile([reminder({ fireAt: T0 + 30_000 })]);
    // Wall clock jumped backwards (NTP correction); timers were armed for the old clock.
    h.state.now = T0 - 60_000;
    h.scheduler.rearm();
    h.advance(90_000);
    expect(h.delivered).toHaveLength(1);
    expect(h.delivered[0].at).toBe(T0 + 30_000);
  });

  test("multiple reminders fire in time order, each once", () => {
    const h = createHarness(T0);
    h.scheduler.reconcile([
      reminder({ id: "b", fireAt: T0 + 45_000 }),
      reminder({ id: "a", fireAt: T0 + 30_000 }),
      reminder({ id: "c", fireAt: T0 + 90_000 }),
    ]);
    expect(h.scheduler.armedCount).toBe(3);
    h.advance(90_000);
    expect(h.delivered.map((item) => item.id)).toEqual(["a", "b", "c"]);
  });

  test("a delivery failure is reported and does not break other reminders", () => {
    const delivered = [];
    const errors = [];
    let now = T0;
    const timers = new Map();
    let seq = 0;
    const scheduler = new ReminderScheduler({
      deliver: (r) => {
        if (r.id === "bad") throw new Error("boom");
        delivered.push(r.id);
      },
      now: () => now,
      setTimer: (callback, delayMs) => { const id = ++seq; timers.set(id, { callback, delayMs }); return id; },
      clearTimer: (handle) => { timers.delete(handle); },
      onError: (error, r) => { errors.push(r.id); },
    });
    scheduler.reconcile([
      reminder({ id: "bad", fireAt: T0 + 1_000 }),
      reminder({ id: "good", fireAt: T0 + 2_000 }),
    ]);
    // Run both timers manually in order.
    for (const [, timer] of [...timers.entries()]) { now += 1_000; timer.callback(); }
    expect(errors).toEqual(["bad"]);
    expect(delivered).toContain("good");
  });

  test("dispose() cancels everything and stops future delivery", () => {
    const h = createHarness(T0);
    h.scheduler.reconcile([reminder({ fireAt: T0 + 30_000 })]);
    h.scheduler.dispose();
    expect(h.scheduler.armedCount).toBe(0);
    expect(h.timers.size).toBe(0);
    h.advance(120_000);
    expect(h.delivered).toHaveLength(0);
    // Reconcile after dispose is inert.
    h.scheduler.reconcile([reminder({ fireAt: T0 + 200_000 })]);
    expect(h.scheduler.armedCount).toBe(0);
  });

  test("plans from real note markdown fire at the exact second", () => {
    const now = new Date(2026, 11, 23, 15, 40, 0).getTime();
    const h = createHarness(now);
    const plan = planReminderNotifications(
      [{ id: "memo-1", title: "日记", contentMarkdown: "- [ ] 吃饭 [remind:: 2026-12-23 15:40:30]" }],
      { now },
    );
    expect(plan).toHaveLength(1);
    h.scheduler.reconcile(plan);
    h.advance(29_000);
    expect(h.delivered).toHaveLength(0);
    h.advance(1_000);
    expect(h.delivered).toHaveLength(1);
    expect(h.delivered[0].at).toBe(new Date(2026, 11, 23, 15, 40, 30).getTime());
  });
});
