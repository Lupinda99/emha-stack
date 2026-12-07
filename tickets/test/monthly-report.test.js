// Monatsbericht (Paket Q, Ausbau-Runde 2026-09-24): reine Berechnung (lib/monthly-report.js,
// Monatsgrenzen Europe/Berlin, Perzentil, SLA-Quote je Kunde) auf einer im Speicher aufgebauten
// Datenbank, dann PDF/ZIP/Rechte über HTTP — Muster wie test/reports.test.js und
// test/nachweis.test.js.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { SYSTEM } = require("@emha/stack-core/stack-scope"); // Bausteine direkt: Kundenkreis ausdrücklich „alle“
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-monthly-"));
process.env.INTERNAL_SECRET = "test";
process.env.BRAND_NAME = "Beispiel IT";
delete process.env.TICKETS_SMTP_HOST;

const MR = require("../lib/monthly-report");
const R = require("../lib/reports");
const { openDb, migrate } = require("../lib/db");
const { createApp } = require("../server");

const T = (iso) => Date.parse(iso);

// --- Monatsgrenzen (reine Datumsrechnung, keine Datenbank) -----------------------------------------

test("monthBounds: echte Europe/Berlin-Mitternacht, Sommer- wie Winterzeit", () => {
  // Januar (Winterzeit, UTC+1): der 1.1. 00:00 Berlin ist der 31.12. 23:00 UTC.
  const jan = MR.monthBounds("2026-01");
  assert.equal(new Date(jan.start).toISOString(), "2025-12-31T23:00:00.000Z");
  assert.equal(new Date(jan.end).toISOString(), "2026-01-31T23:00:00.000Z");
  // Oktober 2026: die Zeitumstellung fällt auf den 25.10. — der Monat beginnt noch in Sommerzeit
  // (UTC+2) und endet schon in Winterzeit (UTC+1). Reine UTC-Monatsgrenzen (ohne Zeitzone) würden
  // hier eine Stunde danebenliegen; das prüft dieser Fall.
  const oct = MR.monthBounds("2026-10");
  assert.equal(new Date(oct.start).toISOString(), "2026-09-30T22:00:00.000Z");
  assert.equal(new Date(oct.end).toISOString(), "2026-10-31T23:00:00.000Z");
  assert.equal(oct.end - oct.start, 31 * 24 * 3600 * 1000 + 3600 * 1000);
});

test("previousMonthKey/monthLabel/isFutureMonth/parseMonthKey", () => {
  assert.equal(MR.previousMonthKey(T("2026-03-15T10:00:00Z")), "2026-02");
  assert.equal(MR.previousMonthKey(T("2026-01-15T10:00:00Z")), "2025-12"); // Jahreswechsel
  assert.equal(MR.monthLabel("2026-03"), "März 2026");
  assert.equal(MR.isFutureMonth("2099-01"), true);
  assert.equal(MR.isFutureMonth(MR.monthKeyOf()), false);
  assert.equal(MR.parseMonthKey("quatsch"), null);
  assert.equal(MR.parseMonthKey("2026-13"), null);
});

test("percentile: p=50 wie median(), 90.-Perzentil linear interpoliert, leere Liste ohne Wert", () => {
  assert.equal(R.percentile([], 90), null);
  assert.equal(R.percentile([5], 90), 5);
  assert.equal(R.percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 90), 9.1);
  assert.equal(R.percentile([1, 3, 5, 7], 50), R.median([1, 3, 5, 7]));
});

test("inSendWindow: nur der 1. eines Monats, 06:00–07:59 Berlin", () => {
  assert.equal(MR.inSendWindow(T("2026-10-01T04:30:00Z")), true); // 06:30 Berlin (CEST, UTC+2)
  assert.equal(MR.inSendWindow(T("2026-10-01T07:00:00Z")), false); // 09:00 Berlin
  assert.equal(MR.inSendWindow(T("2026-10-02T04:30:00Z")), false); // falscher Tag
});

