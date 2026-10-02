// Enrollment-Token ausstellen und auflisten ohne Datenbank (Paket H1, Punkt 1): Gültigkeit ist Pflicht
// (1–90 Tage), abgelehnt wird vor jedem Schreibvorgang; die Liste trägt die Restzeit als Wort.
// Migration und Trigger prüft enrollment-expiry-db.test.js gegen eine echte Datenbank.
"use strict";

const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
// express liegt nur im Image (npm ci), nicht im nackten node-Image des CI-Schritts „doku: node --test“:
// die Serverfälle überspringen sich dort und laufen im stack-doku-Schritt (scripts/ci.sh).
let express = null;
try { express = require("express"); } catch { /* ohne node_modules */ }
const SKIP = express ? false : "express fehlt (nacktes node-Image) — läuft im stack-doku-Schritt";

const routes = require("./enrollment-routes");

const DAY = 86400000;
const NOW = Date.UTC(2026, 9, 2, 10, 0, 0);
let calls = [];
let audits = [];

function pool() {
  return {
    async query(sql, params) {
      calls.push({ sql, params });
      if (/SELECT name FROM customers WHERE id = \$1/.test(sql)) return { rows: params[0] === 7 ? [{ name: "Muster GmbH" }] : [] };
      if (/SELECT id FROM locations WHERE id = \$1 AND customer_id = \$2/.test(sql)) return { rows: params[0] === 3 && params[1] === 7 ? [{ id: 3 }] : [] };
      if (/INSERT INTO rmm_enrollment_profiles/.test(sql)) return { rows: [{ id: 41, expires_at: params[5] }] };
      if (/FROM rmm_enrollment_profiles p/.test(sql)) {
        return { rows: [
          { id: 1, name: "Zentrale", expires_at: new Date(NOW + 12 * DAY + 3600000), token_hash: "h1", token_enc: "x", customer_id: 7, agent_count: 2 },
          { id: 2, name: "Alt", expires_at: new Date(NOW - DAY), token_hash: "h2", token_enc: "x", customer_id: 7, agent_count: 0 },
        ] };
      }
      return { rows: [] };
    },
  };
}

