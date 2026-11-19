// Tiefe-Audit A4 (settings, Befund 1): client/stack-perms.js ist fail-closed. Ist settings nicht
// erreichbar, gilt die zuletzt bekannte Antwort höchstens CACHE_MAX_AGE_MS lang, danach (oder ohne
// jede Antwort) der gesperrte Zustand -- nie die Standardrechte.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("settings", { off: ["customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "portal", "profile", "runbooks", "share", "sites", "speak", "status", "tickets"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");

const PERMS = require("@emha/stack-core/stack-perms");

const state = { up: true, status: 200, answers: {} };
let server;

before(async () => {
  server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    if (!state.up) { req.socket.destroy(); return; }
    if (!require("@emha/stack-core/service-auth-testkit").accepts(req)) { res.statusCode = 403; res.end(); return; }
    if (state.status !== 200) { res.statusCode = state.status; res.end(); return; }
    const user = url.searchParams.get("user");
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(state.answers[user] || { source: "standard", roles: [], permissions: PERMS.STANDARD_KEYS }));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  process.env.SETTINGS_URL = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());
beforeEach(() => {
  PERMS.clearCache();
  state.up = true;
  state.status = 200;
  state.answers = {};
  require("@emha/stack-core/service-auth-testkit").install("settings");
});

test("ohne konfiguriertes Geheimnis: Standardrechte (Einrichtungszustand, kein Ausfall)", async () => {
  require("@emha/stack-core/service-auth-testkit").uninstall("settings");
  const r = await PERMS.permissionsFor("azubi");
  assert.equal(r.source, "standard");
  assert.equal(r.reason, "kein-secret");
  assert.deepEqual([...r.permissions].sort(), [...PERMS.STANDARD_KEYS].sort());
});

test("settings nicht erreichbar, keine bekannte Rolle: gesperrt statt Standardrechte", async () => {
  state.up = false;
  const r = await PERMS.permissionsFor("azubi");
  assert.equal(r.source, "gesperrt");
  assert.equal(r.reason, "nicht-erreichbar");
  assert.equal(r.permissions.size, 0);
  assert.equal(PERMS.isLocked(r), true);
});

test("settings antwortet mit Fehler (500/403): ebenfalls gesperrt", async () => {
  state.status = 500;
  assert.equal((await PERMS.permissionsFor("azubi")).source, "gesperrt");
  require("@emha/stack-core/service-auth-testkit").install("settings");
  PERMS.clearCache();
  assert.equal((await PERMS.permissionsFor("azubi")).source, "gesperrt");
});

test("ohne Benutzernamen: gesperrt", async () => {
  const r = await PERMS.permissionsFor("");
  assert.equal(r.source, "gesperrt");
  assert.equal(r.reason, "kein-nutzer");
});

test("zuletzt bekannte, einschränkende Rolle gilt beim Ausfall weiter -- sie öffnet sich nicht", async () => {
  state.answers.azubi = { source: "rollen", roles: ["Azubi"], permissions: ["tickets.kommentieren"] };
  const fresh = await PERMS.permissionsFor("azubi");
  assert.equal(fresh.source, "rollen");
  state.up = false;
  const realNow = Date.now;
  try {
    Date.now = () => realNow() + 2 * 60 * 1000; // nicht mehr frisch, aber im Rahmen
    const cached = await PERMS.permissionsFor("azubi");
    assert.equal(cached.source, "rollen");
    assert.deepEqual([...cached.permissions], ["tickets.kommentieren"]);
    assert.ok(Number.isFinite(cached.cachedAt));
    assert.equal(cached.permissions.has("tickets.bearbeiten"), false, "kein Rückfall auf die Standardrechte");

    Date.now = () => realNow() + PERMS.CACHE_MAX_AGE_MS + 60 * 1000; // Lebensdauer abgelaufen
    const expired = await PERMS.permissionsFor("azubi");
    assert.equal(expired.source, "gesperrt");
    assert.equal(expired.permissions.size, 0);
  } finally {
    Date.now = realNow;
  }
});

test("settings wieder erreichbar: frische Antwort ersetzt den gesperrten Zustand sofort", async () => {
  state.up = false;
  assert.equal((await PERMS.permissionsFor("b.keller")).source, "gesperrt");
  state.up = true;
  const r = await PERMS.permissionsFor("b.keller");
  assert.equal(r.source, "standard");
  assert.ok(r.permissions.has("tickets.bearbeiten"));
});

// Re-Audit R2, Paket R-S2: in Produktion auch ohne Geheimnis gesperrt.
test("ohne Geheimnis in Produktion (STACK_ENV, NODE_ENV oder STACK_PERMS_STRICT): gesperrt, nicht Standard", async () => {
  require("@emha/stack-core/service-auth-testkit").uninstall("settings");
  require("@emha/stack-core/service-auth-testkit").uninstall("settings");
  for (const [name, value] of [["STACK_ENV", "production"], ["NODE_ENV", "production"], ["STACK_PERMS_STRICT", "1"]]) {
    const before = process.env[name];
    process.env[name] = value;
    try {
      assert.equal(PERMS.strictMode(), true, name);
      const r = await PERMS.permissionsFor("azubi");
      assert.equal(r.source, "gesperrt", name);
      assert.equal(r.reason, "kein-secret");
      assert.equal(r.permissions.size, 0);
      assert.equal(PERMS.isLocked(r), true);
    } finally {
      if (before === undefined) delete process.env[name]; else process.env[name] = before;
    }
  }
  assert.equal(PERMS.strictMode(), false, "Tests/Entwicklung: kein Produktionskennzeichen");
  assert.equal((await PERMS.permissionsFor("azubi")).source, "standard");
});
