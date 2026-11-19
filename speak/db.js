const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const Database = require("better-sqlite3");
const { migrateSqlite } = require("@emha/stack-core/migrate");
const { BUILTIN_TEMPLATES } = require("./templates-data");

function createDb(dbPath) {
  const dir = path.dirname(dbPath);
  if (dir && dir !== ":memory:" && !fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const db = new Database(dbPath);
  db.pragma("journal_mode = WAL");
  db.exec(`
    CREATE TABLE IF NOT EXISTS customers (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS templates (
      id TEXT PRIMARY KEY,
      category TEXT NOT NULL,
      name TEXT NOT NULL,
      body TEXT NOT NULL,
      builtin INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      created_by TEXT
    );
    CREATE TABLE IF NOT EXISTS library (
      id TEXT PRIMARY KEY,
      customer_id TEXT REFERENCES customers(id) ON DELETE SET NULL,
      name TEXT NOT NULL,
      text TEXT NOT NULL,
      engine TEXT NOT NULL,
      voice TEXT NOT NULL,
      bit_depth TEXT NOT NULL DEFAULT '16',
      speed REAL NOT NULL DEFAULT 1,
      volume REAL NOT NULL DEFAULT 1,
      preset TEXT NOT NULL DEFAULT 'generic',
      tags TEXT NOT NULL DEFAULT '[]',
      version INTEGER NOT NULL DEFAULT 1,
      parent_id TEXT REFERENCES library(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL,
      created_by TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_library_customer ON library(customer_id);
    CREATE INDEX IF NOT EXISTS idx_library_parent ON library(parent_id);
    CREATE TABLE IF NOT EXISTS pronunciation_dictionary (
      id TEXT PRIMARY KEY,
      customer_id TEXT REFERENCES customers(id) ON DELETE CASCADE,
      word TEXT NOT NULL,
      replacement TEXT NOT NULL,
      case_sensitive INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      created_by TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_pronunciation_customer ON pronunciation_dictionary(customer_id);
    CREATE TABLE IF NOT EXISTS music_beds (
      id TEXT PRIMARY KEY,
      customer_id TEXT REFERENCES customers(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      filename TEXT NOT NULL,
      duration_seconds REAL,
      created_at TEXT NOT NULL,
      created_by TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_music_beds_customer ON music_beds(customer_id);
  `);

  migrateCustomersColumns(db);
  migrateLibraryMixColumns(db);
  migrateLibraryTrashColumn(db);
  // Die Schritte oben sind eingefroren (Architektur-Review M3): neue Schemaänderungen als Datei in
  // speak/migrations/ (YYYYMMDDHHMM_name.sql|js), siehe docs/betrieb/migrationen.md.
  migrateSqlite(db, { dir: path.join(__dirname, "migrations") });

  const seedTemplate = db.prepare(
    "INSERT INTO templates (id, category, name, body, builtin, created_at, created_by) VALUES (@id, @category, @name, @body, 1, @created_at, NULL) " +
      "ON CONFLICT(id) DO UPDATE SET category=excluded.category, name=excluded.name, body=excluded.body"
  );
  const seedAll = db.transaction((rows) => {
    for (const t of rows) seedTemplate.run({ ...t, created_at: new Date().toISOString() });
  });
  seedAll(BUILTIN_TEMPLATES);

  return db;
}

// Anbindung an den zentralen Kundenstamm (customers, siehe docs/module/customers.md): die lokale
// customers-Tabelle bleibt ein Cache und braucht dafür vier zusätzliche Spalten. Nur ADD COLUMN,
// bestehende Spalten/Daten bleiben unangetastet; per PRAGMA table_info idempotent — ein zweiter
// Aufruf auf derselben Datei tut nichts.
function migrateCustomersColumns(db) {
  const cols = db.prepare("PRAGMA table_info(customers)").all().map((c) => c.name);
  const addColumn = (name, def) => {
    if (!cols.includes(name)) db.exec(`ALTER TABLE customers ADD COLUMN ${name} ${def}`);
  };
  addColumn("central_id", "TEXT");
  addColumn("number", "TEXT");
  addColumn("active", "INTEGER NOT NULL DEFAULT 1");
  addColumn("central_version", "INTEGER");
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_customers_central_id ON customers(central_id)");
}

// Musikbett-Mischung (Paket O, 2026-09-24) + zweisprachige Sets: sieben zusätzliche Spalten an
// library, alle NULL-fähig bzw. mit Default, damit bestehende Zeilen unverändert bleiben. Nur
// ADD COLUMN, per PRAGMA table_info idempotent wie migrateCustomersColumns oben.
function migrateLibraryMixColumns(db) {
  const cols = db.prepare("PRAGMA table_info(library)").all().map((c) => c.name);
  const addColumn = (name, def) => {
    if (!cols.includes(name)) db.exec(`ALTER TABLE library ADD COLUMN ${name} ${def}`);
  };
  // "de" | "en" | "de+en" (eine Datei, beide Sprachen mit Pause dazwischen).
  addColumn("language", "TEXT NOT NULL DEFAULT 'de'");
  // Verknüpft die zwei Dateien eines zweisprachigen Sets (getrennter Modus) miteinander, für den
  // gemeinsamen ZIP-Download. NULL bei allen anderen Ansagen.
  addColumn("set_id", "TEXT");
  addColumn("music_bed_id", "TEXT REFERENCES music_beds(id) ON DELETE SET NULL");
  addColumn("music_db", "REAL");
  addColumn("music_lead_in", "REAL");
  addColumn("music_lead_out", "REAL");
  addColumn("music_fade", "REAL");
  db.exec("CREATE INDEX IF NOT EXISTS idx_library_set ON library(set_id)");
}

// A7-Audit (Papierkorb): Bibliothekseinträge wurden bisher hart gelöscht (Zeile + WAV sofort, kein
// Zurückholen). deleted_at (additiv, NULL solange aktiv) macht daraus ein Soft-Delete — die Datei
// bleibt bis zum Purge liegen, siehe library.js trashLibraryItem/restoreLibraryItem/
// purgeExpiredLibraryItems.
function migrateLibraryTrashColumn(db) {
  const cols = db.prepare("PRAGMA table_info(library)").all().map((c) => c.name);
  if (!cols.includes("deleted_at")) db.exec("ALTER TABLE library ADD COLUMN deleted_at TEXT");
  db.exec("CREATE INDEX IF NOT EXISTS idx_library_deleted_at ON library(deleted_at)");
}

// Einmalige Migration der bisherigen library.json in die neue SQLite-Tabelle — nur wenn die
// Tabelle noch leer ist, damit ein Neustart nach der Migration nichts doppelt einliest.
function migrateJsonLibrary(db, jsonPath) {
  const count = db.prepare("SELECT COUNT(*) AS n FROM library").get().n;
  if (count > 0) return 0;
  if (!fs.existsSync(jsonPath)) return 0;
  let items;
  try {
    items = JSON.parse(fs.readFileSync(jsonPath, "utf8"));
  } catch {
    return 0;
  }
  if (!Array.isArray(items) || items.length === 0) return 0;
  const insert = db.prepare(
    "INSERT INTO library (id, customer_id, name, text, engine, voice, bit_depth, speed, volume, preset, tags, version, parent_id, created_at, created_by) " +
      "VALUES (@id, NULL, @name, @text, @engine, @voice, @bit_depth, @speed, @volume, 'generic', '[]', 1, NULL, @created_at, @created_by)"
  );
  const insertAll = db.transaction((rows) => {
    for (const it of rows) {
      insert.run({
        id: it.id || crypto.randomUUID(),
        name: it.name || "Ansage",
        text: it.text || "",
        engine: it.engine || "azure",
        voice: it.voice || "",
        bit_depth: it.bitDepth === "8" ? "8" : "16",
        speed: Number(it.speed) || 1,
        volume: Number(it.volume) || 1,
        created_at: it.createdAt || new Date().toISOString(),
        created_by: it.createdBy || null,
      });
    }
  });
  insertAll(items);
  return items.length;
}

module.exports = { createDb, migrateJsonLibrary, migrateCustomersColumns, migrateLibraryMixColumns, migrateLibraryTrashColumn };
