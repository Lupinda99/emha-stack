// Anbindung an den Kundenstamm aus der Tiefe-Runde 2026-09-26 (customers Pakete 3 und 5):
// Abrechnungsstamm im DATEV-/CSV-Export und im Beleg, Auskunft-Endpunkt, „Ehemaliger Kontakt".
require("@emha/stack-core/service-auth-testkit").install("tickets", { off: ["portal", "settings"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-customers-tiefe-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").on("tickets", "customers", "doku", "emergency", "go", "know", "labels", "lookup", "pass", "profile", "runbooks", "share", "sites", "speak", "status");
process.env.CUSTOMERS_URL = "http://127.0.0.1:1";
delete process.env.TICKETS_SMTP_HOST;
delete process.env.ANTHROPIC_API_KEY;

const F = require("@emha/stack-core/billing-formats");
const { createApp } = require("../server");
const { getDb } = require("../lib/db");
const express = require("express");
const { registerBillingRoutes } = require("../lib/billing-routes");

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
  assert.match(F.renderDatev(doc({ name: "A", number: "10001", billing: { debtorNumber: "D-99" } }), DATEV).error, /Debitorennummer „D-99“ .*passt nicht/, "ausdrücklich gesetzt, aber unpassend: Fehler statt Ausweichen");
  assert.match(F.renderDatev(doc({ name: "A", number: "10001", billing: { datevAccount: "123", debtorNumber: "10099" } }), { ...DATEV, defaultDebtor: "19999" }).error, /DATEV-Debitorenkonto „123“/);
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
  assert.equal((await fetch(url, { headers: { "X-Internal-Auth": "console-secret" } })).status, 404, "altes Kundenstamm-Geheimnis allein reicht nicht");
  assert.equal((await fetch(url, { headers: require("@emha/stack-core/service-auth-testkit").headers("doku", "tickets") })).status, 404, "Token eines anderen Dienstes reicht nicht");
  const res = await fetch(url, { headers: require("@emha/stack-core/service-auth-testkit").headers("customers", "tickets") });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.deepEqual(data.tickets.map((t) => [t.nummer, t.rolle.join(",")]), [[5001, "Ansprechpartner"], [5002, "Melder"]]);
});

// Festschreiben mit Abrechnungsstamm: Ausfall von customers → 503, unpassendes Debitorenkonto bei
// DATEV-Vorlage → 409; beide Male bleibt der Lauf ein Entwurf.
test("Festschreiben: customers nicht erreichbar → 503, unpassendes DATEV-Konto → 409", async () => {
  const db = getDb();
  const cid = db.prepare("INSERT INTO customers (name, central_id, number, active, created_at) VALUES ('Lauf GmbH', 'c-lauf', '10001', 1, 0)").run().lastInsertRowid;
  const runId = db.prepare("INSERT INTO billing_runs (customer_ref, customer_json, period_from, period_to, status, created_at, updated_at) VALUES (?, '{}', '2026-08-01', '2026-08-31', 'entwurf', 0, 0)").run(cid).lastInsertRowid;
  let billing = () => { throw new Error("weg"); };
  const app = express();
  app.use(express.json());
  registerBillingRoutes(app, {
    db, authUser: () => ({ username: "a", groups: ["admins"], isAdmin: true }), sendAsAttachment: () => {}, pdfBuffer: async () => Buffer.alloc(0), brandName: "T",
    templates: { get: async () => ({ id: 7, kind: "datev_csv", config: DATEV }) },
    centralBilling: async () => billing(),
  });
  const s = app.listen(0);
  await new Promise((r) => s.once("listening", r));
  const url = `http://127.0.0.1:${s.address().port}/api/billing/runs/${runId}/finalize`;
  const post = (body) => fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  try {
    const r1 = await post({});
    assert.equal(r1.status, 503);
    assert.match((await r1.json()).error, /Kundenstamm nicht erreichbar/);
    billing = () => ({ datevAccount: "123" });
    const r2 = await post({ templateId: "7" });
    assert.equal(r2.status, 409);
    assert.match((await r2.json()).error, /DATEV-Debitorenkonto „123“/);
    assert.equal(db.prepare("SELECT status FROM billing_runs WHERE id = ?").get(runId).status, "entwurf");
  } finally {
    s.close();
  }
});
