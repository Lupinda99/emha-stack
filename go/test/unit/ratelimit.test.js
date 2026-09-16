const test = require("node:test");
const assert = require("node:assert/strict");
const { rateLimit, softRateLimit, createDebounce } = require("../../lib/ratelimit");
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

test("softRateLimit never rejects, it only marks the request as over the limit", () => {
  const mw = softRateLimit(2);
  const res = { status() { throw new Error("darf nie antworten"); } };
  const flags = [];
  for (let i = 0; i < 4; i++) {
    const req = { ip: "1.2.3.4" };
    mw(req, res, () => flags.push(req.overLimit));
  }
  assert.equal(flags.length, 4, "jede Anfrage laeuft weiter — ein Klick darf nie an der Bremse scheitern");
  assert.deepEqual(flags, [false, false, true, true]);
  const fresh = { ip: "9.9.9.9" };
  mw(fresh, res, () => {});
  assert.equal(fresh.overLimit, false);
});

test("createDebounce counts a key once per window and again afterwards", () => {
  const seen = createDebounce(60000);
  const t0 = 1_000_000;
  assert.equal(seen("tok|1.2.3.4", t0), false);
  assert.equal(seen("tok|1.2.3.4", t0 + 5000), true, "Reload im Mailprogramm ist dieselbe Oeffnung");
  assert.equal(seen("tok|5.6.7.8", t0 + 5000), false, "andere IP = andere Oeffnung");
  assert.equal(seen("tok|1.2.3.4", t0 + 61000), false, "nach dem Fenster wieder eine neue Oeffnung");
});
