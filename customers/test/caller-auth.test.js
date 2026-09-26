// Härtung 2026-09-26 (haert-secrets): eigenes Geheimnis je aufrufendem Dienst + Allowlist je Route
// für /api/internal/* (lib/caller-auth.js). Ohne die Korrektur öffnete das gemeinsame Geheimnis
// jeden internen Endpunkt für jeden Dienst.
"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { setup, caller, listen } = require("./helper");
const { createCallerAuth, parseAppSecrets, matchRoute, KNOWN_CALLERS } = require("../lib/caller-auth");

setup("customers-callerauth-");
const { createApp } = require("../server");

const quietLog = () => { const msgs = []; return { msgs, warn: (m) => msgs.push(m) }; };

// --- Unit: check() ---------------------------------------------------------------------------------
test("parseAppSecrets liest CUSTOMERS_SECRET_<APP>, ignoriert leere Werte", () => {
  const m = parseAppSecrets({ CUSTOMERS_SECRET_TICKETS: "t", CUSTOMERS_SECRET_GO: "", CUSTOMERS_SECRET_SITES_ADMIN: "s", OTHER: "x" });
  assert.deepEqual([...m.entries()], [["tickets", "t"], ["sites-admin", "s"]]);
});

test("Allowlist: Tags nur settings, Pull für alle Lese-Apps, Kontakte schreiben niemand", () => {
  assert.deepEqual(matchRoute("DELETE", "/tags/vip").apps, ["settings"]);
  assert.ok(matchRoute("GET", "/customers").apps.includes("go"));
  assert.ok(!matchRoute("POST", "/customers").apps.includes("go"));
  assert.deepEqual(matchRoute("PUT", "/contacts/abc").apps, []);
  assert.deepEqual(matchRoute("GET", "/customers/abc/contacts").apps, ["doku"]);
  assert.deepEqual(matchRoute("HEAD", "/customers/abc/billing").apps, ["tickets"]);
  assert.equal(matchRoute("GET", "/gibtsnicht"), null);
});

test("richtiges App-Geheimnis → ok, auch ohne Namen (über das Geheimnis gefunden)", () => {
  const { check } = createCallerAuth({ legacySecret: "legacy", appSecrets: new Map([["tickets", "t-sec"]]), log: quietLog() });
  assert.equal(check({ method: "GET", relPath: "/customers", secret: "t-sec", claimed: "tickets" }).status, 0);
  const r = check({ method: "GET", relPath: "/customers/k1/billing", secret: "t-sec", claimed: "" });
  assert.equal(r.status, 0);
  assert.equal(r.app, "tickets");
  assert.equal(r.verified, true);
});

test("App-Geheimnis für nicht erlaubte Route → 403", () => {
  const { check } = createCallerAuth({ legacySecret: "legacy", appSecrets: new Map([["go", "g-sec"]]), log: quietLog() });
  assert.equal(check({ method: "DELETE", relPath: "/customers/k1", secret: "g-sec", claimed: "go" }).status, 403);
  assert.equal(check({ method: "PUT", relPath: "/tags/vip", secret: "g-sec", claimed: "" }).status, 403);
  assert.equal(check({ method: "POST", relPath: "/inbox", secret: "g-sec", claimed: "go" }).status, 403);
});

test("fremdes App-Geheimnis unter anderem Namen → 401", () => {
  const { check } = createCallerAuth({ legacySecret: "legacy", appSecrets: new Map([["go", "g-sec"], ["settings", "s-sec"]]), log: quietLog() });
  assert.equal(check({ method: "PUT", relPath: "/tags/vip", secret: "g-sec", claimed: "settings" }).status, 401);
  // settings hat ein eigenes Geheimnis: das gemeinsame gilt für settings nicht mehr.
  assert.equal(check({ method: "PUT", relPath: "/tags/vip", secret: "legacy", claimed: "settings" }).status, 401);
});

test("fehlendes oder falsches Geheimnis → 401", () => {
  const { check } = createCallerAuth({ legacySecret: "legacy", appSecrets: new Map(), log: quietLog() });
  assert.equal(check({ method: "GET", relPath: "/customers", secret: "", claimed: "tickets" }).status, 401);
  assert.equal(check({ method: "GET", relPath: "/customers", secret: "falsch", claimed: "tickets" }).status, 401);
  // Ohne jedes konfigurierte Geheimnis ist alles zu.
  const closed = createCallerAuth({ legacySecret: "", appSecrets: new Map(), log: quietLog() });
  assert.equal(closed.check({ method: "GET", relPath: "/customers", secret: "x", claimed: "" }).status, 401);
});

test("Fallback: Dienst ohne eigenes Geheimnis nutzt das gemeinsame, einmalige Warnung", () => {
  const log = quietLog();
  const { check } = createCallerAuth({ legacySecret: "legacy", appSecrets: new Map([["tickets", "t-sec"]]), log });
  for (let i = 0; i < 3; i++) assert.equal(check({ method: "GET", relPath: "/customers", secret: "legacy", claimed: "doku" }).status, 0);
  assert.equal(log.msgs.filter((m) => /doku nutzt noch das gemeinsame/.test(m)).length, 1);
  // Allowlist wird im Übergang nur protokolliert, nicht durchgesetzt (Name unbestätigt).
  assert.equal(check({ method: "PUT", relPath: "/tags/vip", secret: "legacy", claimed: "doku" }).status, 0);
  assert.ok(log.msgs.some((m) => /Allowlist würde doku/.test(m)));
  // Ohne Namen geht das gemeinsame Geheimnis nur, solange noch ein Dienst ohne eigenes ist.
  assert.equal(check({ method: "GET", relPath: "/customers", secret: "legacy", claimed: "" }).status, 0);
});

