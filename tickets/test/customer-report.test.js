// Der eine Kundenbericht (P10 monatsbericht): Fan-out an status/doku/CSAT mit gemockten Quellen
// (voll / degraded / leer), Fristen aus Verträgen und doku, PDF mit allen Abschnitten, Management-CSV
// und die HTTP-Routen. Die Quellen selbst (status, doku) testen ihre eigenen Routen.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["customers", "settings"] }); // Dienst-Schlüssel (vf-w3b-auth); Kundenstamm/settings wie früher nur, wenn die Datei ihr Geheimnis setzte
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { SYSTEM } = require("@emha/stack-core/stack-scope"); // Bausteine direkt: Kundenkreis ausdrücklich „alle“
const fs = require("fs");
const os = require("os");
const path = require("path");
const PDFDocument = require("pdfkit");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-kundenbericht-"));
process.env.INTERNAL_SECRET = "test";
process.env.BRAND_NAME = "Beispiel IT";
delete process.env.TICKETS_SMTP_HOST;
require("@emha/stack-core/service-auth-testkit").off("tickets", "settings");

const MR = require("../lib/monthly-report");
const CR = require("../lib/customer-report");
const RS = require("../lib/report-sources");
const pdf = require("../lib/monthly-report-pdf");
const permissions = require("../lib/permissions");
const { openDb, migrate, getDb } = require("../lib/db");
const { createApp } = require("../server");

const T = (iso) => Date.parse(iso);
const NOW = T("2026-10-05T08:00:00Z");
const CENTRAL = "aaaaaaaa-0000-4000-8000-000000000001";

// --- Fixtures ----------------------------------------------------------------------------------------
const AVAIL = {
  customer: { centralId: CENTRAL, name: "Musterbau GmbH" }, month: "2026-09", from: "2026-08-31T22:00:00.000Z", to: "2026-09-30T22:00:00.000Z",
  monitors: [
    { id: 1, name: "Website", kind: "http", availabilityPercent: 99.5, incidents: 1, downMinutes: 30, longestMinutes: 30 },
    { id: 2, name: "Mailserver", kind: "smtp", availabilityPercent: 99.9, incidents: 1, downMinutes: 15, longestMinutes: 15 },
  ],
  total: { monitors: 2, availabilityPercent: 99.7, incidents: 2, downMinutes: 45 },
};
const SECURITY = {
  customer: { centralId: CENTRAL, name: "Musterbau GmbH" }, month: "2026-09", monthLabel: "September 2026",
  devices: { total: 5, withAgent: 4, exempt: 0, orphaned: 1, agents: 4, online: 3, offline: 1, unknown: 0 },
  patching: { devicesTotal: 4, devicesCompliant: 3, complianceRate: 75, installedMonth: 14, open: 2, critical: 1, failed: 1 },
  backups: { jobs: 2, runs: 60, ok: 55, warning: 3, failed: 2, rate: 97, problems: 1 },
  antivirus: { devices: 4, protected: 3, noEffective: 1, outdated: 0, unknown: 0, threatsMonth: 2, threatsOpen: 1 },
  alerts: { openAtMonthEnd: 2, openedInMonth: 4, bySeverityOpen: { critical: 1, warning: 1 } },
  // Paket G2: Abschnitt Sicherheits-Grundschutz (doku lib/compliance-store.js reportSection).
  grundschutz: {
    percent: 87, ok: 40, deviation: 6, unknown: 12, high: 2, devices: 4, checkedDay: "2026-10-02",
    rules: [{ kind: "forbidden_software", label: "Verbotene Software", ok: 3, deviation: 1, unknown: 0 }, { kind: "smb1_disabled", label: "SMBv1 aus", ok: 0, deviation: 0, unknown: 4 }],
  },
};
const DEADLINES = {
  items: [
    { kind: "license", title: "Microsoft 365 Business (Lizenz)", due: "2026-10-20", daysLeft: 15, url: "https://doku.example/#/x", severity: "warning" },
    { kind: "warranty", title: "Garantie SRV-FILE01", due: "2026-10-01", daysLeft: -4, url: "https://doku.example/#/y", severity: "critical" },
    { kind: "domain", title: "Domain muster.example", due: "2026-12-30", daysLeft: 86, url: null, severity: "info" },
  ],
};
const CSAT = { average: 4.6, answered: 5, requested: 8, responseRate: 62.5, distribution: { 5: 3, 4: 1, 3: 1 } };

function okSources(over = {}) {
  const calls = [];
  const s = {
    calls,
    availability: async (central, month) => { calls.push(["availability", central, month]); return { available: true, ...AVAIL }; },
    security: async (central, month) => { calls.push(["security", central, month]); return { available: true, ...SECURITY }; },
    deadlines: async (central, days) => { calls.push(["deadlines", central, days]); return { available: true, items: RS.normalizeDeadlines(DEADLINES, { days, today: "2026-10-05" }) }; },
    csat: async (args) => { calls.push(["csat", args.customerId, args.from, args.to]); return { available: true, ...CSAT }; },
    ...over,
  };
  return s;
}
const DOWN = { available: false, reason: "nicht-erreichbar" };

