-- 050_nahtstellen_r3.sql — Nahtstellen Runde 3 (S1-Audit B4 und S6/N14). Rein additiv.
--
-- rmm_alerts.ticket_external_id (B4): die externe ID, unter der tickets das Ticket zu diesem Alarm
--   führt, wenn sie nicht mehr aus der Zeile selbst folgt. Das ist nach einer Gerätezusammenführung
--   so: der Alarm wandert auf das behaltene Gerät, das Ticket in tickets heißt aber weiter
--   `check:<c>:device:<alt>` bzw. `help:device:<alt>`. Ohne diese Spalte öffnete die nächste
--   Meldung ein zweites Ticket, und „Ticket gelöst → Alarm lösen" fand den Alarm nicht mehr.
--   Leer = aus der Zeile ableiten (lib/alert-tickets.js externalIdOf), wie bisher.
-- rmm_jobs.paused_reason (N14): warum ein Job automatisch ausgeschaltet wurde (Besitzer in Authentik
--   deaktiviert, lib/job-owner-guard.js). Leer = von Hand oder nie ausgeschaltet. Wird beim nächsten
--   Speichern des Jobs geleert.
ALTER TABLE rmm_alerts ADD COLUMN IF NOT EXISTS ticket_external_id TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS idx_rmm_alerts_ticket_external_id ON rmm_alerts (ticket_external_id) WHERE ticket_external_id <> '';
ALTER TABLE rmm_jobs ADD COLUMN IF NOT EXISTS paused_reason TEXT NOT NULL DEFAULT '';
