-- RMM-Arbeitslisten (Tiefe-Runde, Paket rmm-tiefe, 2026-09-26): Alarm-Arbeitsliste (R4),
-- Wartungsmodus (R6), Checks mit Geltungsbereich und Ausnahmen (R5), Job-Abbruch und stufenweise
-- Ausrollung (R9), Agent-Außerbetriebnahme mit Papierkorb (A2).
--
-- Rein additiv: neue Spalten mit Vorgabe, neue Tabellen. Keine bestehende Zeile wird verändert.

-- R4: Notiz und Zuständiger je Alarm. Der Verlauf kommt aus dem Audit.
ALTER TABLE rmm_alerts ADD COLUMN IF NOT EXISTS note        TEXT NOT NULL DEFAULT '';
ALTER TABLE rmm_alerts ADD COLUMN IF NOT EXISTS assignee    TEXT NOT NULL DEFAULT '';
ALTER TABLE rmm_alerts ADD COLUMN IF NOT EXISTS note_by     TEXT NOT NULL DEFAULT '';
ALTER TABLE rmm_alerts ADD COLUMN IF NOT EXISTS note_at     TIMESTAMPTZ;
-- Die Arbeitsliste sortiert und filtert über alle Kunden nach Status und Alter.
CREATE INDEX IF NOT EXISTS idx_alerts_status_opened ON rmm_alerts (status, opened_at DESC);

-- R6: Wartungsfenster je Gerät, Standort oder Kunde. Während eines Fensters werten Checks weiter
-- aus (der Zähler läuft), öffnen aber keine Alarme, eskalieren nicht, starten keine Behebung und
-- benachrichtigen nicht. customer_id ist immer gesetzt (auch bei Gerät/Standort), damit Rechte,
-- Audit und die Kundenlöschung einfach bleiben.
CREATE TABLE IF NOT EXISTS rmm_maintenance (
  id                SERIAL PRIMARY KEY,
  scope             TEXT NOT NULL CHECK (scope IN ('device', 'location', 'customer')),
  customer_id       INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  location_id       INTEGER REFERENCES locations(id) ON DELETE CASCADE,
  general_device_id INTEGER REFERENCES general_devices(id) ON DELETE CASCADE,
  starts_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  ends_at           TIMESTAMPTZ NOT NULL,
  reason            TEXT NOT NULL DEFAULT '',
  created_by        TEXT NOT NULL DEFAULT '',
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Vorzeitig beendet (von Hand). NULL = läuft bis ends_at.
  ended_at          TIMESTAMPTZ,
  ended_by          TEXT NOT NULL DEFAULT '',
  CHECK (ends_at > starts_at),
  CHECK ((scope = 'device') = (general_device_id IS NOT NULL)),
  CHECK ((scope = 'location') = (location_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_maintenance_active ON rmm_maintenance (ends_at) WHERE ended_at IS NULL;

-- R5: Geltungsbereich eines Checks zusätzlich zum Kunden. Alle leer = wie bisher (Kunde bzw. alle).
--   scope_role         Geräterolle aus policies.ROLES oder die Sammelrollen any-server/any-workstation
--   scope_group_id     dynamische Gruppe (rmm_device_groups)
--   scope_location_id  Standort (nur zusammen mit einem Kunden)
-- Bewusst ohne Fremdschlüssel: eine gelöschte Gruppe/ein gelöschter Standort darf einen Check nicht
-- still auf ALLE Geräte ausweiten (SET NULL) und das Löschen nicht blockieren (RESTRICT). Ein
-- verwaister Bezug trifft kein Gerät mehr; die Oberfläche zeigt das an.
ALTER TABLE rmm_checks ADD COLUMN IF NOT EXISTS scope_role        TEXT NOT NULL DEFAULT '';
ALTER TABLE rmm_checks ADD COLUMN IF NOT EXISTS scope_group_id    INTEGER;
ALTER TABLE rmm_checks ADD COLUMN IF NOT EXISTS scope_location_id INTEGER;
-- Herkunft aus einer Vorlage (R5), damit "Vorlage anwenden" nichts doppelt anlegt.
ALTER TABLE rmm_checks ADD COLUMN IF NOT EXISTS template_key      TEXT NOT NULL DEFAULT '';

-- R5: Ausnahmen je Gerät: ganz ausnehmen oder eigene Schwelle (Parameter und/oder Fehlerschwelle).
CREATE TABLE IF NOT EXISTS rmm_check_overrides (
  check_id          INTEGER NOT NULL REFERENCES rmm_checks(id) ON DELETE CASCADE,
  general_device_id INTEGER NOT NULL REFERENCES general_devices(id) ON DELETE CASCADE,
  mode              TEXT NOT NULL CHECK (mode IN ('exclude', 'threshold')),
  params            JSONB NOT NULL DEFAULT '{}'::jsonb,
  failure_threshold INTEGER,
  note              TEXT NOT NULL DEFAULT '',
  created_by        TEXT NOT NULL DEFAULT '',
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (check_id, general_device_id)
);

-- R9: Lauf abbrechen und stufenweise Ausrollung.
--   rollout: {"testAgentIds":[..], "maxFailPercent":20, "auto":false, "stage":"test"|"rest"|"stopped"}
--   Zieleinträge der zweiten Stufe stehen bis zur Freigabe auf status 'held'.
ALTER TABLE rmm_job_runs ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ;
ALTER TABLE rmm_job_runs ADD COLUMN IF NOT EXISTS cancelled_by TEXT NOT NULL DEFAULT '';
ALTER TABLE rmm_job_runs ADD COLUMN IF NOT EXISTS rollout      JSONB;
-- "Fehlgeschlagene erneut": der neue Lauf weiß, woher er kommt.
ALTER TABLE rmm_job_runs ADD COLUMN IF NOT EXISTS retry_of     INTEGER REFERENCES rmm_job_runs(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_job_runs_started ON rmm_job_runs (started_at DESC);

-- A2: Außerbetriebnahme. Der Agent wird gesperrt (status 'revoked') und liegt 30 Tage im
-- Papierkorb der Lebenszyklus-Ansicht; Wiederherstellen setzt ihn auf 'quarantined' (muss dann
-- ausdrücklich freigegeben werden). Die Zeile selbst wird nie gelöscht.
ALTER TABLE rmm_agents ADD COLUMN IF NOT EXISTS retired_at TIMESTAMPTZ;
ALTER TABLE rmm_agents ADD COLUMN IF NOT EXISTS retired_by TEXT NOT NULL DEFAULT '';