function seedDb() {
  const db = openDb(":memory:");
  migrate(db);
  db.prepare("INSERT INTO customers (id, name, contact_name, central_id, form_enabled, created_at) VALUES (10, 'Musterbau GmbH', 'Frau Muster', ?, 0, 0)").run(CENTRAL);
  db.prepare(
    `INSERT INTO contracts (id, customer_id, name, kind, period, period_start, hours_included, hourly_rate, renews_at, active, created_at)
     VALUES (1, 10, 'Stundenpaket', 'stundenpaket', 'monat', '2026-01-01', 10, 100, '2026-10-25', 1, 0)`
  ).run();
  db.prepare(
    `INSERT INTO contracts (id, customer_id, name, kind, period, period_start, hours_included, hourly_rate, renews_at, active, created_at)
     VALUES (2, 10, 'Flatrate Alt', 'flatrate', 'monat', '2025-01-01', 0, 0, '2026-09-20', 1, 0)`
  ).run();
  db.prepare(
    `INSERT INTO contracts (id, customer_id, name, kind, period, period_start, hours_included, hourly_rate, renews_at, active, created_at)
     VALUES (3, 10, 'Beendet', 'flatrate', 'monat', '2024-01-01', 0, 0, '2026-10-10', 0, 0)`
  ).run();
  db.prepare(
    `INSERT INTO contracts (id, customer_id, name, kind, period, period_start, hours_included, hourly_rate, renews_at, active, created_at)
     VALUES (4, 10, 'Weit weg', 'flatrate', 'monat', '2026-01-01', 0, 0, '2027-06-01', 1, 0)`
  ).run();
  db.prepare("INSERT INTO users_seen (username, name, email, last_seen_at) VALUES ('a.schmidt', 'Anna Schmidt', 'a@example', 0)").run();
  db.prepare(
    `INSERT INTO tickets (id, number, customer_id, contract_id, title, status, priority, category, source, created_at, updated_at, first_response_at, resolved_at, sla_response_due_at, sla_resolve_due_at, public_token)
     VALUES (1, 1001, 10, 1, 'Drucker', 'geloest', 'normal', 'Störung', 'intern', ?, ?, ?, ?, ?, ?, 'tok1')`
  ).run(T("2026-09-05T08:00:00Z"), T("2026-09-05T12:00:00Z"), T("2026-09-05T09:00:00Z"), T("2026-09-05T12:00:00Z"), T("2026-09-05T16:00:00Z"), T("2026-09-08T08:00:00Z"));
  db.prepare("INSERT INTO time_entries (ticket_id, customer_id, contract_id, author, minutes, billable, activity_type, description, worked_on, created_at) VALUES (1, 10, 1, 'a.schmidt', 90, 1, 'AZ0', 'Vor Ort', '2026-09-05', 0)").run();
  return db;
}

// --- Fristen aus Verträgen -----------------------------------------------------------------------------
test("contractDeadlines: aktive Verträge mit Ablauf in den nächsten 90 Tagen oder überfällig, Wort statt nur Zahl, sortiert", () => {
  const db = seedDb();
  const report = MR.buildMonthlyReport(db, 10, "2026-09", { scope: SYSTEM, now: NOW });
  const items = CR.contractDeadlines(report.contracts, "2026-10-05", 90);
  assert.deepEqual(items.map((i) => i.title), ["Flatrate Alt", "Stundenpaket"], "überfällig zuerst; inaktiv und weit entfernt fehlen");
  assert.deepEqual(items.map((i) => i.daysLeft), [-15, 20]);
  assert.equal(items[0].kind, "contract");
  assert.equal(items[0].due, "2026-09-20");
  assert.equal(items[0].severity, "critical", "überfällig");
  assert.equal(items[1].severity, "warning", "unter 30 Tagen");
});

// --- Abgleich der Fristen-Signatur (P17) --------------------------------------------------------------
test("normalizeDeadlines: Normalform {kind,title,due,daysLeft,url,severity}, Hüllen-Varianten, Müll fliegt raus", () => {
  const today = "2026-10-05";
  const a = RS.normalizeDeadlines(DEADLINES, { days: 90, today });
  assert.deepEqual(a.map((i) => i.title), ["Garantie SRV-FILE01", "Microsoft 365 Business (Lizenz)", "Domain muster.example"], "nach Fälligkeit");
  assert.deepEqual(Object.keys(a[0]).sort(), ["daysLeft", "due", "kind", "severity", "title", "url"]);
  // Hülle als Liste oder unter deadlines
  assert.equal(RS.normalizeDeadlines(DEADLINES.items, { days: 90, today }).length, 3);
  assert.equal(RS.normalizeDeadlines({ deadlines: DEADLINES.items }, { days: 90, today }).length, 3);
  // fehlendes daysLeft wird aus due gerechnet; außerhalb des Zeitraums, ohne Titel oder Datum: weg
  const b = RS.normalizeDeadlines({ items: [
    { kind: "license", title: "A", due: "2026-10-15", severity: "info" },
    { kind: "license", title: "Zu weit", due: "2027-05-01" },
    { kind: "license", title: "", due: "2026-10-15" },
    { kind: "license", title: "Ohne Datum" },
    null, "text",
  ] }, { days: 90, today });
  assert.equal(b.length, 1);
  assert.equal(b[0].daysLeft, 10);
  assert.equal(b[0].severity, "info");
  // unbekannte Schwere und URL mit fremdem Schema werden entschärft
  const c = RS.normalizeDeadlines({ items: [{ kind: "x", title: "T", due: "2026-10-06", severity: "wild", url: "javascript:alert(1)" }] }, { days: 90, today });
  assert.equal(c[0].severity, "info");
  assert.equal(c[0].url, null);
  assert.deepEqual(RS.normalizeDeadlines("quatsch", { days: 90, today }), []);
});

// --- Fan-out-Clients -----------------------------------------------------------------------------------
function fakeFetch(handler) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url: String(url), headers: init && init.headers });
    return handler(String(url), init);
  };
  fn.calls = calls;
  return fn;
}
const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

test("fetchAvailability: Aufruf mit Geheimnis, zentraler Kennung und Monat; Antwort wird geprüft und bereinigt", async () => {
  const f = fakeFetch(() => json(200, { ...AVAIL, extra: "weg", monitors: [...AVAIL.monitors, { id: 9, name: 5 }] }));
  const r = await RS.fetchAvailability(CENTRAL, "2026-09", { baseUrl: "http://status:3000/", secret: "geheim", fetchImpl: f });
  assert.equal(r.available, true);
  assert.equal(r.total.availabilityPercent, 99.7);
  assert.equal(r.monitors.length, 2, "ungültige Monitorzeile fliegt raus");
  assert.equal(r.extra, undefined);
  assert.equal(f.calls[0].url, `http://status:3000/api/internal/report/monthly?customer=${CENTRAL}&month=2026-09`);
  assert.match(String(f.calls[0].headers["X-Service-Token"] || f.calls[0].headers["x-service-token"] || ""), /^v1\./);
  assert.equal(f.calls[0].headers["X-Origin-App"], undefined);
});

