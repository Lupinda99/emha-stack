-- 022_agent_tools_policies.sql — Hintergrund-Werkzeuge und Richtlinien
-- (Masterplan Kap. 58–62 Richtlinien, 79–85 Werkzeuge, Agent-Ausbau 2026-09-23)
--
-- 1. rmm_commands.result: strukturierte Ergebnisse (Dienst-, Prozess-, Ereignislisten). output
--    bleibt der Text für Menschen (max 16 KB); result ist für Listen, die die Oberfläche als
--    Tabelle zeigt (max 1 MB, command-state.js MAX_RESULT_BYTES). Solche Ergebnisse sind
--    Momentaufnahmen und werden nach einem Tag geleert (retention.js), der Befehl selbst bleibt.
--
-- 2. rmm_policies: je Ebene EINE Zeile mit den Einstellungen, die diese Ebene überschreibt
--    (policies.js). Die Ebene steht in scope, der Bezug in genau einer der Spalten role /
--    customer_id / location_id / general_device_id. Fremdschlüssel mit CASCADE: wird ein Standort
--    gelöscht, verschwindet seine Richtlinie mit, statt als Waise auf eine neue ID zu passen.
--
-- 3. rmm_agents.role: ausdrücklich gesetzte Geräterolle (Kap. 59). Leer = aus dem Gemeldeten
--    abgeleitet (policies.js deriveRole).
-- 4. rmm_enrollment_profiles.default_role: ein Profil kann eine Rolle mitgeben (Kap. 59, "Enrollment-
--    Profile können direkt eine Rolle zuweisen").

ALTER TABLE rmm_commands ADD COLUMN IF NOT EXISTS result JSONB;

CREATE TABLE IF NOT EXISTS rmm_policies (
  id                SERIAL PRIMARY KEY,
  scope             TEXT NOT NULL CHECK (scope IN ('global', 'role', 'customer', 'location', 'device')),
  role              TEXT,
  customer_id       INTEGER REFERENCES customers(id) ON DELETE CASCADE,
  location_id       INTEGER REFERENCES locations(id) ON DELETE CASCADE,
  general_device_id INTEGER REFERENCES general_devices(id) ON DELETE CASCADE,
  settings          JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_by        TEXT NOT NULL DEFAULT '',
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Genau der zur Ebene passende Bezug ist gesetzt, alle anderen leer. Eine Kundenzeile ohne
  -- customer_id (die Falle aus feature-flags.js, Befund A8) kann es damit gar nicht erst geben.
  CHECK (
    (scope = 'global'   AND role IS NULL AND customer_id IS NULL AND location_id IS NULL AND general_device_id IS NULL) OR
    (scope = 'role'     AND role IS NOT NULL AND customer_id IS NULL AND location_id IS NULL AND general_device_id IS NULL) OR
    (scope = 'customer' AND role IS NULL AND customer_id IS NOT NULL AND location_id IS NULL AND general_device_id IS NULL) OR
    (scope = 'location' AND role IS NULL AND customer_id IS NULL AND location_id IS NOT NULL AND general_device_id IS NULL) OR
    (scope = 'device'   AND role IS NULL AND customer_id IS NULL AND location_id IS NULL AND general_device_id IS NOT NULL)
  )
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_policies_scope ON rmm_policies
  (scope, COALESCE(role, ''), COALESCE(customer_id, 0), COALESCE(location_id, 0), COALESCE(general_device_id, 0));

-- Die globale Zeile gibt es immer (leer = alles Standard aus policies.js).
INSERT INTO rmm_policies (scope, settings, updated_by) VALUES ('global', '{}'::jsonb, 'migration 022')
ON CONFLICT DO NOTHING;

-- Sinnvolle Rollen-Vorgaben (Kap. 77, 94): Server werden nicht automatisch neu gestartet und
-- lassen sich ohne Rückfrage fernsteuern — dort sitzt niemand, der zustimmen könnte.
INSERT INTO rmm_policies (scope, role, settings, updated_by)
SELECT 'role', r, '{"rebootPolicy":"never","remoteConsent":"unattended"}'::jsonb, 'migration 022'
  FROM unnest(ARRAY['windows-server', 'domain-controller', 'terminal-server', 'hyper-v-host']) AS r
ON CONFLICT DO NOTHING;

ALTER TABLE rmm_agents ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT '';
ALTER TABLE rmm_enrollment_profiles ADD COLUMN IF NOT EXISTS default_role TEXT NOT NULL DEFAULT '';
-- Aus dem letzten Inventar abgeleitete Rolle (Serverrollen wie AD-Domain-Services stehen nur dort).
-- Beim Inventareingang gesetzt, damit der Heartbeat nicht jedes Mal das Inventar lesen muss.
ALTER TABLE rmm_agents ADD COLUMN IF NOT EXISTS detected_role TEXT NOT NULL DEFAULT '';