test("alle bekannten Dienste mit eigenem Geheimnis → gemeinsames Geheimnis öffnet nichts mehr", () => {
  const appSecrets = new Map(KNOWN_CALLERS.map((a) => [a, `${a}-sec`]));
  const { check } = createCallerAuth({ legacySecret: "legacy", appSecrets, log: quietLog() });
  assert.equal(check({ method: "GET", relPath: "/customers", secret: "legacy", claimed: "" }).status, 401);
  assert.equal(check({ method: "GET", relPath: "/customers", secret: "legacy", claimed: "unbekannt" }).status, 401);
  assert.equal(check({ method: "GET", relPath: "/customers", secret: "doku-sec", claimed: "doku" }).status, 0);
});

// --- Integration: echte App ------------------------------------------------------------------------
let server;
let base = "";
const call = caller(() => base);
const log = quietLog();

before(async () => {
  server = await listen(createApp({ appSecrets: new Map([["settings", "s-sec"], ["go", "g-sec"]]), log }));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

test("HTTP: eigenes Geheimnis ok, fremde Route 403, fehlend 401, Fallback für Dienst ohne eigenes", async () => {
  assert.equal((await call("GET", "/api/internal/tags", { headers: { "X-Internal-Auth": "s-sec", "X-Stack-Caller": "settings" } })).status, 200);
  assert.equal((await call("GET", "/api/internal/customers?since=0", { headers: { "X-Internal-Auth": "g-sec", "X-Stack-Caller": "go" } })).status, 200);
  const denied = await call("POST", "/api/internal/tags", { headers: { "X-Internal-Auth": "g-sec", "X-Stack-Caller": "go" }, body: { name: "vip" } });
  assert.equal(denied.status, 403);
  assert.equal((await call("GET", "/api/internal/customers", { headers: {} })).status, 401);
  assert.equal((await call("GET", "/api/internal/tags", { headers: { "X-Internal-Auth": "test", "X-Origin-App": "settings" } })).status, 401, "settings hat eigenes Geheimnis");
  assert.equal((await call("GET", "/api/internal/customers?since=0", { headers: { "X-Internal-Auth": "test", "X-Origin-App": "tickets" } })).status, 200, "Fallback");
});

test("HTTP: Oberfläche/API außerhalb /api/internal bleibt am gemeinsamen Geheimnis (Caddy)", async () => {
  const ADMIN = { "X-Authentik-Username": "a.schmidt", "X-Authentik-Groups": "admins" };
  assert.equal((await call("GET", "/api/tags", { headers: { ...ADMIN, "X-Internal-Auth": "test" } })).status, 200);
  assert.equal((await call("GET", "/api/tags", { headers: { ...ADMIN, "X-Internal-Auth": "s-sec" } })).status, 403, "App-Geheimnis öffnet die Oberfläche nicht");
});

// Folgeauftrag: Oberflächen-Geheimnis (UI_SECRET = CUSTOMERS_UI_SECRET, nur Caddy + customers).
// Ohne die Korrektur öffnete das gemeinsame CUSTOMERS_INTERNAL_SECRET jeder App die Oberfläche;
// mit gefälschtem X-Authentik-Groups: admins ließ sich so endgültig löschen.
test("HTTP: mit UI_SECRET öffnet das gemeinsame Geheimnis die Oberfläche nicht mehr", async () => {
  const s = await listen(createApp({ uiSecret: "ui-sec", appSecrets: new Map(), log: quietLog() }));
  const b = `http://127.0.0.1:${s.address().port}`;
  const c = caller(() => b);
  const FAKE_ADMIN = { "X-Authentik-Username": "angreifer", "X-Authentik-Groups": "admins" };
  try {
    assert.equal((await c("GET", "/api/tags", { headers: { ...FAKE_ADMIN, "X-Internal-Auth": "test" } })).status, 403);
    assert.equal((await c("DELETE", "/api/trash/K-1", { headers: { ...FAKE_ADMIN, "X-Internal-Auth": "test" } })).status, 403);
    assert.equal((await c("GET", "/api/console/attention", { headers: { ...FAKE_ADMIN, "X-Internal-Auth": "test" } })).status, 403);
    assert.equal((await c("GET", "/api/tags", { headers: { ...FAKE_ADMIN, "X-Internal-Auth": "ui-sec" } })).status, 200);
    // Die interne API bleibt davon unberührt (Übergang mit dem gemeinsamen Geheimnis).
    assert.equal((await c("GET", "/api/internal/customers?since=0", { headers: { "X-Internal-Auth": "test", "X-Origin-App": "tickets" } })).status, 200);
    assert.equal((await c("GET", "/api/internal/customers?since=0", { headers: { "X-Internal-Auth": "ui-sec", "X-Origin-App": "tickets" } })).status, 401);
  } finally {
    s.close();
  }
});
