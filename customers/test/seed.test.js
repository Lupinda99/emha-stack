const { test } = require("node:test");
const assert = require("node:assert/strict");
const { setup } = require("./helper");

setup("customers-seed-");
const { getDb } = require("../lib/db");
const { run, demoCustomers, DEMO_TAGS } = require("../seed-demo");

const db = getDb();

test("--dry-run schreibt nichts", () => {
  const summary = run({ dryRun: true });
  assert.equal(summary.customersCreated, 3);
  assert.equal(summary.contactsCreated, 4);
  assert.equal(summary.tagsCreated, DEMO_TAGS.length);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM customers").get().n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM tags").get().n, 0);
});

test("Seed legt die drei Demo-Kunden mit Anschrift, Tags und Kontakten an", () => {
  const summary = run();
  assert.equal(summary.customersCreated, 3);
  assert.equal(summary.contactsCreated, 4);

  const namen = db.prepare("SELECT name FROM customers ORDER BY name").all().map((r) => r.name);
  assert.deepEqual(namen, ["Kanzlei Muster & Partner", "Musterbau GmbH", "Zahnarztpraxis Dr. Beispiel"]);

  const musterbau = db.prepare("SELECT * FROM customers WHERE name = 'Musterbau GmbH'").get();
  assert.equal(musterbau.city, "Ulm");
  assert.equal(musterbau.number, "K-1001");
  assert.ok(musterbau.version > 0);
  assert.deepEqual(JSON.parse(musterbau.tags_json), ["Wartungsvertrag", "Bau", "Schlüsselkunde"]);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM contacts WHERE customer_id = ?").get(musterbau.id).n, 2);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM contacts WHERE customer_id = ? AND is_primary = 1").get(musterbau.id).n, 1);

  assert.equal(db.prepare("SELECT city FROM customers WHERE name = 'Zahnarztpraxis Dr. Beispiel'").get().city, "Augsburg");
  assert.equal(db.prepare("SELECT city FROM customers WHERE name = 'Kanzlei Muster & Partner'").get().city, "Stuttgart");
  assert.ok(db.prepare("SELECT COUNT(*) AS n FROM changes").get().n >= 3);
});

test("Seed ist idempotent: zweiter Lauf legt nichts doppelt an", () => {
  const summary = run();
  assert.equal(summary.customersCreated, 0);
  assert.equal(summary.customersExisting, 3);
  assert.equal(summary.contactsCreated, 0);
  assert.equal(summary.contactsExisting, 4);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM customers").get().n, 3);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM contacts").get().n, 4);
  assert.equal(summary.eventsCreated, 0, "Demo-Zeitleiste nur einmal");
});

// Ereignis-Rückgrat (2026-10-01): Demo-Ereignisse der neuen Katalogtypen in der Zeitleiste.
test("Seed füllt die Zeitleiste eines Demo-Kunden mit Ereignissen aus doku, know, runbooks und Portal", () => {
  const rows = db.prepare("SELECT type, app, customer_id FROM events WHERE event_id LIKE 'demo-backbone-%' ORDER BY event_id").all();
  assert.equal(rows.length, 7);
  assert.deepEqual([...new Set(rows.map((r) => r.app))].sort(), ["doku", "know", "portal", "runbooks"]);
  assert.ok(rows.every((r) => r.customer_id), "am Demo-Kunden");
  assert.ok(rows.some((r) => r.type === "backup.failed"));
});

test("Alle Demo-Daten sind frei erfunden (.example-Domains)", () => {
  for (const c of demoCustomers()) {
    if (c.email) assert.match(c.email, /\.example$/);
    if (c.website) assert.match(c.website, /\.example$/);
    for (const k of c.contacts) if (k.email) assert.match(k.email, /\.example$/);
  }
});