test("Fan-out-Clients: jeder Fehlerfall wird zu {available:false, reason} — nie ein Fehler, nie geraten", async () => {
  const opts = (fetchImpl) => ({ baseUrl: "http://x", secret: "s", fetchImpl });
  await require("@emha/stack-core/service-auth-testkit").without("tickets", async () => { assert.deepEqual(await RS.fetchAvailability(CENTRAL, "2026-09", { baseUrl: "http://x", secret: "", fetchImpl: fakeFetch(() => json(200, AVAIL)) }), { available: false, reason: "kein-secret" }); });
  assert.deepEqual(await RS.fetchAvailability(null, "2026-09", opts(fakeFetch(() => json(200, AVAIL)))), { available: false, reason: "keine-central-id" });
  assert.deepEqual(await RS.fetchAvailability(CENTRAL, "2026-09", opts(fakeFetch(() => json(404, {})))), { available: false, reason: "nicht-gefunden" });
  assert.deepEqual(await RS.fetchAvailability(CENTRAL, "2026-09", opts(fakeFetch(() => json(500, {})))), { available: false, reason: "http-500" });
  assert.deepEqual(await RS.fetchAvailability(CENTRAL, "2026-09", opts(fakeFetch(() => json(200, { unsinn: true })))), { available: false, reason: "antwort-ungueltig" });
  assert.deepEqual(await RS.fetchAvailability(CENTRAL, "2026-09", opts(fakeFetch(async () => { throw new Error("ECONNREFUSED"); }))), { available: false, reason: "nicht-erreichbar" });
  const abort = Object.assign(new Error("abgebrochen"), { name: "AbortError" });
  assert.deepEqual(await RS.fetchSecurity(CENTRAL, "2026-09", opts(fakeFetch(async () => { throw abort; }))), { available: false, reason: "zeitueberschreitung" });
  assert.deepEqual(await RS.fetchSecurity(CENTRAL, "2026-09", opts(fakeFetch(() => json(200, { month: "2026-09" })))), { available: false, reason: "antwort-ungueltig" });
});

test("fetchSecurity und fetchDeadlines: gleiche Signatur wie P17 (customer, days), Antwort bereinigt", async () => {
  const f = fakeFetch((url) => (url.includes("/deadlines") ? json(200, DEADLINES) : json(200, SECURITY)));
  const o = { baseUrl: "http://doku:3000", secret: "s", fetchImpl: f };
  const sec = await RS.fetchSecurity(CENTRAL, "2026-09", o);
  assert.equal(sec.available, true);
  assert.equal(sec.patching.complianceRate, 75);
  assert.equal(sec.devices.withAgent, 4);
  assert.equal(f.calls[0].url, `http://doku:3000/api/internal/report/monthly?customer=${CENTRAL}&month=2026-09`);
  const dl = await RS.fetchDeadlines(CENTRAL, 90, { ...o, today: "2026-10-05" });
  assert.equal(dl.available, true);
  assert.equal(dl.items.length, 3);
  assert.equal(f.calls[1].url, `http://doku:3000/api/internal/deadlines?customer=${CENTRAL}&days=90`);
  // Route gibt es (noch) nicht: 404 -> Abschnitt „Keine Daten“, kein Fehler
  const none = await RS.fetchDeadlines(CENTRAL, 90, { ...o, fetchImpl: fakeFetch(() => json(404, {})) });
  assert.deepEqual(none, { available: false, reason: "nicht-gefunden", items: [] });
});

test("fetchSecurity: Sicherheits-Grundschutz bereinigt (Zahlen, Längen, höchstens 20 Vorgaben), ohne Block null", async () => {
  const o = (body) => ({ baseUrl: "http://doku:3000", secret: "s", fetchImpl: fakeFetch(() => json(200, body)) });
  const messy = { ...SECURITY.grundschutz, extra: "weg", checkedDay: "kein Datum",
    rules: [...SECURITY.grundschutz.rules, { label: "x".repeat(300), ok: -1, deviation: "2", unknown: 1, geheim: "nein" }, ...Array.from({ length: 30 }, (_, i) => ({ label: `R${i}`, ok: 1, deviation: 0, unknown: 0 }))] };
  const sec = await RS.fetchSecurity(CENTRAL, "2026-09", o({ ...SECURITY, grundschutz: messy }));
  assert.equal(sec.grundschutz.percent, 87);
  assert.equal(sec.grundschutz.high, 2);
  assert.equal(sec.grundschutz.extra, undefined);
  assert.equal(sec.grundschutz.checkedDay, null, "nur JJJJ-MM-TT");
  assert.equal(sec.grundschutz.rules.length, 20);
  assert.deepEqual(sec.grundschutz.rules[2], { label: "x".repeat(120), ok: 0, deviation: 0, unknown: 1 });
  const without = await RS.fetchSecurity(CENTRAL, "2026-09", o({ ...SECURITY, grundschutz: undefined }));
  assert.equal(without.grundschutz, null);
  const odd = await RS.fetchSecurity(CENTRAL, "2026-09", o({ ...SECURITY, grundschutz: { percent: 140, rules: "x" } }));
  assert.equal(odd.grundschutz.percent, null);
  assert.deepEqual(odd.grundschutz.rules, []);
});

