-- 076_koederdateien.sql — Köderdateien (Paket H4 „Grundschutz-2“, Agent 2.8). Additiv.
--
-- rmm_canary_hits: jede Köder-Meldung eines Agenten (POST /api/agent/v1/help mit kind "canary",
--   lib/canary-store.js) als eigene Zeile. Der Alarm zeigt nur den letzten Stand einer Auslösung; die
--   Zeilen hier sind der Verlauf und gehen nie verloren — auch nicht von einem Agenten in Quarantäne,
--   einem, der auf Freigabe wartet, oder einem ohne zugeordnetes Doku-Gerät (dann ist
--   general_device_id NULL und agent_id die einzige Verbindung). alert_id und incident_id verknüpfen
--   die Meldung mit dem Vorfall-Alarm (rmm_alerts.kind 'incident') und dem Vorfall.
--   Alles darin kommt vom Agenten und ist Anzeige: bereinigt (Steuerzeichen raus, Längen gekappt),
--   nie ein Geheimnis. Pfad und Benutzer stehen nur hier und im Alarm, nie im Ereignis.

CREATE TABLE IF NOT EXISTS rmm_canary_hits (
  id                 BIGSERIAL PRIMARY KEY,
  customer_id        INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  agent_id           INTEGER REFERENCES rmm_agents(id) ON DELETE SET NULL,
  general_device_id  INTEGER REFERENCES general_devices(id) ON DELETE SET NULL,
  device_name        TEXT NOT NULL DEFAULT '',          -- denormalisiert, überlebt Löschung
  alert_id           INTEGER REFERENCES rmm_alerts(id) ON DELETE SET NULL,
  incident_id        INTEGER REFERENCES rmm_incidents(id) ON DELETE SET NULL,
  event              TEXT NOT NULL DEFAULT 'unknown'
                     CONSTRAINT rmm_canary_hits_event_check CHECK (event IN ('modified', 'renamed', 'deleted', 'unknown')),
  path               TEXT NOT NULL DEFAULT '',
  new_path           TEXT NOT NULL DEFAULT '',
  at                 TIMESTAMPTZ,                       -- Zeitpunkt laut Agent (NULL: fehlte oder unplausibel)
  process            TEXT NOT NULL DEFAULT '',
  pid                INTEGER,
  logged_on_user     TEXT NOT NULL DEFAULT '',
  hits               INTEGER NOT NULL DEFAULT 1 CONSTRAINT rmm_canary_hits_hits_check CHECK (hits >= 0),
  action             TEXT NOT NULL DEFAULT 'alert'
                     CONSTRAINT rmm_canary_hits_action_check CHECK (action IN ('alert', 'isolate')),
  isolation          TEXT NOT NULL DEFAULT 'none'
                     CONSTRAINT rmm_canary_hits_isolation_check
                     CHECK (isolation IN ('none', 'waiting', 'pending', 'isolated', 'failed', 'skipped', 'aborted')),
  isolate_in_seconds INTEGER,
  detail             TEXT NOT NULL DEFAULT '',
  text               TEXT NOT NULL DEFAULT '',          -- Kurzfassung des Agenten (≤ 500 Zeichen)
  -- Stand des Agenten beim Empfang: active | quarantined | pending (wartet auf Freigabe)
  agent_state        TEXT NOT NULL DEFAULT 'active',
  received_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_canary_hits_device ON rmm_canary_hits (general_device_id, received_at DESC) WHERE general_device_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_canary_hits_agent ON rmm_canary_hits (agent_id, received_at DESC);
CREATE INDEX IF NOT EXISTS idx_canary_hits_alert ON rmm_canary_hits (alert_id) WHERE alert_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_canary_hits_incident ON rmm_canary_hits (incident_id) WHERE incident_id IS NOT NULL;
