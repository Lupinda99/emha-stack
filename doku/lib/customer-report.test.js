// Kundenbericht (P10 monatsbericht): die RMM-Kennzahlen eines Kunden für einen Monat in der schmalen
// Form, die der Service Desk abruft — ohne Datenbank. Die Zahlen kommen aus dem vorhandenen
// RMM-Monatsbericht (rmm-monthly-report-routes.js buildMonthlyReport), hier wird nur verdichtet.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("doku"); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test } = require("node:test");
const assert = require("node:assert/strict");
const R = require("./rmm-monthly-report");
const CR = require("./customer-report");

test("berlinMonthBounds: echte Europe/Berlin-Mitternacht (Sommerzeit, Winterzeit, Umstellmonat)", () => {
  const sep = R.berlinMonthBounds("2026-09");
  assert.equal(sep.start.toISOString(), "2026-08-31T22:00:00.000Z");
  assert.equal(sep.end.toISOString(), "2026-09-30T22:00:00.000Z");
  const jan = R.berlinMonthBounds("2026-01");
  assert.equal(jan.start.toISOString(), "2025-12-31T23:00:00.000Z");
  assert.equal(jan.end.toISOString(), "2026-01-31T23:00:00.000Z");
  // Oktober 2026: Beginn Sommerzeit (UTC+2), Ende Winterzeit (UTC+1) — Umstellung am 25.10.
  const oct = R.berlinMonthBounds("2026-10");
  assert.equal(oct.start.toISOString(), "2026-09-30T22:00:00.000Z");
  assert.equal(oct.end.toISOString(), "2026-10-31T23:00:00.000Z");
  const dec = R.berlinMonthBounds("2026-12");
  assert.equal(dec.end.toISOString(), "2026-12-31T23:00:00.000Z");
  assert.equal(R.berlinMonthBounds("quatsch"), null);
  // Die bestehende UTC-Rechnung des RMM-Berichts bleibt unverändert (eigener Test dort).
  assert.equal(R.monthBounds("2026-09").start.toISOString(), "2026-09-01T00:00:00.000Z");
});

function fixtureReport(over = {}) {
  const dev = (open, failed, installedMonth) => ({ patches: { open, critical: open ? 1 : 0, failed, installedMonth } });
  return {
    customer: { id: 7, name: "Musterbau GmbH" },
    month: "2026-09", monthLabel: "September 2026",
    devices: { total: 4, online: 3, offline: 1, unknown: 0, list: [dev(0, 0, 5), dev(2, 1, 3), dev(0, 0, 4), dev(0, 0, 2)] },
    patching: { installedTotal: 14, openTotal: 2, criticalTotal: 1, failedTotal: 1 },
    alerts: { byMonthSeverity: { warning: 3, critical: 1 }, monthTotal: 4, byOpenSeverity: { warning: 1 }, openNow: 1, list: [] },
    backups: { jobs: [{ hostname: "SRV-1" }], total: 60, success: 55, warning: 3, failed: 2, rate: 97, problems: 1 },
    antivirus: { devices: [], counts: { devices: 4, protected: 3, noEffective: 1, outdated: 0, unknown: 0 }, threats: [{ open: true }, { open: false }, { open: false }] },
    ...over,
  };
}
const COVERAGE = { withAgent: 4, total: 5, exempt: 0, orphaned: 1 };
const OPEN_END = { total: 2, bySeverity: { critical: 1, warning: 1 } };

test("summarize: Patch-Compliance = Anteil der Geräte ohne ausstehende Updates, Backup, Virenschutz, Alarme", () => {
  const s = CR.summarize(fixtureReport(), { coverage: COVERAGE, alertsOpenAtEnd: OPEN_END });
  assert.equal(s.month, "2026-09");
  assert.equal(s.monthLabel, "September 2026");
  assert.deepEqual(s.devices, { total: 5, withAgent: 4, exempt: 0, orphaned: 1, agents: 4, online: 3, offline: 1, unknown: 0 });
  assert.deepEqual(s.patching, { devicesTotal: 4, devicesCompliant: 3, complianceRate: 75, installedMonth: 14, open: 2, critical: 1, failed: 1 });
  assert.deepEqual(s.backups, { jobs: 1, runs: 60, ok: 55, warning: 3, failed: 2, rate: 97, problems: 1 });
  assert.deepEqual(s.antivirus, { devices: 4, protected: 3, noEffective: 1, outdated: 0, unknown: 0, threatsMonth: 3, threatsOpen: 1 });
  assert.deepEqual(s.alerts, { openAtMonthEnd: 2, openedInMonth: 4, bySeverityOpen: { critical: 1, warning: 1 } });
});

