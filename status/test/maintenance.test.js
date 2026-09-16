const { test } = require("node:test");
const assert = require("node:assert/strict");
const { windowIsActive, isInMaintenance } = require("../lib/maintenance");

test("once window is active only between start and end", () => {
  const w = { kind: "once", startTs: 1000, endTs: 2000 };
  assert.equal(windowIsActive(w, 500), false);
  assert.equal(windowIsActive(w, 1500), true);
  assert.equal(windowIsActive(w, 2000), false); // end is exclusive
});

test("weekly window matches weekday and minute-of-day range", () => {
  // 2024-01-01T02:30:00Z is a Monday (weekday 1)
  const monday0230 = Date.UTC(2024, 0, 1, 2, 30);
  const w = { kind: "weekly", weekday: 1, startMinute: 2 * 60, durationMinutes: 60 };
  assert.equal(windowIsActive(w, monday0230), true);
  const tuesday0230 = Date.UTC(2024, 0, 2, 2, 30);
  assert.equal(windowIsActive(w, tuesday0230), false);
  const monday0400 = Date.UTC(2024, 0, 1, 4, 0);
  assert.equal(windowIsActive(w, monday0400), false);
});

test("isInMaintenance matches by monitor id or by customer-wide window", () => {
  const now = 1500;
  const windows = [
    { monitorId: 5, customerId: null, kind: "once", startTs: 1000, endTs: 2000 },
    { monitorId: null, customerId: 42, kind: "once", startTs: 1000, endTs: 2000 },
  ];
  assert.equal(isInMaintenance(windows, 5, null, now), true);
  assert.equal(isInMaintenance(windows, 6, 42, now), true);
  assert.equal(isInMaintenance(windows, 6, 99, now), false);
});
