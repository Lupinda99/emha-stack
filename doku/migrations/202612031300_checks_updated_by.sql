-- Wer einen Check zuletzt gespeichert hat (Audit C3, Nutzerentscheidung 2026-12-03): der
-- Offboarding-Abgleich (lib/job-owner-guard.js) schaltet Checks mit automatischer Behebung aus,
-- deren Verantwortlicher deaktiviert ist — verantwortlich ist updated_by, sonst created_by.
-- Additiv, Vorgabe leer: Bestandszeilen fallen auf created_by zurück.
ALTER TABLE rmm_checks ADD COLUMN IF NOT EXISTS updated_by TEXT NOT NULL DEFAULT '';
