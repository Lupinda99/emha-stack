// Nahtstellen R3 (S2-Audit): Debitor-Konflikt über die Kundennummer sofort beim Anlegen (Bug 3)
// und „Anonymisierung im Service Desk offen" in der Attention Queue bzw. „Heute" (Bug 4).
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { setup, caller, listen } = require("./helper");

setup("customers-nahtstellen-r3-");
require("@emha/stack-core/service-auth-testkit").off("customers", "tickets");
const { createApp } = require("../server");
const { getDb } = require("../lib/db");
const { nextNumber, setNumberPrefix } = require("../lib/numbers");
const { scrubItems } = require("../lib/console/attention");
const { selectToday } = require("../lib/console/today");

let server;
let base = "";
const call = caller(() => base);
before(async () => {
  server = await listen(createApp({ fetch: async () => new Response("{}", { status: 404 }) }));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

test("Bug 3: Import mit Kundennummer = Debitor eines anderen → abgelehnt; vergebene Nummern überspringen Debitoren", async () => {
  const a = (await call("POST", "/api/customers", { body: { name: "Debitor Alpha GmbH" } })).data;
  const id = a.id || (a.customer && a.customer.id);
  assert.ok(id, JSON.stringify(a));
  getDb().prepare("UPDATE customers SET debtor_number = '77001', ext_datev_account = '88001' WHERE id = ?").run(id);

  const csv = "Name;Kundennummer\nImport Beta GmbH;77001\nImport Gamma GmbH;88001\nImport Delta GmbH;K-55555\n";
  const r = await call("POST", "/api/import", { body: csv, contentType: "text/plain" });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const byName = new Map((r.data.messages || []).map((m) => [m.name, m]));
  assert.equal(byName.get("Import Beta GmbH").level, "error", JSON.stringify(r.data));
  assert.match(byName.get("Import Beta GmbH").text, /Kundennummer 77001 ist schon an „Debitor Alpha GmbH“ vergeben/);
  assert.equal(byName.get("Import Gamma GmbH").level, "error");
  assert.equal(byName.get("Import Delta GmbH").level, "ok");

  // Leeres Präfix: die nächste freie Nummer wäre 77001 — sie ist Debitor, also weiter.
  const db = getDb();
  setNumberPrefix(db, "");
  require("../lib/db").setMeta(db, "number_seq", 77000);
  assert.equal(nextNumber(db), "77002");
  setNumberPrefix(db, "K-");
});

test("Bug 4: offene Anonymisierung im Service Desk steht in der Queue, ohne Geheimnis als Fehler, nach einem Tag in „Heute“", () => {
  const db = getDb();
  assert.deepEqual(scrubItems(db, { env: {} }), [], "nichts offen, nichts gemeldet");
  const dayAgo = Date.now() - 26 * 60 * 60 * 1000;
  db.prepare("INSERT INTO pending_ticket_scrubs (contact_central_id, email_hash, created_at) VALUES ('ct-1', NULL, ?), ('ct-2', NULL, ?)").run(dayAgo, Date.now());
  const [noSecret] = scrubItems(db, { env: {} });
  assert.equal(noSecret.severity, "error");
  assert.equal(noSecret.problem, "Anonymisierung im Service Desk offen");
  assert.match(noSecret.impact, /SERVICE_KEY_CUSTOMERS\) fehlt/);
  assert.equal(noSecret.object.label, "2 Kontakte");
  assert.doesNotMatch(JSON.stringify(noSecret), /ct-1|ct-2/, "keine Kennungen");
  const [withSecret] = scrubItems(db, { env: require("@emha/stack-core/service-auth-testkit").envFor("customers", { SERVICE_APP: "customers" }) });
  assert.match(withSecret.impact, /Seit 1 Tag nicht bestätigt/);
  const today = selectToday([withSecret], { now: Date.now() });
  assert.equal(today.items.length, 1);
  assert.equal(today.items[0].bucket, "overdue");
  db.prepare("DELETE FROM pending_ticket_scrubs").run();
});
