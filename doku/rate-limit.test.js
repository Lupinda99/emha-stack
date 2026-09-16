// Tests für rate-limit.js.
const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const rl = require("./rate-limit");

beforeEach(() => rl._reset());

test("N Aufrufe pro Minute gehen durch, der N+1te nicht", () => {
  const t = 1_000_000;
  for (let i = 0; i < 3; i++) assert.equal(rl.limited("k", 3, t), false, `Aufruf ${i + 1}`);
  assert.equal(rl.limited("k", 3, t), true);
});

test("die nächste Minute beginnt bei null", () => {
  const t = 1_000_000;
  for (let i = 0; i < 4; i++) rl.limited("k", 3, t);
  assert.equal(rl.limited("k", 3, t + 60_000), false);
});

test("Schlüssel sind unabhängig", () => {
  const t = 1_000_000;
  for (let i = 0; i < 3; i++) rl.limited("a", 3, t);
  assert.equal(rl.limited("a", 3, t), true);
  assert.equal(rl.limited("b", 3, t), false);
});

test("perUser antwortet mit 429 und deutschem Text", () => {
  const mw = rl.perUser(1, "test", () => "u@x");
  const res = { status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  let passed = 0;
  mw({}, res, () => passed++);
  mw({}, res, () => passed++);
  assert.equal(passed, 1);
  assert.equal(res.code, 429);
  assert.match(res.body.error, /Zu viele/);
});
