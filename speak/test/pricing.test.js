const { test } = require("node:test");
const assert = require("node:assert/strict");
const { estimateCost } = require("../pricing");

test("piper is always free", () => {
  const r = estimateCost("piper", 5000);
  assert.equal(r.cost, 0);
});

test("azure and elevenlabs scale linearly with character count", () => {
  const a1 = estimateCost("azure", 1000);
  const a2 = estimateCost("azure", 2000);
  assert.ok(a1.cost > 0);
  assert.equal(Math.round(a2.cost * 1e6), Math.round(2 * a1.cost * 1e6));
  const e1 = estimateCost("elevenlabs", 1000);
  assert.ok(e1.cost > a1.cost, "elevenlabs sollte teurer je 1000 Zeichen sein als azure");
});

test("negative/NaN char counts treated as zero", () => {
  assert.equal(estimateCost("azure", -5).cost, 0);
  assert.equal(estimateCost("azure", NaN).cost, 0);
});

test("unknown engine falls back to piper (free)", () => {
  assert.equal(estimateCost("unknown", 1000).cost, 0);
});