let server, base;
before(async () => {
  if (!express) return;
  const app = express();
  app.use(express.json());
  const requirePermission = (req, res, name) => {
    if (String(req.get("x-perms") ?? "rmm.view,rmm.enrollment.manage").split(",").includes(name)) return true;
    res.status(403).json({ error: "Dafür fehlt das Recht.", permission: name });
    return false;
  };
  routes.register(app, {
    pool: pool(),
    requirePermission,
    rateLimit: { perUser: () => (req, res, next) => next() },
    currentUser: () => "techniker@example.test",
    logAudit: async (db, entry) => { audits.push(entry); },
    encryptField: (v) => `enc(${v.length})`,
    fieldAad: (...a) => a.join("|"),
    agentApi: { newToken: () => "emha_testtoken_0123456789abcdef", sha256: (s) => `sha(${s.length})` },
    enrollGuard: { profileStats: async () => new Map(), rejectedFor: () => null },
    packageAvailability: () => ({ package_available: true }),
    now: () => NOW,
  });
  await new Promise((resolve) => { server = app.listen(0, "127.0.0.1", resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server && server.close());
beforeEach(() => { calls = []; audits = []; });

const post = (body, perms) => fetch(`${base}/api/customers/7/enrollment-profiles`, {
  method: "POST",
  headers: { "content-type": "application/json", ...(perms !== undefined ? { "x-perms": perms } : {}) },
  body: JSON.stringify(body),
});
const inserts = () => calls.filter((c) => /INSERT INTO rmm_enrollment_profiles/.test(c.sql));

test("validateCreate: Gültigkeit fehlt oder liegt außerhalb 1–90 → Fehler, nichts weiter geprüft", () => {
  for (const body of [{}, { expiresInDays: null }, { expiresInDays: "" }, { expiresInDays: 0 }, { expiresInDays: 91 }, { expiresInDays: 2.5 }, { expiresInDays: "nie" }]) {
    const v = routes.validateCreate(body);
    assert.ok(v.error, JSON.stringify(body));
    assert.match(v.error, /Gültigkeit/);
  }
});

test("validateCreate: gültiges Formular, Name gekürzt, Freigabe als Vorgabe", () => {
  const v = routes.validateCreate({ expiresInDays: 30, name: `  ${"x".repeat(200)}  `, locationId: "3" });
  assert.equal(v.value.days, 30);
  assert.equal(v.value.name.length, routes.NAME_MAX);
  assert.equal(v.value.locationId, 3);
  assert.equal(v.value.autoApprove, false);
  assert.equal(v.value.maxUses, null);
  assert.equal(routes.validateCreate({ expiresInDays: 30 }).value.name, "Standard");
});

test("validateCreate: unsinniger Standort, Nutzungszahl oder Freigabe-Schalter werden abgelehnt", () => {
  assert.match(routes.validateCreate({ expiresInDays: 30, locationId: "abc" }).error, /Standort/);
  assert.match(routes.validateCreate({ expiresInDays: 30, maxUses: -2 }).error, /Nutzungen/);
  assert.match(routes.validateCreate({ expiresInDays: 30, autoApprove: "ja" }).error, /autoApprove/);
  assert.match(routes.validateCreate({ expiresInDays: 30, name: 5 }).error, /Name/);
});

test("POST ohne Gültigkeit: 400, kein INSERT, kein Audit", { skip: SKIP }, async () => {
  const res = await post({ name: "Rollout" });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /Gültigkeit fehlt/);
  assert.equal(inserts().length, 0);
  assert.equal(audits.length, 0);
});

test("POST mit null, 0, 91 oder Text: 400, kein INSERT", { skip: SKIP }, async () => {
  for (const d of [null, 0, 91, "unbefristet"]) {
    const res = await post({ expiresInDays: d });
    assert.equal(res.status, 400, String(d));
  }
  assert.equal(inserts().length, 0);
});

test("POST mit 30 Tagen: Ablauf genau 30 Tage ab jetzt, Audit nennt die Gültigkeit, Antwort ohne Cache", { skip: SKIP }, async () => {
  const res = await post({ expiresInDays: 30, name: "Rollout Buchhaltung", locationId: 3 });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  const body = await res.json();
  assert.equal(body.id, 41);
  assert.equal(body.expiresAt, new Date(NOW + 30 * DAY).toISOString());
  const ins = inserts();
  assert.equal(ins.length, 1);
  assert.equal(new Date(ins[0].params[5]).getTime(), NOW + 30 * DAY);
  assert.equal(ins[0].params[8], false, "neue Agenten warten auf Freigabe");
  assert.equal(audits.length, 1);
  assert.match(audits[0].detail, /30 Tage gültig bis 2026-11-01/);
});

test("POST mit 90 Tagen ist die Obergrenze und erlaubt", { skip: SKIP }, async () => {
  const res = await post({ expiresInDays: 90 });
  assert.equal(res.status, 200);
  assert.equal(new Date(inserts()[0].params[5]).getTime(), NOW + 90 * DAY);
});

test("POST mit fremdem Standort: 400, kein INSERT", { skip: SKIP }, async () => {
  const res = await post({ expiresInDays: 30, locationId: 99 });
  assert.equal(res.status, 400);
  assert.equal(inserts().length, 0);
});

test("POST ohne Recht rmm.enrollment.manage: 403 vor jeder Prüfung", { skip: SKIP }, async () => {
  const res = await post({ expiresInDays: 30 }, "rmm.view");
  assert.equal(res.status, 403);
  assert.equal(calls.length, 0);
});

test("GET: Restzeit als Wort, kein Token-Hash und keine verschlüsselte Kopie in der Antwort", { skip: SKIP }, async () => {
  const res = await fetch(`${base}/api/customers/7/enrollment-profiles`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body.limits, { minDays: 1, maxDays: 90, defaultDays: 30 });
  const [a, b] = body.items;
  assert.equal(a.expiry_word, "läuft ab in 12 Tagen");
  assert.equal(a.days_left, 12);
  assert.equal(a.expired, false);
  assert.equal(b.expiry_word, "abgelaufen");
  assert.equal(b.expired, true);
  for (const r of body.items) {
    assert.equal(r.token_hash, undefined);
    assert.equal(r.token_enc, undefined);
  }
});

test("GET ohne rmm.view: 403", { skip: SKIP }, async () => {
  const res = await fetch(`${base}/api/customers/7/enrollment-profiles`, { headers: { "x-perms": "doku.write" } });
  assert.equal(res.status, 403);
});

// Nachbesserung Welle G (Review-Rest): die Liste prüft den Kunden-Parameter selbst. Im laufenden Server fängt app.param das
// schon ab (id-param.js); die Route darf sich aber nicht darauf verlassen — ohne die zentrale Prüfung endete „abc“ als 500
// („invalid input syntax for type integer“), hier als 400, bevor die Datenbank etwas sieht.
test("GET mit unbrauchbarer Kunden-ID: 400 „Ungültige ID“ ohne Abfrage — Text, 0, negativ, zu groß, Exponent", { skip: SKIP }, async () => {
  for (const id of ["abc", "0", "-1", "99999999999", "1e3", "7abc", "%20", "1.5"]) {
    calls = [];
    const res = await fetch(`${base}/api/customers/${id}/enrollment-profiles`);
    assert.equal(res.status, 400, `ID „${id}“`);
    assert.deepEqual(await res.json(), { error: "Ungültige ID" });
    assert.equal(calls.length, 0, `ID „${id}“: keine Datenbankabfrage`);
  }
  const ok = await fetch(`${base}/api/customers/7/enrollment-profiles`);
  assert.equal(ok.status, 200, "eine gültige ID geht weiter durch");
});

test("GET mit unbrauchbarer Kunden-ID ohne rmm.view: erst das Recht (403), dann die Form der ID", { skip: SKIP }, async () => {
  const res = await fetch(`${base}/api/customers/abc/enrollment-profiles`, { headers: { "x-perms": "doku.write" } });
  assert.equal(res.status, 403);
});
