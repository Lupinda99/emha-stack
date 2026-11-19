// Reisezeit erfassen (Vorbild Altsystem Docbee, Dialog „Reisezeit hinzufügen"): Reisezeit ist eine
// Tätigkeit mit der neuen Zeitart RZ (abrechenbar, zählt nicht aufs Vertragskontingent, Faktor 1),
// dazu zwei zusätzliche Spalten an time_entries (km, travel_mode). Migration 7.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-travel-"));
process.env.INTERNAL_SECRET = "test";
delete process.env.TICKETS_SMTP_HOST;
require("@emha/stack-core/service-auth-testkit").off("tickets", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "status");

const { openDb, migrate, SCHEMA, MIGRATIONS } = require("../lib/db");
const AT = require("../lib/activity-types");
const TRAVEL = require("../lib/travel");
const report = require("../lib/report");
const nachweisPdf = require("../lib/nachweis-pdf");
const { createApp } = require("../server");

const ADMIN = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a@example.test", "X-Authentik-Groups": "admins" };

let server;
let base;
let customerId;
let contractId;
let ticketId;
const TODAY = new Date().toISOString().slice(0, 10);

async function call(method, url, { body, headers = ADMIN } = {}) {
  const res = await fetch(base + url, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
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
  customerId = (await call("POST", "/api/customers", { body: { name: "Reisebau GmbH" } })).data.id;
  contractId = (await call("POST", "/api/contracts", { body: { customerId, name: "Einzelabrechnung", kind: "einzelabrechnung", period: "monat", periodStart: "2026-01-01", hourlyRate: 100 } })).data.id;
  ticketId = (await call("POST", "/api/tickets", { body: { customerId, contractId, title: "Vor-Ort-Termin" } })).data.id;
});
after(() => server.close());

// --- Bibliothek ------------------------------------------------------------------------------------

test("Migration 7: RZ ab Werk (abrechenbar, kein Kontingent, Faktor 1), km/travel_mode additiv, idempotent", () => {
  const db = openDb(":memory:");
  // Datenbank auf dem Stand vor dieser Runde (Schema + Schritte 1–6) …
  db.exec(SCHEMA);
  const insertVersion = db.prepare("INSERT INTO schema_version (version, applied_at) VALUES (?, 0)");
  for (const m of MIGRATIONS.filter((x) => x.version <= 6)) { m.up(db); insertVersion.run(m.version); }
  const colsBefore = db.prepare("PRAGMA table_info(time_entries)").all().map((c) => c.name);
  assert.ok(!colsBefore.includes("km"));
  // … dann der normale Start: Migration 7 kommt dran.
  migrate(db);
  const cols = db.prepare("PRAGMA table_info(time_entries)").all().map((c) => c.name);
  assert.ok(cols.includes("km"));
  assert.ok(cols.includes("travel_mode"));
  const rz = AT.get(db, "RZ");
  assert.ok(rz);
  assert.equal(rz.billable, true);
  assert.equal(rz.countsQuota, false);
  assert.equal(rz.factor, 1);
  assert.equal(rz.active, true);
  // Idempotent: ein zweiter Start ändert nichts und wirft nicht, RZ bleibt genau einmal da.
  assert.doesNotThrow(() => migrate(db));
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM activity_types WHERE code = 'RZ'").get().n, 1);
  // Eine von Hand geänderte Bezeichnung übersteht den erneuten Seed (INSERT OR IGNORE).
  db.prepare("UPDATE activity_types SET label = 'Reisezeit (eigen)' WHERE code = 'RZ'").run();
  AT.seedDefaults(db);
  assert.equal(AT.get(db, "RZ").label, "Reisezeit (eigen)");
});

