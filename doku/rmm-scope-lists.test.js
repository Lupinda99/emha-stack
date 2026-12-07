// Kundenkreis in den RMM-Listen (Rechte je Kunde, Spec 3.1/4.1, Paket P2) — ohne Datenbank.
//
// Die Handler werden mit einem nachgebauten Pool aufgerufen, der jede Abfrage mitschreibt. Geprüft wird:
//   - beschränkt (Kunde 1 sichtbar): die Abfragen der Listen tragen den Kreis (`IN (1)`), ein fremder
//     Kunde im Rumpf/Filter bekommt dieselbe 404 wie ein unbekannter, Sammelaktionen mit fremdem Ziel
//     werden als Ganzes abgelehnt, globale Einträge ändern nur Unbeschränkte;
//   - unbeschränkt (SYSTEM): keine Abfrage trägt einen Kreis — der SQL-Text ist wie vor dem Umbau.
// Was das NICHT beweist: dass Postgres mit echten Zeilen von Kunde B nichts zurückgibt (dafür braucht
// es die DB-Tests mit TEST_DB=1) und dass JEDE Abfrage des Handlers gefiltert ist — der Test sieht nur
// die Abfragen, die mit leeren Ergebnissen durchlaufen werden.
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { Scope, SYSTEM, ScopeDeniedError } = require("@emha/stack-core/stack-scope");
const rmmScope = require("./lib/rmm-scope");
const { alive, aliveOrGlobal } = require("./lib/alive-customer");

const restricted = () => new Scope({ all: false, localIds: new Set([1]), mode: "on", user: "techniker" });
const empty = () => new Scope({ all: false, localIds: new Set(), mode: "on", user: "leer" });

function fakePool(answer = () => null) {
  const queries = [];
  const pool = {
    queries,
    async query(sql, params = []) {
      const text = typeof sql === "string" ? sql : sql.text;
      queries.push({ text, params });
      const rows = answer(text, params) || [];
      return { rows, rowCount: rows.length };
    },
    async connect() {
      return { query: pool.query, release() {} };
    },
  };
  return pool;
}

function fakeApp() {
  const handlers = {};
  const app = new Proxy({}, {
    get: (_t, m) => (p, ...hs) => { handlers[`${String(m).toUpperCase()} ${p}`] = hs[hs.length - 1]; },
  });
  return { app, handlers };
}

function fakeRes() {
  const r = {
    code: 200, body: undefined, headers: {},
    status(c) { r.code = c; return r; },
    json(b) { r.body = b; return r; },
    send(b) { r.body = b; return r; },
    end() { return r; },
    set(k, v) { r.headers[k] = v; return r; },
    setHeader(k, v) { r.headers[k] = v; return r; },
    type() { return r; },
  };
  return r;
}

const deps = (pool) => ({
  pool, requirePermission: () => true, hasPermission: () => true,
  logAudit: async () => {}, currentUser: () => "tester",
});

async function call(mod, key, { scope, query = {}, body = {}, params = {}, answer } = {}) {
  const pool = fakePool(answer);
  const { app, handlers } = fakeApp();
  const m = require(mod);
  (typeof m === "function" ? m : m.register)(app, deps(pool));
  const h = handlers[key];
  assert.ok(h, `Route ${key} fehlt in ${mod}`);
  const res = fakeRes();
  let error = null;
  try {
    await h({ scope, query, body, params, header: () => "", headers: {} }, res);
  } catch (err) {
    error = err;
  }
  return { res, error, queries: pool.queries.map((q) => q.text) };
}

const scoped = (queries) => queries.some((q) => /\bIN \(1\)/.test(q));
const unscoped = (queries) => !queries.some((q) => /\bIN \(1\)|\bFALSE\b/.test(q));

// --- Bausteine ---------------------------------------------------------------------------------

