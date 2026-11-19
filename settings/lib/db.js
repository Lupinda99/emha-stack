// SQLite-Speicher von settings. Eine Datei unter SETTINGS_DATA_DIR (/data im Container, Volume
// settings_data, im Backup-Umfang). Zeitstempel sind Unix-Millisekunden.
//
//   kv                     Schlüssel/Wert (JSON): company, mail (Konnektor, Geheimnisse
//                          verschlüsselt), mail.status (zuletzt gesendet/abgeholt, letzter Fehler)
//   notification_prefs     persönliche Wahl je Nutzer und Ereignis (überschreibt die Vorgabe)
//   notification_defaults  vom Admin gesetzte Vorgabe je Ereignis (überschreibt den Katalog)
//   notification_inapp_*   dasselbe für den Kanal „In-App" (Posteingang der Glocke)
//   notify_dedupe          dedupeKey je Empfänger (und je Chat-Kanal), 1 h
//   chat_channels          Chat-Kanäle (Teams/Slack/Mattermost/generisch), Adresse verschlüsselt
//   notification_chat_defaults  Vorgabe je Ereignis für neue Chat-Kanäle
//   audit                  Protokoll (Reiter „Protokoll"), nie mit Geheimnissen
//   inbound_failures       Mail-Eingang: Fehlversuche je Nachricht, nach 3 übersprungen
//   audit_central (+ _fts, audit_cursors, audit_anchors, audit_central_archive_log,
//                  audit_central_redactions)
//                          zentrales Protokoll aller Apps mit Hash-Kette (Reiter Protokoll → Alle Apps)
"use strict";
const path = require("path");
const fs = require("fs");
const Database = require("better-sqlite3");
const { migrateSqlite } = require("@emha/stack-core/migrate");

