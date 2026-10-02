-- 072_rmm_device_events.sql — Geräte-Ereignisse aus Inventar- und Messwert-Änderungen (Paket P2 timeline, 2026-10-02).
-- (071, 073–075 belegen parallele Pakete derselben Runde; diese Datei ist von ihnen unabhängig.)
--
-- rmm_device_events: chronologische Historie je Gerät, die auch ohne Technikeraktion wächst (lib/device-events.js):
--   software.installed/removed/updated, hardware.changed, device.rebooted, device.renamed/ip_changed/
--   os_changed/domain_changed, agent.installed/updated, user.changed. Die feste Liste der Arten steht in
--   lib/device-events.js (KINDS); hier nur die Form, damit eine neue Art keine Migration braucht.
--   summary ist der fertige deutsche Satz (≤ 200 Zeichen), detail die Einzelheiten (Name/Version/Hersteller,
--   Feld alt/neu, Uptime) — nie Geheimnisse oder Skriptausgaben.
--   Gelesen vom Reiter Aktivitäten (Gerät, Kunde, RMM; Art „device") und der Karte „Zuletzt am Gerät".
-- rmm_agents.event_metrics_state / event_inventory_state: der zuletzt gemerkte Stand je Agent (Uptime,
--   Benutzer, RAM, Laufwerke bzw. Name, IPv4, Betriebssystem, Domäne, Hersteller/Modell/Seriennummer).
--   Der Eingang vergleicht dagegen, ohne eine zusätzliche Abfrage je Herzschlag (der Agent ist geladen).
--
-- Aufbewahrung 400 Tage (retention.js, RMM_DEVICE_EVENTS_DAYS, mindestens 90). Rein additiv, mehrfach
-- ausführbar (IF NOT EXISTS).

CREATE TABLE IF NOT EXISTS rmm_device_events (
  id                BIGSERIAL PRIMARY KEY,
  agent_id          INTEGER NOT NULL REFERENCES rmm_agents(id) ON DELETE CASCADE,
  general_device_id INTEGER NULL REFERENCES general_devices(id) ON DELETE SET NULL,
  customer_id       INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  kind              TEXT NOT NULL CHECK (kind ~ '^[a-z]+\.[a-z_]+$'),
  at                TIMESTAMPTZ NOT NULL,
  summary           TEXT NOT NULL DEFAULT '' CHECK (char_length(summary) <= 200),
  detail            JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_device_events_agent_at ON rmm_device_events (agent_id, at DESC);
CREATE INDEX IF NOT EXISTS idx_device_events_customer_at ON rmm_device_events (customer_id, at DESC);
CREATE INDEX IF NOT EXISTS idx_device_events_kind_at ON rmm_device_events (kind, at DESC);
-- Geräteseite eines Doku-Geräts (auch Ereignisse früherer Agenten desselben Geräts) und die RMM-Gesamtsicht
-- („Alle" ohne Kunde, neueste zuerst) — sonst sortierte die Gesamtsicht die ganze Tabelle.
CREATE INDEX IF NOT EXISTS idx_device_events_device_at ON rmm_device_events (general_device_id, at DESC) WHERE general_device_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_device_events_at ON rmm_device_events (at DESC);

ALTER TABLE rmm_agents ADD COLUMN IF NOT EXISTS event_metrics_state JSONB;
ALTER TABLE rmm_agents ADD COLUMN IF NOT EXISTS event_inventory_state JSONB;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'doku') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON rmm_device_events TO doku;
    GRANT USAGE, SELECT ON SEQUENCE rmm_device_events_id_seq TO doku;
  END IF;
END $$;