test("summarize: Quellen, die fehlen oder ausfielen, werden null statt erfunden", () => {
  const s = CR.summarize(fixtureReport({ backups: null, antivirus: null }), { coverage: null, alertsOpenAtEnd: null });
  assert.equal(s.backups, null);
  assert.equal(s.antivirus, null);
  assert.deepEqual(s.devices, { total: null, withAgent: null, exempt: null, orphaned: null, agents: 4, online: 3, offline: 1, unknown: 0 });
  assert.deepEqual(s.alerts, { openAtMonthEnd: null, openedInMonth: 4, bySeverityOpen: {} });
});

test("summarize: ohne Agenten keine Compliance-Zahl (nicht 0 % und nicht 100 %)", () => {
  const s = CR.summarize(fixtureReport({ devices: { total: 0, online: 0, offline: 0, unknown: 0, list: [] }, patching: { installedTotal: 0, openTotal: 0, criticalTotal: 0, failedTotal: 0 } }), { coverage: { withAgent: 0, total: 0, exempt: 0, orphaned: 0 }, alertsOpenAtEnd: { total: 0, bySeverity: {} } });
  assert.equal(s.patching.complianceRate, null);
  assert.equal(s.patching.devicesTotal, 0);
});

test("summarize: Sicherheits-Grundschutz (Paket G2) mit Prozent, Stand und je Vorgabe den Gerätezahlen; ohne Vorgaben null", () => {
  const grundschutz = {
    checkedAt: "2026-10-02T03:45:00.000Z", checkedDay: "2026-10-02", percent: 87, ok: 40, deviation: 6, unknown: 12, high: 2, devices: 4, unknownAgent28: 9,
    rules: [{ kind: "forbidden_software", label: "Verbotene Software", ok: 3, deviation: 1, unknown: 0, severity: "high" }],
  };
  const s = CR.summarize(fixtureReport({ grundschutz }), { coverage: COVERAGE, alertsOpenAtEnd: OPEN_END });
  assert.deepEqual(s.grundschutz, {
    percent: 87, ok: 40, deviation: 6, unknown: 12, high: 2, devices: 4, checkedDay: "2026-10-02",
    rules: [{ kind: "forbidden_software", label: "Verbotene Software", ok: 3, deviation: 1, unknown: 0 }],
  });
  assert.equal(CR.summarize(fixtureReport(), { coverage: COVERAGE, alertsOpenAtEnd: OPEN_END }).grundschutz, null);
});

test("summarize: Backup ohne überwachte Jobs und Virenschutz ohne Zähler bleiben als leer erkennbar", () => {
  const s = CR.summarize(fixtureReport({ backups: { jobs: [], total: 0, success: 0, warning: 0, failed: 0, rate: null, problems: 0 }, antivirus: { devices: [], counts: null, threats: [] } }), { coverage: COVERAGE, alertsOpenAtEnd: OPEN_END });
  assert.deepEqual(s.backups, { jobs: 0, runs: 0, ok: 0, warning: 0, failed: 0, rate: null, problems: 0 });
  assert.equal(s.antivirus, null, "ohne überwachte Geräte kein Virenschutz-Block");
});

