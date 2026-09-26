-- 042_rmm_enroll_guard.sql — Enrollment härten, Notaus in Stufen, Massen-Neustarts bremsen
-- (Tiefen-Audit A8, P0-5 und P1-2). Additiv, keine bestehende Zeile ändert ihr Verhalten.
--
-- rmm_enrollment_profiles.auto_approve: neue Agenten dieses Profils sind sofort aktiv (true) oder
--   warten in Quarantäne auf eine Freigabe (false). Spaltenstandard TRUE, damit JEDES bestehende
--   Profil wie bisher weiterläuft — ein laufender Rollout darf durch das Update nicht stehen
--   bleiben. Neue Profile legt der Code ausdrücklich mit false an (server.js, Formular und
--   Standort-/Kundendownload); die Wahl steht im Formular.
-- rmm_agents.approval_pending_at: gesetzt = „wartet auf Freigabe" (Status ist dann 'quarantined':
--   meldet, bekommt keine Befehle, keine Onboarding-Jobs, keine Geheimnisse, keine automatische
--   Verknüpfung). approved_at/approved_by: wer freigegeben hat. enroll_source_ip und
--   pending_device_id/pending_match: was die Freigabeliste anzeigt (Herkunft, vermutetes Gerät).
-- rmm_commands.not_before / rmm_job_runs.not_before: Vorlauf bei Massen-Neustarts (Standard 5 min);
--   vorher wird nicht zugestellt, und der Lauf lässt sich abbrechen.
-- rmm_job_runs.power_override: Massen-Neustart mit dem Recht rmm.mass.unlimited und eingetippter
--   Anzahl — die Neustart-Bremse (je Kunde/global) gilt für diesen Lauf nicht.

ALTER TABLE rmm_enrollment_profiles ADD COLUMN IF NOT EXISTS auto_approve BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE rmm_agents ADD COLUMN IF NOT EXISTS approval_pending_at TIMESTAMPTZ;
ALTER TABLE rmm_agents ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ;
ALTER TABLE rmm_agents ADD COLUMN IF NOT EXISTS approved_by TEXT NOT NULL DEFAULT '';
ALTER TABLE rmm_agents ADD COLUMN IF NOT EXISTS enroll_source_ip TEXT NOT NULL DEFAULT '';
ALTER TABLE rmm_agents ADD COLUMN IF NOT EXISTS pending_device_id INTEGER REFERENCES general_devices(id) ON DELETE SET NULL;
ALTER TABLE rmm_agents ADD COLUMN IF NOT EXISTS pending_match TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_agents_approval_pending ON rmm_agents (customer_id, approval_pending_at)
  WHERE approval_pending_at IS NOT NULL;
-- Rollout-Fortschritt je Profil und „Token geleakt" (seit Datum X über dieses Profil registriert).
CREATE INDEX IF NOT EXISTS idx_agents_profile_enrolled ON rmm_agents (profile_id, enrolled_at);

ALTER TABLE rmm_commands ADD COLUMN IF NOT EXISTS not_before TIMESTAMPTZ;
ALTER TABLE rmm_job_runs ADD COLUMN IF NOT EXISTS not_before TIMESTAMPTZ;
ALTER TABLE rmm_job_runs ADD COLUMN IF NOT EXISTS power_override BOOLEAN NOT NULL DEFAULT false;

-- Neustart-Bremse: offene UND in den letzten 30 min angelegte REBOOT/SHUTDOWN sowie PATCH_INSTALL
-- mit Neustart (window/force_after_deadline), je Kunde und global (lib/command-guard.js POWER_SQL).
CREATE INDEX IF NOT EXISTS idx_commands_power ON rmm_commands (created_at, customer_id)
  WHERE (type IN ('REBOOT', 'SHUTDOWN') OR (type = 'PATCH_INSTALL' AND params->>'reboot' IN ('window', 'force_after_deadline')));
