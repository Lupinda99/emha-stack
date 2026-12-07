// Berichte: reine Berechnung (lib/reports.js) auf einer im Speicher aufgebauten Datenbank plus
// die beiden HTTP-Formen (JSON und CSV je Tabelle).
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { SYSTEM } = require("@emha/stack-core/stack-scope"); // Bausteine direkt: Kundenkreis ausdrücklich „alle“
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-reports-"));
process.env.INTERNAL_SECRET = "test";
delete process.env.TICKETS_SMTP_HOST;

const R = require("../lib/reports");
const { openDb, migrate } = require("../lib/db");
const { createApp } = require("../server");

const AUTH = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a@example", "X-Authentik-Groups": "admins" };
let server;
let base;

async function call(method, url, { body, headers = AUTH, raw = false } = {}) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  if (raw) return res;
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data, text };
}

const T = (iso) => Date.parse(iso);

// Eine kleine, vollständig bekannte Datenlage — so ist jede erwartete Zahl von Hand nachrechenbar.
function seed() {
  const db = openDb(":memory:");
  migrate(db);
  db.prepare("INSERT INTO customers (id, name, form_enabled, created_at) VALUES (10, 'Musterbau GmbH', 0, 0), (20, 'Kanzlei Muster & Partner', 0, 0)").run();
  db.prepare("INSERT INTO users_seen (username, name, email, last_seen_at) VALUES ('a.schmidt', 'Anna Schmidt', 'a@example', 0), ('b.keller', 'Ben Keller', 'b@example', 0)").run();
  const insert = db.prepare(
    `INSERT INTO tickets (id, number, customer_id, title, status, priority, category, source, created_at, updated_at,
       first_response_at, resolved_at, sla_response_due_at, sla_resolve_due_at, public_token)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'intern', ?, ?, ?, ?, ?, ?, ?)`
  );
  // T1: Kunde 1, Januar, gelöst nach 4 h, beide Fristen eingehalten
  insert.run(1, 1001, 10, "Drucker", "geloest", "normal", "Störung", T("2026-01-05T08:00:00Z"), T("2026-01-05T12:00:00Z"), T("2026-01-05T09:00:00Z"), T("2026-01-05T12:00:00Z"), T("2026-01-05T16:00:00Z"), T("2026-01-08T08:00:00Z"), "tok1");
  // T2: Kunde 1, Januar, gelöst nach 10 h, Reaktion verletzt (erst nach der Frist), Lösung ok
  insert.run(2, 1002, 10, "VPN", "geloest", "hoch", "Störung", T("2026-01-06T08:00:00Z"), T("2026-01-06T18:00:00Z"), T("2026-01-06T14:00:00Z"), T("2026-01-06T18:00:00Z"), T("2026-01-06T12:00:00Z"), T("2026-01-09T08:00:00Z"), "tok2");
  // T3: Kunde 2, Februar, gelöst nach 6 h
  insert.run(3, 1003, 20, "Mail", "geloest", "normal", "Anfrage", T("2026-02-02T08:00:00Z"), T("2026-02-02T14:00:00Z"), T("2026-02-02T09:00:00Z"), T("2026-02-02T14:00:00Z"), T("2026-02-02T16:00:00Z"), T("2026-02-05T08:00:00Z"), "tok3");
  // T4: Kunde 2, Februar, noch offen, Fristen laufen (zählt nicht in die Quote)
  insert.run(4, 1004, 20, "Umzug", "offen", "niedrig", "Projekt", T("2026-02-10T08:00:00Z"), T("2026-02-10T08:00:00Z"), null, null, T("2026-12-01T08:00:00Z"), T("2026-12-02T08:00:00Z"), "tok4");
  const time = db.prepare("INSERT INTO time_entries (ticket_id, customer_id, author, minutes, billable, description, worked_on, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0)");
  time.run(1, 10, "a.schmidt", 60, 1, "Vor Ort", "2026-01-05");
  time.run(2, 10, "a.schmidt", 30, 0, "Kulanz", "2026-01-06");
  time.run(3, 20, "b.keller", 90, 1, "Fernwartung", "2026-02-02");
  return db;
}

before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

test("median: leere Liste hat keinen Median, gerade Anzahl mittelt", () => {
  assert.equal(R.median([]), null);
  assert.equal(R.median([5]), 5);
  assert.equal(R.median([1, 3]), 2);
  assert.equal(R.median([9, 1, 5]), 5);
});

test("Tickets je Kunde und Monat: Kreuztabelle mit Monatsspalten und Summe", () => {
  const db = seed();
  const r = R.ticketsByCustomerMonth(db, R.rangeMs("2026-01-01", "2026-02-28"), SYSTEM);
  assert.deepEqual(r.months, ["2026-01", "2026-02"]);
  assert.equal(r.total, 4);
  const kanzlei = r.rows.find((x) => x.customerId === 20);
  assert.equal(kanzlei.total, 2);
  assert.equal(kanzlei.months["2026-02"], 2);
  assert.equal(kanzlei.months["2026-01"], undefined);
});

