// Migration der lokalen customers-Tabelle für die Anbindung an den zentralen Kundenstamm
// (docs/module/customers.md): central_id/number/active/central_version per ADD COLUMN, idempotent.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createDb, migrateCustomersColumns } = require("../db");

function tmpDbPath() {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), "speak-cust-mig-")), "speak.db");
}

test("Migration ergänzt central_id/number/active/central_version und ist idempotent", () => {
  const p = tmpDbPath();
  const db1 = createDb(p);
  const cols1 = db1.prepare("PRAGMA table_info(customers)").all().map((c) => c.name);
  for (const name of ["central_id", "number", "active", "central_version"]) {
    assert.ok(cols1.includes(name), `Spalte ${name} fehlt nach der Migration`);
  }
  db1
    .prepare("INSERT INTO customers (id, name, created_at) VALUES (?, ?, ?)")
    .run("c1", "Alt GmbH", new Date().toISOString());
  db1.close();

  // Zweites Öffnen derselben Datei: ALTER TABLE darf nicht erneut versucht werden (würde sonst
  // an "duplicate column name" scheitern) — genau das prüft dieser zweite createDb()-Aufruf.
  const db2 = createDb(p);
  const cols2 = db2.prepare("PRAGMA table_info(customers)").all().map((c) => c.name);
  assert.deepEqual(cols2.slice().sort(), cols1.slice().sort());
  const row = db2.prepare("SELECT * FROM customers WHERE id = ?").get("c1");
  assert.equal(row.name, "Alt GmbH");
  assert.equal(row.active, 1); // Default für Bestandszeilen vor der Anbindung
  assert.equal(row.central_id, null);
  assert.equal(row.number, null);

  // migrateCustomersColumns() auch direkt zweimal hintereinander aufrufbar.
  migrateCustomersColumns(db2);
  migrateCustomersColumns(db2);
  db2.close();
});

test("central_id ist eindeutig (UNIQUE-Index), mehrere NULL bleiben erlaubt", () => {
  const db = createDb(tmpDbPath());
  db.prepare("INSERT INTO customers (id, name, created_at) VALUES (?, ?, ?)").run("a", "A GmbH", new Date().toISOString());
  db.prepare("INSERT INTO customers (id, name, created_at) VALUES (?, ?, ?)").run("b", "B GmbH", new Date().toISOString());
  db.prepare("INSERT INTO customers (id, name, created_at) VALUES (?, ?, ?)").run("c", "C GmbH", new Date().toISOString());
  // Beide neu angelegten Zeilen haben central_id = NULL — muss nebeneinander bestehen können.
  db.prepare("UPDATE customers SET central_id = ? WHERE id = ?").run("central-1", "a");
  assert.throws(() => db.prepare("UPDATE customers SET central_id = ? WHERE id = ?").run("central-1", "b"));
  db.close();
});
