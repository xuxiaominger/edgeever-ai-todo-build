import { expect, test } from "bun:test";

/**
 * Delivery-layer tests for note reminders. The native module is mocked in a
 * subprocess (same pattern as preferences.test.mjs) so the mock never leaks
 * into other mobile tests' module cache.
 */
const run = (body) => {
  const result = Bun.spawnSync([process.execPath, "--eval", `
    import { mock } from "bun:test";
    import { strict as assert } from "node:assert";
    const state = {
      granted: false,
      canAskAgain: true,
      requestCount: 0,
      scheduled: new Map(),
      cancelled: [],
      channels: [],
      handlerInstalled: 0,
    };
    mock.module("react-native", () => ({ Platform: { OS: "android" } }));
    mock.module("expo-notifications", () => ({
      AndroidImportance: { HIGH: 4 },
      AndroidNotificationVisibility: { PUBLIC: 1 },
      SchedulableTriggerInputTypes: { DATE: "date" },
      setNotificationHandler: () => { state.handlerInstalled += 1; },
      setNotificationChannelAsync: async (id, config) => { state.channels.push({ id, config }); },
      getPermissionsAsync: async () => ({ granted: state.granted, canAskAgain: state.canAskAgain }),
      requestPermissionsAsync: async () => {
        state.requestCount += 1;
        state.granted = true;
        return { granted: true, canAskAgain: true };
      },
      getAllScheduledNotificationsAsync: async () =>
        [...state.scheduled.entries()].map(([identifier, value]) => ({ identifier, ...value })),
      cancelScheduledNotificationAsync: async (identifier) => {
        state.cancelled.push(identifier);
        state.scheduled.delete(identifier);
      },
      scheduleNotificationAsync: async (request) => {
        state.scheduled.set(request.identifier, request);
        return request.identifier;
      },
    }));
    const { syncReminderNotifications } =
      await import(${JSON.stringify(new URL("./reminder-notifications.ts", import.meta.url).href)});
    const memo = (markdown) => ({
      id: "memo-1", notebookId: "nb-1", title: "日记",
      contentJson: { type: "doc", content: [] }, contentMarkdown: markdown,
    });
    ${body}
  `], { stdout: "pipe", stderr: "pipe" });
  expect({ exitCode: result.exitCode, stderr: result.stderr.toString() }).toEqual({ exitCode: 0, stderr: "" });
};

test("asks for permission when a reminder is pending, then schedules it", () => {
  run(`
    const now = new Date(2026, 11, 23, 15, 40, 0).getTime();
    const result = await syncReminderNotifications(
      [memo("- [ ] 吃饭 [remind:: 2026-12-23 15:40:30]")],
      { now },
    );
    // The regression this guards: permission used to never be requested, so
    // nothing was ever scheduled on a fresh install.
    assert.equal(state.requestCount, 1);
    assert.equal(result.permission, "granted");
    assert.equal(result.scheduled, 1);
    assert.equal(state.scheduled.size, 1);
    const request = [...state.scheduled.values()][0];
    assert.equal(request.trigger.type, "date");
    assert.equal(request.trigger.date.getTime(), new Date(2026, 11, 23, 15, 40, 30).getTime());
    assert.equal(request.trigger.channelId, "edgeever-reminders");
    assert.equal(request.content.data.memoId, "memo-1");
    assert.equal(state.channels[0].id, "edgeever-reminders");
  `);
});

test("does not prompt when there is nothing to remind about", () => {
  run(`
    const now = new Date(2026, 11, 23, 15, 40, 0).getTime();
    const result = await syncReminderNotifications([memo("- [ ] 没有提醒的任务")], { now });
    assert.equal(state.requestCount, 0);
    assert.equal(result.scheduled, 0);
    assert.equal(state.scheduled.size, 0);
  `);
});

test("requestPermission:false keeps the passive behaviour", () => {
  run(`
    const now = new Date(2026, 11, 23, 15, 40, 0).getTime();
    const result = await syncReminderNotifications(
      [memo("- [ ] 吃饭 [remind:: 2026-12-23 15:40:30]")],
      { now, requestPermission: false },
    );
    assert.equal(state.requestCount, 0);
    assert.equal(result.scheduled, 0);
    assert.equal(state.scheduled.size, 0);
  `);
});

test("a denied permission drops stale alarms instead of keeping them", () => {
  run(`
    const now = new Date(2026, 11, 23, 15, 40, 0).getTime();
    state.granted = true;
    await syncReminderNotifications([memo("- [ ] 吃饭 [remind:: 2026-12-23 15:40:30]")], { now });
    assert.equal(state.scheduled.size, 1);
    // User revokes notification permission in system settings.
    state.granted = false;
    state.canAskAgain = false;
    const result = await syncReminderNotifications(
      [memo("- [ ] 吃饭 [remind:: 2026-12-23 15:40:30]")],
      { now },
    );
    assert.equal(result.permission, "denied");
    assert.equal(result.scheduled, 0);
    assert.equal(state.scheduled.size, 0);
    assert.equal(state.cancelled.length, 1);
  `);
});

test("an unchanged plan does not churn alarms, and a moved second re-schedules", () => {
  run(`
    const now = new Date(2026, 11, 23, 15, 40, 0).getTime();
    const markdown = "- [ ] 吃饭 [remind:: 2026-12-23 15:40:30]";
    state.granted = true;
    await syncReminderNotifications([memo(markdown)], { now });
    const first = [...state.scheduled.keys()][0];
    await syncReminderNotifications([memo(markdown)], { now });
    assert.equal(state.cancelled.length, 0);
    assert.deepEqual([...state.scheduled.keys()], [first]);

    // Editing the reminder by one second replaces the alarm.
    await syncReminderNotifications(
      [memo("- [ ] 吃饭 [remind:: 2026-12-23 15:40:31]")],
      { now },
    );
    assert.equal(state.cancelled.length, 1);
    assert.equal(state.scheduled.size, 1);
    const moved = [...state.scheduled.values()][0];
    assert.equal(moved.trigger.date.getTime(), new Date(2026, 11, 23, 15, 40, 31).getTime());
  `);
});

test("a completed task or deleted note cancels its reminder", () => {
  run(`
    const now = new Date(2026, 11, 23, 15, 40, 0).getTime();
    state.granted = true;
    await syncReminderNotifications([memo("- [ ] 吃饭 [remind:: 2026-12-23 15:40:30]")], { now });
    assert.equal(state.scheduled.size, 1);
    await syncReminderNotifications([memo("- [x] 吃饭 [remind:: 2026-12-23 15:40:30]")], { now });
    assert.equal(state.scheduled.size, 0);
  `);
});
