-- 053_rmm_backup.sql — Backup-Überwachung als Integration (Welle 2, 2026-09-30; backups.js,
-- backup-engine.js, lib/backup-parse.js). Rein additiv. Kein neuer Agent: der Server reiht das
-- Bibliotheksskript backup-monitor (nur lesend, ohne Parameter) als RUN_SCRIPT ein und wertet die
-- JSON-Zeilen aus.
--
-- rmm_backup_agents: je Agent der Abfragestand — Produkte (Veeam B&R, Veeam Agent, Windows-Server-
--   Sicherung) mit Zustand ok / not_installed / not_configured / error, der letzte eigene Befehl
--   (nur dessen Ergebnis wird ausgewertet), wann die nächste Abfrage fällig ist und wann zuletzt
--   ein auswertbares Ergebnis kam (Frische: ohne neues Ergebnis wird „Erfolgreich" zu „Unbekannt").
-- rmm_backup_jobs: je Gerät und Sicherungsjob (Schlüssel Produkt + Name) der Stand aus den Läufen.
--   max_age_hours NULL = Schwelle aus der Richtlinie (backupMaxAgeHours, Vorgabe 26 h).
--   monitored false = von Hand aus der Überwachung genommen (kein Alarm).
--   missing true = beim letzten vollständigen Ergebnis nicht mehr gemeldet (gelöscht/umbenannt).
--   alert_state: welcher Alarm zuletzt geöffnet wurde ('' | failed | overdue | warning) — ein von
--   Hand aufgelöster Alarm öffnet so erst beim nächsten Zustandswechsel wieder.
-- rmm_backup_runs: die einzelnen Läufe (Verlauf 30 Tage in der Oberfläche; Aufbewahrung 45 Tage,
--   damit der Monatsbericht den ganzen Vormonat sieht). Eindeutig je Job und Startzeit — dieselben
--   Läufe kommen bei jeder Abfrage wieder und werden nur aktualisiert (laufend → fertig).
CREATE TABLE IF NOT EXISTS rmm_backup_agents (
  agent_id          INTEGER PRIMARY KEY REFERENCES rmm_agents(id) ON DELETE CASCADE,
  products          JSONB NOT NULL DEFAULT '{}'::jsonb,
  last_command_id   UUID,
  last_requested_at TIMESTAMPTZ,
  next_due_at       TIMESTAMPTZ,
  last_result_at    TIMESTAMPTZ,
  last_error        TEXT NOT NULL DEFAULT '',
  -- Richtlinie backupMonitor für dieses Gerät nicht „aus" (setzt der Takt). Zusammen mit frischen
  -- Ergebnissen: das Gerät ist „durch die Datensicherung überwacht" — dann schweigt die ältere
  -- Check-Vorlage „Backup-Überwachung Server" dort (rmm-monitor.js, keine doppelten Alarme).
  monitoring        BOOLEAN NOT NULL DEFAULT true
);

CREATE TABLE IF NOT EXISTS rmm_backup_jobs (
  id                    SERIAL PRIMARY KEY,
  agent_id              INTEGER NOT NULL REFERENCES rmm_agents(id) ON DELETE CASCADE,
  job_key               TEXT NOT NULL,
  product               TEXT NOT NULL CHECK (product IN ('veeam_br', 'veeam_agent', 'wsb')),
  name                  TEXT NOT NULL,
  job_type              TEXT NOT NULL DEFAULT '',
  target                TEXT NOT NULL DEFAULT '',
  schedule_enabled      BOOLEAN,
  next_run_at           TIMESTAMPTZ,
  next_run_note         TEXT NOT NULL DEFAULT '',
  last_run_at           TIMESTAMPTZ,
  last_result           TEXT NOT NULL DEFAULT 'none' CHECK (last_result IN ('success', 'warning', 'failed', 'none')),
  last_duration_seconds INTEGER,
  last_size_bytes       BIGINT,
  last_message          TEXT NOT NULL DEFAULT '',
  last_success_at       TIMESTAMPTZ,
  running               BOOLEAN NOT NULL DEFAULT false,
  fail_streak           INTEGER NOT NULL DEFAULT 0,
  warn_streak           INTEGER NOT NULL DEFAULT 0,
  max_age_hours         INTEGER CHECK (max_age_hours IS NULL OR max_age_hours BETWEEN 1 AND 720),
  monitored             BOOLEAN NOT NULL DEFAULT true,
  missing               BOOLEAN NOT NULL DEFAULT false,
  alert_state           TEXT NOT NULL DEFAULT '' CHECK (alert_state IN ('', 'failed', 'overdue', 'warning')),
  first_seen_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (agent_id, job_key)
);

CREATE TABLE IF NOT EXISTS rmm_backup_runs (
  id               BIGSERIAL PRIMARY KEY,
  job_id           INTEGER NOT NULL REFERENCES rmm_backup_jobs(id) ON DELETE CASCADE,
  started_at       TIMESTAMPTZ NOT NULL,
  ended_at         TIMESTAMPTZ,
  result           TEXT NOT NULL CHECK (result IN ('success', 'warning', 'failed', 'running')),
  duration_seconds INTEGER,
  size_bytes       BIGINT,
  message          TEXT NOT NULL DEFAULT '',
  UNIQUE (job_id, started_at)
);
CREATE INDEX IF NOT EXISTS idx_backup_runs_job ON rmm_backup_runs (job_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_backup_runs_started ON rmm_backup_runs (started_at);
