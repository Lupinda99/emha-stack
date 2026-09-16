-- 011_checks_alerts.sql — Checks, Alert-Lebenszyklus, dynamische Gruppen, Stundenwerte
-- (Masterplan Kap. 63–69, 131)
--
-- Checks werten serverseitig aus, was Agenten ohnehin melden (Messwerte, Heartbeat). Kein
-- Agent-Code nötig. Ein Alert entsteht erst nach failure_threshold aufeinanderfolgenden
-- Fehlschlägen (Kap. 68) und ist ein Objekt mit Lebenszyklus (Kap. 69), keine Einzelmeldung.
CREATE TABLE IF NOT EXISTS rmm_checks (
  id                SERIAL PRIMARY KEY,
  customer_id       INTEGER REFERENCES customers(id) ON DELETE CASCADE,   -- NULL = global (alle Kunden)
  name              TEXT NOT NULL,
  -- disk_free_percent | cpu_percent | mem_percent | agent_offline_minutes | pending_reboot | defender_off | firewall_off
  type              TEXT NOT NULL,
  params            JSONB NOT NULL DEFAULT '{}'::jsonb,    -- z.B. {"drive":"C:","lessThan":10}
  severity          TEXT NOT NULL DEFAULT 'warning',        -- info | warning | error | critical
  failure_threshold INTEGER NOT NULL DEFAULT 3,
  enabled           BOOLEAN NOT NULL DEFAULT true,
  created_by        TEXT NOT NULL DEFAULT '',
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_checks_customer ON rmm_checks (customer_id) WHERE enabled;

-- Zähler je Check und Gerät: wie oft hintereinander fehlgeschlagen (Kap. 68).
CREATE TABLE IF NOT EXISTS rmm_check_state (
  check_id             INTEGER NOT NULL REFERENCES rmm_checks(id) ON DELETE CASCADE,
  general_device_id    INTEGER NOT NULL REFERENCES general_devices(id) ON DELETE CASCADE,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  last_value           TEXT NOT NULL DEFAULT '',
  last_evaluated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (check_id, general_device_id)
);

CREATE TABLE IF NOT EXISTS rmm_alerts (
  id                SERIAL PRIMARY KEY,
  customer_id       INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  general_device_id INTEGER REFERENCES general_devices(id) ON DELETE SET NULL,
  device_name       TEXT NOT NULL DEFAULT '',                  -- denormalisiert, überlebt Löschung (Kap. 113)
  check_id          INTEGER REFERENCES rmm_checks(id) ON DELETE SET NULL,
  title             TEXT NOT NULL,
  detail            TEXT NOT NULL DEFAULT '',
  severity          TEXT NOT NULL,
  -- open | acknowledged | resolved | suppressed  (Kap. 69)
  status            TEXT NOT NULL DEFAULT 'open',
  opened_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  acknowledged_at   TIMESTAMPTZ,
  acknowledged_by   TEXT NOT NULL DEFAULT '',
  resolved_at       TIMESTAMPTZ,
  resolved_by       TEXT NOT NULL DEFAULT '',                  -- 'auto' bei Selbstheilung
  suppressed_until  TIMESTAMPTZ
);
-- Genau ein lebender Alert je Check und Gerät.
CREATE UNIQUE INDEX IF NOT EXISTS idx_alerts_live_unique
  ON rmm_alerts (check_id, general_device_id) WHERE status IN ('open', 'acknowledged', 'suppressed');
CREATE INDEX IF NOT EXISTS idx_alerts_customer_open ON rmm_alerts (customer_id) WHERE status IN ('open', 'acknowledged');
CREATE INDEX IF NOT EXISTS idx_alerts_device ON rmm_alerts (general_device_id, opened_at DESC);

-- Dynamische Gruppen (Kap. 63–65): gespeicherte Regeln, kein SQL.
-- {"all":[{"field":"os","operator":"contains","value":"Server"}]}
CREATE TABLE IF NOT EXISTS rmm_device_groups (
  id            SERIAL PRIMARY KEY,
  customer_id   INTEGER REFERENCES customers(id) ON DELETE CASCADE,   -- NULL = global
  name          TEXT NOT NULL,
  rules         JSONB NOT NULL DEFAULT '{"all":[]}'::jsonb,
  created_by    TEXT NOT NULL DEFAULT '',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Stundenwerte (Kap. 131): Rohwerte 30 Tage, Aggregate ein Jahr. Gefüllt vom Aufräumjob (E3).
CREATE TABLE IF NOT EXISTS rmm_device_metrics_hourly (
  general_device_id INTEGER NOT NULL REFERENCES general_devices(id) ON DELETE CASCADE,
  hour              TIMESTAMPTZ NOT NULL,
  cpu_avg           REAL,
  mem_avg           REAL,
  disk_c_free_min   REAL,
  samples           INTEGER NOT NULL,
  PRIMARY KEY (general_device_id, hour)
);

-- Sinnvolle Startwerte, global, jederzeit abschaltbar. Threshold 1 beim Offline-Check, weil der
-- Check selbst schon 30 Minuten Toleranz mitbringt.
INSERT INTO rmm_checks (name, type, params, severity, failure_threshold)
SELECT * FROM (VALUES
  ('C: unter 10 % frei',        'disk_free_percent',     '{"drive":"C:","lessThan":10}'::jsonb, 'error',   2),
  ('CPU über 95 %',             'cpu_percent',           '{"greaterThan":95}'::jsonb,           'warning', 3),
  ('Agent seit 30 min offline', 'agent_offline_minutes', '{"greaterThan":30}'::jsonb,           'warning', 1),
  ('Defender deaktiviert',      'defender_off',          '{}'::jsonb,                           'error',   2),
  ('Neustart ausstehend',       'pending_reboot',        '{}'::jsonb,                           'info',    3)
) AS v(name, type, params, severity, failure_threshold)
WHERE NOT EXISTS (SELECT 1 FROM rmm_checks);
