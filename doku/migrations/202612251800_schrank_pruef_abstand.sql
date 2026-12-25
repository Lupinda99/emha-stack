-- Schrank: Erinnerung an die nächste Prüfung vor Ort (2026-12-25).
--
-- Die Prüfung selbst (rack_checks, rack-check-routes.js) gibt es seit 12-24; es fehlte der Termin für die nächste.
--
-- 1. racks.check_months: in wie vielen Monaten der Schrank wieder vor Ort geprüft werden soll. NULL = keine Erinnerung, das
--    gilt für jeden vorhandenen Schrank. Fällig ist der Schrank (lib/rack-check-due.js) am Tag der letzten abgeschlossenen
--    Prüfung (Berliner Kalendertag) plus check_months, ohne Prüfung am Tag des Anlegens plus check_months.
--
-- 2. Neue Fristart 'rackcheck' für die Fristen-Erinnerungen, Muster Migration 064 ('warranty'):
--    doku_reminder_overrides / doku_reminder_log kennen die Art sonst nicht (CHECK-Bedingungen aus 031/037/064), und eine Zeile
--    in doku_reminder_settings legt die Vorgabestufen 30 und 7 Tage fest (ein Termin vor Ort braucht Vorlauf, aber keine
--    90 Tage). ON CONFLICT DO NOTHING: ein Admin, der 'rackcheck' schon eingestellt hat, behält seine Werte; mehrfach ausführbar.
--
-- Rein additiv: keine bestehende Zeile ändert sich, und ohne gesetzten Abstand sieht jeder Schrank aus wie bisher.

ALTER TABLE racks ADD COLUMN IF NOT EXISTS check_months SMALLINT CHECK (check_months IS NULL OR check_months BETWEEN 1 AND 60);

ALTER TABLE doku_reminder_overrides DROP CONSTRAINT IF EXISTS doku_reminder_overrides_kind_check;
ALTER TABLE doku_reminder_overrides ADD CONSTRAINT doku_reminder_overrides_kind_check
  CHECK (kind IN ('asset', 'license', 'credential', 'm365', 'warranty', 'rackcheck'));

ALTER TABLE doku_reminder_log DROP CONSTRAINT IF EXISTS doku_reminder_log_kind_check;
ALTER TABLE doku_reminder_log ADD CONSTRAINT doku_reminder_log_kind_check
  CHECK (kind IN ('asset', 'license', 'credential', 'm365', 'warranty', 'rackcheck'));

INSERT INTO doku_reminder_settings (fristart, stages_json, enabled, updated_by)
VALUES ('rackcheck', '[30, 7]'::jsonb, true, 'Migration 202612251800')
ON CONFLICT (fristart) DO NOTHING;
