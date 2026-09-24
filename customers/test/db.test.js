const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.CUSTOMERS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "customers-db-"));
process.env.INTERNAL_SECRET = "test";

const { getDb, migrate, currentVersion, nextVersion, newId, findByNormalizedName, logChange } = require("../lib/db");
const { normalizeName } = require("../lib/normalize");

const db = getDb();

function insertCustomer({ name, number = null, deletedAt = null, mergedInto = null }) {
  const id = newId();
  const now = Date.now();
  db.prepare(
    `INSERT INTO customers (id, number, name, name_norm, status, country, tags_json, custom_json, created_at, updated_at, deleted_at, merged_into, version)
     VALUES (?, ?, ?, ?, 'aktiv', 'DE', '[]', '{}', ?, ?, ?, ?, ?)`
  ).run(id, number, name, normalizeName(name), now, now, deletedAt, mergedInto, nextVersion(db));
  return id;
}

test("Schema: alle Tabellen des Designs sind da", () => {
  const names = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name).sort();
  for (const t of ["customers", "contacts", "changes", "tags", "meta", "schema_version"]) {
    assert.ok(names.includes(t), `Tabelle ${t} fehlt`);
  }
});

test("Schema: customers hat genau die Spalten des Designs", () => {
  const cols = db.prepare("PRAGMA table_info(customers)").all().map((c) => c.name);
  for (const c of ["id", "number", "name", "short_name", "status", "industry", "website", "email", "phone", "street", "zip", "city", "country", "vat_id", "notes", "tags_json", "custom_json", "origin_app", "created_by", "created_at", "updated_at", "deleted_at", "merged_into", "version"]) {
    assert.ok(cols.includes(c), `Spalte ${c} fehlt`);
  }
});

test("Migration 5 leert den gemerkten Kundenkontext, lässt die übrigen Einstellungen stehen", () => {
  const prefs = { favorites: ["doku"], recentCustomers: [{ id: "c1", name: "Musterbau GmbH", at: 1 }], activeCustomer: { id: "c1", name: "Musterbau GmbH" } };
  db.prepare("INSERT OR REPLACE INTO console_prefs (username, json, updated_at) VALUES ('mig5', ?, 1)").run(JSON.stringify(prefs));
  db.prepare("DELETE FROM schema_version WHERE version = 5").run();
  migrate(db);
  const after = JSON.parse(db.prepare("SELECT json FROM console_prefs WHERE username = 'mig5'").get().json);
  assert.equal(after.activeCustomer, null);
  assert.deepEqual(after.favorites, ["doku"]);
  assert.equal(after.recentCustomers[0].id, "c1");
  assert.ok(db.prepare("SELECT 1 FROM schema_version WHERE version = 5").get());
});

test("Migration 7 legt field_defs an (Zusatzfeld-Definitionen, Paket „customers-felder\")", () => {
  const names = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name);
  assert.ok(names.includes("field_defs"));
  const cols = db.prepare("PRAGMA table_info(field_defs)").all().map((c) => c.name);
  for (const c of ["id", "key", "label", "type", "options_json", "required", "sort_order", "created_at", "updated_at"]) {
    assert.ok(cols.includes(c), `Spalte ${c} fehlt`);
  }
  assert.ok(db.prepare("SELECT 1 FROM schema_version WHERE version = 7").get());
});

test("migrate ist idempotent: zweiter Lauf ändert schema_version nicht", () => {
  const before = db.prepare("SELECT COUNT(*) AS n FROM schema_version").get().n;
  migrate(db);
  migrate(db);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM schema_version").get().n, before);
  assert.ok(before >= 1);
});

test("Versionszähler ist global und monoton", () => {
  const a = nextVersion(db);
  const b = nextVersion(db);
  assert.equal(b, a + 1);
  assert.equal(currentVersion(db), b);
});

test("findByNormalizedName findet auch gelöschte, aber nie zusammengeführte Kunden", () => {
  const live = insertCustomer({ name: "Musterbau GmbH" });
  assert.equal(findByNormalizedName(db, "  musterbau   gmbh ").id, live);

  const deleted = insertCustomer({ name: "Alte Firma GmbH", deletedAt: Date.now() });
  assert.equal(findByNormalizedName(db, "Alte Firma GmbH").id, deleted);

  insertCustomer({ name: "Dublette GmbH", mergedInto: live });
  assert.equal(findByNormalizedName(db, "Dublette GmbH"), null);
  assert.equal(findByNormalizedName(db, ""), null);
});

test("Änderungsprotokoll schreibt Zeile mit Akteur und App", () => {
  const id = insertCustomer({ name: "Protokoll GmbH" });
  logChange(db, id, { actor: "a.schmidt", app: "tickets", summary: "Kunde angelegt" });
  const row = db.prepare("SELECT * FROM changes WHERE customer_id = ?").get(id);
  assert.equal(row.actor, "a.schmidt");
  assert.equal(row.app, "tickets");
  assert.equal(row.summary, "Kunde angelegt");
});
