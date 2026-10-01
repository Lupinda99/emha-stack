-- Ereignis-Rückgrat (P2 events, 2026-10-01): doku erzeugt endlich Ereignisse (stack.event/1).
--
-- event_outbox: transaktionale Outbox der Bibliothek lib/stack-events.js (pgOutbox, dieselbe
--   Struktur, die pgOutbox.init() sonst selbst anlegen würde — hier ausdrücklich, damit die Tabelle
--   mit Migration und Prüfsumme entsteht). Zeitstempel in Millisekunden (BIGINT).
-- rmm_agent_presence: zuletzt gemeldeter Online-Zustand je Agent. device.offline/device.online
--   entstehen nur beim WECHSEL (lib/doku-events.js trackPresence), nicht je Herzschlag. Ohne Zeile
--   (erster Lauf, neuer Agent) wird der Zustand still übernommen — kein Ereignisschwall beim Start.
CREATE TABLE IF NOT EXISTS event_outbox (
  event_id TEXT PRIMARY KEY,
  payload_json TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_try_at BIGINT NOT NULL,
  dead_at BIGINT,
  last_error TEXT,
  created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_event_outbox_due ON event_outbox (dead_at, next_try_at);

CREATE TABLE IF NOT EXISTS rmm_agent_presence (
  agent_id INTEGER PRIMARY KEY REFERENCES rmm_agents(id) ON DELETE CASCADE,
  online BOOLEAN NOT NULL,
  changed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'doku') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON event_outbox, rmm_agent_presence TO doku;
  END IF;
END $$;
