-- 023_scripts_jobs_automation.sql — Skriptbibliothek, Jobs, Automatik
-- (Masterplan Kap. 66–73 Checks/Tasks/Automation, 86–89 Terminal/Skripte/Sequenzen, 93, 126–128)
--
-- 1. Skripte (Kap. 87): rmm_scripts ist das Objekt ("Windows Update reparieren"), jede
--    veröffentlichte Fassung eine Zeile in rmm_script_versions — nach dem Einfügen UNVERÄNDERLICH
--    (Trigger unten). Ein Lauf (rmm_commands.type = 'RUN_SCRIPT') zeigt über script_version_id auf
--    genau die Fassung, die ausgeführt wurde; der Agent prüft den SHA-256 vor dem Start.
-- 2. Geheime Parameter (Kap. 88): nie in params (die sieht jeder mit rmm.view, und das Audit
--    schreibt sie mit), sondern verschlüsselt in rmm_commands.secret_params. Nach dem Abschluss
--    des Befehls geleert (agent-api.js), zusätzlich durch die Aufbewahrung (retention.js).
-- 3. Jobs (Kap. 89, 93, 126): Schrittfolge + Ziel + Zeitplan. Ein Lauf legt je Zielgerät einen
--    Eintrag an und reicht die Schritte nacheinander als Befehle ein (job-engine.js). valid bis
--    expires_at: ein Gerät, das im Fenster wieder online kommt, holt den Lauf nach (Kap. 93).
-- 4. Automatik (Kap. 71): ein Check kann eine Behebung tragen; der Alert merkt sich den Befehl.
-- 5. Überwachte Dienste/Prozesse (Check-Typen service_running, process_running): der Agent
--    meldet ihren Zustand mit den Messwerten (rmm_device_metrics.watch).