test("validateKm: 0–2000 mit einer Nachkommastelle, deutsches Komma, leer bleibt null", () => {
  assert.equal(TRAVEL.validateKm("").value, null);
  assert.equal(TRAVEL.validateKm(null).value, null);
  assert.equal(TRAVEL.validateKm("42,5").value, 42.5);
  assert.equal(TRAVEL.validateKm(42.55).value, 42.6); // eine Nachkommastelle
  assert.equal(TRAVEL.validateKm(0).value, 0);
  assert.equal(TRAVEL.validateKm(2000).value, 2000);
  assert.match(TRAVEL.validateKm(2000.1).error, /zwischen 0 und 2000/);
  assert.match(TRAVEL.validateKm(-1).error, /zwischen 0 und 2000/);
  assert.match(TRAVEL.validateKm("abc").error, /zwischen 0 und 2000/);
});

// --- HTTP ------------------------------------------------------------------------------------------

test("Reisezeit erfassen: km und Reiseart speichern, in der Tätigkeit und der Summenzeile sichtbar", async () => {
  const a = await call("POST", `/api/tickets/${ticketId}/time`, { body: {
    activityType: "RZ", minutes: 45, km: "42,5", travelMode: "pkw", description: "Anfahrt", workedOn: TODAY,
  } });
  assert.equal(a.status, 201);
  assert.equal(a.data.activityType, "RZ");

  const t = (await call("GET", `/api/tickets/${ticketId}`)).data;
  const entry = t.timeEntries.find((e) => e.id === a.data.id);
  assert.equal(entry.km, 42.5);
  assert.equal(entry.travelMode, "pkw");
  assert.equal(entry.billable, true); // RZ ist abrechenbar
  assert.equal(t.totalKm, 42.5);
  // RZ zählt nicht aufs Kontingent (wie ANF), ist aber abrechenbar.
  const types = (await call("GET", "/api/activity-types")).data.activityTypes;
  const rz = types.find((x) => x.code === "RZ");
  assert.equal(rz.billable, true);
  assert.equal(rz.countsQuota, false);
});

test("Ablehnung: km/Reiseart nur bei Zeitart RZ", async () => {
  const withoutType = await call("POST", `/api/tickets/${ticketId}/time`, { body: { minutes: 20, description: "Server geprüft", km: 10 } });
  assert.equal(withoutType.status, 400);
  assert.match(withoutType.data.error, /nur bei Zeitart RZ/);
  const withAz0 = await call("POST", `/api/tickets/${ticketId}/time`, { body: { activityType: "AZ0", minutes: 20, description: "Server geprüft", travelMode: "pkw" } });
  assert.equal(withAz0.status, 400);
  assert.match(withAz0.data.error, /nur bei Zeitart RZ/);
});

test("Ablehnung: unbekannte Reiseart", async () => {
  const r = await call("POST", `/api/tickets/${ticketId}/time`, { body: { activityType: "RZ", minutes: 20, description: "Anfahrt", travelMode: "ubahn" } });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /Reiseart/);
});

test("Ablehnung: km außerhalb 0–2000", async () => {
  const r = await call("POST", `/api/tickets/${ticketId}/time`, { body: { activityType: "RZ", minutes: 20, description: "Anfahrt", km: 5000 } });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /Kilometer/);
});

test("Bearbeiten: PATCH ändert km/Reiseart, bleibt sonst wie ein normaler Tätigkeitseintrag", async () => {
  const created = await call("POST", `/api/tickets/${ticketId}/time`, { body: { activityType: "RZ", minutes: 30, km: 10, travelMode: "oepnv", description: "Rückfahrt", workedOn: TODAY } });
  const id = created.data.id;
  const patched = await call("PATCH", `/api/tickets/${ticketId}/time/${id}`, { body: { activityType: "RZ", minutes: 30, km: 15.5, travelMode: "firmenwagen", description: "Rückfahrt" } });
  assert.equal(patched.status, 200);
  const e = (await call("GET", `/api/tickets/${ticketId}`)).data.timeEntries.find((x) => x.id === id);
  assert.equal(e.km, 15.5);
  assert.equal(e.travelMode, "firmenwagen");
});

