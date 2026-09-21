// SQLite-Speicher für tickets: Kunden, Verträge, Tickets, Kommentare, Zeiteinträge, Verlauf und
// die Liste der gesehenen Nutzer (Zuweisungsliste). Zeitstempel sind Unix-Millisekunden, Datums-
// felder (period_start, renews_at, worked_on) sind ISO-Tage "YYYY-MM-DD" — die vergleicht man als
// Text, ohne Zeitzonenfragen.
const path = require("path");
const fs = require("fs");
const Database = require("better-sqlite3");

function dataDir() {
  return process.env.TICKETS_DATA_DIR || "/data";
}

function openDb(file) {
  const db = new Database(file);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  return db;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS schema_version (
  version INTEGER PRIMARY KEY,
  applied_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  contact_name TEXT,
  contact_email TEXT,
  notes TEXT,
  form_token TEXT UNIQUE,
  form_enabled INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS contracts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  hours_included REAL,
  period TEXT NOT NULL,
  period_start TEXT NOT NULL,
  renews_at TEXT,
  hourly_rate REAL,
  sla_response_hours TEXT,
  sla_resolve_hours TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  notes TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_contracts_customer ON contracts(customer_id);

CREATE TABLE IF NOT EXISTS tickets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  number INTEGER NOT NULL UNIQUE,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  contract_id INTEGER REFERENCES contracts(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  description TEXT,
  status TEXT NOT NULL DEFAULT 'neu',
  priority TEXT NOT NULL DEFAULT 'normal',
  category TEXT,
  assignee TEXT,
  reporter_name TEXT,
  reporter_email TEXT,
  source TEXT NOT NULL DEFAULT 'intern',
  due_at INTEGER,
  first_response_at INTEGER,
  resolved_at INTEGER,
  closed_at INTEGER,
  sla_response_due_at INTEGER,
  sla_resolve_due_at INTEGER,
  created_by TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tickets_status ON tickets(status);
CREATE INDEX IF NOT EXISTS idx_tickets_customer ON tickets(customer_id);
CREATE INDEX IF NOT EXISTS idx_tickets_assignee ON tickets(assignee);

CREATE TABLE IF NOT EXISTS ticket_comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  author TEXT NOT NULL,
  body TEXT NOT NULL,
  internal INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_comments_ticket ON ticket_comments(ticket_id);

CREATE TABLE IF NOT EXISTS time_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  contract_id INTEGER REFERENCES contracts(id) ON DELETE SET NULL,
  author TEXT NOT NULL,
  minutes INTEGER NOT NULL,
  billable INTEGER NOT NULL DEFAULT 1,
  description TEXT,
  worked_on TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_time_ticket ON time_entries(ticket_id);
CREATE INDEX IF NOT EXISTS idx_time_customer_day ON time_entries(customer_id, worked_on);
CREATE INDEX IF NOT EXISTS idx_time_contract_day ON time_entries(contract_id, worked_on);

CREATE TABLE IF NOT EXISTS ticket_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  actor TEXT,
  kind TEXT NOT NULL,
  payload TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_ticket ON ticket_events(ticket_id);

CREATE TABLE IF NOT EXISTS users_seen (
  username TEXT PRIMARY KEY,
  name TEXT,
  email TEXT,
  last_seen_at INTEGER NOT NULL
);
`;

// Nummerierte, idempotente Schritte für spätere ALTER-Änderungen. Version 1 ist das Grundschema
// oben (CREATE TABLE IF NOT EXISTS), jeder weitere Schritt läuft genau einmal.
const MIGRATIONS = [
  { version: 1, up: () => {} },
];

function migrate(db) {
  db.exec(SCHEMA);
  const applied = new Set(db.prepare("SELECT version FROM schema_version").all().map((r) => r.version));
  const insert = db.prepare("INSERT INTO schema_version (version, applied_at) VALUES (?, ?)");
  for (const m of MIGRATIONS) {
    if (applied.has(m.version)) continue;
    db.transaction(() => {
      m.up(db);
      insert.run(m.version, Date.now());
    })();
  }
}

let dbInstance = null;
function getDb() {
  if (dbInstance) return dbInstance;
  const dir = dataDir();
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const db = openDb(path.join(dir, "tickets.sqlite"));
  migrate(db);
  dbInstance = db;
  return db;
}

// Fortlaufende Ticketnummer ab 1001 (angezeigt als T-1001). Innerhalb der Transaktion des
// Aufrufers lesen, damit zwei gleichzeitige Anlagen nicht dieselbe Nummer bekommen.
function nextTicketNumber(db) {
  const row = db.prepare("SELECT COALESCE(MAX(number), 1000) + 1 AS n FROM tickets").get();
  return row.n;
}

module.exports = { getDb, migrate, openDb, nextTicketNumber, dataDir };
