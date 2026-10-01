// Migration 44 (Welle 4, Paket „API und Webhooks"): Tabellen der öffentlichen REST-API v1 und der
// Webhooks. Eigene Datei, damit lib/db.js nur eine Zeile bekommt (parallel bauen andere Pakete
// ihre Migrationen 42/43 dort ein).
//
//   api_keys            Schlüssel: nur SHA-256-Hash, Kennung (public_id) für die Suche, Hinweis
//                       zum Wiedererkennen, Besitzer, Bereiche, Ablauf, IP-Freigaben, Widerruf.
//   api_audit           ein Eintrag je Aufruf: Methode, Routenmuster, Status, IP, Dauer — keine
//                       Nutzdaten, keine Query, kein Schlüssel.
//   api_idempotency     Antwort je Idempotency-Key (24 h), damit ein wiederholter POST nichts doppelt anlegt.
//   webhooks            Ziel, Ereignisse, verschlüsseltes Signatur-Geheimnis, Zustand, Fehlerserie.
//   webhook_deliveries  Zustell-Log und Warteschlange (Wiederholung mit Backoff).
//   webhook_cursor      bis zu welcher ID Ereignisse/Kommentare/Alarme schon verteilt sind. Start
//                       beim aktuellen Stand: ein neuer Webhook bekommt keine Altlast.
"use strict";

function migrate44(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS api_keys (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      public_id TEXT NOT NULL UNIQUE,
      key_hash TEXT NOT NULL,
      key_hint TEXT NOT NULL,
      name TEXT NOT NULL,
      owner TEXT NOT NULL,
      owner_name TEXT,
      scopes_json TEXT NOT NULL DEFAULT '[]',
      ip_allowlist_json TEXT NOT NULL DEFAULT '[]',
      expires_at INTEGER,
      revoked_at INTEGER,
      revoked_by TEXT,
      demo INTEGER NOT NULL DEFAULT 0,
      created_by TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      last_used_at INTEGER,
      last_used_ip TEXT
    );
    CREATE TABLE IF NOT EXISTS api_audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      key_id INTEGER REFERENCES api_keys(id) ON DELETE SET NULL,
      method TEXT NOT NULL,
      route TEXT NOT NULL,
      status INTEGER NOT NULL,
      error_code TEXT,
      ip TEXT,
      duration_ms INTEGER,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_api_audit_key ON api_audit(key_id, id);
    CREATE INDEX IF NOT EXISTS idx_api_audit_created ON api_audit(created_at);
    CREATE TABLE IF NOT EXISTS api_idempotency (
      key_id INTEGER NOT NULL REFERENCES api_keys(id) ON DELETE CASCADE,
      idem_key TEXT NOT NULL,
      request_hash TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'pending',
      status INTEGER,
      response_json TEXT,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (key_id, idem_key)
    );
    CREATE INDEX IF NOT EXISTS idx_api_idempotency_created ON api_idempotency(created_at);
    CREATE TABLE IF NOT EXISTS webhooks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      url TEXT NOT NULL,
      events_json TEXT NOT NULL DEFAULT '[]',
      secret_enc TEXT NOT NULL,
      secret_hint TEXT,
      include_internal INTEGER NOT NULL DEFAULT 0,
      active INTEGER NOT NULL DEFAULT 1,
      owner TEXT NOT NULL,
      owner_name TEXT,
      demo INTEGER NOT NULL DEFAULT 0,
      fail_streak INTEGER NOT NULL DEFAULT 0,
      disabled_reason TEXT,
      disabled_at INTEGER,
      last_success_at INTEGER,
      last_failure_at INTEGER,
      created_by TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS webhook_deliveries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      webhook_id INTEGER NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE,
      uuid TEXT NOT NULL UNIQUE,
      event TEXT NOT NULL,
      ticket_id INTEGER,
      payload_json TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'pending',
      attempts INTEGER NOT NULL DEFAULT 0,
      next_attempt_at INTEGER,
      last_status INTEGER,
      last_error TEXT,
      test INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      finished_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_due ON webhook_deliveries(state, next_attempt_at);
    CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_hook ON webhook_deliveries(webhook_id, id);
    CREATE TABLE IF NOT EXISTS webhook_cursor (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      event_id INTEGER NOT NULL DEFAULT 0,
      comment_id INTEGER NOT NULL DEFAULT 0,
      alert_id INTEGER NOT NULL DEFAULT 0
    );
  `);
  db.prepare(
    `INSERT OR IGNORE INTO webhook_cursor (id, event_id, comment_id, alert_id) VALUES (1,
       (SELECT COALESCE(MAX(id), 0) FROM ticket_events),
       (SELECT COALESCE(MAX(id), 0) FROM ticket_comments),
       (SELECT COALESCE(MAX(id), 0) FROM ticket_alerts))`
  ).run();
}

// Migration 45: Verlauf der Webhook-Verwaltung. Überlebt das Löschen des Webhooks (kein
// Fremdschlüssel), damit nachvollziehbar bleibt, wer einen fremden Webhook abgeschaltet oder
// entfernt hat.
function migrate45(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS webhook_admin_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      webhook_id INTEGER NOT NULL,
      webhook_name TEXT NOT NULL,
      action TEXT NOT NULL,
      actor TEXT NOT NULL,
      actor_name TEXT,
      owner TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_webhook_admin_log_created ON webhook_admin_log(created_at);
  `);
}

// Migration 47 (Ereignis-Rückgrat, 2026-10-01):
//   webhook_deliveries.stack_event_id  Ereignis aus customers (event_id) — eindeutig je Webhook, damit
//                                      ein doppelt zugestelltes Ereignis nie zweimal hinausgeht
//   stack_event_cursor                 Stand des Relais, das tickets' eigene Tabellen in Ereignisse
//                                      ticket.assigned/ticket.commented übersetzt (lib/stack-relay.js)
function migrate47(db) {
  db.exec(`
    ALTER TABLE webhook_deliveries ADD COLUMN stack_event_id TEXT;
    CREATE UNIQUE INDEX IF NOT EXISTS ux_webhook_deliveries_stack ON webhook_deliveries(webhook_id, stack_event_id) WHERE stack_event_id IS NOT NULL;
    CREATE TABLE IF NOT EXISTS stack_event_cursor (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      event_id INTEGER NOT NULL DEFAULT 0,
      comment_id INTEGER NOT NULL DEFAULT 0
    );
  `);
  // Kein Nachholen: ab Einführung zählt nur, was neu passiert.
  db.prepare(
    `INSERT OR IGNORE INTO stack_event_cursor (id, event_id, comment_id) VALUES (1,
       (SELECT COALESCE(MAX(id), 0) FROM ticket_events),
       (SELECT COALESCE(MAX(id), 0) FROM ticket_comments))`
  ).run();
}

module.exports = { migrate44, migrate45, migrate47 };