// --- Kennzahlen auf einer bekannten Datenlage --------------------------------------------------------
// Berichtsmonat März 2026. T1/T2 im Monat angelegt UND gelöst, T3 im Monat angelegt und noch
// offen, T4 aus Februar aber mit einer Tätigkeit im März (muss trotzdem in der Ticketliste
// stehen, aber nicht bei "neu"/"gelöst" zählen).
function seed() {
  const db = openDb(":memory:");
  migrate(db);
  db.prepare("INSERT INTO customers (id, name, contact_name, form_enabled, created_at) VALUES (10, 'Musterbau GmbH', 'Frau Muster', 0, 0)").run();
  db.prepare(
    `INSERT INTO contracts (id, customer_id, name, kind, period, period_start, hours_included, hourly_rate, active, created_at)
     VALUES (1, 10, 'Stundenpaket', 'stundenpaket', 'monat', '2026-01-01', 10, 100, 1, 0)`
  ).run();
  db.prepare("INSERT INTO users_seen (username, name, email, last_seen_at) VALUES ('a.schmidt', 'Anna Schmidt', 'a@example', 0)").run();
  const insert = db.prepare(
    `INSERT INTO tickets (id, number, customer_id, contract_id, title, status, priority, category, source, created_at, updated_at,
       first_response_at, resolved_at, sla_response_due_at, sla_resolve_due_at, public_token)
     VALUES (?, ?, 10, 1, ?, ?, ?, 'Störung', 'intern', ?, ?, ?, ?, ?, ?, ?)`
  );
  // T1: Reaktion nach 1 h (Frist 8 h -> erfüllt), Lösung nach 4 h (Frist 72 h -> erfüllt).
  insert.run(1, 1001, "Drucker", "geloest", "normal", T("2026-03-05T08:00:00Z"), T("2026-03-05T12:00:00Z"),
    T("2026-03-05T09:00:00Z"), T("2026-03-05T12:00:00Z"), T("2026-03-05T16:00:00Z"), T("2026-03-08T08:00:00Z"), "tok1");
  // T2: Reaktion nach 10 h (Frist bis 12:00 -> verletzt), Lösung nach 20 h (Frist erfüllt).
  insert.run(2, 1002, "VPN", "geloest", "hoch", T("2026-03-06T08:00:00Z"), T("2026-03-07T04:00:00Z"),
    T("2026-03-06T18:00:00Z"), T("2026-03-07T04:00:00Z"), T("2026-03-06T12:00:00Z"), T("2026-03-09T08:00:00Z"), "tok2");
  // T3: im März angelegt, noch offen — Fristen weit in der Zukunft (Dezember), zählt bei der
  // SLA-Quote nicht mit ("entschieden" ist nur, was erfüllt oder verletzt ist).
  insert.run(3, 1003, "Umzug", "offen", "niedrig", T("2026-03-20T08:00:00Z"), T("2026-03-20T08:00:00Z"),
    null, null, T("2026-12-01T08:00:00Z"), T("2026-12-02T08:00:00Z"), "tok3");
  // T4: im Februar angelegt, wartet weiter auf den Kunden — darf bei "neu"/"gelöst" im März nicht
  // mitzählen, aber wegen der Tätigkeit unten trotzdem in der Ticketliste des März-Berichts stehen.
  insert.run(4, 1004, "Altfall", "wartet_kunde", "normal", T("2026-02-10T08:00:00Z"), T("2026-03-04T08:00:00Z"),
    T("2026-02-10T09:00:00Z"), null, T("2026-02-10T16:00:00Z"), T("2026-02-13T08:00:00Z"), "tok4");

  const time = db.prepare(
    "INSERT INTO time_entries (ticket_id, customer_id, contract_id, author, minutes, billable, activity_type, description, worked_on, created_at) VALUES (?, 10, 1, 'a.schmidt', ?, ?, 'AZ0', ?, ?, 0)"
  );
  time.run(1, 60, 1, "Vor Ort", "2026-03-05");
  time.run(2, 90, 1, "Fernwartung", "2026-03-06");
  time.run(4, 30, 1, "Rueckfrage zum Altfall", "2026-03-10"); // Tätigkeit im Berichtsmonat, Ticket aus Februar
  return db;
}

const NOW = T("2026-03-25T00:00:00Z"); // vor allen Fristen von T3 — die Frist bleibt "läuft noch"

