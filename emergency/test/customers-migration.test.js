// Migration auf den zentralen Kundenstamm: eigene Zieltabelle direkt über migrate(), unabhängig
// vom Singleton aus getDb() — testet die Schrittfolge isoliert und ihre Wiederholbarkeit.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const Database = require("better-sqlite3");

const { migrate } = require("../lib/db");

function columns(db, table) {
  return db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name).sort();
}

test("migrate() ist idempotent und ergänzt central_id/number/active/central_version additiv", () => {
  const db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  migrate(db);
  const before = columns(db, "customers");
  assert.ok(before.includes("central_id"));
  assert.ok(before.includes("number"));
  assert.ok(before.includes("active"));
  assert.ok(before.includes("central_version"));
  assert.ok(before.includes("name") && before.includes("address") && before.includes("notes"), "bestehende Spalten bleiben");

  // Ein bestehender Kunde vor der zweiten migrate()-Ausführung — darf nicht verändert werden.
  const now = Date.now();
  db.prepare("INSERT INTO customers (name, address, notes, created_at, active) VALUES (?, ?, ?, ?, 1)").run("Bestand GmbH", "Adr", "N", now);

  // Zweiter Aufruf (z. B. Neustart mit bereits migrierter Datenbank): darf nicht erneut ALTER TABLE
  // versuchen (schema_version-Eintrag bereits vorhanden) und keinen Fehler werfen.
  assert.doesNotThrow(() => migrate(db));
  assert.deepEqual(columns(db, "customers"), before, "zweiter Lauf ändert das Schema nicht mehr");

  const row = db.prepare("SELECT * FROM customers WHERE name = ?").get("Bestand GmbH");
  assert.equal(row.created_at, now, "bestehender Wert bleibt über die created_at-Migration erhalten");
  assert.equal(row.active, 1);
  assert.equal(row.central_id, null);

  const versions = db.prepare("SELECT version FROM schema_version ORDER BY version").all().map((r) => r.version);
  assert.deepEqual(versions, [1, 2]);
});

test("central_id ist eindeutig, erlaubt aber mehrere NULL (noch nicht übernommene Zeilen)", () => {
  const db = new Database(":memory:");
  migrate(db);
  db.prepare("INSERT INTO customers (name, created_at) VALUES (?, ?)").run("A GmbH", Date.now());
  db.prepare("INSERT INTO customers (name, created_at) VALUES (?, ?)").run("B GmbH", Date.now());
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM customers WHERE central_id IS NULL").get().n, 2);

  db.prepare(`INSERT INTO customers (name, central_id, number, active, central_version) VALUES (?, ?, ?, ?, ?)`).run("C GmbH", "central-1", "K-1001", 1, 1);
  assert.throws(() => {
    db.prepare(`INSERT INTO customers (name, central_id, number, active, central_version) VALUES (?, ?, ?, ?, ?)`).run("D GmbH", "central-1", "K-1002", 1, 2);
  }, /UNIQUE constraint failed/);
});

// Genau das Insert-Muster, das sqliteAdapter().insert() aus customers-sync.js verwendet (nur diese
// fünf Spalten) — sichert den in lib/db.js dokumentierten Befund ab: ohne die created_at-Migration
// würde dieses INSERT an der früheren NOT-NULL-Spalte scheitern.
test("Insert im Stil der Bibliothek (nur name/central_id/number/active/central_version) funktioniert", () => {
  const db = new Database(":memory:");
  migrate(db);
  const info = db
    .prepare(`INSERT INTO customers (name, central_id, number, active, central_version) VALUES (?, ?, ?, ?, ?)`)
    .run("Aus dem Kundenstamm entdeckt", "central-9", "K-1009", 1, 9);
  const row = db.prepare("SELECT * FROM customers WHERE id = ?").get(info.lastInsertRowid);
  assert.equal(row.created_at, null);
  assert.equal(row.central_id, "central-9");
});
