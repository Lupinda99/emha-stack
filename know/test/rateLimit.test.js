const test = require("node:test");
const assert = require("node:assert/strict");
const { limited, perUser, _reset } = require("../lib/rateLimit");

test("limited lässt genau perMinute Anfragen je Schlüssel und Minute durch", () => {
  _reset();
  const now = 1_700_000_000_000;
  const results = [];
  for (let i = 0; i < 5; i++) results.push(limited("assistant:a@b.de", 3, now));
  assert.deepEqual(results, [false, false, false, true, true]);
});

test("limited zählt je Schlüssel getrennt", () => {
  _reset();
  const now = 1_700_000_000_000;
  assert.equal(limited("assistant:a@b.de", 1, now), false);
  assert.equal(limited("assistant:a@b.de", 1, now), true);
  assert.equal(limited("assistant:c@d.de", 1, now), false, "ein anderer Nutzer hat sein eigenes Kontingent");
});

test("limited beginnt in der nächsten Minute von vorn", () => {
  _reset();
  const now = 1_700_000_000_000;
  assert.equal(limited("assistant:a@b.de", 1, now), false);
  assert.equal(limited("assistant:a@b.de", 1, now), true);
  assert.equal(limited("assistant:a@b.de", 1, now + 60_000), false);
});

test("perUser antwortet mit 429 statt den Handler aufzurufen", () => {
  _reset();
  const currentUser = () => "a@b.de";
  const mw = perUser(2, "assistant", currentUser);
  let passed = 0;
  let code = null;
  const res = { status(c) { code = c; return this; }, json() { return this; } };
  for (let i = 0; i < 4; i++) mw({}, res, () => passed++);
  assert.equal(passed, 2);
  assert.equal(code, 429);
});
