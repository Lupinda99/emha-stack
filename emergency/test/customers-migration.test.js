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
  assert.deepEqual(versions, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
});

// Migration 3 (Paket K, 2026-09-24): source_key/source_url an contacts/systems, plus
// doku_import_state — additiv, dieselbe Idempotenz-Anforderung wie oben.
test("migrate() ergänzt source_key/source_url (contacts, systems) und doku_import_state additiv", () => {
  const db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  migrate(db);
  const contactCols = columns(db, "contacts");
  const systemCols = columns(db, "systems");
  assert.ok(contactCols.includes("source_key") && contactCols.includes("source_url"));
  assert.ok(systemCols.includes("source_key") && systemCols.includes("source_url"));
  assert.ok(columns(db, "doku_import_state").length > 0);

  // Bestehende Zeilen bekommen den leeren Vorgabewert, kein NULL (Spalte ist NOT NULL DEFAULT '').
  const now = Date.now();
  const cid = db.prepare("INSERT INTO customers (name, address, notes, created_at, active) VALUES (?, '', '', ?, 1)").run("Quelle GmbH", now).lastInsertRowid;
  db.prepare("INSERT INTO contacts (customer_id, role, name, phone, order_index) VALUES (?, 'R', 'N', '0731 1', 0)").run(cid);
  const contact = db.prepare("SELECT * FROM contacts WHERE customer_id = ?").get(cid);
  assert.equal(contact.source_key, "");
  assert.equal(contact.source_url, "");

  // source_key ist je Kunde eindeutig (nur wenn nicht leer) — zwei Zeilen desselben Kunden mit
  // demselben doku-Schlüssel wären eine Dublette einer Übernahme, kein gültiger Zustand.
  db.prepare("UPDATE contacts SET source_key = 'loc:1:admin' WHERE id = ?").run(contact.id);
  assert.throws(() => {
    db.prepare("INSERT INTO contacts (customer_id, role, name, phone, order_index, source_key) VALUES (?, 'R', 'N2', '0731 2', 1, 'loc:1:admin')").run(cid);
  }, /UNIQUE constraint failed/);
  // Zwei leere source_key (normale, nicht importierte Kontakte) sind dagegen erlaubt.
  assert.doesNotThrow(() => {
    db.prepare("INSERT INTO contacts (customer_id, role, name, phone, order_index) VALUES (?, 'R', 'N3', '0731 3', 2)").run(cid);
  });

  assert.doesNotThrow(() => migrate(db));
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

test("Migration v5: Altbestand mit „Freigegeben durch“ bekommt eine übernommene Alt-Freigabe, die aktuell ist", () => {
  const Database = require("better-sqlite3");
  const { migrate } = require("../lib/db");
  const releases = require("../lib/releases");
  const db = new Database(":memory:");
  migrate(db);
  db.prepare("DELETE FROM schema_version WHERE version = 5").run();
  const now = Date.now();
  const withApproval = db.prepare("INSERT INTO customers (name, address, created_at) VALUES ('Alt GmbH', 'Weg 1', ?)").run(now).lastInsertRowid;
  const without = db.prepare("INSERT INTO customers (name, created_at) VALUES ('Ohne GmbH', ?)").run(now).lastInsertRowid;
  db.prepare("INSERT INTO handbook_meta (customer_id, version, approved_by, last_reviewed_at, valid_until) VALUES (?, '2.1', 'GF Alt', ?, '2099-01-01')").run(withApproval, Date.UTC(2026, 5, 1));
  db.prepare("INSERT INTO handbook_meta (customer_id, version, approved_by) VALUES (?, '1.0', '  ')").run(without);
  db.prepare("INSERT INTO contacts (customer_id, role, name, phone, order_index, is_primary) VALUES (?, 'Bereitschaft', 'Anna', '0731 1', 0, 1)").run(withApproval);

  migrate(db);
  const rel = db.prepare("SELECT * FROM handbook_releases WHERE customer_id = ?").all(withApproval);
  assert.equal(rel.length, 1);
  assert.equal(rel[0].version_label, "2.1");
  assert.equal(rel[0].approved_by, "GF Alt");
  assert.equal(rel[0].approved_on, "2026-06-01");
  assert.match(rel[0].note, /übernommen/);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM handbook_releases WHERE customer_id = ?").get(without).n, 0);
  // Dieselbe Prüfsumme wie der Server (loadAll: is_primary als Boolean) → Status „aktuell“.
  const customer = db.prepare("SELECT * FROM customers WHERE id = ?").get(withApproval);
  const data = {
    contacts: db.prepare("SELECT * FROM contacts WHERE customer_id = ?").all(withApproval).map((c) => ({ ...c, is_primary: !!c.is_primary })),
    systems: [],
    scenarios: [],
    meta: db.prepare("SELECT * FROM handbook_meta WHERE customer_id = ?").get(withApproval),
  };
  assert.equal(releases.releaseStatus(rel[0], releases.contentHash({ customer, ...data })).current, true);
  // Idempotent: kein zweiter Lauf, keine doppelte Freigabe.
  migrate(db);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM handbook_releases").get().n, 1);
});