const SCHEMA = `
CREATE TABLE IF NOT EXISTS schema_version (
  version INTEGER PRIMARY KEY,
  applied_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS kv (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  updated_by TEXT
);
CREATE TABLE IF NOT EXISTS notification_prefs (
  username TEXT NOT NULL,
  event TEXT NOT NULL,
  mail INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (username, event)
);
CREATE TABLE IF NOT EXISTS notification_defaults (
  event TEXT PRIMARY KEY,
  mail INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  updated_by TEXT
);
-- Kanal „In-App" (Glocke, Heute-Runde 2026-09-26): eigene Tabellen statt einer Spalte an den
-- beiden oberen, damit eine Wahl für den einen Kanal nie eine für den anderen mitschreibt (dort ist
-- mail NOT NULL — eine Zeile heißt „eigene Wahl per Mail"). Rein additiv.
CREATE TABLE IF NOT EXISTS notification_inapp_prefs (
  username TEXT NOT NULL,
  event TEXT NOT NULL,
  inapp INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (username, event)
);
CREATE TABLE IF NOT EXISTS notification_inapp_defaults (
  event TEXT PRIMARY KEY,
  inapp INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  updated_by TEXT
);
CREATE TABLE IF NOT EXISTS notify_dedupe (
  key TEXT PRIMARY KEY,
  ts INTEGER NOT NULL
);
-- Dritter Kanal „Chat" (P14 chat-kanaele): eingehende Webhooks von Teams, Slack, Mattermost oder ein
-- generischer JSON-Empfänger. url_enc = Adresse, AES-256-GCM (lib/secrets.js, AAD je Kanal), nie im
-- Klartext und nie zurück an den Browser; url_hint = nur der Host. events_json = Liste von
-- Ereignisnamen, customer_filter_json = Liste { id, name } (leer = alle Kunden). fail_count zählt
-- endgültig gescheiterte Zustellungen in Folge; ab 3 wird active = 0 (lib/chat.js).
CREATE TABLE IF NOT EXISTS chat_channels (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  url_enc TEXT NOT NULL,
  url_hint TEXT NOT NULL DEFAULT '',
  events_json TEXT NOT NULL DEFAULT '[]',
  customer_filter_json TEXT NOT NULL DEFAULT '[]',
  active INTEGER NOT NULL DEFAULT 1,
  fail_count INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  last_ok_at INTEGER,
  created_by TEXT,
  created_at INTEGER NOT NULL
);
-- Vorgabe je Ereignis für NEUE Kanäle (vorausgewählte Häkchen im Formular), vom Admin änderbar.
CREATE TABLE IF NOT EXISTS notification_chat_defaults (
  event TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  updated_by TEXT
);
CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT,
  before_json TEXT,
  after_json TEXT
);
CREATE INDEX IF NOT EXISTS audit_ts ON audit (ts DESC);
-- Mail-Eingang: Fehlversuche je Nachricht („giftige" Mail). Nach 3 Versuchen wird sie übersprungen
-- (bleibt ungelesen im Postfach, nie gelöscht), damit sie den Abruf nicht dauerhaft blockiert.
CREATE TABLE IF NOT EXISTS inbound_failures (
  key TEXT PRIMARY KEY,
  attempts INTEGER NOT NULL,
  last_error TEXT,
  first_at INTEGER NOT NULL,
  last_at INTEGER NOT NULL,
  skipped INTEGER NOT NULL DEFAULT 0
);
-- Zentrales Protokoll aller Apps (P12, lib/audit-central.js + lib/audit-collector.js): Kopie der
-- App-Protokolle mit fortlaufender Hash-Kette. Die Kette läuft über detail_sha256 statt über
-- detail selbst, damit ein Detail aus Datenschutzgründen geschwärzt werden kann, ohne die Kette zu
-- brechen. Nie UPDATE außer der Schwärzung (detail = NULL, redacted_at).
CREATE TABLE IF NOT EXISTS audit_central (
  id INTEGER PRIMARY KEY,
  app TEXT NOT NULL,
  source_id TEXT NOT NULL,
  ts INTEGER NOT NULL,
  actor_username TEXT,
  actor_raw TEXT,
  customer_central_id TEXT,
  entity_type TEXT,
  entity_id TEXT,
  action TEXT NOT NULL,
  detail TEXT,
  detail_sha256 TEXT NOT NULL,
  redacted_at INTEGER,
  prev_hash TEXT NOT NULL,
  hash TEXT NOT NULL,
  imported_at INTEGER NOT NULL,
  UNIQUE (app, source_id)
);
CREATE INDEX IF NOT EXISTS audit_central_ts ON audit_central (ts);
CREATE INDEX IF NOT EXISTS audit_central_app ON audit_central (app, ts);
CREATE INDEX IF NOT EXISTS audit_central_customer ON audit_central (customer_central_id, ts);
CREATE INDEX IF NOT EXISTS audit_central_actor ON audit_central (actor_username, ts);
-- Je App: undurchsichtiger Cursor der Export-Route und Stand des letzten Abrufs.
CREATE TABLE IF NOT EXISTS audit_cursors (
  app TEXT PRIMARY KEY,
  cursor TEXT NOT NULL DEFAULT '',
  last_run_at INTEGER,
  last_ok_at INTEGER,
  last_error TEXT,
  imported INTEGER NOT NULL DEFAULT 0,
  rejected INTEGER NOT NULL DEFAULT 0
);
-- Tagesanker: einmal täglich letzte Zeile und ihr Hash (auch im CSV-Export).
CREATE TABLE IF NOT EXISTS audit_anchors (
  day TEXT PRIMARY KEY,
  last_id INTEGER NOT NULL,
  hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
-- Schwärzungen (Paket H1, 2026-10-02): je Kunde (zentrale Kennung) und Bereich ('' = alle Apps,
-- sonst die App, deren Kopie endgültig gelöscht ist). Gilt auch für Zeilen, die erst später
-- eingesammelt werden — die landen gleich geschwärzt in der Kette (lib/audit-central.js append).
CREATE TABLE IF NOT EXISTS audit_central_redactions (
  customer_central_id TEXT NOT NULL,
  app TEXT NOT NULL DEFAULT '',
  redacted_at INTEGER NOT NULL,
  requested_by TEXT,
  rows INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (customer_central_id, app)
);
-- Aufbewahrung: jeder Lauf (gezählt / gelöscht / warum nicht) mit Ende der gelöschten Strecke.
CREATE TABLE IF NOT EXISTS audit_central_archive_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  cutoff_ts INTEGER NOT NULL,
  eligible INTEGER NOT NULL,
  deleted INTEGER NOT NULL,
  through_id INTEGER,
  through_hash TEXT,
  anchor_day TEXT,
  mode TEXT NOT NULL
);
`;

