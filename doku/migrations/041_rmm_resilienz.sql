-- 041_rmm_resilienz.sql — Betriebsfestigkeit RMM (Tiefen-Audit A8, P0-2/P1-5/P1-7). Additiv.
--
-- rmm_agents.clock_offset_seconds: agenttypische Abweichung der Agent-Uhr in Sekunden (positiv =
--   geht nach), fortgeschrieben von agent-api.js (lib/clock-skew.js). Damit speichert die
--   Agent-API die korrigierte Sammelzeit; NULL = noch unbekannt (Uhr gilt als richtig).
-- rmm_enrollment_profiles.purpose / recovery_agent_ids: Wiederanlauf-Profil nach einem Restore
--   (purpose 'recovery'). Gilt nur für die gebundenen Agenten; nach deren Wiederanmeldung fallen
--   sie aus der Liste.
-- rmm_alerts.kind / location_id: Sammelalarm „Standort offline" (kind 'site'), eindeutig je
--   Kunde und Standort, solange er lebt.

ALTER TABLE rmm_agents ADD COLUMN IF NOT EXISTS clock_offset_seconds INTEGER;
ALTER TABLE rmm_agents ADD COLUMN IF NOT EXISTS clock_offset_at TIMESTAMPTZ;

ALTER TABLE rmm_enrollment_profiles ADD COLUMN IF NOT EXISTS purpose TEXT NOT NULL DEFAULT '';
ALTER TABLE rmm_enrollment_profiles ADD COLUMN IF NOT EXISTS recovery_agent_ids INTEGER[] NOT NULL DEFAULT '{}';

ALTER TABLE rmm_alerts ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT '';
ALTER TABLE rmm_alerts ADD COLUMN IF NOT EXISTS location_id INTEGER REFERENCES locations(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_alerts_site_live
  ON rmm_alerts (customer_id, COALESCE(location_id, 0))
  WHERE kind = 'site' AND status IN ('open', 'acknowledged', 'suppressed');