test("alive(): beschränkt hängt den Kreis an, leerer Kreis = FALSE, SYSTEM unverändert", () => {
  assert.match(alive("a.customer_id", restricted()), /AND a\.customer_id IN \(1\)\)$/);
  assert.match(alive("a.customer_id", empty()), /AND FALSE\)$/);
  assert.match(aliveOrGlobal("a.customer_id", restricted()), /^\(a\.customer_id IS NULL OR \(/);
  assert.doesNotMatch(alive("a.customer_id", SYSTEM), /IN \(1\)|FALSE/);
});

test("rmm-scope: allows/requireUnrestricted/requireRows (ganz oder gar nicht)", async () => {
  const sc = restricted();
  assert.equal(rmmScope.allows(sc, 1), true);
  assert.equal(rmmScope.allows(sc, 2), false);
  assert.equal(rmmScope.allows(sc, null), false, "global = nur Unbeschränkte");
  assert.equal(rmmScope.allows(SYSTEM, null), true);
  assert.throws(() => rmmScope.requireUnrestricted(sc), ScopeDeniedError);
  assert.throws(() => rmmScope.scopeOf({}), /Kundenkreis fehlt/);

  const db = (rows) => fakePool(() => rows);
  await rmmScope.requireRows(sc, db([{ customer_id: 1 }]), "rmm_agents", [5]);
  await assert.rejects(rmmScope.requireRows(sc, db([{ customer_id: 1 }, { customer_id: 2 }]), "rmm_agents", [5, 6]), ScopeDeniedError);
  await assert.rejects(rmmScope.requireRows(sc, db([{ customer_id: null }]), "rmm_device_groups", [3]), ScopeDeniedError);
  await rmmScope.requireRows(sc, db([{ customer_id: null }]), "rmm_device_groups", [3], { allowGlobal: true });
  const none = db([]);
  await rmmScope.requireRows(SYSTEM, none, "rmm_agents", [5]);
  assert.equal(none.queries.length, 0, "unbeschränkt: keine Abfrage");
  await assert.rejects(rmmScope.requireRows(sc, none, "users", [1]), /unbekannte Tabelle/);
});

test("scopeHealth: beschränkt nur Geräte und Karten sichtbarer Kunden, SYSTEM dasselbe Objekt", () => {
  const { scopeHealth } = require("./lib/rmm-health");
  const map = (o) => new Map(Object.entries(o).map(([k, v]) => [Number(k), v]));
  const health = {
    items: [{ id: 10, customerId: 1 }, { id: 20, customerId: 2 }],
    names: map({ 1: "A", 2: "B" }), agents: map({ 1: [], 2: [] }), alerts: map({ 1: [], 2: [] }),
    docDevices: map({}), inventory: map({}), patchUnits: map({}), swUnits: map({}),
  };
  assert.equal(scopeHealth(health, SYSTEM), health);
  const out = scopeHealth(health, restricted());
  assert.deepEqual(out.items.map((i) => i.id), [10]);
  assert.deepEqual([...out.names.keys()], [1]);
});

test("Bibliotheksfunktionen verlangen den Kreis (Aufruf ohne wirft)", async () => {
  const pool = fakePool();
  await assert.rejects(require("./lib/rmm-fleet").loadFleet(pool, {}), TypeError);
  await assert.rejects(require("./lib/rmm-health").loadFlaggedFleet(pool, {}), TypeError);
  await assert.rejects(require("./lib/rmm-hold").listHolds(pool, {}), TypeError);
  await assert.rejects(require("./lib/rmm-overview-data").resolveScope(pool, { customerId: 1 }), TypeError);
});

// --- Listen: beschränkt gefiltert, unbeschränkt unverändert -------------------------------------

