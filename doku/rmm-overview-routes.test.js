// Routen der Reiter Patching · Software · Aktivitäten ohne Datenbank: Rechte, Prüfung der
// Parameter (400, bevor irgendeine Abfrage läuft), Bereichsprüfung (404) und die Form der Antwort.
// Die Abfragen selbst prüft rmm-overview-db.test.js (TEST_DB=1) und lib/rmm-overview-data.test.js.
"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
// express liegt nur im Image (npm ci), nicht im nackten node-Image des CI-Schritts „doku: node --test".
// Die Routentests laufen deshalb zusätzlich im stack-doku-Schritt (scripts/ci.sh); hier ohne express nur die reinen Funktionen.
let express = null;
try { express = require("express"); } catch { /* ohne node_modules */ }
const SKIP_ROUTES = express ? false : "express fehlt (nacktes node-Image) — läuft im stack-doku-Schritt";

const calls = [];
// Antworten nach Stichwort im SQL; alles andere leer.
function pool() {
  return {
    async query(sql, params) {
      calls.push({ sql, params });
      if (/FROM general_devices WHERE id/.test(sql)) return { rows: params[0] === 5 && params[1] === 7 ? [{ id: 5, name: "PC-1" }] : [] };
      if (/FROM rmm_agents WHERE general_device_id/.test(sql)) return { rows: [{ id: 3 }] };
      if (/windows_updates/.test(sql)) return { rows: [{ windows_updates: 14, software_updates: 6, scripts_and_jobs: 9, remote_sessions: 3, reboots: 4 }] };
      return { rows: [] };
    },
  };
}

let server, base;

