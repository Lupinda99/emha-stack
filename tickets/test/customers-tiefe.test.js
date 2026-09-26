// Anbindung an den Kundenstamm aus der Tiefe-Runde 2026-09-26 (customers Pakete 3 und 5):
// Abrechnungsstamm im DATEV-/CSV-Export und im Beleg, Auskunft-Endpunkt, „Ehemaliger Kontakt".
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-customers-tiefe-"));
process.env.INTERNAL_SECRET = "test";
process.env.CUSTOMERS_INTERNAL_SECRET = "console-secret";
process.env.CUSTOMERS_URL = "http://127.0.0.1:1";
delete process.env.TICKETS_SMTP_HOST;
delete process.env.ANTHROPIC_API_KEY;

const F = require("../lib/billing-formats");
const { createApp } = require("../server");
const { getDb } = require("../lib/db");

const DATEV = { consultantNo: "1234567", clientNo: "1", fiscalYearStart: "01-01", accountLength: 4, chart: "SKR03", revenueAccounts: { 1900: "8400", 700: "8300", 0: "8120" }, defaultDebtor: "" };

function doc(customer) {
  const snap = { ...F.sampleSnapshot(), customer };
  return F.document(snap, F.DEFAULTS.common);
}
function debtorOf(file) {
  const line = file.body.toString("latin1").split("\r\n")[2];
  return line.split(";")[6];
}

test("DATEV: DATEV-Konto vor Debitorennummer vor Kundennummer, sonst Sammeldebitor", () => {
  assert.equal(debtorOf(F.renderDatev(doc({ name: "A", number: "10001", billing: { datevAccount: "10077", debtorNumber: "10099" } }), DATEV)), "10077");
  assert.equal(debtorOf(F.renderDatev(doc({ name: "A", number: "10001", billing: { debtorNumber: "10099" } }), DATEV)), "10099");
  assert.equal(debtorOf(F.renderDatev(doc({ name: "A", number: "10001", billing: { debtorNumber: "D-99" } }), DATEV)), "10001", "unpassende Debitorennummer fällt auf die Kundennummer");
  assert.equal(debtorOf(F.renderDatev(doc({ name: "A", number: "K-1" }), { ...DATEV, defaultDebtor: "19999" })), "19999");
  const err = F.renderDatev(doc({ name: "A", number: "K-1" }), DATEV);
  assert.match(err.error, /DATEV-Debitorenkonto/);
});

test("Beleg: Zahlungsziel des Kunden vor dem der Vorlage; CSV-Spalte Debitorennummer", () => {
  assert.equal(doc({ name: "A", billing: { paymentTermsDays: 7 } }).paymentTermDays, 7);
  assert.equal(doc({ name: "A" }).paymentTermDays, F.DEFAULTS.common.paymentTermDays);
  const csv = F.renderCsv(doc({ name: "A", number: "K-1", billing: { debtorNumber: "D-42" } }), { ...F.DEFAULTS.csv, columns: ["kunde", "debitor"] });
  assert.match(csv.body.toString("utf8"), /A;D-42/);
});

let server;
let base;
before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

test("Auskunft: Tickets je Kontakt-Id und Melder-Adresse, nur mit Kundenstamm-Secret", async () => {
  const db = getDb();
  const cid = db.prepare("INSERT INTO customers (name, central_id, number, active, created_at) VALUES ('Auskunft GmbH', 'c-1', 'K-9', 1, 0)").run().lastInsertRowid;
  db.prepare("INSERT INTO tickets (number, customer_id, title, status, contact_central_id, created_at, updated_at) VALUES (5001, ?, 'Als Kontakt', 'neu', 'k-1', 0, 0)").run(cid);
  db.prepare("INSERT INTO tickets (number, customer_id, title, status, reporter_email, created_at, updated_at) VALUES (5002, ?, 'Als Melder', 'neu', 'Petra@Example.test', 0, 0)").run(cid);
  db.prepare("INSERT INTO tickets (number, customer_id, title, status, created_at, updated_at) VALUES (5003, ?, 'Fremd', 'neu', 0, 0)").run(cid);
  const url = `${base}/api/internal/contacts/k-1/auskunft?email=petra%40example.test`;
  assert.equal((await fetch(url, { headers: { "X-Internal-Auth": "test" } })).status, 404, "App-eigenes Secret reicht nicht");
  const res = await fetch(url, { headers: { "X-Internal-Auth": "console-secret" } });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.deepEqual(data.tickets.map((t) => [t.nummer, t.rolle.join(",")]), [[5001, "Ansprechpartner"], [5002, "Melder"]]);
});
