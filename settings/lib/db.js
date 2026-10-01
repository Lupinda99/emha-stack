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
"use strict";
const path = require("path");
const fs = require("fs");
const Database = require("better-sqlite3");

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
`;

let singleton = null;

function dataDir() {
  return process.env.SETTINGS_DATA_DIR || "/data";
}

function openDb(file) {
  const db = new Database(file);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.exec(SCHEMA);
  const has = db.prepare("SELECT 1 FROM schema_version WHERE version = 1").get();
  if (!has) db.prepare("INSERT INTO schema_version (version, applied_at) VALUES (1, ?)").run(Date.now());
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

module.exports = { getDb, resetDb, openDb, kvGet, kvSet };
