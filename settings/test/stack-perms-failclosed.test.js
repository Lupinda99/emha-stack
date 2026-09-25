// Tiefe-Audit A4 (settings, Befund 1): client/stack-perms.js ist fail-closed. Ist settings nicht
// erreichbar, gilt die zuletzt bekannte Antwort höchstens CACHE_MAX_AGE_MS lang, danach (oder ohne
// jede Antwort) der gesperrte Zustand -- nie die Standardrechte.
"use strict";
const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");

const PERMS = require("../client/stack-perms");

const state = { up: true, status: 200, answers: {} };
let server;

before(async () => {
  server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    if (!state.up) { req.socket.destroy(); return; }
    if (req.headers["x-internal-auth"] !== "perms-secret") { res.statusCode = 403; res.end(); return; }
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
  process.env.SETTINGS_INTERNAL_SECRET = "perms-secret";
});

test("ohne konfiguriertes Geheimnis: Standardrechte (Einrichtungszustand, kein Ausfall)", async () => {
  delete process.env.SETTINGS_INTERNAL_SECRET;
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
  process.env.SETTINGS_INTERNAL_SECRET = "falsch";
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
