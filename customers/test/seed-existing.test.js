// Welle C (Live-Befund): seed-all.sh lässt doku VOR customers laufen — doku legt die Demo-Kunden über
// /api/internal/customers/match im Kundenstamm an (origin_app 'doku', nur der Name). Der Seed muss sie
// trotzdem als „unsere" Demo-Kunden erkennen (Demo-Daten unter .example) und Automatik, Portal und
// Portal-Bereiche auf den Sollwert setzen; ein echter Kunde (ohne .example-Daten) bleibt unangetastet.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { setup } = require("./helper");

setup("customers-seed-existing-");
const { getDb, newId, nextVersion } = require("../lib/db");
const { normalizeName } = require("../lib/normalize");
const { run, isDemoCustomer } = require("../seed-demo");

const db = getDb();
const now = Date.now();
function insertBare(name, originApp, extra = {}) {
  const id = newId();
  db.prepare(
    `INSERT INTO customers (id, number, name, name_norm, status, country, tags_json, custom_json, origin_app, created_at, updated_at, version, email, website)
     VALUES (?, ?, ?, ?, 'aktiv', 'DE', '[]', '{}', ?, ?, ?, ?, ?, ?)`
  ).run(id, `K-${Math.floor(Math.random() * 1e6)}`, name, normalizeName(name), originApp, now, now, nextVersion(db), extra.email || null, extra.website || null);
  return id;
}
const sw = (name) => {
  const r = db.prepare("SELECT auto_tickets, auto_tickets_resolve FROM customers WHERE name = ?").get(name);
  return [r.auto_tickets, r.auto_tickets_resolve];
};

test("von doku angelegte Demo-Kunden werden erkannt und auf den Sollwert gesetzt, ein echter Namensvetter nicht", () => {
  insertBare("Musterbau GmbH", "doku");
  insertBare("Zahnarztpraxis Dr. Beispiel", "doku");
  // Echter Kunde mit dem Namen eines Demo-Kunden: eigene Daten, Automatik an/an (Vorgabe).
  const real = insertBare("Kanzlei Muster & Partner", "customers", { email: "info@kanzlei-echt.de", website: "https://kanzlei-echt.de" });
  const summary = run();
  assert.equal(summary.customersCreated, 0);
  assert.equal(summary.customersExisting, 3);
  assert.equal(summary.foreign, 1);
  assert.ok(summary.contactsCreated >= 3, "Demo-Ansprechpartner (.example) an den Stubs nachgetragen");
  assert.deepEqual(sw("Musterbau GmbH"), [1, 1]);
  assert.deepEqual(sw("Zahnarztpraxis Dr. Beispiel"), [1, 0]);
  assert.deepEqual(sw("Kanzlei Muster & Partner"), [1, 1], "echter Kunde: Schalter unverändert");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM contacts WHERE customer_id = ?").get(real).n, 0, "echter Kunde: keine Demo-Kontakte");
  const m = db.prepare("SELECT * FROM customers WHERE name = 'Musterbau GmbH'").get();
  assert.equal(m.portal_enabled, 1, "Portal für den einen Demo-Kunden an");
  assert.deepEqual(JSON.parse(m.portal_sections_json), { status: true, files: true, devices: true });
  assert.ok(isDemoCustomer(db, m));
  const again = run();
  assert.equal(again.automation, 0);
  assert.equal(again.portalSections, 0);
  assert.equal(again.portalEnabled, 0);
  assert.equal(again.contactsCreated, 0);
});

test("ein echter Kunde ohne .example-Daten gilt nie als Demo-Kunde (Seed fasst ihn nicht an)", () => {
  const real = insertBare("Echtbau GmbH", "doku", { email: "it@echtbau.de", website: "https://echtbau.de" });
  const row = db.prepare("SELECT * FROM customers WHERE id = ?").get(real);
  assert.equal(isDemoCustomer(db, row), false);
  assert.equal(isDemoCustomer(db, { ...row, origin_app: "seed-demo" }), true, "Seed-Marke zählt immer");
  assert.equal(isDemoCustomer(db, { ...row, deleted_at: now, origin_app: "seed-demo" }), false, "Papierkorb nie");
  assert.equal(isDemoCustomer(db, { ...row, website: "https://muster.example/" }), true);
  assert.equal(isDemoCustomer(db, null), false);
});