before(async () => {
  if (!express) return;
  const app = express();
  app.use((req, _res, next) => { req.scope = req.scope || require("@emha/stack-core/stack-scope").SYSTEM; next(); }); // Kundenkreis: unbeschränkt (ohne Riegel aus server.js)
  const requirePermission = (req, res, name) => {
    const have = String(req.get("x-perms") ?? "rmm.view,rmm.software.read").split(",");
    if (have.includes(name)) return true;
    res.status(403).json({ error: "Dafür fehlt das Recht." });
    return false;
  };
  require("./rmm/rmm-overview-routes").register(app, { pool: pool(), requirePermission, canViewHistory: (req) => req.get("x-history") !== "0" });
  app.use((err, _req, res, _next) => res.status(500).json({ error: err.message }));
  await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { if (server) await new Promise((r) => server.close(r)); });

async function get(path, headers = {}) {
  const r = await fetch(base + path, { headers });
  return { status: r.status, body: await r.json(), cache: r.headers.get("cache-control") };
}

const ROUTES = ["/api/rmm/patching", "/api/rmm/software", "/api/rmm/activity", "/api/rmm/actions-summary"];

test("ohne rmm.view: 403 auf allen vier Routen, ohne Abfrage", { skip: SKIP_ROUTES }, async () => {
  calls.length = 0;
  for (const p of ROUTES) assert.equal((await get(p, { "x-perms": "doku.write" })).status, 403, p);
  assert.equal(calls.length, 0);
});

test("ungültige Parameter: 400 mit deutscher Meldung, ohne Abfrage", { skip: SKIP_ROUTES }, async () => {
  calls.length = 0;
  const bad = [
    "/api/rmm/patching?limit=201", "/api/rmm/patching?limit=abc", "/api/rmm/patching?offset=-1", "/api/rmm/patching?status=x",
    "/api/rmm/patching?device=5", "/api/rmm/patching?customerId=7&device=%27", "/api/rmm/software?filter=x", "/api/rmm/activity?kind=x",
    "/api/rmm/activity?days=0", "/api/rmm/activity?days=91", "/api/rmm/activity?before=x", "/api/rmm/actions-summary?days=0",
    "/api/rmm/software?customerId=1&customerId=2",
  ];
  for (const p of bad) {
    const r = await get(p);
    assert.equal(r.status, 400, p);
    assert.match(r.body.error, /[a-zäöü]{3,}/, p);
  }
  assert.equal(calls.length, 0, "abgelehnt, bevor die Datenbank etwas sieht");
});

test("unbekanntes Gerät (oder eines anderen Kunden): 404", { skip: SKIP_ROUTES }, async () => {
  for (const p of ROUTES) {
    const r = await get(`${p}?customerId=7&device=99`);
    assert.equal(r.status, 404, p);
    assert.equal(r.body.error, "Gerät nicht gefunden.");
  }
  const r = await get("/api/rmm/patching?customerId=8&device=5");
  assert.equal(r.status, 404, "Gerät gehört einem anderen Kunden");
});

test("Antworten: Form auch ohne Daten, nie im Zwischenspeicher", { skip: SKIP_ROUTES }, async () => {
  const p = await get("/api/rmm/patching");
  assert.equal(p.status, 200);
  assert.deepEqual(p.body, { total: 0, counts: { pending: 0, installed: 0, failed: 0, rejected: 0, open: 0 }, categories: [], installedWindowDays: 90, rows: [] });
  assert.equal(p.cache, "no-store");
  const s = await get("/api/rmm/software");
  assert.deepEqual([s.status, s.body.level, s.body.total, s.body.rows], [200, "aggregate", 0, []]);
  const d = await get("/api/rmm/software?customerId=7&device=5");
  assert.deepEqual([d.status, d.body.level, d.body.hasAgent], [200, "device", false]);
  const a = await get("/api/rmm/activity?kind=all&customerId=7&device=5");
  assert.deepEqual(a.body, { rows: [], next: null });
  const c = await get("/api/rmm/actions-summary?days=30");
  assert.equal(c.status, 200);
  assert.deepEqual(
    [c.body.windowsUpdates, c.body.softwareUpdates, c.body.scriptsAndJobs, c.body.remoteSessions, c.body.reboots, c.body.days],
    [14, 6, 9, 3, 4, 30]);
});

test("Verlaufsrecht: changes wird verweigert, in „all“ weggelassen", { skip: SKIP_ROUTES }, async () => {
  const off = { "x-history": "0" };
  const denied = await get("/api/rmm/activity?kind=changes", off);
  assert.equal(denied.status, 403);
  assert.equal(denied.body.error, "Dafür fehlt das Recht.");
  calls.length = 0;
  assert.equal((await get("/api/rmm/activity?kind=all", off)).status, 200);
  assert.ok(!calls.some((c) => /FROM audit_log/.test(c.sql)), "ohne Recht wird der Verlauf nicht einmal gelesen");
  calls.length = 0;
  assert.equal((await get("/api/rmm/activity?kind=all")).status, 200);
  assert.ok(calls.some((c) => /FROM audit_log/.test(c.sql)));
});

test("Seitengröße und Versatz landen als Parameter in der Abfrage", { skip: SKIP_ROUTES }, async () => {
  calls.length = 0;
  await get("/api/rmm/patching?status=all&limit=30&offset=60");
  // Ohne Daten läuft nur die Zählung; die Seitenabfrage folgt erst mit Treffern (siehe Daten-Test).
  assert.ok(calls.length >= 2);
  calls.length = 0;
  await get("/api/rmm/software?program=Google%20Chrome&limit=10&offset=20");
  const c = calls[calls.length - 1];
  assert.ok(c.params.includes(10) && c.params.includes(20));
  assert.match(c.sql, /LIMIT \$\d+::int OFFSET \$\d+::int/);
});

test("Rechte wie heute: Softwarebestand nur mit rmm.software.read, alles andere mit rmm.view", { skip: SKIP_ROUTES }, async () => {
  const { RIGHTS } = require("./rmm/rmm-overview-routes");
  assert.deepEqual(RIGHTS, { patching: "rmm.view", software: "rmm.software.read", activity: "rmm.view", summary: "rmm.view" });
  calls.length = 0;
  const only = { "x-perms": "rmm.view" };
  for (const p of ["/api/rmm/software", "/api/rmm/software?customerId=7&device=5", "/api/rmm/software?program=Chrome"]) assert.equal((await get(p, only)).status, 403, p);
  assert.equal(calls.length, 0, "abgelehnt, bevor die Datenbank etwas sieht");
  for (const p of ["/api/rmm/patching", "/api/rmm/activity", "/api/rmm/actions-summary"]) assert.equal((await get(p, only)).status, 200, p);
  assert.equal((await get("/api/rmm/software", { "x-perms": "rmm.view,rmm.software.read" })).status, 200);
});

test("Rechte lassen sich je Route ändern (Option rights), ohne die übrigen zu berühren", { skip: SKIP_ROUTES }, async () => {
  const app = express();
  app.use((req, _res, next) => { req.scope = req.scope || require("@emha/stack-core/stack-scope").SYSTEM; next(); }); // Kundenkreis: unbeschränkt (ohne Riegel aus server.js)
  const requirePermission = (req, res, name) => {
    if (String(req.get("x-perms") ?? "").split(",").includes(name)) return true;
    res.status(403).json({ error: "Dafür fehlt das Recht." });
    return false;
  };
  require("./rmm/rmm-overview-routes").register(app, { pool: pool(), requirePermission, rights: { patching: "rmm.patch.approve" } });
  const srv = await new Promise((res) => { const s = app.listen(0, "127.0.0.1", () => res(s)); });
  try {
    const url = (p) => `http://127.0.0.1:${srv.address().port}${p}`;
    const status = async (p, perms) => (await fetch(url(p), { headers: { "x-perms": perms } })).status;
    assert.equal(await status("/api/rmm/patching", "rmm.view"), 403);
    assert.equal(await status("/api/rmm/patching", "rmm.patch.approve"), 200);
    assert.equal(await status("/api/rmm/software", "rmm.software.read"), 200);
    assert.equal(await status("/api/rmm/software", "rmm.view"), 403);
    assert.equal(await status("/api/rmm/activity", "rmm.view"), 200);
  } finally {
    await new Promise((res) => srv.close(res));
  }
});

test("Geräte-Ereignisse (P2 timeline): Art device mit rmm.view, ohne Recht 403 ohne Abfrage, auch in „all“", { skip: SKIP_ROUTES }, async () => {
  calls.length = 0;
  const d = await get("/api/rmm/activity?kind=device&customerId=7&device=5&days=all");
  assert.equal(d.status, 200);
  assert.deepEqual(d.body, { rows: [], next: null });
  assert.ok(calls.some((c) => /FROM rmm_device_events/.test(c.sql) && c.params.includes(7)), "Kundenbindung als Parameter");
  calls.length = 0;
  assert.equal((await get("/api/rmm/activity?kind=device", { "x-perms": "rmm.software.read" })).status, 403);
  assert.equal(calls.length, 0);
  calls.length = 0;
  await get("/api/rmm/activity?kind=all");
  assert.ok(calls.some((c) => /FROM rmm_device_events/.test(c.sql)));
  assert.equal((await get("/api/rmm/activity?customerId=7&device=99&kind=device")).status, 404, "fremdes Gerät");
});
