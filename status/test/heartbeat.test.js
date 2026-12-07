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

test("neuer Heartbeat ohne Signal ist erst nach Intervall plus Kulanz gestört", () => {
  const cfg = { heartbeatIntervalSec: 3600, heartbeatGraceSec: 300 };
  const created = 1_000_000;
  const waiting = heartbeatFreshness(cfg, null, created + 60_000, null, created);
  assert.equal(waiting.up, true);
  assert.match(waiting.detail, /erste Signal/);
  assert.equal(heartbeatFreshness(cfg, null, created + 3_900_001, null, created).up, false);
});
