-- Schrank: Haken am Gerät zurücknehmen, ohne seine Kabel zu vergessen (2026-12-25).
--
-- Ein Kabel an einem geplanten Gerät gilt immer selbst als geplant, ein Gerät auf einem geplanten Fachboden auch (lib/rack-plan.js). Nimmt
-- jemand den Haken am Gerät weg, werden deshalb auch Kabel „geplant“, die längst stecken. plan_hold merkt sich das: gilt nur so lange als
-- geplant wie das Gerät bzw. der Boden. Danach steckt das Kabel wieder, mit seinem alten Haken (plan_done_at und plan_done_by bleiben stehen).
--
-- Bestand: unverändert (überall false).

ALTER TABLE connections ADD COLUMN IF NOT EXISTS plan_hold BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS plan_hold BOOLEAN NOT NULL DEFAULT false;