const LISTS = [
  ["./rmm/jobs-routes", "GET /api/rmm/jobs"],
  ["./rmm/jobs-routes", "GET /api/rmm/job-runs"],
  ["./rmm/patch-routes", "GET /api/rmm/patches"],
  ["./rmm/patch-routes", "GET /api/rmm/patches/brake"],
  ["./rmm/software-inventory", "GET /api/rmm/software-inventory"],
  ["./rmm/software-inventory", "GET /api/rmm/vulnerabilities"],
  ["./rmm/software-routes", "GET /api/rmm/software-catalog"],
  ["./rmm/swupdate-routes", "GET /api/rmm/swupdates/summary"],
  ["./rmm/av-routes", "GET /api/rmm/av/summary"],
  ["./rmm/backup-routes", "GET /api/rmm/backups/summary"],
  ["./rmm/automation-routes", "GET /api/rmm/automation/rules"],
  ["./rmm/notification-routes", "GET /api/rmm/notification-log"],
  ["./rmm/policy-routes", "GET /api/rmm/policies"],
  ["./rmm/rmm-report", "GET /api/rmm/compliance"],
  ["./incident-routes", "GET /api/rmm/incidents"],
  ["./hold-routes", "GET /api/rmm/holds"],
];

for (const [mod, key] of LISTS) {
  test(`${key}: beschränkt mit Kreis, unbeschränkt ohne`, async () => {
    const r = await call(mod, key, { scope: restricted() });
    assert.equal(r.error, null, r.error && r.error.stack);
    assert.ok(scoped(r.queries), `keine Abfrage mit Kreis:\n${r.queries.join("\n---\n")}`);
    const u = await call(mod, key, { scope: SYSTEM });
    assert.equal(u.error, null, u.error && u.error.stack);
    assert.ok(unscoped(u.queries), "unbeschränkt darf kein Kreis im SQL stehen");
  });
}

test("ohne req.scope (Riegel fehlt): Listen werfen statt alles zu liefern", async () => {
  const r = await call("./rmm/jobs-routes", "GET /api/rmm/jobs", { scope: undefined });
  assert.match(String(r.error && r.error.message), /Kundenkreis fehlt/);
});

// --- Fremder Kunde = unbekannter Kunde (eine 404-Form) -------------------------------------------

test("?customerId= eines fremden Kunden: dieselbe 404 wie ein unbekannter", async () => {
  for (const [mod, key, where] of [
    ["./rmm/swupdate-routes", "GET /api/rmm/swupdates", "query"],
    ["./rmm/av-routes", "GET /api/rmm/av", "query"],
    ["./rmm/backup-routes", "GET /api/rmm/backups", "query"],
    ["./rmm/rmm-admin-routes", "GET /api/rmm/admin/summary", "query"],
  ]) {
    // Kunde 2 existiert (der Pool kennt jeden Kunden), Kunde 99 nicht; beschränkt sieht nur Kunde 1.
    const answer = (sql, params) => (/FROM customers WHERE id = \$1/.test(sql) && params[0] === 2 && !/IN \(1\)/.test(sql) ? [{ id: 2, name: "B" }] : []);
    const foreign = await call(mod, key, { scope: restricted(), [where]: { customerId: "2" }, answer });
    const unknown = await call(mod, key, { scope: restricted(), [where]: { customerId: "99" }, answer });
    assert.equal(foreign.res.code, 404, `${key} fremd`);
    assert.deepEqual([foreign.res.code, foreign.res.body], [unknown.res.code, unknown.res.body], key);
  }
});

test("Kunde im Rumpf: fremder Kunde wie unbekannt, „für alle Kunden“ nur Unbeschränkte", async () => {
  const sc = restricted();
  const prev = await call("./rmm/jobs-routes", "POST /api/rmm/jobs/preview-targets", { scope: sc, body: { customerId: 2, target: { customerId: 2 } } });
  assert.deepEqual([prev.res.code, prev.res.body], [404, { error: "Kunde nicht gefunden." }]);
  const global = await call("./rmm/jobs-routes", "POST /api/rmm/jobs/preview-targets", { scope: sc, body: { target: { agentIds: [1] } } });
  assert.deepEqual([global.res.code, global.res.body], [404, { error: "Kunde nicht gefunden." }]);
  const quick = await call("./rmm/patch-routes", "POST /api/rmm/patches/quick-approve", { scope: sc, body: { customerId: 2 } });
  assert.deepEqual([quick.res.code, quick.res.body], [404, { error: "Kunde nicht gefunden." }]);
  assert.equal(quick.queries.length, 0, "abgelehnt vor jeder Abfrage");
  const dry = await call("./rmm/automation-routes", "POST /api/rmm/automation/dry-run", { scope: sc, body: { trigger: { event: "alert.opened" } } });
  assert.ok([400, 404].includes(dry.res.code), `Trockenlauf ohne Kunden: ${dry.res.code}`); // ungültige Regel 400, sonst 404
  assert.ok(!dry.queries.some((q) => /rmm_automation_events|FROM rmm_events/.test(q)), "keine Ereignisse fremder Kunden gelesen");
});