CREATE TABLE IF NOT EXISTS rmm_scripts (
  id           SERIAL PRIMARY KEY,
  customer_id  INTEGER REFERENCES customers(id) ON DELETE CASCADE,   -- NULL = für alle Kunden
  name         TEXT NOT NULL,
  description  TEXT NOT NULL DEFAULT '',
  language     TEXT NOT NULL CHECK (language IN ('powershell', 'cmd')),
  category     TEXT NOT NULL DEFAULT '',
  created_by   TEXT NOT NULL DEFAULT '',
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  archived_at  TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS rmm_script_versions (
  id               SERIAL PRIMARY KEY,
  script_id        INTEGER NOT NULL REFERENCES rmm_scripts(id) ON DELETE CASCADE,
  version          INTEGER NOT NULL,
  body             TEXT NOT NULL,
  sha256           TEXT NOT NULL,
  parameters       JSONB NOT NULL DEFAULT '[]'::jsonb,
  timeout_seconds  INTEGER NOT NULL DEFAULT 300,
  note             TEXT NOT NULL DEFAULT '',
  published_by     TEXT NOT NULL DEFAULT '',
  published_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (script_id, version)
);

CREATE OR REPLACE FUNCTION rmm_script_versions_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Skriptversionen sind nach dem Veröffentlichen unveränderlich (Masterplan Kap. 87)';
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_script_versions_immutable ON rmm_script_versions;
CREATE TRIGGER trg_script_versions_immutable BEFORE UPDATE ON rmm_script_versions
  FOR EACH ROW EXECUTE FUNCTION rmm_script_versions_immutable();

ALTER TABLE rmm_commands ADD COLUMN IF NOT EXISTS script_version_id INTEGER REFERENCES rmm_script_versions(id) ON DELETE SET NULL;
ALTER TABLE rmm_commands ADD COLUMN IF NOT EXISTS secret_params TEXT NOT NULL DEFAULT '';
-- manual | job | automation | check | onboarding — woher ein Befehl kam.
ALTER TABLE rmm_commands ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'manual';

CREATE TABLE IF NOT EXISTS rmm_jobs (
  id               SERIAL PRIMARY KEY,
  customer_id      INTEGER REFERENCES customers(id) ON DELETE CASCADE,   -- NULL = kundenübergreifend
  name             TEXT NOT NULL,
  description      TEXT NOT NULL DEFAULT '',
  steps            JSONB NOT NULL,          -- [{type, params, scriptVersionId, args, continueOnError}]
  target           JSONB NOT NULL,          -- {agentIds:[…]} | {groupId} | {customerId, locationId?}
  schedule         JSONB NOT NULL DEFAULT '{"kind":"manual"}'::jsonb,
  window_minutes   INTEGER NOT NULL DEFAULT 480 CHECK (window_minutes BETWEEN 5 AND 10080),
  enabled          BOOLEAN NOT NULL DEFAULT true,
  next_run_at      TIMESTAMPTZ,
  last_run_at      TIMESTAMPTZ,
  secret_args      TEXT NOT NULL DEFAULT '',  -- verschlüsselt, wie rmm_commands.secret_params
  created_by       TEXT NOT NULL DEFAULT '',
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by       TEXT NOT NULL DEFAULT '',
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_jobs_due ON rmm_jobs (next_run_at) WHERE enabled;

CREATE TABLE IF NOT EXISTS rmm_job_runs (
  id           SERIAL PRIMARY KEY,
  job_id       INTEGER REFERENCES rmm_jobs(id) ON DELETE SET NULL,
  customer_id  INTEGER REFERENCES customers(id) ON DELETE CASCADE,
  job_name     TEXT NOT NULL,               -- denormalisiert, überlebt das Löschen des Jobs
  steps        JSONB NOT NULL,              -- Kopie zum Startzeitpunkt: spätere Änderungen am Job
                                            -- verändern keinen laufenden Lauf
  trigger      TEXT NOT NULL DEFAULT 'manual',
  started_by   TEXT NOT NULL DEFAULT '',
  started_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at   TIMESTAMPTZ NOT NULL,
  finished_at  TIMESTAMPTZ,
  -- Geheime Parameter zum Startzeitpunkt, wie steps eine Kopie: ein Job, der während eines Laufs
  -- geändert oder gelöscht wird, darf einem späteren Schritt keine fremden oder gar keine Werte
  -- unterschieben (Review 2026-09-23). Verschlüsselt, nach Abschluss des Laufs geleert.
  secret_args  TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_job_runs_open ON rmm_job_runs (expires_at) WHERE finished_at IS NULL;

CREATE TABLE IF NOT EXISTS rmm_job_run_targets (
  run_id       INTEGER NOT NULL REFERENCES rmm_job_runs(id) ON DELETE CASCADE,
  agent_id     INTEGER NOT NULL REFERENCES rmm_agents(id) ON DELETE CASCADE,
  hostname     TEXT NOT NULL DEFAULT '',
  step_index   INTEGER NOT NULL DEFAULT 0,
  status       TEXT NOT NULL DEFAULT 'pending',   -- pending | running | success | failed | skipped | expired
  command_id   UUID,
  detail       TEXT NOT NULL DEFAULT '',
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (run_id, agent_id)
);
CREATE INDEX IF NOT EXISTS idx_job_targets_command ON rmm_job_run_targets (command_id);

ALTER TABLE rmm_commands ADD COLUMN IF NOT EXISTS job_run_id INTEGER REFERENCES rmm_job_runs(id) ON DELETE SET NULL;

-- Automatik (Kap. 71)
ALTER TABLE rmm_checks ADD COLUMN IF NOT EXISTS remediation JSONB;
ALTER TABLE rmm_alerts ADD COLUMN IF NOT EXISTS remediation_command_id UUID;
ALTER TABLE rmm_alerts ADD COLUMN IF NOT EXISTS escalated_at TIMESTAMPTZ;
-- Skript-Checks: wann der nächste Prüflauf fällig ist und welcher Befehl ihn trägt.
ALTER TABLE rmm_check_state ADD COLUMN IF NOT EXISTS last_command_id UUID;
ALTER TABLE rmm_check_state ADD COLUMN IF NOT EXISTS next_due_at TIMESTAMPTZ;

-- Überwachte Dienste und Prozesse, vom Agenten mit den Messwerten gemeldet:
-- {"services": {"Spooler": "Running"}, "processes": {"veeam.exe": true}}
ALTER TABLE rmm_device_metrics ADD COLUMN IF NOT EXISTS watch JSONB;

-- Onboarding-Jobs (Kap. 73) laufen einmal je Agent, beim ersten Heartbeat im Dienstmodus.
ALTER TABLE rmm_agents ADD COLUMN IF NOT EXISTS onboarded_at TIMESTAMPTZ;
-- Wer schon läuft, ist schon eingerichtet: ein später angelegter Onboarding-Job soll nicht über die
-- gesamte bestehende Flotte laufen.
UPDATE rmm_agents SET onboarded_at = COALESCE(last_heartbeat_at, enrolled_at, now())
 WHERE onboarded_at IS NULL AND service_mode;
