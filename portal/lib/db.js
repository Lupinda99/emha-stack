// SQLite-Speicher des Kundenportals: Anmelde-Token (nur Hash), Sitzungen (nur Hash), Zähler für
// die Mengenbremsen (DB-gestützt, damit ein Neustart sie nicht zurücksetzt, Spec §2.3) und das
// Portal-eigene Prüfprotokoll (Spec §6.3). Keine Stammdaten — die liegen im Kundenstamm/in
// tickets, das Portal fragt sie live ab (lib/customers-client.js, lib/tickets-client.js).
"use strict";
const path = require("path");
const fs = require("fs");
const Database = require("better-sqlite3");
const { migrateSqlite } = require("@emha/stack-core/migrate");

function dataDir() {
  return process.env.PORTAL_DATA_DIR || "/data";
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

-- Anmelde-Token (Spec §2.2): NUR der Hash steht hier, der Klartext existiert ausschließlich in der
-- Mail. contact_id/customer_id sind die zentralen Kennungen (Kundenstamm), email_hash bindet den
-- Token an die eingegebene Adresse -- ändert sie sich vor dem Einlösen, passt der Hash nicht mehr.
CREATE TABLE IF NOT EXISTS login_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  hash TEXT NOT NULL UNIQUE,
  contact_id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  email_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_login_tokens_contact ON login_tokens(contact_id, used_at);
CREATE INDEX IF NOT EXISTS idx_login_tokens_expiry ON login_tokens(expires_at);

-- Sitzungen (Spec §2.4): Cookie-Wert ist die Sitzungskennung, hier steht nur ihr Hash. csrf_token
-- ist der Synchronizer-Token für schreibende Anfragen (X-Portal-CSRF).
CREATE TABLE IF NOT EXISTS sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  hash TEXT NOT NULL UNIQUE,
  contact_id TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  email_hash TEXT NOT NULL,
  csrf_token TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_contact ON sessions(contact_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expiry ON sessions(expires_at);

-- Mengenbremsen (Spec §2.3): ein Ereignis je Zeile, mehrere Fenster (15 min, Tag, Stunde) werden
-- über denselben "bucket" ausgezählt -- siehe lib/ratelimit.js. Übersteht einen Neustart, weil sie
-- in der Datei steht statt im Prozessspeicher.
CREATE TABLE IF NOT EXISTS rate_events (
  bucket TEXT NOT NULL,
  ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rate_events_bucket_ts ON rate_events(bucket, ts);

-- Prüfprotokoll (Spec §6.3): Anmeldung/Abmeldung/Ticketzugriff mit Kontakt-KENNUNG (nie Adresse,
-- nie Name, nie Inhalt), Kunde, Zeit, IP gekürzt auf /24 (IPv4) bzw. /48 (IPv6).
CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  contact_id TEXT,
  customer_id TEXT,
  kind TEXT NOT NULL,
  ip_prefix TEXT,
  detail TEXT
);
CREATE INDEX IF NOT EXISTS idx_audit_contact ON audit(contact_id, ts);
CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit(ts);
`;

const MIGRATIONS = [
  { version: 1, up: () => {} },
  // Kundenportal Schritt 3: "Uploads je Kunde: 50 MB / Tag" braucht eine SUMME (Bytes), nicht nur
  // eine ANZAHL Ereignisse -- lib/ratelimit.js zählt mit dieser Spalte wahlweise Ereignisse
  // (value=1, unverändertes Verhalten) oder eine Menge (value=Bytes). Additiv, Vorgabe 1 (Bestand
  // bleibt wie gezählte Ereignisse).
  {
    version: 2,
    up: (db) => {
      db.exec("ALTER TABLE rate_events ADD COLUMN value INTEGER NOT NULL DEFAULT 1;");
    },
  },
  // Re-Audit R2, Paket R-P1: Anmeldelink an den anfragenden Browser binden. browser_hash =
  // SHA-256 der Zufalls-Nonce im Cookie __Host-portal_ln, das POST /api/login setzt. NULL (Bestand,
  // Einladungslinks aus dem Kundenstamm) = ungebunden wie bisher. Additiv.
  { version: 3, up: (db) => { db.exec("ALTER TABLE login_tokens ADD COLUMN browser_hash TEXT;"); } },
  // Nahtstellen R3 (S2-Audit Bug 6): 6-stelliger Code aus der Anmeldemail für den Fall „Link auf
  // einem anderen Gerät geöffnet" — im ursprünglichen Browser eingeben (lib/redeem.js consumeByCode).
  // Nur der Hash (an den Token-Hash gebunden), nie der Code selbst.
  { version: 4, up: (db) => { db.exec("ALTER TABLE login_tokens ADD COLUMN code_hash TEXT;"); } },
  // Ereignis-Rückgrat (2026-10-01): Outbox für portal.login/portal.request (lib/portal-events.js).
  // Dieselbe Tabelle, die lib/stack-events.js sqliteOutbox().init() anlegt — hier mit Nummer.
  { version: 5, up: (db) => { require("@emha/stack-core/stack-events").sqliteOutbox(db).init(); } },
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
  // MIGRATIONS oben ist eingefroren (Architektur-Review M3): neue Schemaänderungen als Datei in
  // portal/migrations/ (YYYYMMDDHHMM_name.sql|js), siehe docs/betrieb/migrationen.md.
  migrateSqlite(db, { dir: path.join(__dirname, "..", "migrations") });
}

let dbInstance = null;
function getDb() {
  if (dbInstance) return dbInstance;
  const dir = dataDir();
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const db = openDb(path.join(dir, "portal.sqlite"));
  migrate(db);
  dbInstance = db;
  return db;
}

// Nur für Tests: neue, unabhängige Instanz erzwingen (jeder Testlauf bekommt sein eigenes
// PORTAL_DATA_DIR, aber das Modul cacht sonst über Dateien hinweg).
function resetForTests() {
  dbInstance = null;
}

module.exports = { getDb, migrate, openDb, dataDir, resetForTests, SCHEMA, MIGRATIONS };
