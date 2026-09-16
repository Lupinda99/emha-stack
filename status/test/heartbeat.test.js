const { test } = require("node:test");
const assert = require("node:assert/strict");
const { heartbeatFreshness } = require("../lib/heartbeat");

test("no beat yet is down", () => {
  const r = heartbeatFreshness({ heartbeatIntervalSec: 3600, heartbeatGraceSec: 300 }, null, 10000);
  assert.equal(r.up, false);
});

test("within interval + grace is up", () => {
  const now = 10000;
  const lastBeat = now - 3600 * 1000; // exactly one interval ago
  const r = heartbeatFreshness({ heartbeatIntervalSec: 3600, heartbeatGraceSec: 300 }, lastBeat, now);
  assert.equal(r.up, true);
});

test("past interval + grace is down", () => {
  const now = 10_000_000;
  const lastBeat = now - (3600 + 301) * 1000;
  const r = heartbeatFreshness({ heartbeatIntervalSec: 3600, heartbeatGraceSec: 300 }, lastBeat, now);
  assert.equal(r.up, false);
});