test("Durchlaufzeit: Median über die im Zeitraum gelösten Tickets, je Priorität getrennt", () => {
  const db = seed();
  const r = R.cycleTime(db, R.rangeMs("2026-01-01", "2026-02-28"), undefined, SYSTEM);
  assert.equal(r.count, 3);
  // 4 h, 10 h, 6 h → sortiert 4/6/10 → Median 6 h
  assert.equal(r.medianHours, 6);
  assert.equal(r.byPriority.normal.count, 2);
  assert.equal(r.byPriority.normal.medianHours, 5); // (4 + 6) / 2
  assert.equal(r.byPriority.hoch.medianHours, 10);
});

test("Durchlaufzeit: Zeitraum ohne gelöste Tickets liefert keinen Median statt 0", () => {
  const db = seed();
  const r = R.cycleTime(db, R.rangeMs("2026-03-01", "2026-03-31"), undefined, SYSTEM);
  assert.equal(r.count, 0);
  assert.equal(r.medianHours, null);
});

test("SLA-Quote: nur entschiedene Fristen zählen, offene nicht", () => {
  const db = seed();
  const r = R.slaQuote(db, R.rangeMs("2026-01-01", "2026-02-28"), T("2026-02-11T08:00:00Z"), undefined, SYSTEM);
  assert.equal(r.tickets, 4);
  // Reaktion: T1 ok, T2 verletzt, T3 ok, T4 offen und noch nicht fällig → 2 von 3 = 66,7 %
  assert.equal(r.response.decided, 3);
  assert.equal(r.response.met, 2);
  assert.equal(r.response.missed, 1);
  assert.equal(r.response.percent, 66.7);
  // Lösung: T1/T2/T3 rechtzeitig, T4 offen → 100 %
  assert.equal(r.resolve.percent, 100);
});

test("Auslastung je Techniker: Minuten abrechenbar und nicht abrechenbar getrennt", () => {
  const db = seed();
  const r = R.utilization(db, "2026-01-01", "2026-02-28", SYSTEM);
  const anna = r.rows.find((x) => x.author === "a.schmidt");
  assert.equal(anna.authorName, "Anna Schmidt");
  assert.equal(anna.minutes, 90);
  assert.equal(anna.billableMinutes, 60);
  assert.equal(anna.nonBillableMinutes, 30);
  assert.equal(anna.billablePercent, 66.7);
  assert.equal(r.totals.minutes, 180);
  assert.equal(r.totals.billableMinutes, 150);
});

test("Top-Kategorien: Anteil in Prozent, Tickets ohne Kategorie mit Wort", () => {
  const db = seed();
  const r = R.topCategories(db, R.rangeMs("2026-01-01", "2026-02-28"), undefined, SYSTEM);
  assert.equal(r.total, 4);
  assert.equal(r.rows[0].category, "Störung");
  assert.equal(r.rows[0].count, 2);
  assert.equal(r.rows[0].percent, 50);
});

test("CSV je Tabelle: BOM, Semikolon und die erwarteten Kopfzeilen", () => {
  const db = seed();
  const report = R.overview(db, { scope: SYSTEM, from: "2026-01-01", to: "2026-02-28", now: T("2026-02-11T08:00:00Z") });
  const kunden = R.toCsv(report, "kunden");
  assert.ok(kunden.startsWith("﻿"));
  assert.equal(kunden.slice(1).split("\r\n")[0], "Kunde;2026-01;2026-02;Gesamt");
  const auslastung = R.toCsv(report, "auslastung");
  // Gebrochene Zahlen mit deutschem Komma, damit Excel sie als Zahl liest.
  assert.ok(auslastung.includes("Anna Schmidt;2;90;60;30;66,7"), auslastung);
  assert.equal(R.toCsv(report, "gibtsnicht"), null);
});

test("HTTP: /api/reports/overview liefert JSON, format=csv eine Tabelle, ungültiger Zeitraum 400", async () => {
  const bad = await call("GET", "/api/reports/overview?from=2026-13-01&to=2026-01-02");
  assert.equal(bad.status, 400);
  const reversed = await call("GET", "/api/reports/overview?from=2026-02-01&to=2026-01-01");
  assert.equal(reversed.status, 400);
  const ok = await call("GET", "/api/reports/overview?from=2026-01-01&to=2026-12-31");
  assert.equal(ok.status, 200);
  assert.ok(ok.data.sla && ok.data.utilization && ok.data.topCategories);
  const csv = await call("GET", "/api/reports/overview?from=2026-01-01&to=2026-12-31&format=csv&table=sla");
  assert.equal(csv.status, 200);
  assert.ok(csv.text.includes("Frist;Eingehalten;Verletzt"));
  const badTable = await call("GET", "/api/reports/overview?from=2026-01-01&to=2026-12-31&format=csv&table=quatsch");
  assert.equal(badTable.status, 400);
});
