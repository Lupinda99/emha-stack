// Aufrufer-Prüfung für /api/internal/* (lib/caller-auth.js): nur Dienst-Tokens, Allowlist je Route.
// Verlauf: Härtung 2026-09-26 (eigenes Geheimnis je Dienst), Tokens seit 2026-10-01, seit
// vf-w3b-auth (2026-11-19) keine Dienst-Geheimnisse mehr — das alte Geheimnis allein öffnet nichts.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("customers"); // Dienst-Schlüssel (vf-w3b-auth)
const kit = require("@emha/stack-core/service-auth-testkit");
kit.install("customers");
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { setup, caller, listen } = require("./helper");
const { matchRoute, KNOWN_CALLERS } = require("../lib/caller-auth");

setup("customers-callerauth-");
const { createApp } = require("../server");

const quietLog = () => { const msgs = []; return { msgs, warn: (m) => msgs.push(m), log() {} }; };
const T = (iss, more = {}) => kit.headers(iss, "customers", more);

test("Allowlist: Tags nur settings, Pull für alle Lese-Apps, Kontakte schreiben niemand", () => {
  assert.deepEqual(matchRoute("DELETE", "/tags/vip").apps, ["settings"]);
  assert.ok(matchRoute("GET", "/customers").apps.includes("go"));
  assert.ok(!matchRoute("POST", "/customers").apps.includes("go"));
  assert.deepEqual(matchRoute("PUT", "/contacts/abc").apps, []);
  assert.deepEqual(matchRoute("GET", "/customers/abc/contacts").apps, ["doku"]);
  assert.deepEqual(matchRoute("HEAD", "/customers/abc/billing").apps, ["tickets"]);
  assert.equal(matchRoute("GET", "/gibtsnicht"), null);
  assert.ok(KNOWN_CALLERS.includes("settings") && KNOWN_CALLERS.includes("tickets"));
});

// --- Integration: echte App ------------------------------------------------------------------------
let server;
let base = "";
const call = caller(() => base);

before(async () => {
  server = await listen(createApp({ log: quietLog() }));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

test("HTTP: Token des erlaubten Dienstes ok, fremde Route 403, ohne Token 401", async () => {
  assert.equal((await call("GET", "/api/internal/tags", { headers: T("settings") })).status, 200);
  assert.equal((await call("GET", "/api/internal/customers?since=0", { headers: T("go") })).status, 200);
  const denied = await call("POST", "/api/internal/tags", { headers: T("go"), body: { name: "vip" } });
  assert.equal(denied.status, 403);
  assert.equal((await call("GET", "/api/internal/customers", { headers: {} })).status, 401);
  assert.equal((await call("GET", "/api/internal/customers", { headers: kit.headers("tickets", "doku") })).status, 401, "Token für eine andere App");
});

test("HTTP: das alte Geheimnis allein öffnet /api/internal/* nicht mehr (401), auch mit Absendernamen", async () => {
  for (const headers of [
    { "X-Internal-Auth": "test", "X-Origin-App": "tickets" },
    { "X-Internal-Auth": "test", "X-Stack-Caller": "settings" },
    { "X-Internal-Auth": "s-sec", "X-Stack-Caller": "settings" },
  ]) {
    assert.equal((await call("GET", "/api/internal/customers?since=0", { headers, legacy: true })).status, 401, JSON.stringify(headers));
  }
  // Portal-Pfade: nur ein Token von portal, alles andere wie ein unbekannter Pfad (404).
  assert.equal((await call("POST", "/api/internal/portal/login-candidates", { headers: { "X-Internal-Auth": "test" }, body: { email: "x@example.test" } })).status, 404);
  assert.equal((await call("POST", "/api/internal/portal/login-candidates", { headers: T("tickets"), body: { email: "x@example.test" } })).status, 404);
});

test("HTTP: Oberfläche/API außerhalb /api/internal bleibt an der App-Sperre (UI_SECRET, Caddy)", async () => {
  const ADMIN = { "X-Authentik-Username": "a.schmidt", "X-Authentik-Groups": "admins" };
  assert.equal((await call("GET", "/api/tags", { headers: { ...ADMIN, "X-Internal-Auth": "test" } })).status, 200);
  assert.equal((await call("GET", "/api/tags", { headers: { ...ADMIN, "X-Internal-Auth": "s-sec" } })).status, 403, "fremdes Geheimnis öffnet die Oberfläche nicht");
  assert.equal((await call("GET", "/api/tags", { headers: T("settings", ADMIN) })).status, 403, "ein Dienst-Token öffnet die Oberfläche nicht");
});

// Folgeauftrag 2026-09-26: Oberflächen-Geheimnis (UI_SECRET = CUSTOMERS_UI_SECRET, nur Caddy +
// customers). Seit vf-w3b-auth ohne Rückfall: ohne UI_SECRET ist die Oberfläche ganz zu.
test("HTTP: nur UI_SECRET öffnet die Oberfläche; ohne UI_SECRET ist sie zu", async () => {
  const FAKE_ADMIN = { "X-Authentik-Username": "angreifer", "X-Authentik-Groups": "admins" };
  const s = await listen(createApp({ uiSecret: "ui-sec", log: quietLog() }));
  const c = caller(() => `http://127.0.0.1:${s.address().port}`);
  try {
    assert.equal((await c("GET", "/api/tags", { headers: { ...FAKE_ADMIN, "X-Internal-Auth": "test" } })).status, 403);
    assert.equal((await c("DELETE", "/api/trash/K-1", { headers: { ...FAKE_ADMIN, "X-Internal-Auth": "test" } })).status, 403);
    assert.equal((await c("GET", "/api/console/attention", { headers: { ...FAKE_ADMIN, "X-Internal-Auth": "test" } })).status, 403);
    assert.equal((await c("GET", "/api/tags", { headers: { ...FAKE_ADMIN, "X-Internal-Auth": "ui-sec" } })).status, 200);
    assert.equal((await c("GET", "/api/internal/customers?since=0", { headers: { "X-Internal-Auth": "ui-sec", "X-Origin-App": "tickets" }, legacy: true })).status, 401);
    assert.equal((await c("GET", "/api/internal/customers?since=0", { headers: T("tickets") })).status, 200);
  } finally {
    s.close();
  }
  const closed = await listen(createApp({ uiSecret: "", log: quietLog() }));
  const c2 = caller(() => `http://127.0.0.1:${closed.address().port}`);
  try {
    assert.equal((await c2("GET", "/api/tags", { headers: { ...FAKE_ADMIN, "X-Internal-Auth": "test" } })).status, 403, "kein Rückfall auf INTERNAL_SECRET");
    assert.equal((await c2("GET", "/api/tags", { headers: { ...FAKE_ADMIN } })).status, 403);
  } finally {
    closed.close();
  }
});
