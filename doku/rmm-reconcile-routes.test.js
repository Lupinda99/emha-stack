// RMM › Abgleich (Paket P6), Routen ohne Datenbank: Rechte (403 vor jeder Abfrage), Prüfung der
// Eingaben (400 vor jeder Abfrage) und die Form der Lese-Antwort. Die Regeln selbst (gleicher Kunde,
// Quarantäne, doppelt verknüpft, Gerät aus Agent, Ausnahme, Konflikt) prüft rmm-reconcile-db.test.js.
"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
// express liegt nur im Image (npm ci), nicht im nackten node-Image des CI-Schritts „doku: node --test".
let express = null;
try { express = require("express"); } catch { /* ohne node_modules */ }
const SKIP = express ? false : "express fehlt (nacktes node-Image) — läuft im stack-doku-Schritt";

const calls = [];
function pool() {
  const query = async (sql, params) => {
    calls.push({ sql, params });
    return { rows: [], rowCount: 0 };
  };
  return { query, connect: async () => ({ query, release() {} }) };
}

let server, base;
before(async () => {
  if (!express) return;
  const app = express();
  app.use((req, _res, next) => { req.scope = req.scope || require("@emha/stack-core/stack-scope").SYSTEM; next(); }); // Kundenkreis: unbeschränkt (ohne Riegel aus server.js)
  app.use(express.json());
  const perms = (req) => String(req.get("x-perms") ?? "rmm.view,rmm.agent.link").split(",");
  const requirePermission = (req, res, name) => {
    if (perms(req).includes(name)) return true;
    res.status(403).json({ error: "Dafür fehlt das Recht." });
    return false;
  };
  require("./rmm/rmm-reconcile-routes").register(app, {
    pool: pool(), requirePermission, hasPermission: (req, name) => perms(req).includes(name),
    logAudit: async () => {}, currentUser: () => "tester@example.test",
  });
  app.use((err, _req, res, _next) => res.status(500).json({ error: err.message }));
  await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { if (server) await new Promise((r) => server.close(r)); });

async function call(method, path, body, headers = {}) {
  const r = await fetch(base + path, {
    method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, body: await r.json().catch(() => null) };
}

const WRITES = [
  ["POST", "/api/rmm/agents/5/link", { deviceKey: "g3" }],
  ["POST", "/api/rmm/agents/5/create-device", {}],
  ["POST", "/api/rmm/agents/5/conflict/keep", {}],
  ["POST", "/api/rmm/devices/g3/rmm-exempt", { exempt: true, reason: "Messrechner ohne Netz" }],
];

test("Lesen ohne rmm.view: 403 ohne Abfrage", { skip: SKIP }, async () => {
  calls.length = 0;
  const r = await call("GET", "/api/rmm/reconcile", undefined, { "x-perms": "doku.write" });
  assert.equal(r.status, 403);
  assert.equal(calls.length, 0);
});

test("Schreiben nur mit rmm.agent.link (rmm-operator, Admin) — nur lesend: 403 ohne Abfrage", { skip: SKIP }, async () => {
  calls.length = 0;
  for (const [m, p, b] of WRITES) {
    const r = await call(m, p, b, { "x-perms": "rmm.view" });
    assert.equal(r.status, 403, p);
  }
  assert.equal(calls.length, 0, "abgelehnt, bevor die Datenbank etwas sieht");
});

test("ungültige Eingaben: 400 mit deutscher Meldung, ohne Abfrage", { skip: SKIP }, async () => {
  calls.length = 0;
  const bad = [
    ["GET", "/api/rmm/reconcile?customerId=abc"],
    ["GET", "/api/rmm/reconcile?customerId=1&customerId=2"],
    ["POST", "/api/rmm/agents/x/link", { deviceKey: "g3" }],
    ["POST", "/api/rmm/agents/0/link", { deviceKey: "g3" }],
    ["POST", "/api/rmm/agents/5/link", {}],
    ["POST", "/api/rmm/agents/5/link", { deviceKey: "r3" }],
    ["POST", "/api/rmm/agents/5/link", { deviceKey: "g3;--" }],
    ["POST", "/api/rmm/agents/abc/create-device", {}],
    ["POST", "/api/rmm/agents/-1/conflict/keep", {}],
    ["POST", "/api/rmm/devices/r3/rmm-exempt", { exempt: true, reason: "Grund genug" }],
    ["POST", "/api/rmm/devices/g3/rmm-exempt", { exempt: "ja", reason: "Grund genug" }],
    ["POST", "/api/rmm/devices/g3/rmm-exempt", { exempt: true }],
    ["POST", "/api/rmm/devices/g3/rmm-exempt", { exempt: true, reason: "  x " }],
    ["POST", "/api/rmm/devices/g3/rmm-exempt", { exempt: true, reason: "x".repeat(301) }],
  ];
  for (const [m, p, b] of bad) {
    const r = await call(m, p, b);
    assert.equal(r.status, 400, `${m} ${p} ${JSON.stringify(b)}`);
    assert.match(r.body.error, /[a-zäöü]{3,}/, p);
  }
  assert.equal(calls.length, 0);
});

test("Schrankgerät: eigene Meldung statt „ungültig“", { skip: SKIP }, async () => {
  const r = await call("POST", "/api/rmm/agents/5/link", { deviceKey: "r3" });
  assert.match(r.body.error, /Schrankger/);
});

test("Lesen: Listen, Zähler und Rechte für die Knöpfe; unbekannter Kunde 404", { skip: SKIP }, async () => {
  const r = await call("GET", "/api/rmm/reconcile");
  assert.equal(r.status, 200);
  for (const k of ["unlinked", "orphaned", "exempt", "conflicts", "customers"]) assert.ok(Array.isArray(r.body[k]), k);
  assert.deepEqual(r.body.counts, { unlinked: 0, orphaned: 0, exempt: 0, conflicts: 0 });
  assert.deepEqual(r.body.rights, { edit: true, enroll: false, merge: false });
  const ro = await call("GET", "/api/rmm/reconcile", undefined, { "x-perms": "rmm.view" });
  assert.equal(ro.body.rights.edit, false);
  // Das Pool-Double kennt keinen Kunden: ein Filter auf einen Kunden ist 404, nie ein 500.
  assert.equal((await call("GET", "/api/rmm/reconcile?customerId=7")).status, 404);
});

test("Agent und Gerät, die es nicht gibt: 404", { skip: SKIP }, async () => {
  assert.equal((await call("POST", "/api/rmm/agents/5/link", { deviceKey: "g3" })).status, 404);
  assert.equal((await call("POST", "/api/rmm/agents/5/create-device", {})).status, 404);
  assert.equal((await call("POST", "/api/rmm/agents/5/conflict/keep", {})).status, 404);
  assert.equal((await call("POST", "/api/rmm/devices/g3/rmm-exempt", { exempt: true, reason: "Messrechner" })).status, 404);
});
