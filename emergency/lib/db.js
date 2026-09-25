// SQLite-Speicher für emergency (IT-Notfallhandbuch je Kunde). Eigenständige Datenhaltung —
// kein Bezug zu doku, status oder einer anderen App: Kunden werden hier separat angelegt, weil
// das Notfallhandbuch auch dann gedruckt werden muss, wenn sonst nichts im Stack läuft.
const path = require("path");
const fs = require("fs");
const Database = require("better-sqlite3");

const DATA_DIR = process.env.EMERGENCY_DATA_DIR || "/data";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS schema_version (
  version INTEGER PRIMARY KEY
);

CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  address TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS contacts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  name TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  phone_alt TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  availability TEXT NOT NULL DEFAULT '',
  order_index INTEGER NOT NULL DEFAULT 0,
  is_primary INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_contacts_customer ON contacts(customer_id, order_index);

CREATE TABLE IF NOT EXISTS systems (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'Sonstiges',
  criticality TEXT NOT NULL DEFAULT 'mittel',
  location TEXT NOT NULL DEFAULT '',
  depends_on TEXT NOT NULL DEFAULT '',
  restart_order INTEGER NOT NULL DEFAULT 0,
  recovery_steps TEXT NOT NULL DEFAULT '',
  rto_hours REAL,
  rpo_hours REAL,
  backup_location TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_systems_customer ON systems(customer_id, restart_order);

CREATE TABLE IF NOT EXISTS scenarios (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  immediate_steps TEXT NOT NULL DEFAULT '',
  dont_do TEXT NOT NULL DEFAULT '',
  escalation TEXT NOT NULL DEFAULT '',
  order_index INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_scenarios_customer ON scenarios(customer_id, order_index);

CREATE TABLE IF NOT EXISTS handbook_meta (
  customer_id INTEGER PRIMARY KEY REFERENCES customers(id) ON DELETE CASCADE,
  version TEXT NOT NULL DEFAULT '1.0',
  valid_until TEXT,
  approved_by TEXT NOT NULL DEFAULT '',
  last_reviewed_at INTEGER,
  storage_note TEXT NOT NULL DEFAULT '',
  custom_intro TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS revisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  actor TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_revisions_customer ON revisions(customer_id, created_at);
`;

// Nummerierte, idempotente Schritte für spätere ALTER TABLE. Schritt 1 ist das Grundschema oben;
// jeder weitere Schritt hängt hier an und wird nur ausgeführt, wenn seine Nummer noch fehlt.
const MIGRATIONS = [
  { version: 1, up: (db) => db.exec(SCHEMA) },
  // Anbindung an den zentralen Kundenstamm (customers-sync.js, siehe docs/module/customers.md).
  // central_id/number/active/central_version sind additiv (ADD COLUMN), wie dort vorgegeben.
  // central_id bekommt statt einer Inline-UNIQUE-Klausel einen eigenen Unique-Index: SQLite
  // erlaubt UNIQUE nicht in ALTER TABLE ADD COLUMN, ein Index mit denselben NULL-Regeln ist
  // gleichwertig (mehrere NULL erlaubt, für noch nicht übernommene Zeilen).
  //
  // Befund (siehe Abgabe): sqliteAdapter().insert() aus customers-sync.js schreibt beim Anlegen
  // ausschließlich name/central_id/number/active/central_version. customers.created_at war bisher
  // NOT NULL ohne DEFAULT — ein solches INSERT hätte die Zeile nie angelegt (SQLite-Fehler). Die
  // Bibliothek bleibt byteidentisch (customers/test/client-copies.test.js), deshalb wird hier
  // stattdessen die Altspalte NULL-fähig gemacht (ADD/DROP/RENAME, SQLite kennt kein ALTER COLUMN
  // SET DEFAULT); bestehende Werte bleiben über eine Zwischenspalte erhalten. Die Anlegen-Route
  // setzt created_at für neue, über den Kundenstamm angelegte Kunden danach selbst.
  {
    version: 2,
    up: (db) => {
      db.exec(`
        ALTER TABLE customers ADD COLUMN central_id TEXT;
        ALTER TABLE customers ADD COLUMN number TEXT;
        ALTER TABLE customers ADD COLUMN active INTEGER NOT NULL DEFAULT 1;
        ALTER TABLE customers ADD COLUMN central_version INTEGER;
        CREATE UNIQUE INDEX IF NOT EXISTS idx_customers_central_id ON customers(central_id);
      `);
      db.exec(`ALTER TABLE customers ADD COLUMN created_at_tmp INTEGER;`);
      db.exec(`UPDATE customers SET created_at_tmp = created_at;`);
      db.exec(`ALTER TABLE customers DROP COLUMN created_at;`);
      db.exec(`ALTER TABLE customers RENAME COLUMN created_at_tmp TO created_at;`);
    },
  },
  // „Aus doku übernehmen" (Paket K, 2026-09-24, docs/module/emergency.md „doku-Übernahme"):
  // Kontakte/Systeme, die aus einer doku-Faktenübernahme stammen, tragen ihren doku-Schlüssel
  // (source_key, eindeutig je Kunde — Grundlage für die Vorschau: ein erneuter Abgleich erkennt an
  // ihm, ob ein Eintrag schon da ist, statt Dubletten anzulegen) und einen Rückverweis auf doku
  // (source_url). doku_import_state hält je Kunde die Prüfsumme und den Zeitpunkt der letzten
  // Übernahme für den Aktualitäts-Hinweis (lib/doku-import.js).
  {
    version: 3,
    up: (db) => {
      db.exec(`
        ALTER TABLE contacts ADD COLUMN source_key TEXT NOT NULL DEFAULT '';
        ALTER TABLE contacts ADD COLUMN source_url TEXT NOT NULL DEFAULT '';
        ALTER TABLE systems ADD COLUMN source_key TEXT NOT NULL DEFAULT '';
        ALTER TABLE systems ADD COLUMN source_url TEXT NOT NULL DEFAULT '';
        CREATE UNIQUE INDEX IF NOT EXISTS idx_contacts_source ON contacts(customer_id, source_key) WHERE source_key <> '';
        CREATE UNIQUE INDEX IF NOT EXISTS idx_systems_source ON systems(customer_id, source_key) WHERE source_key <> '';
        CREATE TABLE IF NOT EXISTS doku_import_state (
          customer_id INTEGER PRIMARY KEY REFERENCES customers(id) ON DELETE CASCADE,
          checksum TEXT NOT NULL DEFAULT '',
          imported_at INTEGER,
          imported_by TEXT NOT NULL DEFAULT ''
        );
      `);
    },
  },
  // Tiefe-Runde 2026-09-26 (Pakete E1/E2), nur ADD COLUMN und neue Tabellen:
  //   - revisions.entity/entity_id/before_json/after_json: Änderungsprotokoll mit alten und neuen
  //     Werten (Alteinträge behalten nur ihren Satz, die neuen Spalten bleiben dort NULL).
  //   - handbook_releases: festgeschriebene Freigaben (Inhalt als JSON + SHA-256, Prüfsumme des
  //     Inhalts zum Vergleich mit dem aktuellen Stand). Kein UNIQUE(customer_id, version_no): eine
  //     Kundenzusammenführung hängt die Freigaben beider Kunden an einen (customers-sync refs).
  //   - doku_import_keys: übernommener doku-Stand je Eintrag (Hinweis „N Änderungen offen“).
  //   - reminder_log: welche Sammelmail schon verschickt wurde (einmal je Monat).
  {
    version: 4,
    up: (db) => {
      db.exec(`
        ALTER TABLE revisions ADD COLUMN entity TEXT NOT NULL DEFAULT '';
        ALTER TABLE revisions ADD COLUMN entity_id INTEGER;
        ALTER TABLE revisions ADD COLUMN before_json TEXT;
        ALTER TABLE revisions ADD COLUMN after_json TEXT;
        CREATE TABLE IF NOT EXISTS handbook_releases (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
          version_no INTEGER NOT NULL,
          version_label TEXT NOT NULL,
          approved_by TEXT NOT NULL,
          approved_on TEXT,
          note TEXT NOT NULL DEFAULT '',
          released_by TEXT NOT NULL DEFAULT '',
          released_at INTEGER NOT NULL,
          content_hash TEXT NOT NULL,
          snapshot_json TEXT NOT NULL,
          snapshot_sha256 TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_handbook_releases_customer ON handbook_releases(customer_id, released_at);
        CREATE TABLE IF NOT EXISTS doku_import_keys (
          customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
          key TEXT NOT NULL,
          fingerprint TEXT NOT NULL,
          imported_at INTEGER NOT NULL,
          imported_by TEXT NOT NULL DEFAULT '',
          PRIMARY KEY (customer_id, key)
        );
        CREATE TABLE IF NOT EXISTS reminder_log (
          key TEXT PRIMARY KEY,
          sent_at INTEGER NOT NULL
        );
      `);
    },
  },
];

function migrate(db) {
  db.exec("CREATE TABLE IF NOT EXISTS schema_version (version INTEGER PRIMARY KEY)");
  const applied = new Set(db.prepare("SELECT version FROM schema_version").all().map((r) => r.version));
  const tx = db.transaction(() => {
    for (const m of MIGRATIONS) {
      if (applied.has(m.version)) continue;
      m.up(db);
      db.prepare("INSERT INTO schema_version (version) VALUES (?)").run(m.version);
    }
  });
  tx();
}

function openDb(file) {
  const db = new Database(file);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  return db;
}

let dbInstance = null;
function getDb() {
  if (dbInstance) return dbInstance;
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  const db = openDb(path.join(DATA_DIR, "emergency.sqlite"));
  migrate(db);
  dbInstance = db;
  return db;
}

module.exports = { getDb, migrate, DATA_DIR };