test("fetchCsat: 404 = Abschnitt weglassen (null), anderer Fehler = keine Daten, Antwort = bereinigte Zahlen", async () => {
  const call = (status, data) => async () => ({ status, data });
  assert.equal(await RS.fetchCsat(call(404, null), { customerId: 10, from: "2026-09-01", to: "2026-09-30" }), null);
  assert.equal(await RS.fetchCsat(call(403, null), { customerId: 10, from: "2026-09-01", to: "2026-09-30" }), null, "fehlendes Recht: Abschnitt entfällt");
  assert.deepEqual(await RS.fetchCsat(call(500, null), { customerId: 10, from: "2026-09-01", to: "2026-09-30" }), { available: false, reason: "http-500" });
  assert.deepEqual(await RS.fetchCsat(async () => { throw new Error("x"); }, { customerId: 10, from: "2026-09-01", to: "2026-09-30" }), { available: false, reason: "nicht-erreichbar" });
  const r = await RS.fetchCsat(call(200, { average: 4.6, answered: 5, requested: 8, responseRate: 62.5, distribution: { 5: 3, 4: 1, 3: 1 }, byTechnician: [{ name: "geheim" }] }), { customerId: 10, from: "2026-09-01", to: "2026-09-30" });
  assert.equal(r.available, true);
  assert.equal(r.average, 4.6);
  assert.equal(r.answered, 5);
  assert.equal(r.byTechnician, undefined, "keine Technikernamen im Kundenbericht");
  // abweichende Feldnamen (avg, count, rate) werden verstanden
  const r2 = await RS.fetchCsat(call(200, { avg: 3.5, count: 2, rate: 40 }), { customerId: 10, from: "a", to: "b" });
  assert.equal(r2.average, 3.5);
  assert.equal(r2.answered, 2);
  assert.equal(r2.responseRate, 40);
  // ohne Antworten: verfügbar, aber ohne Durchschnitt
  const r3 = await RS.fetchCsat(call(200, { answered: 0, requested: 3 }), { customerId: 10, from: "a", to: "b" });
  assert.equal(r3.available, true);
  assert.equal(r3.average, null);
  // Aufruf-Pfad
  let seen = null;
  await RS.fetchCsat(async (p) => { seen = p; return { status: 200, data: { average: 5, answered: 1 } }; }, { customerId: 10, from: "2026-09-01", to: "2026-09-30" });
  assert.equal(seen, "/api/csat/summary?customer=10&customerId=10&from=2026-09-01&to=2026-09-30");
});

test("csatFromSummary: liest lib/csat.js summary() (Welle C) — Bewertungen aus ratings, Quote in Prozent, keine Techniker", () => {
  const CSAT = require("../lib/csat");
  const s = { ratings: 4, average: 4.25, distribution: { 1: 0, 2: 1, 3: 0, 4: 0, 5: 3 }, bad: 1, requests: 8, answered: 3, responseRate: 0.375, technicians: [{ name: "Anna", count: 4, average: 4.25 }] };
  const r = RS.csatFromSummary(s);
  assert.deepEqual(r, { available: true, average: 4.25, answered: 4, requested: 8, responseRate: 37.5, distribution: { 1: 0, 2: 1, 3: 0, 4: 0, 5: 3 } });
  assert.equal(r.technicians, undefined, "keine Technikernamen im Kundenbericht");
  const empty = RS.csatFromSummary({ ratings: 0, average: null, distribution: {}, requests: 2, answered: 0, responseRate: 0 });
  assert.equal(empty.available, true);
  assert.equal(empty.average, null);
  assert.equal(empty.requested, 2);
  assert.deepEqual(RS.csatFromSummary(null), { available: false, reason: "antwort-ungueltig" });
  // Gegen die echte Auswertung: die Schlüssel von summary() passen zur Abbildung.
  const db = new (require("better-sqlite3"))(":memory:");
  migrate(db);
  const live = RS.csatFromSummary(CSAT.summary(db, { scope: SYSTEM, customerId: null, startMs: 0, endMs: Date.now() }));
  assert.deepEqual(live, { available: true, average: null, answered: 0, requested: 0, responseRate: null, distribution: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 } });
  db.close();
});

test("mapLimit: Reihenfolge bleibt, es laufen nie mehr als limit Aufgaben gleichzeitig", async () => {
  let running = 0;
  let peak = 0;
  const out = await CR.mapLimit([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
    running += 1;
    peak = Math.max(peak, running);
    await new Promise((r) => setTimeout(r, 5));
    running -= 1;
    return n * 2;
  });
  assert.deepEqual(out, [2, 4, 6, 8, 10, 12, 14]);
  assert.ok(peak <= 3 && peak >= 2, `Spitze ${peak}`);
  assert.deepEqual(await CR.mapLimit([], 3, async () => 1), []);
});

// --- Zusammenführung -----------------------------------------------------------------------------------
test("enrich (voll): alle Abschnitte gefüllt, Fristen aus doku + Verträgen gemischt und sortiert", async () => {
  const db = seedDb();
  const report = MR.buildMonthlyReport(db, 10, "2026-09", { scope: SYSTEM, now: NOW });
  const src = okSources();
  await CR.enrich(report, src, { now: NOW });
  assert.equal(report.availability.available, true);
  assert.equal(report.availability.total.availabilityPercent, 99.7);
  assert.equal(report.security.available, true);
  assert.equal(report.security.patching.complianceRate, 75);
  assert.equal(report.deadlines.available, true);
  assert.deepEqual(report.deadlines.items.map((i) => i.title), ["Flatrate Alt", "Garantie SRV-FILE01", "Microsoft 365 Business (Lizenz)", "Stundenpaket", "Domain muster.example"]);
  const due = report.deadlines.items.map((i) => i.due);
  assert.deepEqual(due, [...due].sort(), "nach Fälligkeit sortiert");
  assert.deepEqual(report.deadlines.items.map((i) => i.kind).sort(), ["contract", "contract", "domain", "license", "warranty"]);
  assert.equal(report.csat.available, true);
  assert.equal(report.csat.average, 4.6);
  assert.deepEqual(src.calls.find((c) => c[0] === "availability"), ["availability", CENTRAL, "2026-09"]);
  assert.deepEqual(src.calls.find((c) => c[0] === "deadlines"), ["deadlines", CENTRAL, 90]);
  assert.deepEqual(src.calls.find((c) => c[0] === "csat"), ["csat", 10, "2026-09-01", "2026-09-30"]);
  assert.ok(Array.isArray(report.notes));
});

