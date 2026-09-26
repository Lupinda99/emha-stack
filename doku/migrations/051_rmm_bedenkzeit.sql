-- 051_rmm_bedenkzeit.sql — Bedenkzeit für riskante RMM-Aktionen (Härtung Welle 3, Konzept
-- docs 2026-09-26-rmm-signatur-konzept §3 V3, §6). Rein additiv, keine bestehende Zeile ändert sich.
--
-- rmm_hold_settings: der Schalter je Kunde (Standard aus = keine Zeile). Einschalten wirkt sofort,
--   Ausschalten erst nach der Bedenkzeit (selbst ein gehaltener Antrag, kind 'setting_off') — sonst
--   schaltete eine gestohlene Sitzung die Bedenkzeit einfach ab und handelte danach sofort.
-- rmm_holds: ein Antrag je gehaltener Aktion. Heute nur der Bedenkzeit-Modus (mode 'delay'):
--   hold_until erreicht und nicht abgebrochen → die Aktion läuft normal weiter (lib/rmm-hold.js
--   releaseDue). Vorbereitet für echte Vier-Augen (mode 'approval', §1.15 agent-sicherheit): dann
--   braucht es zusätzlich approved_by, und die CHECK-Bedingung erzwingt schon jetzt, dass das nie
--   dieselbe Person ist wie requested_by.
--   kind: command (rmm_commands.status 'held'), job_run (Massenaktion/Job von Hand, Lauf mit
--   hold_id), job (Anlage/Änderung eines riskanten Jobs, rmm_jobs.hold_id), check (dasselbe für
--   Checks, rmm_checks.hold_id), command_batch (viele Befehle, rmm_commands.hold_id), agent_revoke
--   agent_retire (Außerbetriebnahme, Sammelantrag je Kunde), profile_revoke, reboot_request (Neustart-Rückfrage an einen Server),
--   setting_off.
-- rmm_commands.status bekommt den Wert 'held' (TEXT ohne CHECK, keine Schemaänderung nötig):
--   gehaltene Befehle stehen in keiner Zustell-, Ablauf- oder Bremsabfrage (die fragen nur nach
--   queued/delivered/running).
CREATE TABLE IF NOT EXISTS rmm_hold_settings (
  customer_id  INTEGER PRIMARY KEY REFERENCES customers(id) ON DELETE CASCADE,
  enabled      BOOLEAN NOT NULL DEFAULT false,
  updated_by   TEXT NOT NULL DEFAULT '',
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS rmm_holds (
  id            SERIAL PRIMARY KEY,
  customer_id   INTEGER REFERENCES customers(id) ON DELETE CASCADE,
  kind          TEXT NOT NULL CHECK (kind IN ('command', 'command_batch', 'job_run', 'job', 'check', 'agent_revoke', 'agent_retire',
                                              'profile_revoke', 'reboot_request', 'setting_off')),
  mode          TEXT NOT NULL DEFAULT 'delay' CHECK (mode IN ('delay', 'approval')),
  command_id    UUID REFERENCES rmm_commands(id) ON DELETE CASCADE,
  job_run_id    INTEGER REFERENCES rmm_job_runs(id) ON DELETE CASCADE,
  job_id        INTEGER REFERENCES rmm_jobs(id) ON DELETE CASCADE,
  agent_id      INTEGER REFERENCES rmm_agents(id) ON DELETE CASCADE,
  profile_id    INTEGER REFERENCES rmm_enrollment_profiles(id) ON DELETE CASCADE,
  risk_class    TEXT NOT NULL,
  summary       TEXT NOT NULL DEFAULT '',
  detail        JSONB NOT NULL DEFAULT '{}'::jsonb,
  requested_by  TEXT NOT NULL,
  requested_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  hold_until    TIMESTAMPTZ NOT NULL,
  status        TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'released', 'cancelled', 'failed')),
  approved_by   TEXT,
  approved_at   TIMESTAMPTZ,
  cancelled_by  TEXT,
  cancelled_at  TIMESTAMPTZ,
  cancel_reason TEXT NOT NULL DEFAULT '',
  released_at   TIMESTAMPTZ,
  release_note  TEXT NOT NULL DEFAULT '',
  notified_at   TIMESTAMPTZ,
  notify_error  TEXT NOT NULL DEFAULT '',
  CONSTRAINT rmm_holds_four_eyes CHECK (approved_by IS NULL OR approved_by <> requested_by)
);
CREATE INDEX IF NOT EXISTS idx_rmm_holds_waiting ON rmm_holds (hold_until) WHERE status = 'waiting';
CREATE INDEX IF NOT EXISTS idx_rmm_holds_customer ON rmm_holds (customer_id, requested_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_rmm_holds_command ON rmm_holds (command_id) WHERE command_id IS NOT NULL;

ALTER TABLE rmm_job_runs ADD COLUMN IF NOT EXISTS hold_id INTEGER REFERENCES rmm_holds(id) ON DELETE SET NULL;
ALTER TABLE rmm_jobs ADD COLUMN IF NOT EXISTS hold_id INTEGER REFERENCES rmm_holds(id) ON DELETE SET NULL;
-- Checks mit riskantem Prüf- oder Behebungsskript (kind 'check'): Check-Lauf und Agenten-Watchliste
-- überspringen Checks mit hold_id, bis die Bedenkzeit abgelaufen ist.
ALTER TABLE rmm_checks ADD COLUMN IF NOT EXISTS hold_id INTEGER REFERENCES rmm_holds(id) ON DELETE SET NULL;
-- Sammelantrag (kind 'command_batch', z. B. Update-Installation auf vielen Geräten): alle Befehle
-- eines Antrags tragen seine Nummer. Spalte ohne Vorgabe → kein Umschreiben der großen Tabelle.
ALTER TABLE rmm_commands ADD COLUMN IF NOT EXISTS hold_id INTEGER REFERENCES rmm_holds(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_rmm_commands_hold ON rmm_commands (hold_id) WHERE hold_id IS NOT NULL;