// --- Router ----------------------------------------------------------------------------------------
function req(over = {}) {
  const headers = { ...require("@emha/stack-core/service-auth-testkit").headers("customers", "doku"), ...(over.headers || {}) };
  return { method: "GET", path: "/monthly", query: { customer: "c-1", month: "2026-09" }, header: (n) => headers[n], ...over, headers: undefined };
}
function res() {
  const r = { statusCode: 200, body: undefined, ended: false };
  r.status = (c) => { r.statusCode = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  r.end = () => { r.ended = true; return r; };
  return r;
}
// Wie in routes/internal.js: centralCustomers.secretMatches = Dienst-Token (seit vf-w3b-auth kein Geheimnis).
const secretMatches = (r) => require("@emha/stack-core/service-auth").authenticateService(r, { app: "doku", allow: "*" }).ok;
function router(over = {}) {
  return CR.monthlyReportRouter({
    getPool: () => ({}),
    secret: "geheim",
    secretMatches,
    findLocalId: async (_pool, central) => (central === "c-1" ? 7 : null),
    buildReport: async () => fixtureReport(),
    coverageFor: async () => COVERAGE,
    alertsOpenAtEnd: async () => OPEN_END,
    now: () => Date.UTC(2026, 9, 5, 8, 0),
    ...over,
  });
}
async function call(mw, r = req()) {
  const out = res();
  let nexted = null;
  await mw(r, out, (err) => { nexted = err === undefined ? true : err; });
  return { out, nexted };
}

test("Router: Fremdes passiert (next), Geheimnis falsch/fehlend/leer = 404, nie 403", () => require("@emha/stack-core/service-auth-testkit").without("doku", async () => {
  assert.equal((await call(router(), req({ method: "POST" }))).nexted, true);
  assert.equal((await call(router(), req({ path: "/anderes" }))).nexted, true);
  const falsch = await call(router(), req({ headers: { "X-Internal-Auth": "falsch" } }));
  assert.equal(falsch.out.statusCode, 404);
  assert.equal(falsch.out.ended, true);
  assert.equal((await call(router(), req({ headers: { "X-Internal-Auth": "" } }))).out.statusCode, 404);
  assert.equal((await call(router({ secret: "" }), req({ headers: { "X-Internal-Auth": "" } }))).out.statusCode, 404, "fail-closed");
}));

test("Router: unbekannter oder fehlender Kunde = 404, ungültiger oder zukünftiger Monat = 400", async () => {
  assert.equal((await call(router(), req({ query: { customer: "unbekannt", month: "2026-09" } }))).out.statusCode, 404);
  assert.equal((await call(router(), req({ query: { month: "2026-09" } }))).out.statusCode, 404);
  assert.equal((await call(router(), req({ query: { customer: "c-1", month: "quatsch" } }))).out.statusCode, 400);
  assert.equal((await call(router(), req({ query: { customer: "c-1" } }))).out.statusCode, 400);
  assert.equal((await call(router(), req({ query: { customer: "c-1", month: "2026-11" } }))).out.statusCode, 400, "Zukunft");
  assert.equal((await call(router(), req({ query: { customer: "c-1", month: "2026-10" } }))).out.statusCode, 200, "laufender Monat ist erlaubt");
});

test("Router: Erfolg liefert die Kundenzusammenfassung mit der zentralen Kennung, der Bericht bekommt Berlin-Grenzen", async () => {
  let seen = null;
  const { out } = await call(router({ buildReport: async (_db, id, month, opts) => { seen = { id, month, opts }; return fixtureReport(); } }));
  assert.equal(out.statusCode, 200);
  assert.equal(out.body.customer.centralId, "c-1");
  assert.equal(out.body.customer.name, "Musterbau GmbH");
  assert.equal(out.body.patching.complianceRate, 75);
  assert.equal(out.body.from, "2026-08-31T22:00:00.000Z");
  assert.equal(out.body.to, "2026-09-30T22:00:00.000Z");
  assert.equal(seen.id, 7, "nur der Kunde zur zentralen Kennung");
  assert.equal(seen.opts.bounds.start.toISOString(), "2026-08-31T22:00:00.000Z");
});

test("Router: ein Kunde, der zwischenzeitlich verschwand (Bericht null) ist 404; Fehler gehen an next(err)", async () => {
  assert.equal((await call(router({ buildReport: async () => null }))).out.statusCode, 404);
  const boom = new Error("kaputt");
  assert.equal((await call(router({ buildReport: async () => { throw boom; } }))).nexted, boom);
});

test("Router: ausgefallene Nebenquellen (Abdeckung, Alarme am Monatsende) lassen den Bericht stehen", async () => {
  const { out } = await call(router({ coverageFor: async () => { throw new Error("x"); }, alertsOpenAtEnd: async () => { throw new Error("y"); } }));
  assert.equal(out.statusCode, 200);
  assert.equal(out.body.devices.total, null);
  assert.equal(out.body.alerts.openAtMonthEnd, null);
});
