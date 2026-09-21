const test = require("node:test");
const assert = require("node:assert/strict");
const { limited, perUser, perIp, clientIp, _reset } = require("../lib/rateLimit");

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

function fakeReq(xff, remote = "172.18.0.2") {
  return { header: (n) => (n === "X-Forwarded-For" ? xff : undefined), socket: { remoteAddress: remote } };
}

test("clientIp nimmt den letzten X-Forwarded-For-Eintrag (den von Caddy), nicht den ersten", () => {
  assert.equal(clientIp(fakeReq("1.2.3.4, 203.0.113.9")), "203.0.113.9");
  assert.equal(clientIp(fakeReq("203.0.113.9")), "203.0.113.9");
  assert.equal(clientIp(fakeReq(undefined)), "172.18.0.2", "ohne Header zählt die Socket-Adresse");
});

test("perIp drosselt je IP getrennt und antwortet als Text mit 429", () => {
  _reset();
  const mw = perIp(2, "share");
  let passed = 0;
  let code = null;
  let type = null;
  const res = { status(c) { code = c; return this; }, type(t) { type = t; return this; }, send() { return this; } };
  for (let i = 0; i < 3; i++) mw(fakeReq("203.0.113.9"), res, () => passed++);
  assert.equal(passed, 2);
  assert.equal(code, 429);
  assert.equal(type, "text/plain");
  mw(fakeReq("198.51.100.1"), res, () => passed++);
  assert.equal(passed, 3, "eine andere IP hat ihr eigenes Kontingent");
  mw(fakeReq("spoofed.example, 203.0.113.9"), res, () => passed++);
  assert.equal(passed, 3, "ein vorangestellter Fremd-Eintrag ändert den Schlüssel nicht");
});
