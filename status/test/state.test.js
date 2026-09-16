const { test } = require("node:test");
const assert = require("node:assert/strict");
const { advance } = require("../lib/state");

const FRESH = { state: "unknown", consecutiveFail: 0, consecutiveOk: 0, flapTransitions: [] };

test("first successful check goes straight to up", () => {
  const { next, transition } = advance(FRESH, true, 2, 1000);
  assert.equal(next.state, "up");
  assert.equal(transition, null); // no alert on the very first observation
});

test("a single failure does not open an incident when retries > 1", () => {
  const up = advance(FRESH, true, 2, 1000).next;
  const { next, transition } = advance(up, false, 2, 2000);
  assert.equal(next.state, "up");
  assert.equal(transition, null);
});

test("down fires only after retriesBeforeDown consecutive failures", () => {
  let s = advance(FRESH, true, 2, 1000).next;
  s = advance(s, false, 2, 2000).next;
  assert.equal(s.state, "up");
  const r = advance(s, false, 2, 3000);
  assert.equal(r.next.state, "down");
  assert.equal(r.transition, "down");
});

test("recovery fires on the very next success, no retries needed", () => {
  let s = advance(FRESH, true, 1, 1000).next;
  s = advance(s, false, 1, 2000).next;
  assert.equal(s.state, "down");
  const r = advance(s, true, 1, 3000);
  assert.equal(r.next.state, "up");
  assert.equal(r.transition, "up");
});

test("flapping kicks in once transitions exceed the threshold inside the window", () => {
  let s = advance(FRESH, true, 1, 0).next;
  const times = [1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000];
  let up = false;
  for (const t of times) {
    s = advance(s, up, 1, t).next;
    up = !up;
  }
  assert.equal(s.state, "flapping");
});

test("flap transitions older than the 15-minute window are pruned", () => {
  let s = advance(FRESH, true, 1, 0).next;
  s = advance(s, false, 1, 1000).next;
  s = advance(s, true, 1, 2000).next;
  s = advance(s, false, 1, 3000).next;
  // Long gap — old transitions should no longer count toward flapping.
  const farLater = 3000 + 20 * 60 * 1000;
  const r = advance(s, true, 1, farLater);
  assert.notEqual(r.next.state, "flapping");
});
