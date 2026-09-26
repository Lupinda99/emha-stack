// Re-Audit R2, Paket R-C1: Debitoren eindeutig (DATEV-Debitorenkonto, Debitorennummer,
// Kundennummer über alle Kunden; Nummern gelöschter Kunden bleiben 10 Jahre gesperrt), Konflikte
// in Altdaten als Befund statt still, Steuerfall je Kunde.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { setup, caller, listen } = require("./helper");

setup("customers-debitor-ust-");
const { createApp } = require("../server");
const { getDb, ensureDebtorUniqueIndex, debtorConflicts } = require("../lib/db");
const V = require("../lib/validate");

let server;
let base = "";
const call = caller(() => base);

before(async () => {
  server = await listen(createApp({ fetch: async () => new Response("{}", { status: 404 }) }));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

const create = async (name, extra = {}) => (await call("POST", "/api/customers", { body: { name, ...extra } })).data.customer;
const billing = (id, body) => call("PUT", `/api/customers/${id}/billing`, { body });

test("DATEV-Debitorenkonto ist eindeutig — auch gegen Debitoren- und Kundennummern anderer Kunden", async () => {
  const a = await create("Debitor A GmbH");
  const b = await create("Debitor B GmbH");
  assert.equal((await billing(a.id, { datevAccount: "12345" })).status, 200);
  const dup = await billing(b.id, { datevAccount: "12345" });
  assert.equal(dup.status, 409);
  assert.match(dup.data.error, /DATEV-Debitorenkonto 12345 ist schon an „Debitor A GmbH“/);
  // Debitorennummer von B = Debitorenkonto von A: ebenfalls ein Konflikt.
  assert.equal((await billing(b.id, { debtorNumber: "12345" })).status, 409);
  // Kundennummer eines anderen Kunden als Debitorenkonto: Konflikt.
  getDb().prepare("UPDATE customers SET number = '88888' WHERE id = ?").run(a.id);
  assert.equal((await billing(b.id, { datevAccount: "88888" })).status, 409);
  // Dieselbe Nummer am eigenen Kunden ist erlaubt.
  assert.equal((await billing(a.id, { datevAccount: "12345", debtorNumber: "12345" })).status, 200);
});

test("Nummern endgültig gelöschter Kunden bleiben gesperrt (Aufbewahrungsfrist)", async () => {
  const gone = await create("Weg Debitor KG");
  assert.equal((await billing(gone.id, { debtorNumber: "70001", datevAccount: "70001" })).status, 200);
  await call("DELETE", `/api/customers/${gone.id}`);
  assert.equal((await call("POST", `/api/customers/${gone.id}/purge`)).status, 200);
  const neu = await create("Neu Debitor KG");
  const r = await billing(neu.id, { debtorNumber: "70001" });
  assert.equal(r.status, 409);
  assert.match(r.data.error, /endgültig gelöschten Kunden/);
  // Nach Ablauf der Frist wieder frei.
  getDb().prepare("UPDATE customers SET purged_at = ? WHERE id = ?").run(Date.now() - 11 * 366 * 24 * 3600 * 1000, gone.id);
  assert.equal((await billing(neu.id, { debtorNumber: "70001" })).status, 200);
});

test("Altdaten mit Konflikt: kein UNIQUE-Index, Befund „debitor-konflikt“; nach Klärung Index und Befund zu", async () => {
  const db = getDb();
  const x = await create("Konflikt X AG");
  const y = await create("Konflikt Y AG");
  db.exec("DROP INDEX IF EXISTS ux_customers_datev_live");
  db.prepare("UPDATE customers SET ext_datev_account = '55555' WHERE id IN (?, ?)").run(x.id, y.id);
  const r = ensureDebtorUniqueIndex(db);
  assert.equal(r.created, false);
  assert.ok(debtorConflicts(db).some((c) => c.key === "55555" && c.customers.length === 2));
  const finding = db.prepare("SELECT * FROM reconcile_findings WHERE kind = 'debitor-konflikt' AND subject_id = '55555'").get();
  assert.ok(finding, "Konflikt steht als Befund im Abgleich");
  assert.equal(finding.resolved_at, null);
  // Klären: Y bekommt ein eigenes Konto (die Prüfung lässt nur ein freies zu).
  assert.equal((await billing(y.id, { datevAccount: "55555" })).status, 409, "doppelt bleibt verboten");
  assert.equal((await billing(y.id, { datevAccount: "55556" })).status, 200);
  const again = ensureDebtorUniqueIndex(db);
  assert.equal(again.created, true);
  assert.ok(db.prepare("SELECT resolved_at FROM reconcile_findings WHERE kind = 'debitor-konflikt' AND subject_id = '55555'").get().resolved_at);
  assert.throws(() => db.prepare("UPDATE customers SET ext_datev_account = '55555' WHERE id = ?").run(y.id), /UNIQUE/);
});

test("Steuerfall: Vorgabe Inland, EU-Reverse-Charge nur mit EU-USt-ID, Drittland frei, interne API liefert ihn", async () => {
  const c = await create("Steuerfall GmbH");
  let r = (await call("GET", `/api/internal/customers/${c.id}/billing`)).data;
  assert.equal(r.billing.vatTreatment, null, "leer = Inland");
  assert.equal((await billing(c.id, { vatTreatment: "quatsch" })).status, 400);
  const noVat = await billing(c.id, { vatTreatment: "eu_reverse_charge" });
  assert.equal(noVat.status, 400);
  assert.match(noVat.data.error, /USt-ID eines anderen EU-Staats/);
  await call("PUT", `/api/customers/${c.id}`, { body: { vatId: "DE123456789" } });
  assert.equal((await billing(c.id, { vatTreatment: "eu_reverse_charge" })).status, 400, "deutsche USt-ID reicht nicht");
  await call("PUT", `/api/customers/${c.id}`, { body: { vatId: "ATU12345678" } });
  const ok = await billing(c.id, { vatTreatment: "eu_reverse_charge" });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  r = (await call("GET", `/api/internal/customers/${c.id}/billing`)).data;
  assert.equal(r.billing.vatTreatment, "eu_reverse_charge");
  assert.equal(r.billing.vatId, "ATU12345678");
  assert.equal((await billing(c.id, { vatTreatment: "drittland" })).status, 200);
  assert.equal((await billing(c.id, { vatTreatment: "inland" })).data.customer.billing.vatTreatment, null);
  assert.equal(V.isEuForeignVatId("FR12345678901"), true);
  assert.equal(V.isEuForeignVatId("CHE123456789"), false);
  assert.equal(V.isEuForeignVatId("XI123456789"), false);
});

test("Review M1: USt-ID eines Reverse-Charge-Kunden lässt sich nicht löschen oder durch eine deutsche ersetzen", async () => {
  const c = await create("RC Wien GmbH", { vatId: "ATU12345678" });
  assert.equal((await billing(c.id, { vatTreatment: "eu_reverse_charge" })).status, 200);
  for (const vatId of ["DE123456789", "", null]) {
    const r = await call("PUT", `/api/customers/${c.id}`, { body: { vatId } });
    assert.equal(r.status, 400, String(vatId));
    assert.match(r.data.error, /Reverse Charge/);
  }
  assert.equal((await call("PUT", `/api/customers/${c.id}`, { body: { vatId: "FR12345678901" } })).status, 200);
  assert.equal((await billing(c.id, { vatTreatment: "inland" })).status, 200);
  assert.equal((await call("PUT", `/api/customers/${c.id}`, { body: { vatId: "" } })).status, 200);
});
