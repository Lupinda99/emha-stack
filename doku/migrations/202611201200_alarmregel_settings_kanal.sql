-- Alarmregeln mit Kanal aus Einstellungen › Kanäle (lib/central-channels.js): die Kanal-ID steht in
-- einer eigenen Spalte statt als Präfix 'settings:<ID>' in recipients (Welle 3b hatte das ohne
-- Schemaänderung so abgelegt). Bestehende Präfix-Einträge ziehen hier um; recipients wird dabei
-- geleert (es enthielt nur die Kennung). E-Mail- und SMS-Regeln haben nie einen settings-Kanal.
-- Idempotent: ein zweiter Lauf findet keine Präfix-Zeilen mehr.

ALTER TABLE rmm_notification_rules ADD COLUMN IF NOT EXISTS settings_channel_id TEXT;

UPDATE rmm_notification_rules
   SET settings_channel_id = substr(recipients, 10), recipients = '', updated_at = now()
 WHERE recipients LIKE 'settings:%'
   AND channel NOT IN ('email', 'sms')
   AND substr(recipients, 10) ~ '^[A-Za-z0-9_-]{1,80}$';

ALTER TABLE rmm_notification_rules DROP CONSTRAINT IF EXISTS rmm_notification_rules_settings_channel_check;
ALTER TABLE rmm_notification_rules
  ADD CONSTRAINT rmm_notification_rules_settings_channel_check CHECK (
    settings_channel_id IS NULL
    OR (settings_channel_id ~ '^[A-Za-z0-9_-]{1,80}$' AND channel NOT IN ('email', 'sms')));