test("Zusammenführen: die Kilometer der Reisezeit wandern mit auf das Zielticket", async () => {
  const source = (await call("POST", "/api/tickets", { body: { customerId, contractId, title: "Doppel" } })).data.id;
  const target = (await call("POST", "/api/tickets", { body: { customerId, contractId, title: "Ziel" } })).data.id;
  const rz = await call("POST", `/api/tickets/${source}/time`, { body: { activityType: "RZ", minutes: 20, km: 8, travelMode: "fahrrad_fuss", description: "Anfahrt" } });
  await call("POST", `/api/tickets/${source}/merge`, { body: { targetId: target } });
  const merged = (await call("GET", `/api/tickets/${target}`)).data;
  const entry = merged.timeEntries.find((e) => e.id === rz.data.id);
  assert.ok(entry, "Tätigkeit ist am Zielticket");
  assert.equal(entry.km, 8);
  assert.equal(entry.travelMode, "fahrrad_fuss");
});

test("Leistungsnachweis: Kilometer-Spalte am Ende der CSV, Summe je Zeitart und gesamt", async () => {
  const custId = (await call("POST", "/api/customers", { body: { name: "Nachweis-Kunde Reise" } })).data.id;
  const cId = (await call("POST", "/api/contracts", { body: { customerId: custId, name: "Einzelabrechnung", kind: "einzelabrechnung", period: "monat", periodStart: "2026-01-01", hourlyRate: 100 } })).data.id;
  const tId = (await call("POST", "/api/tickets", { body: { customerId: custId, contractId: cId, title: "Reise-Ticket" } })).data.id;
  await call("POST", `/api/tickets/${tId}/time`, { body: { activityType: "RZ", minutes: 30, km: 20, travelMode: "pkw", description: "Anfahrt", workedOn: TODAY } });
  await call("POST", `/api/tickets/${tId}/time`, { body: { activityType: "RZ", minutes: 25, km: 20, travelMode: "pkw", description: "Rückfahrt", workedOn: TODAY } });
  await call("POST", `/api/tickets/${tId}/time`, { body: { minutes: 40, description: "Vor Ort gearbeitet", workedOn: TODAY } });

  const rNachweis = (await call("GET", `/api/reports/leistungsnachweis?customerId=${custId}&from=${TODAY}&to=${TODAY}`)).data;
  const rzGroup = rNachweis.activityTypes.find((g) => g.code === "RZ");
  assert.equal(rzGroup.km, 40);
  assert.equal(rNachweis.totals.km, 40);

  const csvRes = await call("GET", `/api/reports/leistungsnachweis?customerId=${custId}&from=${TODAY}&to=${TODAY}&format=csv`);
  assert.equal(csvRes.status, 200);
  const csvLines = csvRes.text.replace(/^﻿/, "").split("\r\n");
  assert.equal(csvLines[0], report.CSV_HEADER.join(";"));
  assert.equal(csvLines[0].split(";").slice(-2)[0], "Kilometer");
  const rzLines = csvLines.filter((l) => l.startsWith("RZ;"));
  assert.ok(rzLines.some((l) => l.endsWith(";20,0;taetigkeit")), rzLines.join("\n"));
  assert.ok(rzLines.some((l) => l.startsWith("RZ;Summe") && l.endsWith(";40,0;taetigkeit")), rzLines.join("\n"));

  const invoiceRes = await call("GET", `/api/reports/leistungsnachweis?customerId=${custId}&from=${TODAY}&to=${TODAY}&format=invoice-csv`);
  const invLines = invoiceRes.text.replace(/^﻿/, "").split("\r\n");
  assert.equal(invLines[0], nachweisPdf.INVOICE_HEADER.join(";"));
  assert.equal(invLines[0].split(";").slice(-2)[0], "Kilometer");
  assert.ok(invLines.some((l) => l.startsWith("RZ;") && l.endsWith(";20,0;taetigkeit")), invLines.join("\n"));
  assert.ok(invLines.some((l) => l.startsWith("Gesamt;") && l.endsWith(";40,0;")), invLines.join("\n"));

  // PDF: kein Absturz mit einer RZ-Zeile in der Tabelle.
  const pdfRes = await call("GET", `/api/reports/leistungsnachweis?customerId=${custId}&from=${TODAY}&to=${TODAY}&format=pdf`);
  assert.equal(pdfRes.status, 200);
});