test("enrich (degraded): jede ausgefallene Quelle wird zu „keine Daten“ mit Grund, Bericht entsteht trotzdem", async () => {
  const db = seedDb();
  const report = MR.buildMonthlyReport(db, 10, "2026-09", { scope: SYSTEM, now: NOW });
  await CR.enrich(report, okSources({ availability: async () => DOWN, security: async () => ({ available: false, reason: "http-500" }), deadlines: async () => ({ available: false, reason: "nicht-gefunden", items: [] }), csat: async () => ({ available: false, reason: "http-500" }) }), { now: NOW });
  assert.deepEqual(report.availability, DOWN);
  assert.deepEqual(report.security, { available: false, reason: "http-500" });
  // Fristen: die Verträge stehen trotzdem da, die doku-Quelle ist als fehlend markiert
  assert.equal(report.deadlines.available, true);
  assert.equal(report.deadlines.sources.doku.available, false);
  assert.deepEqual(report.deadlines.items.map((i) => i.kind), ["contract", "contract"]);
  assert.deepEqual(report.csat, { available: false, reason: "http-500" });
  assert.ok(report.notes.some((n) => /Verfügbarkeit/.test(n) && /keine Daten/i.test(n)));
});

test("enrich: eine Quelle, die wirft, wird wie ausgefallen behandelt, nie als Fehler nach außen", async () => {
  const db = seedDb();
  const report = MR.buildMonthlyReport(db, 10, "2026-09", { scope: SYSTEM, now: NOW });
  await CR.enrich(report, okSources({ availability: async () => { throw new Error("kaputt"); } }), { now: NOW });
  assert.deepEqual(report.availability, { available: false, reason: "fehler" });
  assert.equal(report.security.available, true);
});

test("enrich (leer): ohne Fristen nirgends, ohne CSAT-Route (null) fehlt der Abschnitt, Kunde ohne zentrale Kennung = keine Daten", async () => {
  const db = seedDb();
  db.prepare("UPDATE contracts SET active = 0").run();
  const report = MR.buildMonthlyReport(db, 10, "2026-09", { scope: SYSTEM, now: NOW });
  await CR.enrich(report, okSources({ deadlines: async () => ({ available: true, items: [] }), csat: async () => null }), { now: NOW });
  assert.equal(report.deadlines.available, true);
  assert.deepEqual(report.deadlines.items, []);
  assert.equal(report.csat, null, "Route unbekannt: Abschnitt weglassen");

  const db2 = seedDb();
  db2.prepare("UPDATE customers SET central_id = NULL").run();
  const r2 = MR.buildMonthlyReport(db2, 10, "2026-09", { scope: SYSTEM, now: NOW });
  const src = okSources();
  await CR.enrich(r2, src, { now: NOW });
  assert.deepEqual(r2.availability, { available: false, reason: "keine-central-id" });
  assert.deepEqual(r2.security, { available: false, reason: "keine-central-id" });
  assert.ok(!src.calls.some((c) => c[0] === "availability" || c[0] === "security"), "ohne Kennung gar nicht erst anfragen");
});

test("enrich: ohne doku-Fristen und ohne Verträge ist es „keine Daten“, nicht „keine Fristen“", async () => {
  const db = seedDb();
  db.prepare("UPDATE contracts SET active = 0").run();
  const report = MR.buildMonthlyReport(db, 10, "2026-09", { scope: SYSTEM, now: NOW });
  await CR.enrich(report, okSources({ deadlines: async () => ({ available: false, reason: "nicht-gefunden", items: [] }), csat: async () => null }), { now: NOW });
  assert.equal(report.deadlines.available, false);
});

// --- PDF -------------------------------------------------------------------------------------------------
function renderTexts(report) {
  const doc = new PDFDocument({ size: "A4", margin: 45, bufferPages: true });
  const texts = [];
  const orig = doc.text.bind(doc);
  doc.text = (t, ...rest) => { texts.push(String(t)); return orig(t, ...rest); };
  doc.on("data", () => {});
  const pages = pdf.render(doc, report, { brandName: "Beispiel IT" });
  doc.end();
  return { texts, pages };
}
const idx = (texts, needle) => texts.findIndex((t) => t === needle);

async function fullReport(sources = okSources()) {
  const db = seedDb();
  const report = MR.buildMonthlyReport(db, 10, "2026-09", { scope: SYSTEM, now: NOW });
  await CR.enrich(report, sources, { now: NOW });
  return report;
}

test("PDF (voll): alle Abschnitte in der vorgegebenen Reihenfolge, Zahlen mit Einheit, Status als Wort", async () => {
  const { texts, pages } = renderTexts(await fullReport());
  assert.ok(pages >= 1);
  const order = ["Zusammenfassung", "Tickets und SLA", "Zeiten", "Verfügbarkeit", "Geräte und Sicherheit", "Fristen", "Zufriedenheit", "Hinweise"].map((t) => idx(texts, t));
  assert.ok(order.every((i) => i >= 0), `Abschnitt fehlt: ${order}`);
  assert.deepEqual(order, [...order].sort((a, b) => a - b), "Reihenfolge");
  const all = texts.join("\n");
  assert.match(all, /99,7 %/, "Gesamtverfügbarkeit mit Einheit");
  assert.match(all, /75 %/, "Patch-Compliance");
  assert.match(all, /Website/);
  assert.match(all, /Garantie SRV-FILE01/);
  assert.match(all, /überfällig/, "Fristwort statt nur Zahl");
  assert.match(all, /in 15 Tagen/);
  assert.match(all, /4,6/, "Zufriedenheit Durchschnitt");
  assert.match(all, /20\.10\.2026/, "Datum de-DE");
  assert.doesNotMatch(all, /[✓✕✔✖⚠]/u, "keine Sonderzeichen außerhalb WinAnsi, Status steht als Wort");
});

