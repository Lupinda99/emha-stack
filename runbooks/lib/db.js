// SQLite-Speicher für runbooks: Vorlagen (mit Versionshistorie), Kunden, Durchläufe und deren
// kopierte Schritte. Schema per CREATE TABLE IF NOT EXISTS, spätere Änderungen als nummerierte
// Migrationsschritte in MIGRATIONS (idempotent über schema_version).
const path = require("path");
const fs = require("fs");
const Database = require("better-sqlite3");

const DATA_DIR = process.env.RUNBOOKS_DATA_DIR || "/data";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS schema_version (
  version INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS templates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '',
  steps_json TEXT NOT NULL DEFAULT '[]',
  version INTEGER NOT NULL DEFAULT 1,
  archived INTEGER NOT NULL DEFAULT 0,
  created_by TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS template_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  template_id INTEGER NOT NULL REFERENCES templates(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  steps_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (template_id, version)
);

CREATE TABLE IF NOT EXISTS runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  template_id INTEGER REFERENCES templates(id) ON DELETE SET NULL,
  template_version INTEGER NOT NULL,
  customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  subject TEXT NOT NULL DEFAULT '',
  assignee TEXT NOT NULL DEFAULT '',
  due_at INTEGER,
  status TEXT NOT NULL DEFAULT 'offen',
  notes TEXT NOT NULL DEFAULT '',
  created_by TEXT,
  created_at INTEGER NOT NULL,
  started_at INTEGER,
  completed_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_runs_status ON runs(status);
CREATE INDEX IF NOT EXISTS idx_runs_assignee ON runs(assignee);

CREATE TABLE IF NOT EXISTS run_steps (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT '',
  required INTEGER NOT NULL DEFAULT 0,
  estimate_minutes INTEGER,
  done INTEGER NOT NULL DEFAULT 0,
  done_by TEXT,
  done_at INTEGER,
  skipped INTEGER NOT NULL DEFAULT 0,
  skip_reason TEXT,
  note TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_run_steps_run ON run_steps(run_id, position);

CREATE TABLE IF NOT EXISTS users_seen (
  username TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  last_seen_at INTEGER NOT NULL
);
`;

// Nummerierte, idempotente Schritte. Schritt 1 ist das Grundschema; spätere ALTER-Schritte werden
// hier angehängt und laufen genau einmal (schema_version merkt sich den Stand).
const MIGRATIONS = [
  { version: 1, up: (db) => db.exec(SCHEMA) },
  {
    // Anbindung an den zentralen Kundenstamm (customers/client/customers-sync.js): die lokale
    // Tabelle wird zu dessen Cache. Nur ADD COLUMN, bestehende Spalten/Zeilen bleiben.
    //
    // `created_at` bleibt NOT NULL ohne eigenen DEFAULT — die generische sqliteAdapter.insert() der
    // Client-Bibliothek schreibt sie trotzdem mit: server.js übergibt dem Adapter
    // `defaults: () => ({ created_at: Date.now() })`, seit die Bibliothek diese Option kennt. Kein
    // Tabellen-Rebuild nötig.
    version: 2,
    up: (db) =>
      db.exec(`
        ALTER TABLE customers ADD COLUMN central_id TEXT;
        ALTER TABLE customers ADD COLUMN number TEXT;
        ALTER TABLE customers ADD COLUMN active INTEGER NOT NULL DEFAULT 1;
        ALTER TABLE customers ADD COLUMN central_version INTEGER;
        CREATE UNIQUE INDEX IF NOT EXISTS idx_customers_central_id ON customers(central_id);
      `),
  },
  {
    // Ops-Console-Runde: verknüpftes Ticket am Durchlauf (`ticket_ref`, freier Text oder Link) und
    // Nachweis-Link je Schritt (`proof_url`) — Anhänge fehlen im Datenmodell, deshalb ein Link statt
    // eines echten Datei-Uploads (kein Fake-Upload).
    version: 3,
    up: (db) =>
      db.exec(`
        ALTER TABLE runs ADD COLUMN ticket_ref TEXT NOT NULL DEFAULT '';
        ALTER TABLE run_steps ADD COLUMN proof_url TEXT NOT NULL DEFAULT '';
      `),
  },
  {
    // Automatisch gestartete Durchläufe (Ausbau-Runde 2026-09-24, Paket J): Zeitplan je Vorlage
    // (monatlich/wöchentlich/quartalsweise/jährlich, siehe lib/schedule.js — dieselbe geprüfte
    // Logik wie tickets/lib/recurring.js), für eine Kundenauswahl statt nur einen Kunden. Regel
    // Ticket-Kategorie → Vorlage separat in `automation_rules`. `runs` bekommt zusätzlich `source`
    // (manual/schedule/ticket) und Rückverweise, damit Oberfläche und Berichte einen automatisch
    // gestarteten Durchlauf von einem von Hand angelegten unterscheiden können.
    version: 4,
    up: (db) =>
      db.exec(`
        CREATE TABLE IF NOT EXISTS schedules (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          template_id INTEGER NOT NULL REFERENCES templates(id) ON DELETE CASCADE,
          interval TEXT NOT NULL,
          weekday INTEGER,
          day_of_month INTEGER,
          month INTEGER,
          assignee TEXT NOT NULL DEFAULT '',
          assignee_kind TEXT NOT NULL DEFAULT 'user',
          active INTEGER NOT NULL DEFAULT 1,
          next_run_at INTEGER NOT NULL,
          created_by TEXT,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_schedules_due ON schedules(active, next_run_at);
        CREATE INDEX IF NOT EXISTS idx_schedules_template ON schedules(template_id);

        -- Ein Zeitplan gilt für einen Kunden oder eine Auswahl mehrerer Kunden.
        CREATE TABLE IF NOT EXISTS schedule_customers (
          schedule_id INTEGER NOT NULL REFERENCES schedules(id) ON DELETE CASCADE,
          customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
          PRIMARY KEY (schedule_id, customer_id)
        );

        -- Protokoll "für Zeitplan X, Kunde Y, Fälligkeit Z schon gestartet": UNIQUE sperrt einen
        -- zweiten Durchlauf für dieselbe Fälligkeit, auch wenn der tägliche Job zweimal anläuft
        -- (Neustart, zwei Repliken). run_id bleibt NULL, solange die Zeile nur als "beansprucht"
        -- markiert ist (siehe server.js startScheduledRun) — Anlegen und Markieren laufen in
        -- derselben Transaktion, ein Absturz dazwischen kann also nicht zu einer halben Zeile führen.
        CREATE TABLE IF NOT EXISTS schedule_runs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          schedule_id INTEGER NOT NULL REFERENCES schedules(id) ON DELETE CASCADE,
          customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
          due_at INTEGER NOT NULL,
          run_id INTEGER REFERENCES runs(id) ON DELETE SET NULL,
          created_at INTEGER NOT NULL,
          UNIQUE (schedule_id, customer_id, due_at)
        );

        -- Kategorie → Vorlage-Regeln (tickets fragt sie über /api/internal/rules ab).
        CREATE TABLE IF NOT EXISTS automation_rules (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          category TEXT NOT NULL,
          template_id INTEGER NOT NULL REFERENCES templates(id) ON DELETE CASCADE,
          active INTEGER NOT NULL DEFAULT 1,
          created_by TEXT,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_automation_rules_category ON automation_rules(category);

        ALTER TABLE runs ADD COLUMN source TEXT NOT NULL DEFAULT 'manual';
        ALTER TABLE runs ADD COLUMN schedule_id INTEGER REFERENCES schedules(id) ON DELETE SET NULL;
        ALTER TABLE runs ADD COLUMN ticket_id INTEGER;
        CREATE INDEX IF NOT EXISTS idx_runs_ticket_id ON runs(ticket_id);
      `),
  },
  {
    // Optionales Gerät am Durchlauf (Ausbau-Runde 2026-09-24 "Rückverweise", Auftrag Punkt 2):
    // dasselbe Muster wie ticket_ref oben (Geräteakte lebt in doku, runbooks kennt selbst keine
    // Geräte) -- `device_key` ist der Geräteakte-Schlüssel (g<id>/r<id>), `device_name` der Anzeige-
    // name zum Zeitpunkt der Auswahl (denormalisiert wie template_name/assignee_name an anderer
    // Stelle bereits abgeleitet werden, hier aber direkt gespeichert statt live nachgeschlagen --
    // ein Durchlauf soll auch dann noch zeigen, an welchem Gerät er hing, wenn es in doku später
    // umbenannt oder entfernt wurde).
    version: 5,
    up: (db) =>
      db.exec(`
        ALTER TABLE runs ADD COLUMN device_key TEXT NOT NULL DEFAULT '';
        ALTER TABLE runs ADD COLUMN device_name TEXT NOT NULL DEFAULT '';
        CREATE INDEX IF NOT EXISTS idx_runs_device_key ON runs(customer_id, device_key) WHERE device_key <> '';
      `),
  },
];

function migrate(db) {
  db.exec("CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)");
  const row = db.prepare("SELECT version FROM schema_version LIMIT 1").get();
  let current = row ? row.version : 0;
  let hasRow = Boolean(row);
  const apply = db.transaction((step) => {
    step.up(db);
    if (hasRow) {
      db.prepare("UPDATE schema_version SET version = ?").run(step.version);
    } else {
      db.prepare("INSERT INTO schema_version (version) VALUES (?)").run(step.version);
      hasRow = true;
    }
    current = step.version;
  });
  for (const step of MIGRATIONS) {
    if (step.version > current) apply(step);
  }
  return current;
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
  const db = openDb(path.join(DATA_DIR, "runbooks.sqlite"));
  migrate(db);
  dbInstance = db;
  return db;
}

module.exports = { getDb, migrate, openDb, DATA_DIR, MIGRATIONS };
