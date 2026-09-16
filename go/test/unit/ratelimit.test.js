const test = require("node:test");
const assert = require("node:assert/strict");
const { rateLimit } = require("../../lib/ratelimit");
test("allows N per minute per ip then 429", () => {
  const mw = rateLimit(3);
  const res = { status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; }, set() { return this; } };
  let passed = 0;
  for (let i = 0; i < 5; i++) mw({ ip: "1.2.3.4" }, res, () => passed++);
  assert.equal(passed, 3);
  assert.equal(res.code, 429);
  let other = 0;
  mw({ ip: "5.6.7.8" }, res, () => other++);
  assert.equal(other, 1);
});
