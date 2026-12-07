// Gesundheitsscore (Paket D1): die Routen ohne Datenbank — Recht rmm.view (doku-readonly sieht alles
// lesend), Prüfung der Kennung vor jeder Abfrage (400), 404 für Unbekanntes, Form der Antwort. Die
// Auswertung selbst prüfen health-score.test.js und health-score-db.test.js.
"use strict";

const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
// express liegt nur im Image (npm ci), nicht im nackten node-Image des CI-Schritts „doku: node --test":
// die Serverfälle überspringen sich dort und laufen im stack-doku-Schritt (scripts/ci.sh).
let express = null;
try { express = require("express"); } catch { /* ohne node_modules */ }
const SKIP = express ? false : "express fehlt (nacktes node-Image) — läuft im stack-doku-Schritt";

const calls = [];
const store = {
  async agentDetail(pool, id) {
    calls.push(["agent", id]);
    return id === 5 ? { agentId: 5, score: 40, level: "kritisch", word: "kritisch", sign: "✕", reasons: [{ key: "avThreat", points: 25, text: "1 Fund" }], hints: [], history: [] } : null;
  },
  async customerHealth(pool, id) {
    calls.push(["customer", id]);
    return { customerId: id, available: true, score: 72, word: "beobachten" };
  },
  async overview() {
    calls.push(["overview"]);
    return { day: "2026-10-01", devices: { total: 3, gut: 1, beobachten: 1, kritisch: 1 }, customers: { total: 1 }, worst: [] };
  },
};
const pool = {
  async query(sql, params) {
    calls.push(["sql", sql]);
    if (/FROM customers WHERE id = \$1/.test(sql)) return { rows: params[0] === 7 ? [{ ok: 1 }] : [] };
    return { rows: [] };
  },
};

let server, base;
before(async () => {
  if (!express) return;
  const app = express();
  app.use((req, _res, next) => { req.scope = req.scope || require("@emha/stack-core/stack-scope").SYSTEM; next(); }); // Kundenkreis: unbeschränkt (ohne Riegel aus server.js)
  // Wie server.js: das Recht kommt aus den Gruppen (permissions.js), hier per Kopfzeile simuliert.
  const { permissionsFor } = require("../permissions");
  const requirePermission = (req, res, name) => {
    const groups = String(req.get("x-groups") ?? "rmm-operator").split(",").filter(Boolean);
    const perms = req.get("x-perms") !== undefined ? new Set(req.get("x-perms").split(",")) : permissionsFor(groups);
    if (perms.has(name)) return true;
    res.status(403).json({ error: "Dafür fehlt das Recht." });
    return false;
  };
  require("./health-score-routes").register(app, { pool, requirePermission, store });
  await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { if (server) await new Promise((r) => server.close(r)); });
beforeEach(() => { calls.length = 0; });

async function get(path, headers = {}) {
  const r = await fetch(base + path, { headers });
  return { status: r.status, body: await r.json(), cache: r.headers.get("cache-control") };
}

test("ohne rmm.view: 403 auf allen drei Routen, ohne Abfrage", { skip: SKIP }, async () => {
  for (const p of ["/api/rmm/health-score/agents/5", "/api/rmm/health-score/customers/7", "/api/rmm/health-score/overview"]) {
    assert.equal((await get(p, { "x-perms": "doku.write" })).status, 403, p);
  }
  assert.equal(calls.length, 0);
});

test("doku-readonly sieht den Gesundheitsscore lesend", { skip: SKIP }, async () => {
  const r = await get("/api/rmm/health-score/agents/5", { "x-groups": "doku-readonly" });
  assert.equal(r.status, 200);
  assert.equal(r.body.score, 40);
});

test("ungültige Kennung: 400 mit deutscher Meldung, ohne Abfrage", { skip: SKIP }, async () => {
  for (const id of ["abc", "0", "-1", "1;2", "12345678901", "1.5"]) {
    const a = await get(`/api/rmm/health-score/agents/${encodeURIComponent(id)}`);
    assert.equal(a.status, 400, id);
    assert.match(a.body.error, /Agent/);
    const c = await get(`/api/rmm/health-score/customers/${encodeURIComponent(id)}`);
    assert.equal(c.status, 400, id);
    assert.match(c.body.error, /Kunde/);
  }
  assert.equal(calls.length, 0);
});

test("Gerät: Wert mit Wort, Zeichen und Gründen, no-store; unbekannt 404", { skip: SKIP }, async () => {
  const r = await get("/api/rmm/health-score/agents/5");
  assert.equal(r.status, 200);
  assert.equal(r.cache, "no-store");
  assert.deepEqual([r.body.word, r.body.sign, r.body.reasons[0].points], ["kritisch", "✕", 25]);
  const n = await get("/api/rmm/health-score/agents/6");
  assert.equal(n.status, 404);
  assert.match(n.body.error, /nicht gefunden/);
});

test("Kunde: erst Existenz prüfen (404), dann die Auswertung", { skip: SKIP }, async () => {
  const miss = await get("/api/rmm/health-score/customers/8");
  assert.equal(miss.status, 404);
  assert.ok(!calls.some((c) => c[0] === "customer"), "keine Auswertung für unbekannte Kunden");
  const r = await get("/api/rmm/health-score/customers/7");
  assert.equal(r.status, 200);
  assert.equal(r.body.score, 72);
  assert.deepEqual(calls.filter((c) => c[0] === "customer"), [["customer", 7]]);
});

test("Lagebild: Verteilung und schlechteste Geräte", { skip: SKIP }, async () => {
  const r = await get("/api/rmm/health-score/overview");
  assert.equal(r.status, 200);
  assert.equal(r.cache, "no-store");
  assert.equal(r.body.devices.total, 3);
});
