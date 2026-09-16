// Tests für request-context.js — die Anfragekennung, an der Verlauf und Logs hängen.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { contextOf } = require("./request-context");

function fakeReq(headers, ip = "10.0.0.1") {
  const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return { get: (name) => h[name.toLowerCase()], ip };
}

test("request_id kommt aus dem Header, IP aus dem ersten X-Forwarded-For-Eintrag", () => {
  const c = contextOf(fakeReq({ "X-Request-Id": "abc-123", "X-Forwarded-For": "1.2.3.4, 10.0.0.1", "X-Authentik-Uid": "u1" }));
  assert.equal(c.requestId, "abc-123");
  assert.equal(c.sourceIp, "1.2.3.4");
  assert.equal(c.sessionId.length, 16);
});

test("ohne Header wird eine request_id erzeugt und die Sitzung bleibt leer", () => {
  const c = contextOf(fakeReq({}));
  assert.match(c.requestId, /^[0-9a-f]{16}$/);
  assert.equal(c.sourceIp, "10.0.0.1");
  assert.equal(c.sessionId, "");
});

test("session_id ist ein Hash, nicht die Nutzer-ID selbst", () => {
  const c = contextOf(fakeReq({ "X-Authentik-Uid": "geheime-uid" }));
  assert.notEqual(c.sessionId, "geheime-uid");
  assert.equal(c.sessionId, contextOf(fakeReq({ "X-Authentik-Uid": "geheime-uid" })).sessionId);
});

test("eine manipulierte request_id wird bereinigt und begrenzt", () => {
  const c = contextOf(fakeReq({ "X-Request-Id": "x".repeat(100) + "\n<script>" }));
  assert.equal(c.requestId.length, 64);
  assert.doesNotMatch(c.requestId, /[<>\n]/);
});