// Volltextsuche des zentralen Protokolls (FTS5, in better-sqlite3 enthalten). Ohne FTS5 sucht
// lib/audit-central.js mit LIKE weiter.
function ensureAuditFts(db) {
  try {
    db.exec("CREATE VIRTUAL TABLE IF NOT EXISTS audit_central_fts USING fts5(body, tokenize = 'unicode61 remove_diacritics 2')");
    return true;
  } catch {
    return false;
  }
}

// Migrationen nach dem Grundschema (idempotent, jede nur einmal; schema_version merkt sie sich).
//   4  (Welle 2 Vereinfachung 2026-11-18): Kanäle zentral — chat_channels.source_key. Kanäle, die
//      status oder doku aus ihrem alten Bestand übernehmen, tragen die Herkunft („status:12“); ein
//      zweiter Import findet sie wieder statt sie zu verdoppeln.
const MIGRATIONS = [
  {
    version: 4,
    up(db) {
      const cols = db.prepare("PRAGMA table_info(chat_channels)").all().map((c) => c.name);
      if (!cols.includes("source_key")) db.exec("ALTER TABLE chat_channels ADD COLUMN source_key TEXT");
      db.exec("CREATE UNIQUE INDEX IF NOT EXISTS chat_channels_source_key ON chat_channels (source_key) WHERE source_key IS NOT NULL");
    },
  },
];
function migrate(db) {
  for (const m of MIGRATIONS) {
    if (db.prepare("SELECT 1 FROM schema_version WHERE version = ?").get(m.version)) continue;
    db.transaction(() => {
      m.up(db);
      db.prepare("INSERT INTO schema_version (version, applied_at) VALUES (?, ?)").run(m.version, Date.now());
    })();
  }
  // MIGRATIONS oben ist eingefroren (Architektur-Review M3): neue Schemaänderungen als Datei in
  // settings/migrations/ (YYYYMMDDHHMM_name.sql|js), siehe docs/betrieb/migrationen.md.
  migrateSqlite(db, { dir: path.join(__dirname, "..", "migrations") });
}

let singleton = null;

function dataDir() {
  return process.env.SETTINGS_DATA_DIR || "/data";
}

function openDb(file) {
  const db = new Database(file);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.exec(SCHEMA);
  ensureAuditFts(db);
  const has = db.prepare("SELECT 1 FROM schema_version WHERE version = 1").get();
  if (!has) db.prepare("INSERT INTO schema_version (version, applied_at) VALUES (1, ?)").run(Date.now());
  migrate(db);
  return db;
}

function getDb() {
  if (singleton) return singleton;
  const dir = dataDir();
  fs.mkdirSync(dir, { recursive: true });
  singleton = openDb(path.join(dir, "settings.sqlite"));
  return singleton;
}

// Nur für Tests: neue Datei im neuen Verzeichnis.
function resetDb() {
  if (singleton) singleton.close();
  singleton = null;
}

function kvGet(db, key, fallback = null) {
  const row = db.prepare("SELECT value FROM kv WHERE key = ?").get(key);
  if (!row) return fallback;
  try {
    return JSON.parse(row.value);
  } catch {
    return fallback;
  }
}

function kvSet(db, key, value, actor = null) {
  db.prepare(
    "INSERT INTO kv (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?) " +
      "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by"
  ).run(key, JSON.stringify(value), Date.now(), actor);
}

module.exports = { getDb, resetDb, openDb, kvGet, kvSet, MIGRATIONS };
