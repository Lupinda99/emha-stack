-- 075_rmm_automation_rules.sql — Automatik „Ereignis → Bedingung → Aktionen“ (Paket P5 automation,
-- Runde RMM-Lücken 2026-10-02). (071–074 belegen parallele Pakete; diese Datei ist von ihnen unabhängig.)
--
-- rmm_automation_rules: eine Regel je Zeile. Auslöser sind ausschließlich Ereignisse, die doku schon
--   meldet (lib/doku-events.js, Katalog lib/automation-rules.js TRIGGERS) — keine eigene Ereignisquelle.
--   trigger    {event}                        z. B. {"event": "alarm.raised"}
--   conditions [{field, op, value}]           alle müssen passen (UND); unbekanntes Feld → passt nie
--   actions    [{key, kind, params, onlyIf}]  nacheinander; key wie Job-Schritte (job-engine.js), an ihm
--                                             hängen die geheimen Parameter in secret_args
--   secret_args verschlüsselt (AES-256-GCM, AAD fieldAad('rmm_automation_rules','secret_args',customer_id)
--               wie rmm_jobs), bei Kundenübernahme umgeschlüsselt (central-customers.js)
--   customer_id NULL = alle Kunden (nur mit rmm.mass.unlimited anlegbar, automation-routes.js)
--   Deckel hart: cooldown_minutes ≥ 5 (je Gerät und Regel), max_per_hour ≤ 100 (je Regel).
-- rmm_automation_runs: ein Lauf je Regel und Ereignis (UNIQUE rule_id, event_ref = Idempotenz).
--   steps [{key, kind, label, status, commandId?, jobRunId?, error?, at?}], status
--   queued|running|success|failed|skipped, reason bei skipped/failed.
-- rmm_automation_events: die letzten Ereignisse der Auslöser-Arten (ohne Geheimnisse, wie im
--   Ereignis selbst) — Grundlage des Trockenlaufs „gegen die letzten 100 Ereignisse prüfen".
--   Aufbewahrung 14 Tage, Läufe 90 Tage (retention.js).
-- rmm_commands.automation_run_id: Befehl einer Automatik-Aktion; sein Ende schaltet den Lauf weiter
--   (agent-api.js → lib/automation-engine.js onCommandFinished, Nachzug im Minutentakt tick()).
--
-- Rein additiv, mehrfach ausführbar (IF NOT EXISTS).

CREATE TABLE IF NOT EXISTS rmm_automation_rules (
  id                 SERIAL PRIMARY KEY,
  customer_id        INTEGER REFERENCES customers(id) ON DELETE CASCADE,
  name               TEXT NOT NULL,
  description        TEXT NOT NULL DEFAULT '',
  enabled            BOOLEAN NOT NULL DEFAULT true,
  trigger            JSONB NOT NULL CHECK (jsonb_typeof(trigger) = 'object'),
  conditions         JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(conditions) = 'array'),
  actions            JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(actions) = 'array'),
  secret_args        TEXT NOT NULL DEFAULT '',
  cooldown_minutes   INTEGER NOT NULL DEFAULT 60 CHECK (cooldown_minutes BETWEEN 5 AND 10080),
  max_per_hour       INTEGER NOT NULL DEFAULT 20 CHECK (max_per_hour BETWEEN 1 AND 100),
  stop_on_error      BOOLEAN NOT NULL DEFAULT false,
  run_in_maintenance BOOLEAN NOT NULL DEFAULT false,
  created_by         TEXT NOT NULL DEFAULT '',
  updated_by         TEXT NOT NULL DEFAULT '',
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_run_at        TIMESTAMPTZ
);
-- Die Engine fragt je Ereignis nur die eingeschalteten Regeln seiner Art.
CREATE INDEX IF NOT EXISTS idx_automation_rules_event ON rmm_automation_rules ((trigger->>'event')) WHERE enabled;
CREATE INDEX IF NOT EXISTS idx_automation_rules_customer ON rmm_automation_rules (customer_id);

CREATE TABLE IF NOT EXISTS rmm_automation_runs (
  id                BIGSERIAL PRIMARY KEY,
  rule_id           INTEGER NOT NULL REFERENCES rmm_automation_rules(id) ON DELETE CASCADE,
  rule_name         TEXT NOT NULL DEFAULT '',
  customer_id       INTEGER REFERENCES customers(id) ON DELETE CASCADE,
  general_device_id INTEGER REFERENCES general_devices(id) ON DELETE SET NULL,
  agent_id          INTEGER REFERENCES rmm_agents(id) ON DELETE SET NULL,
  event_type        TEXT NOT NULL,
  event_ref         TEXT NOT NULL,
  started_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at       TIMESTAMPTZ,
  status            TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'success', 'failed', 'skipped')),
  steps             JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(steps) = 'array'),
  reason            TEXT NOT NULL DEFAULT '',
  UNIQUE (rule_id, event_ref)
);
CREATE INDEX IF NOT EXISTS idx_automation_runs_rule ON rmm_automation_runs (rule_id, started_at DESC);
-- Cooldown je Gerät und Regel.
CREATE INDEX IF NOT EXISTS idx_automation_runs_agent ON rmm_automation_runs (agent_id, rule_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_automation_runs_device ON rmm_automation_runs (general_device_id, rule_id, started_at DESC);
-- Wiederanlauf (tick): offene Läufe.
CREATE INDEX IF NOT EXISTS idx_automation_runs_open ON rmm_automation_runs (started_at) WHERE status IN ('queued', 'running');

CREATE TABLE IF NOT EXISTS rmm_automation_events (
  id                BIGSERIAL PRIMARY KEY,
  event_type        TEXT NOT NULL,
  event_ref         TEXT NOT NULL,
  customer_id       INTEGER REFERENCES customers(id) ON DELETE CASCADE,
  general_device_id INTEGER REFERENCES general_devices(id) ON DELETE SET NULL,
  agent_id          INTEGER REFERENCES rmm_agents(id) ON DELETE SET NULL,
  data              JSONB NOT NULL DEFAULT '{}'::jsonb,
  at                TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_automation_events_type ON rmm_automation_events (event_type, at DESC);

ALTER TABLE rmm_commands ADD COLUMN IF NOT EXISTS automation_run_id BIGINT REFERENCES rmm_automation_runs(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_commands_automation_run ON rmm_commands (automation_run_id) WHERE automation_run_id IS NOT NULL;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'doku') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON rmm_automation_rules, rmm_automation_runs, rmm_automation_events TO doku;
    GRANT USAGE, SELECT ON SEQUENCE rmm_automation_rules_id_seq, rmm_automation_runs_id_seq, rmm_automation_events_id_seq TO doku;
  END IF;
END $$;