test("PDF: Abschnitt Sicherheits-Grundschutz mit Prozentwert, Vorgaben als Zeilen und Hinweis auf „unbekannt“", async () => {
  const { texts } = renderTexts(await fullReport());
  const all = texts.join("\n");
  const at = idx(texts, "Sicherheits-Grundschutz");
  assert.ok(at > idx(texts, "Geräte und Sicherheit") && at < idx(texts, "Fristen"), "im Abschnitt Geräte und Sicherheit");
  assert.match(all, /87 % der geprüften Vorgaben erfüllt \(40 erfüllt, 6 abweichend, 12 unbekannt\), davon 2 Abweichungen mit Schwere hoch; Stand 02\.10\.2026/);
  assert.ok(texts.includes("Verbotene Software") && texts.includes("SMBv1 aus"));
  assert.match(all, /zählt nicht in den Prozentwert/);
  assert.doesNotMatch(all, /[✓✕✔✖⚠]/u);
  // Ohne Grundschutz-Daten (doku ohne Vorgaben): kein Unterabschnitt, der Rest bleibt.
  const { grundschutz: _g, ...plain } = SECURITY;
  const without = renderTexts(await fullReport(okSources({ security: async () => ({ available: true, ...plain }) }))).texts;
  assert.equal(idx(without, "Sicherheits-Grundschutz"), -1);
  assert.ok(idx(without, "Geräte und Sicherheit") >= 0);
});

test("PDF (degraded): „Keine Daten verfügbar“ mit Wort je ausgefallenem Abschnitt, Bericht entsteht", async () => {
  const report = await fullReport(okSources({ availability: async () => DOWN, security: async () => DOWN, deadlines: async () => ({ available: false, reason: "nicht-gefunden", items: [] }), csat: async () => ({ available: false, reason: "http-500" }) }));
  const { texts } = renderTexts(report);
  const all = texts.join("\n");
  assert.equal(all.split("Keine Daten verfügbar").length - 1 >= 3, true, "Verfügbarkeit, Geräte und Sicherheit, Zufriedenheit (Fristen zeigt Verträge + Hinweis)");
  assert.ok(idx(texts, "Zusammenfassung") >= 0 && idx(texts, "Tickets und SLA") >= 0, "Ticketteil bleibt");
  assert.match(all, /Flatrate Alt/, "Vertragsfristen bleiben trotz fehlender doku-Quelle");
});

test("PDF (leer): ohne CSAT-Route fehlt der Abschnitt Zufriedenheit ganz; ohne Fristen steht „Keine Fristen“", async () => {
  const report = await fullReport(okSources({ deadlines: async () => ({ available: true, items: [] }), csat: async () => null }));
  report.deadlines.items = [];
  const { texts } = renderTexts(report);
  assert.equal(idx(texts, "Zufriedenheit"), -1);
  assert.match(texts.join("\n"), /Keine Fristen in den nächsten 90 Tagen/);
});

// --- Seitenumbruch (Nachbesserung Welle G, Befund 2) -------------------------------------------------------
// Tabellenkopf und Titel hingen allein am Seitenende („Fristen“ + Kopf auf Seite 3, die Zeilen auf Seite 4), und
// „Abgerechnet“ brach im Wort („Abgerechn/et“). Das Fenster, in dem der Kopf allein stand, ist nur ~17 pt hoch; ob ein
// Bericht hineinfällt, hängt vom Inhalt davor ab. Deshalb wird jeder Abschnitt an JEDER Stelle der Seite begonnen
// (Schritt 1 pt) und geprüft: Text vor dem Tabellenkopf, Kopf und erste Zeile stehen auf derselben Seite.
const NP = require("../lib/nachweis-pdf");
const PAGE_LIMIT = 841.89 - 45 - 26; // wie needSpace(): Seitenhöhe - Rand - Fuß

function renderSection(sectionFn, report, startY) {
  const doc = new PDFDocument({ size: "A4", margin: 45, bufferPages: true });
  const ctx = { title: "Monatsbericht", brandName: "Beispiel IT", subtitle: "Musterbau GmbH", metaLine: "September 2026" };
  NP.headerBand(doc, ctx);
  doc.y = startY;
  const lines = [];
  const orig = doc.text.bind(doc);
  doc.text = (t, ...rest) => { lines.push({ text: String(t), page: doc.bufferedPageRange().count }); return orig(t, ...rest); };
  doc.on("data", () => {});
  sectionFn(doc, report, ctx);
  doc.end();
  return lines;
}

// Alle Stellen, an denen eine Folge von Zellen genau die Überschriften eines Spaltenrasters des Berichts ist.
function headRuns(lines) {
  const sets = Object.values(pdf.COLUMN_SETS).map((cols) => cols.map((c) => c.label));
  const runs = [];
  for (let i = 0; i < lines.length; i += 1) {
    for (const labels of sets) {
      if (labels.every((label, k) => lines[i + k] && lines[i + k].text === label)) { runs.push({ at: i, length: labels.length }); break; }
    }
  }
  return runs;
}

function brokenHeads(sectionFn, report) {
  const problems = [];
  let heads = 0;
  for (let y = 100; y < PAGE_LIMIT; y += 1) {
    const lines = renderSection(sectionFn, report, y);
    for (const { at, length } of headRuns(lines)) {
      heads += 1;
      const page = lines[at].page;
      const before = lines[at - 1];
      const first = lines[at + length];
      if (!first) problems.push(`y=${y}: Kopf ohne Zeile`);
      else if (first.page !== page) problems.push(`y=${y}: Kopf auf Seite ${page}, erste Zeile „${first.text.slice(0, 20)}“ auf Seite ${first.page}`);
      if (before && before.page !== page) problems.push(`y=${y}: „${before.text.slice(0, 24)}“ auf Seite ${before.page}, sein Tabellenkopf auf Seite ${page}`);
    }
  }
  return { problems, heads };
}

for (const name of ["deadlinesSection", "availabilitySection", "ticketsSection", "timesSection", "securitySection"]) {
  test(`PDF-Umbruch ${name}: an jeder Stelle der Seite begonnen — Titel, Tabellenkopf und erste Zeile bleiben zusammen`, async () => {
    const report = await fullReport();
    const { problems, heads } = brokenHeads(pdf.sections[name], report);
    assert.ok(heads > 0, "der Abschnitt hat mindestens eine Tabelle");
    assert.deepEqual(problems.slice(0, 5), [], `${problems.length} Verstöße, erste fünf`);
  });
}