test("buildMonthlyReport: Tickets neu/gelöst/offen", () => {
  const db = seed();
  const r = MR.buildMonthlyReport(db, 10, "2026-03", { scope: SYSTEM, now: NOW });
  assert.equal(r.tickets.new, 3); // T1, T2, T3 — nicht T4 (Februar)
  assert.equal(r.tickets.closed, 2); // T1, T2 im März gelöst
  assert.equal(r.tickets.openNow, 2); // T3 (offen) + T4 (wartet_kunde), Stand: Berichtserstellung
  // Ticketliste: T1/T2/T3 (Monat) UND T4 (Tätigkeit im Monat) — vier Zeilen, nicht drei.
  assert.deepEqual(r.tickets.list.map((t) => t.number).sort(), [1001, 1002, 1003, 1004]);
  const t4 = r.tickets.list.find((t) => t.number === 1004);
  assert.equal(t4.minutes, 30);
  assert.equal(t4.status, "wartet_kunde");
});

test("buildMonthlyReport: Reaktions- und Lösungszeit (Median/90.-Perzentil) über die im Monat gelösten Tickets", () => {
  const db = seed();
  const r = MR.buildMonthlyReport(db, 10, "2026-03", { scope: SYSTEM, now: NOW });
  // Reaktion: T1 1 h, T2 10 h -> Median 5,5 h, 90 % = 1 + 0,9*(10-1) = 9,1 h.
  assert.equal(r.responseTime.count, 2);
  assert.equal(r.responseTime.medianHours, 5.5);
  assert.equal(r.responseTime.p90Hours, 9.1);
  // Lösung: T1 4 h, T2 20 h -> Median 12 h, 90 % = 4 + 0,9*(20-4) = 18,4 h.
  assert.equal(r.resolutionTime.count, 2);
  assert.equal(r.resolutionTime.medianHours, 12);
  assert.equal(r.resolutionTime.p90Hours, 18.4);
});

test("buildMonthlyReport: SLA-Quote je Kunde — nur entschiedene Fristen der im Monat angelegten Tickets", () => {
  const db = seed();
  const r = MR.buildMonthlyReport(db, 10, "2026-03", { scope: SYSTEM, now: NOW });
  // Reaktion: T1 erfüllt, T2 verletzt, T3 offen/nicht entschieden -> 1 von 2 = 50 %.
  assert.equal(r.sla.response.decided, 2);
  assert.equal(r.sla.response.met, 1);
  assert.equal(r.sla.response.missed, 1);
  assert.equal(r.sla.response.percent, 50);
  // Lösung: T1 und T2 beide erfüllt, T3 offen -> 100 %.
  assert.equal(r.sla.resolve.decided, 2);
  assert.equal(r.sla.resolve.percent, 100);
});

test("buildMonthlyReport: Kontingentverbrauch vs. Vertrag im Berichtsmonat", () => {
  const db = seed();
  const r = MR.buildMonthlyReport(db, 10, "2026-03", { scope: SYSTEM, now: NOW });
  assert.equal(r.contracts.length, 1);
  const c = r.contracts[0];
  // 60 + 90 + 30 = 180 Minuten von 600 (10 h) Kontingent = 30 %.
  assert.equal(c.usageInMonth.minutesUsed, 180);
  assert.equal(c.usageInMonth.includedMinutes, 600);
  assert.equal(c.usageInMonth.percent, 30);
  assert.equal(c.usageInMonth.exceeded, false);
});

test("buildMonthlyReport: Tätigkeiten je Zeitart — abrechenbar vs. nicht, alle drei Einträge im Monat", () => {
  const db = seed();
  const r = MR.buildMonthlyReport(db, 10, "2026-03", { scope: SYSTEM, now: NOW });
  assert.equal(r.activities.totals.entries, 3);
  assert.equal(r.activities.totals.minutes, 180);
  assert.equal(r.activities.totals.billableMinutes, 180);
  assert.equal(r.activities.totals.nonBillableMinutes, 0);
  assert.equal(r.activities.byUser.length, 1);
  assert.equal(r.activities.byUser[0].authorName, "Anna Schmidt");
  assert.equal(r.activities.byUser[0].minutes, 180);
});

test("buildMonthlyReport: unbekannter Kunde liefert null, unbekannter Monat auch", () => {
  const db = seed();
  assert.equal(MR.buildMonthlyReport(db, 999999, "2026-03", { scope: SYSTEM }), null);
  assert.equal(MR.buildMonthlyReport(db, 10, "quatsch", { scope: SYSTEM }), null);
});

// --- HTTP: Route, Rechte, PDF, ZIP ------------------------------------------------------------------
const ADMIN = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a@example.test", "X-Authentik-Groups": "admins" };
// Kein Administrator — die Rechte müssen wie beim Leistungsnachweis sein: kein requireAdmin, jeder
// angemeldete Nutzer von tickets darf den Monatsbericht sehen.
const PLAIN = { ...ADMIN, "X-Authentik-Username": "b.keller", "X-Authentik-Name": "Ben Keller", "X-Authentik-Groups": "tool-tickets" };

