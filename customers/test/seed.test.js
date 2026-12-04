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

test("P9: Musterbau hat im Demo-Portal Status, Dateien und Geräte an, die anderen Demo-Kunden nicht; zweiter Lauf ändert nichts", () => {
  const musterbau = db.prepare("SELECT portal_sections_json FROM customers WHERE name = 'Musterbau GmbH'").get();
  assert.deepEqual(JSON.parse(musterbau.portal_sections_json), { status: true, files: true, devices: true });
  const andere = db.prepare("SELECT portal_sections_json FROM customers WHERE name != 'Musterbau GmbH'").all();
  for (const r of andere) assert.deepEqual(require("../lib/portal-sections").parse(r.portal_sections_json), { status: false, files: false, devices: false });
  assert.equal(run().portalSections, 0, "idempotent");
});

test("Alle Demo-Daten sind frei erfunden (.example-Domains)", () => {
  for (const c of demoCustomers()) {
    if (c.email) assert.match(c.email, /\.example$/);
    if (c.website) assert.match(c.website, /\.example$/);
    for (const k of c.contacts) if (k.email) assert.match(k.email, /\.example$/);
  }
});

// Paket P7 auto-vorgaenge: Musterbau an/an, Zahnarztpraxis an/aus, Kanzlei aus/aus. Welle C
// (Live-Befund): idempotent auf den Sollwert — ein verstellter Demo-Kunde wird nachgezogen.
test("Seed setzt die Automatik-Schalter der Demo-Kunden auf den Sollwert und zieht verstellte nach", () => {
  const sw = (name) => {
    const r = db.prepare("SELECT auto_tickets, auto_tickets_resolve FROM customers WHERE name = ?").get(name);
    return [r.auto_tickets, r.auto_tickets_resolve];
  };
  assert.deepEqual(sw("Musterbau GmbH"), [1, 1]);
  assert.deepEqual(sw("Zahnarztpraxis Dr. Beispiel"), [1, 0]);
  assert.deepEqual(sw("Kanzlei Muster & Partner"), [0, 0]);
  const kanzlei = db.prepare("SELECT id FROM customers WHERE name = 'Kanzlei Muster & Partner'").get().id;
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM changes WHERE customer_id = ? AND kind = 'automatik'").get(kanzlei).n, 1);
  assert.equal(run().automation, 0, "Sollwert erreicht: nichts zu tun");
  // Von Hand (z. B. im Live-Check) verstellt → der nächste Lauf setzt die Vorführung zurück.
  db.prepare("UPDATE customers SET auto_tickets = 1 WHERE id = ?").run(kanzlei);
  db.prepare("INSERT INTO changes (customer_id, ts, actor, app, summary, kind) VALUES (?, ?, 'a.schmidt', 'customers', 'Automatik geändert', 'automatik')").run(kanzlei, Date.now());
  assert.equal(run({ dryRun: true }).automation, 1);
  assert.deepEqual(sw("Kanzlei Muster & Partner"), [1, 0], "Trockenlauf ändert nichts");
  assert.equal(run().automation, 1);
  assert.deepEqual(sw("Kanzlei Muster & Partner"), [0, 0]);
  assert.equal(run().automation, 0, "idempotent");
});

test("Seed zieht verstellte Portal-Bereiche von Musterbau wieder an", () => {
  const PS = require("../lib/portal-sections");
  db.prepare("UPDATE customers SET portal_sections_json = ? WHERE name = 'Musterbau GmbH'").run(PS.serialize({ status: false, files: false, devices: false }));
  assert.equal(run().portalSections, 1);
  assert.deepEqual(JSON.parse(db.prepare("SELECT portal_sections_json FROM customers WHERE name = 'Musterbau GmbH'").get().portal_sections_json), { status: true, files: true, devices: true });
  assert.equal(run().portalSections, 0);
});

test("P13: Musterbau mit halb erledigter Einrichtung, idempotent, echter Fortschritt bleibt", () => {
  run();
  const id = db.prepare("SELECT id FROM customers WHERE name = 'Musterbau GmbH'").get().id;
  const rows = () => db.prepare("SELECT key, state FROM onboarding_steps WHERE customer_id = ? ORDER BY key").all(id);
  assert.deepEqual(rows().map((r) => r.key), ["doku", "kontakte", "portal", "stammdaten"]);
  assert.ok(rows().every((r) => r.state === "done"));
  db.prepare("UPDATE onboarding_steps SET state = 'open' WHERE customer_id = ? AND key = 'portal'").run(id);
  assert.equal(run().onboarding, 0, "zweiter Lauf legt nichts an");
  assert.equal(db.prepare("SELECT state FROM onboarding_steps WHERE customer_id = ? AND key = 'portal'").get(id).state, "open", "von Hand geöffnet bleibt offen");
  assert.equal(run({ dryRun: true }).onboarding, 0);
});
