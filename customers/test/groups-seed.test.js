// Seed der Kundengruppen (seed-demo.js): drei Gruppen, Demo-Kunden verteilt, idempotent.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { setup } = require("./helper");

setup("customers-groups-seed-");
const { getDb } = require("../lib/db");
const GROUPS = require("../lib/groups");

test("Seed: drei Gruppen, Demo-Kunden verteilt, idempotent, --dry-run schreibt nichts", () => {
  const seed = require("../seed-demo");
  const db = getDb();
  const before = db.prepare("SELECT COUNT(*) AS n FROM customer_groups WHERE name_norm IN ('wartungsvertrag gold', 'region süd', 'ohne vertrag')").get().n;
  assert.equal(before, 0);
  const dry = seed.run({ dryRun: true });
  assert.equal(dry.groupsCreated, 3);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM customer_groups WHERE name_norm = 'region süd'").get().n, 0, "Trockenlauf schreibt nichts");
  const first = seed.run();
  assert.equal(first.groupsCreated, 3);
  assert.equal(first.groupsAssigned, 3);
  const of = (name) => GROUPS.groupsOf(db, db.prepare("SELECT id FROM customers WHERE name = ?").get(name).id).map((g) => g.name).sort();
  assert.deepEqual(of("Musterbau GmbH"), ["Region Süd", "Wartungsvertrag Gold"]);
  assert.deepEqual(of("Zahnarztpraxis Dr. Beispiel"), ["Region Süd"]);
  assert.deepEqual(of("Kanzlei Muster & Partner"), ["Ohne Vertrag"]);
  const again = seed.run();
  assert.equal(again.groupsCreated, 0);
  assert.equal(again.groupsAssigned, 0, "zweiter Lauf ändert nichts");
  // Von Hand geändert bleibt: Kanzlei verliert die Gruppe, ein erneuter Seed ordnet sie NICHT wieder zu, wenn schon eine andere gesetzt ist.
  const kanzlei = db.prepare("SELECT * FROM customers WHERE name = 'Kanzlei Muster & Partner'").get();
  const sued = GROUPS.catalog(db).find((g) => g.name === "Region Süd");
  GROUPS.setCustomerGroups(db, kanzlei, [sued.id]);
  seed.run();
  assert.deepEqual(of("Kanzlei Muster & Partner"), ["Region Süd"]);
});