let server;
let base;
let customerId;

async function call(method, url, { body, headers = ADMIN, raw = false } = {}) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  if (raw) return res;
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data, text };
}

before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  await call("GET", "/api/me");
  customerId = (await call("POST", "/api/customers", { body: { name: "Zahnarztpraxis Dr. Beispiel" } })).data.id;
  const ticketId = (await call("POST", "/api/tickets", { body: { customerId, title: "Server neu gestartet" } })).data.id;
  await call("POST", `/api/tickets/${ticketId}/time`, { body: { minutes: 45, description: "Neustart begleitet", workedOn: MR.monthKeyOf() + "-01" } });
});
after(() => server.close());

test("HTTP: 403 ohne Internal-Auth", async () => {
  const r = await call("GET", `/api/reports/monatsbericht?customerId=${customerId}`, { headers: {} });
  assert.equal(r.status, 403);
});

test("HTTP: ein nicht-administrativer Nutzer (tool-tickets) darf den Monatsbericht sehen, wie beim Leistungsnachweis", async () => {
  const r = await call("GET", `/api/reports/monatsbericht?customerId=${customerId}`, { headers: PLAIN });
  assert.equal(r.status, 200);
  assert.equal(r.data.customer.id, customerId);
});

test("HTTP: ohne ?month gilt der Vormonat als Vorgabe", async () => {
  const r = await call("GET", `/api/reports/monatsbericht?customerId=${customerId}`);
  assert.equal(r.status, 200);
  assert.equal(r.data.month, MR.previousMonthKey());
});

test("HTTP: ungültiger oder zukünftiger Monat ist 400, unbekannter Kunde 404", async () => {
  assert.equal((await call("GET", `/api/reports/monatsbericht?customerId=${customerId}&month=quatsch`)).status, 400);
  assert.equal((await call("GET", `/api/reports/monatsbericht?customerId=${customerId}&month=2099-01`)).status, 400);
  assert.equal((await call("GET", `/api/reports/monatsbericht?customerId=999999&month=2026-03`)).status, 404);
});

test("HTTP: format=pdf liefert echte PDF-Bytes mit mindestens einer Seite", async () => {
  const res = await call("GET", `/api/reports/monatsbericht?customerId=${customerId}&month=${MR.monthKeyOf()}&format=pdf`, { raw: true });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "application/pdf");
  assert.match(res.headers.get("content-disposition"), /attachment; filename="Monatsbericht_/);
  const buffer = Buffer.from(await res.arrayBuffer());
  assert.ok(buffer.length > 1000, `PDF ist zu klein (${buffer.length} Bytes)`);
  assert.equal(buffer.subarray(0, 5).toString("latin1"), "%PDF-");
  assert.equal(buffer.subarray(-6).toString("latin1").trim(), "%%EOF");
  // Mindestens eine Seite: pdfkit trägt "/Count " im geschriebenen Seitenbaum ein.
  assert.match(buffer.toString("latin1"), /\/Count\s+[1-9]\d*/);
});

test("HTTP: Sammel-ZIP aller Kunden mit Aktivität im Monat", async () => {
  const res = await call("GET", `/api/reports/monatsberichte.zip?month=${MR.monthKeyOf()}`, { raw: true });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "application/zip");
  assert.match(res.headers.get("content-disposition"), /attachment; filename="Monatsberichte_/);
  const buffer = Buffer.from(await res.arrayBuffer());
  assert.equal(buffer.subarray(0, 2).toString("latin1"), "PK");
  // Der eine Kunde mit einer Tätigkeit im Monat muss namentlich als Eintrag auftauchen.
  assert.ok(buffer.toString("latin1").includes("Zahnarztpraxis"), "Dateiname im ZIP fehlt");
});

test("HTTP: Kunde im Papierkorb ist 404", async () => {
  const trashCustomer = (await call("POST", "/api/customers", { body: { name: "Zu löschen" } })).data.id;
  const db = require("../lib/db").getDb();
  db.prepare("UPDATE customers SET active = 0 WHERE id = ?").run(trashCustomer);
  const r = await call("GET", `/api/reports/monatsbericht?customerId=${trashCustomer}`);
  assert.equal(r.status, 404);
});
