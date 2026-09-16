const { test } = require("node:test");
const assert = require("node:assert/strict");
const { jitterMs } = require("../lib/scheduler");

test("jitter is deterministic per monitor id and bounded", () => {
  const intervalMs = 300000;
  const a = jitterMs(42, intervalMs);
  const b = jitterMs(42, intervalMs);
  assert.equal(a, b);
  assert.ok(a >= 0 && a <= 5000);
});

test("jitter spreads different monitor ids across the range", () => {
  const intervalMs = 300000;
  const values = new Set([1, 2, 3, 4, 5].map((id) => jitterMs(id, intervalMs)));
  assert.ok(values.size > 1);
});