test("PDF-Spaltenköpfe: kein Wort ist breiter als seine Spalte — nichts bricht mitten im Wort („Abgerechn/et“)", () => {
  const doc = new PDFDocument({ size: "A4", margin: 45 });
  doc.font("Helvetica-Bold").fontSize(8.5);
  const problems = [];
  for (const [set, columns] of Object.entries(pdf.COLUMN_SETS)) {
    assert.equal(columns.reduce((sum, c) => sum + c.width, 0), 505, `${set}: Spaltenbreiten ergeben die nutzbare Breite`);
    for (const c of columns) {
      for (const word of c.label.split(/\s+/)) {
        const width = doc.widthOfString(word);
        if (width > c.width - 6) problems.push(`${set}/${c.key}: „${word}“ ${width.toFixed(1)} pt > ${c.width - 6} pt`);
      }
    }
  }
  assert.deepEqual(problems, []);
  const billable = pdf.COLUMN_SETS.tickets.find((c) => c.key === "billable");
  assert.equal(billable.label, "Abgerechnet (Min.)", "das Wort bleibt ausgeschrieben");
});

test("PDF: der alte Bericht ohne Fan-out-Daten (Portal-Fassung, ältere Aufrufer) rendert weiter", () => {
  const db = seedDb();
  const report = MR.buildMonthlyReport(db, 10, "2026-09", { scope: SYSTEM, now: NOW });
  const { texts } = renderTexts(report);
  assert.ok(idx(texts, "Tickets und SLA") >= 0);
});

// --- Kennzahlen und CSV ------------------------------------------------------------------------------------
test("summaryKpis: flache Kennzahlen, fehlende Quellen = null (nie 0)", async () => {
  const k = CR.summaryKpis(await fullReport());
  assert.equal(k.ticketsNew, 1);
  assert.equal(k.ticketsClosed, 1);
  assert.equal(k.minutes, 90);
  assert.equal(k.availabilityPercent, 99.7);
  assert.equal(k.devicesTotal, 5);
  assert.equal(k.devicesWithAgent, 4);
  assert.equal(k.patchCompliancePercent, 75);
  assert.equal(k.backupRuns, 60);
  assert.equal(k.backupFailed, 2);
  assert.equal(k.avThreats, 2);
  assert.equal(k.alertsOpenAtEnd, 2);
  assert.equal(k.deadlinesCount, 5);
  assert.equal(k.deadlinesOverdue, 2);
  assert.equal(k.deadlinesWithin30, 2);
  assert.equal(k.csatAverage, 4.6);
  assert.equal(k.dataNote, "vollständig");
  const d = CR.summaryKpis(await fullReport(okSources({ availability: async () => DOWN, security: async () => DOWN, csat: async () => null })));
  assert.equal(d.availabilityPercent, null);
  assert.equal(d.devicesTotal, null);
  assert.equal(d.patchCompliancePercent, null);
  assert.equal(d.csatAverage, null);
  assert.equal(d.dataNote, "ohne Verfügbarkeit, ohne Geräte und Sicherheit");
});

test("monatsuebersichtCsv: BOM, Semikolon, CRLF, deutsche Dezimalzahlen, leere Zelle statt 0 bei fehlenden Daten, Formelschutz", async () => {
  const full = await fullReport();
  const degraded = await fullReport(okSources({ availability: async () => DOWN, security: async () => DOWN, csat: async () => null }));
  degraded.customer.name = "=Böse Kunde";
  const csv = CR.monatsuebersichtCsv([full, degraded]);
  assert.equal(csv.charCodeAt(0), 0xfeff, "BOM");
  const lines = csv.slice(1).split("\r\n");
  assert.equal(lines.pop(), "", "endet mit Zeilenumbruch");
  assert.equal(lines.length, 3, "Kopf + eine Zeile je Kunde");
  const head = lines[0].split(";");
  assert.equal(head[0], "Kunde");
  assert.deepEqual(head, CR.CSV_COLUMNS.map((c) => c.label));
  const col = (name) => CR.CSV_COLUMNS.findIndex((c) => c.key === name);
  const a = lines[1].split(";");
  assert.equal(a.length, head.length);
  assert.equal(a[0], "Musterbau GmbH");
  assert.equal(a[1], "2026-09");
  assert.equal(a[col("availabilityPercent")], "99,7");
  assert.equal(a[col("csatAverage")], "4,6");
  assert.equal(a[col("minutesHours")], "1,5", "Erfasst in Stunden");
  assert.equal(a[col("dataNote")], "vollständig");
  const b = lines[2].split(";");
  assert.equal(b[col("availabilityPercent")], "", "leer statt 0");
  assert.equal(b[col("devicesTotal")], "");
  assert.match(lines[2], /^'=Böse Kunde;/, "Formelinjektion entschärft");
  assert.doesNotMatch(csv, /\bEUR\b|€/, "keine Preise in der Management-Übersicht");
});

test("Rechte: GET /api/reports/monatsuebersicht.csv verlangt abrechnung.sehen (wie die übrigen Berichte)", () => {
  assert.deepEqual(permissions.ruleFor("GET", "/api/reports/monatsuebersicht.csv"), ["abrechnung.sehen"]);
});

// Entscheidung der Nachbesserung Welle G (Befund 2, Teil 2): Eine Rolle ohne „RMM ansehen“ (rmm.view) darf den Kundenbericht weiter
// erzeugen. Er ist eine Lieferung an den Kunden mit Zahlen aus dem RMM (Geräte, Patch-Stand, Sicherung, Virenschutz,
// Grundschutz, Anzahl offener Alarme), keine RMM-Bedienung: keine Alarmliste, keine Zugangsdaten, nichts zum Anfassen. (Einzelne Geräte
// nennt nur der Abschnitt Fristen: „Garantie <Gerät>“ — das ist Dokumentation, kein RMM-Wert.) Das Recht dafür ist abrechnung.sehen.
// Dieser Test hält die Entscheidung fest — wer sie ändern will, ändert sie bewusst und hier.
test("Rechte: Kundenbericht (Bildschirm, PDF, Portal-Freigabe) hängt an Abrechnung, nie an einem RMM-Recht", () => {
  for (const [method, route] of [["GET", "/api/reports/monatsbericht"], ["GET", "/api/reports/monatsbericht.pdf"], ["GET", "/api/reports/monatsuebersicht.csv"], ["POST", "/api/reports/monatsbericht/portal"]]) {
    const keys = permissions.ruleFor(method, route);
    assert.ok(Array.isArray(keys) && keys.includes("abrechnung.sehen"), `${method} ${route}: ${JSON.stringify(keys)}`);
    assert.ok(!keys.some((k) => /^rmm\./.test(k)), `${method} ${route} verlangt ein RMM-Recht: ${keys}`);
  }
});

// --- HTTP ------------------------------------------------------------------------------------------------
const ADMIN = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a@example.test", "X-Authentik-Groups": "admins" };
let server;
let base;
let sources;
let customerA;
let customerB;

async function call(method, url, { body, headers = ADMIN, raw = false } = {}) {
  const init = { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined };
  let res;
  try {
    res = await fetch(base + url, init);
  } catch (e) {
    // Keep-alive-Rennen in der CI: der Server schließt eine unbenutzte Verbindung genau dann, wenn der
    // Client sie wiederverwendet (fetch failed / ECONNRESET). Einmal neu verbinden, sonst nichts abfangen.
    if (e?.cause?.code !== "ECONNRESET") throw e;
    res = await fetch(base + url, init);
  }
  if (raw) return res;
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data, text };
}

