-- Nachzug 2 (Review doku-Nachzug Nr. 2/3): Verantwortlicher einer Alarm- bzw. Automatik-Regel = wer sie
-- zuletzt angelegt, geändert oder ein-/ausgeschaltet hat. Name (wie created_by: Mail, sonst Benutzername)
-- und Authentik-Uid. Die Kreisprüfung im Takt (lib/owner-scope.js) nimmt diese Spalten, Altregeln ohne
-- Wert fallen auf created_by zurück. Nullable ohne Vorgabe: reine Katalogänderung, alter Code läuft weiter.
ALTER TABLE rmm_notification_rules
  ADD COLUMN IF NOT EXISTS responsible_by TEXT,
  ADD COLUMN IF NOT EXISTS responsible_uid TEXT;

ALTER TABLE rmm_automation_rules
  ADD COLUMN IF NOT EXISTS responsible_by TEXT,
  ADD COLUMN IF NOT EXISTS responsible_uid TEXT;