test("Sammelaktion mit EINEM fremden Ziel: ganze Anfrage abgelehnt", async () => {
  const answer = (sql) => (/SELECT DISTINCT customer_id FROM rmm_agents/.test(sql) ? [{ customer_id: 1 }, { customer_id: 2 }] : []);
  const r = await call("./rmm/patch-routes", "POST /api/rmm/patches/:updateId/install", {
    scope: restricted(), params: { updateId: "11111111-2222-3333-4444-555555555555" }, body: { agentIds: [5, 6] }, answer,
  });
  assert.ok(r.error instanceof ScopeDeniedError, "ScopeDeniedError → 404 über scopes.errorHandler()");
  assert.ok(!r.queries.some((q) => /INSERT|UPDATE/.test(q)), "nichts geschrieben");
});

test("globale Einträge: lesen ja, ändern nur Unbeschränkte", async () => {
  const sc = restricted();
  const brake = await call("./rmm/patch-routes", "POST /api/rmm/patches/brake", { scope: sc, body: { stop: true } });
  assert.ok(brake.error instanceof ScopeDeniedError);
  const plan = await call("./rmm/oncall-routes", "POST /api/rmm/oncall-plans", { scope: sc, body: { name: "x" } });
  assert.ok(plan.error instanceof ScopeDeniedError);
  const versions = await call("./rmm/commands", "PUT /api/rmm/agent-versions", { scope: sc, body: { minimum_version: "1.0.0" } });
  assert.ok(versions.error instanceof ScopeDeniedError);
  const cpe = await call("./rmm/software-inventory", "PUT /api/rmm/software-cpe", { scope: sc, body: { key: "x", ignore: true } });
  assert.ok(cpe.error instanceof ScopeDeniedError);
  // Notification-Regel für alle Kunden: sichtbar (Liste mit sqlOrGlobal), ändern → 403.
  const rule = { id: 4, customer_id: null, name: "global", channel: "email" };
  const del = await call("./rmm/notification-routes", "DELETE /api/rmm/notification-rules/:id", {
    scope: sc, params: { id: "4" }, answer: (q) => (/FROM rmm_notification_rules WHERE id/.test(q) ? [rule] : []),
  });
  assert.equal(del.res.code, 403);
  assert.ok(!del.queries.some((q) => /DELETE/.test(q)));
});

test("unbeschränkt: Rumpf ohne Kunden und globale Aktionen wie bisher", async () => {
  const brake = await call("./rmm/patch-routes", "POST /api/rmm/patches/brake", { scope: SYSTEM, body: { stop: false } });
  assert.equal(brake.error, null, brake.error && brake.error.stack);
  assert.equal(brake.res.code, 200);
});

test("Fernsteuerungsoberfläche (MeshCentral zeigt alle Kunden): beschränkt gesperrt, ohne Riegel wie bisher", async () => {
  const { app, handlers } = fakeApp();
  require("./rmm/remote-routes").register(app, { ...deps(fakePool()), isAdminReq: () => false, mesh: {}, meshUsers: {} });
  const gate = handlers["GET /api/remote/gate"];
  const req = (scope) => ({ scope, header: (n) => (n === "X-Authentik-Username" ? "t" : n === "X-Forwarded-Uri" ? "/x" : undefined) });
  const a = fakeRes(); await gate(req(restricted()), a);
  const b = fakeRes(); await gate(req(SYSTEM), b);
  const c = fakeRes(); await gate(req(undefined), c);
  assert.deepEqual([a.code, b.code, c.code], [403, 204, 204]);
});
