// SQLite storage for pass.emha.app's Einmal-Geheimnis-Link. One table: the server only ever
// sees ciphertext (see lib/crypto-envelope.js for the format) plus bookkeeping — it never has
// the AES-GCM key, which stays in the share link's URL fragment and is never sent in any request.
const path = require("path");
const fs = require("fs");
const Database = require("better-sqlite3");

const DATA_DIR = process.env.PASS_DATA_DIR || "/data";
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const SCHEMA = `
CREATE TABLE IF NOT EXISTS secrets (
  id TEXT PRIMARY KEY,
  ciphertext TEXT,
  iv TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  max_reads INTEGER NOT NULL,
  read_count INTEGER NOT NULL DEFAULT 0,
  passphrase_hash TEXT,
  passphrase_salt TEXT,
  passphrase_attempts INTEGER NOT NULL DEFAULT 0,
  revoked_at INTEGER,
  consumed_at INTEGER,
  destroyed_reason TEXT,
  created_by TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_secrets_expires ON secrets(expires_at);
CREATE INDEX IF NOT EXISTS idx_secrets_created_by ON secrets(created_by);
`;

// Additiv: bestehende DBs (vor consumed_at/destroyed_reason) bekommen die Spalten nachgezogen.
// ciphertext/iv verlieren dabei ihr NOT NULL nicht rückwirkend (SQLite kann Constraints nicht
// per ALTER entfernen) — neu angelegte Zeilen laufen ohnehin über CREATE TABLE, betroffen sind
// nur die beiden neuen, nullable Spalten.
function migrate(db) {
  const cols = db.prepare("PRAGMA table_info(secrets)").all().map((c) => c.name);
  if (!cols.includes("consumed_at")) db.exec("ALTER TABLE secrets ADD COLUMN consumed_at INTEGER");
  if (!cols.includes("destroyed_reason")) db.exec("ALTER TABLE secrets ADD COLUMN destroyed_reason TEXT");
}

let dbInstance = null;
function getDb(file) {
  if (dbInstance && !file) return dbInstance;
  const db = new Database(file || path.join(DATA_DIR, "pass.db"));
  db.pragma("journal_mode = WAL");
  db.exec(SCHEMA);
  migrate(db);
  if (!file) dbInstance = db;
  return db;
}

module.exports = { getDb, DATA_DIR };