before(async () => {
  sources = okSources();
  server = createApp({ reportSources: sources }).listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  await call("GET", "/api/me");
  customerA = (await call("POST", "/api/customers", { body: { name: "Musterbau GmbH" } })).data.id;
  customerB = (await call("POST", "/api/customers", { body: { name: "Gelöscht GmbH" } })).data.id;
  const db = getDb();
  db.prepare("UPDATE customers SET central_id = ? WHERE id = ?").run(CENTRAL, customerA);
  db.prepare("UPDATE customers SET central_id = ? WHERE id = ?").run("bbbbbbbb-0000-4000-8000-000000000002", customerB);
  await call("POST", "/api/tickets", { body: { customerId: customerA, title: "Server neu gestartet" } });
});
after(() => { server.close(); });

const PAST_MONTH = MR.previousMonthKey();

test("HTTP: GET /api/reports/monatsbericht liefert die neuen Abschnitte (JSON) und fragt die Quellen mit der zentralen Kennung", async () => {
  const r = await call("GET", `/api/reports/monatsbericht?customerId=${customerA}&month=${PAST_MONTH}`);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.data.availability.available, true);
  assert.equal(r.data.security.available, true);
  assert.equal(r.data.deadlines.available, true);
  assert.equal(r.data.csat.available, true);
  assert.deepEqual(sources.calls.find((c) => c[0] === "availability"), ["availability", CENTRAL, PAST_MONTH]);
});

test("HTTP: eine ausgefallene Quelle verhindert den Bericht nicht (JSON und PDF)", async () => {
  const down = createApp({ reportSources: okSources({ availability: async () => DOWN, security: async () => { throw new Error("x"); }, csat: async () => null }) }).listen(0);
  await new Promise((r) => down.once("listening", r));
  try {
    const b = `http://127.0.0.1:${down.address().port}`;
    const j = await (await fetch(`${b}/api/reports/monatsbericht?customerId=${customerA}&month=${PAST_MONTH}`, { headers: ADMIN })).json();
    assert.equal(j.availability.available, false);
    assert.equal(j.security.available, false);
    assert.equal(j.csat, null);
    const p = await fetch(`${b}/api/reports/monatsbericht?customerId=${customerA}&month=${PAST_MONTH}&format=pdf`, { headers: ADMIN });
    assert.equal(p.status, 200);
    const buf = Buffer.from(await p.arrayBuffer());
    assert.equal(buf.subarray(0, 5).toString("latin1"), "%PDF-");
  } finally {
    down.close();
  }
});

test("HTTP: PDF mit allen Abschnitten", async () => {
  const res = await call("GET", `/api/reports/monatsbericht?customerId=${customerA}&month=${PAST_MONTH}&format=pdf`, { raw: true });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type"), /pdf/);
  const buf = Buffer.from(await res.arrayBuffer());
  assert.equal(buf.subarray(0, 5).toString("latin1"), "%PDF-");
  assert.ok(buf.length > 2000);
});

test("HTTP: Management-CSV über alle Kunden", async () => {
  const res = await call("GET", `/api/reports/monatsuebersicht.csv?month=${PAST_MONTH}`, { raw: true });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type"), /text\/csv/);
  assert.ok(res.headers.get("content-disposition").includes(`Monatsuebersicht_${PAST_MONTH}.csv`));
  const buf = Buffer.from(await res.arrayBuffer());
  assert.deepEqual([...buf.subarray(0, 3)], [0xef, 0xbb, 0xbf], "BOM");
  const lines = buf.toString("utf8").slice(1).split("\r\n").filter(Boolean);
  const names = lines.slice(1).map((l) => l.split(";")[0]);
  assert.ok(names.includes("Musterbau GmbH"));
  assert.ok(names.includes("Gelöscht GmbH"), "aktiver Kunde ohne Aktivität steht trotzdem in der Übersicht");
  assert.ok(!names.includes("Unzugeordnet"), "der Sammelkunde ohne Aktivität nicht");
});

test("HTTP: Management-CSV ohne Monat nimmt den Vormonat, ungültiger und zukünftiger Monat sind 400; Papierkorb-Kunden fehlen", async () => {
  assert.equal((await call("GET", "/api/reports/monatsuebersicht.csv?month=quatsch")).status, 400);
  assert.equal((await call("GET", "/api/reports/monatsuebersicht.csv?month=2099-01")).status, 400);
  assert.equal((await call("GET", "/api/reports/monatsuebersicht.csv", { raw: true })).status, 200);
  getDb().prepare("UPDATE customers SET active = 0 WHERE id = ?").run(customerB);
  const text = await (await call("GET", `/api/reports/monatsuebersicht.csv?month=${PAST_MONTH}`, { raw: true })).text();
  assert.ok(!text.includes("Gelöscht GmbH"));
  assert.ok(text.includes("Musterbau GmbH"));
});
