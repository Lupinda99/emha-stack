// Re-Audit R2, Paket R-C1: Steuerfall je Kunde in Entwurf, Snapshot, Beleg und DATEV.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.TICKETS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "tickets-billing-ust-"));
process.env.INTERNAL_SECRET = "test";
delete process.env.TICKETS_SMTP_HOST;
require("@emha/stack-core/service-auth-testkit").off("tickets", "settings");

const { getDb } = require("../lib/db");
const B = require("../lib/billing");
const F = require("@emha/stack-core/billing-formats");
const PRICING = require("../lib/pricing");
const { createApp } = require("../server");

const AUTH = { "X-Internal-Auth": "test", "X-Authentik-Username": "a.schmidt", "X-Authentik-Name": "Anna Schmidt", "X-Authentik-Email": "a.schmidt@example.test", "X-Authentik-Groups": "admins" };
let server;
let base;
let customerId;

async function call(method, url, { body } = {}) {
  const res = await fetch(base + url, { method, headers: { ...AUTH, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { data = { text }; }
  return { status: res.status, data };
}

before(async () => {
  const app = createApp();
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
  await call("GET", "/api/me");
  customerId = (await call("POST", "/api/customers", { body: { name: "Wien Consulting GmbH" } })).data.id;
  getDb().prepare("UPDATE customers SET number = '10077' WHERE id = ?").run(customerId);
  const contractId = (await call("POST", "/api/contracts", { body: { customerId, name: "EA", kind: "einzelabrechnung", period: "monat", periodStart: "2026-01-01", hourlyRateCents: 10000 } })).data.id;
  const t = (await call("POST", "/api/tickets", { body: { customerId, contractId, title: "Beratung" } })).data.id;
  await call("POST", `/api/tickets/${t}/time`, { body: { minutes: 120, description: "Beratung", activityType: "AZ0", workedOn: "2026-03-05" } });
});
after(() => server.close());

const EU = { vatTreatment: "eu_reverse_charge", vatId: "ATU12345678", datevAccount: "10077" };

test("Inland (ohne Angabe): Steuersatz aus dem Vertrag, kein Hinweis", () => {
  const d = B.computeDraft(getDb(), { customerId, from: "2026-03-01", to: "2026-03-31" });
  assert.ok(d.items.every((i) => i.taxRateBp === 1900));
  assert.equal(d.totals.taxCents, 3800);
  assert.equal(d.vat.treatment, "inland");
  assert.equal(d.vat.note, null);
  assert.equal(PRICING.vatTreatmentOf(null), "inland");
  assert.equal(PRICING.vatTreatmentOf({ vatTreatment: "unbekannt" }), "inland");
});

test("EU-Reverse-Charge: 0 %, Hinweistext; ohne USt-ID blockiert der Entwurf; Prüfsumme hängt am Steuerfall", () => {
  const inland = B.computeDraft(getDb(), { customerId, from: "2026-03-01", to: "2026-03-31" });
  const eu = B.computeDraft(getDb(), { customerId, from: "2026-03-01", to: "2026-03-31", billing: EU });
  assert.ok(eu.items.every((i) => i.taxRateBp === 0));
  assert.equal(eu.totals.taxCents, 0);
  assert.equal(eu.totals.grossCents, eu.totals.netCents);
  assert.match(eu.vat.note, /Steuerschuldnerschaft des Leistungsempfängers/);
  assert.notEqual(eu.sha256, inland.sha256, "Steuerfall ändert die Prüfsumme");
  const noId = B.computeDraft(getDb(), { customerId, from: "2026-03-01", to: "2026-03-31", billing: { vatTreatment: "eu_reverse_charge" } });
  assert.equal(noId.blocking, true);
  assert.ok(noId.warnings.some((w) => w.code === "ust_id_fehlt"));
  const dritt = B.computeDraft(getDb(), { customerId, from: "2026-03-01", to: "2026-03-31", billing: { vatTreatment: "drittland" } });
  assert.equal(dritt.blocking, false);
  assert.match(dritt.vat.note, /nicht steuerbar/);
  const unknown = B.computeDraft(getDb(), { customerId, from: "2026-03-01", to: "2026-03-31", billingUnknown: true });
  assert.ok(unknown.warnings.some((w) => w.code === "steuerfall_unbekannt" && !w.blocking));
});

test("Festschreiben mit EU-Stamm: Snapshot trägt Steuerfall, DATEV bucht aufs Reverse-Charge-Konto", async () => {
  const draft = B.computeDraft(getDb(), { customerId, from: "2026-03-01", to: "2026-03-31", billing: EU });
  const id = B.saveDraft(getDb(), draft, { actor: "a.schmidt", now: Date.now() });
  // Festschreiben rechnet mit demselben Stamm neu — Prüfsumme passt.
  B.finalize(getDb(), id, { actor: "a.schmidt", now: Date.now(), customerBilling: EU });
  const run = getDb().prepare("SELECT * FROM billing_runs WHERE id = ?").get(id);
  const snap = B.snapshotOf(run);
  assert.equal(snap.vat.treatment, "eu_reverse_charge");
  assert.equal(snap.customer.billing.vatTreatment, "eu_reverse_charge");
  assert.equal(B.runRow(getDb(), run).vat.vatId, "ATU12345678");
  const cfg = F.normalizeConfig("datev_csv", { consultantNo: "1234567", clientNo: "1", accountLength: 4, revenueAccounts: { 1900: "8400", 0: "8120", eu_reverse_charge: "8336", drittland: "8338" } });
  assert.ok(cfg.value, JSON.stringify(cfg.errors));
  const file = F.renderFile("datev_csv", F.document(snap, cfg.value), cfg.value, { now: snap.finalizedAt });
  assert.ok(!file.error, file.error);
  const row = file.body.toString("latin1").split("\r\n")[2];
  assert.ok(row.startsWith('200,00;"S";"EUR";;;"";10077;8336;'), row);
  // Ohne Konto für den Steuerfall: klarer Fehler statt Buchung auf 8120.
  const noAcc = F.normalizeConfig("datev_csv", { consultantNo: "1234567", clientNo: "1", accountLength: 4, revenueAccounts: { 1900: "8400", 0: "8120" } });
  assert.match(F.renderFile("datev_csv", F.document(snap, noAcc.value), noAcc.value, {}).error, /EU-Reverse-Charge/);
  // Nur Steuerfall-Konten, kein Satz: ungültige Vorlage.
  assert.ok(F.normalizeConfig("datev_csv", { consultantNo: "1234567", clientNo: "1", accountLength: 4, revenueAccounts: { drittland: "8338" } }).errors);
});

test("Festschreiben mit geändertem Steuerfall seit dem Entwurf: 409 „Daten geändert“", async () => {
  const t = (await call("POST", "/api/tickets", { body: { customerId, title: "April" } })).data.id;
  const contractId = getDb().prepare("SELECT id FROM contracts WHERE customer_id = ?").get(customerId).id;
  getDb().prepare("UPDATE tickets SET contract_id = ? WHERE id = ?").run(contractId, t);
  await call("POST", `/api/tickets/${t}/time`, { body: { minutes: 60, description: "April", activityType: "AZ0", workedOn: "2026-04-05" } });
  getDb().prepare("UPDATE time_entries SET contract_id = ? WHERE ticket_id = ?").run(contractId, t);
  const draft = B.computeDraft(getDb(), { customerId, from: "2026-04-01", to: "2026-04-30" });
  assert.ok(draft.items.length);
  const id = B.saveDraft(getDb(), draft, { actor: "a.schmidt", now: Date.now() });
  assert.throws(() => B.finalize(getDb(), id, { actor: "a.schmidt", now: Date.now(), customerBilling: { vatTreatment: "drittland" } }), (e) => e.status === 409);
  B.finalize(getDb(), id, { actor: "a.schmidt", now: Date.now(), customerBilling: null });
});

test("Review M1: deutsche oder fehlende USt-ID — keine 0-%-Rechnung, Festschreiben blockiert", async () => {
  const t = (await call("POST", "/api/tickets", { body: { customerId, title: "Mai" } })).data.id;
  const contractId = getDb().prepare("SELECT id FROM contracts WHERE customer_id = ?").get(customerId).id;
  getDb().prepare("UPDATE tickets SET contract_id = ? WHERE id = ?").run(contractId, t);
  await call("POST", `/api/tickets/${t}/time`, { body: { minutes: 60, description: "Mai", activityType: "AZ0", workedOn: "2026-05-05" } });
  getDb().prepare("UPDATE time_entries SET contract_id = ? WHERE ticket_id = ?").run(contractId, t);
  for (const vatId of ["DE123456789", null, "CHE123456789"]) {
    const billing = { vatTreatment: "eu_reverse_charge", vatId };
    const d = B.computeDraft(getDb(), { customerId, from: "2026-05-01", to: "2026-05-31", billing });
    assert.ok(d.items.every((i) => i.taxRateBp === 1900), `keine 0 % mit ${vatId}`);
    assert.equal(d.vat.treatment, "inland");
    assert.equal(d.blocking, true);
    const id = B.saveDraft(getDb(), d, { actor: "a.schmidt", now: Date.now() });
    assert.throws(() => B.finalize(getDb(), id, { actor: "a.schmidt", now: Date.now(), customerBilling: billing }), (e) => e.status === 409 && /offene Punkte/.test(e.message));
  }
  assert.equal(PRICING.isEuForeignVatId("ATU12345678"), true);
  assert.equal(PRICING.isEuForeignVatId("DE123456789"), false);
});

test("Review N2: DATEV-Reverse-Charge-Datei trägt die USt-ID in „EU-Land u. UStID (Bestimmung)“ (Feld 40)", () => {
  const run = getDb().prepare("SELECT * FROM billing_runs WHERE status = 'festgeschrieben' AND snapshot_json LIKE '%eu_reverse_charge%' LIMIT 1").get();
  const snap = B.snapshotOf(run);
  const cfg = F.normalizeConfig("datev_csv", { consultantNo: "1234567", clientNo: "1", accountLength: 4, revenueAccounts: { 1900: "8400", eu_reverse_charge: "8336" } }).value;
  const lines = F.renderFile("datev_csv", F.document(snap, cfg), cfg, { now: snap.finalizedAt }).body.toString("latin1").split("\r\n");
  const head = lines[1].split(";");
  const row = lines[2].split(";");
  assert.equal(head.length, 40);
  assert.equal(head[39], "EU-Land u. UStID (Bestimmung)");
  assert.equal(row.length, 40);
  assert.equal(row[39], '"ATU12345678"');
  // Inland unverändert 14 Spalten.
  const inland = { ...snap, vat: null };
  const cfgIn = F.normalizeConfig("datev_csv", { consultantNo: "1234567", clientNo: "1", accountLength: 4, revenueAccounts: { 1900: "8400", 0: "8120" } }).value;
  assert.equal(F.renderFile("datev_csv", F.document(inland, cfgIn), cfgIn, {}).body.toString("latin1").split("\r\n")[1].split(";").length, 14);
});
