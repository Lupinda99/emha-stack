-- 029_alert_notifications.sql — Alarm-Benachrichtigungen (Masterplan Kap. 69/70)
--
-- rmm_notification_rules: wer welche Alarme über welchen Kanal bekommt. Kanäle: email (Adressen
--   und/oder Authentik-Gruppen über den zentralen Konnektor in settings), teams (Workflows-Webhook),
--   ntfy (Push aufs Handy), webhook (eigener Empfänger). target_secret: verschlüsselte Zieladresse
--   (+ optional Token) als JSON, AAD an customer_id gebunden.
--   Ruhezeit in vollen Stunden Europe/Berlin; kritische Alarme gehen auf Wunsch trotzdem raus.
--   repeat_minutes > 0: Erinnerung, solange der Alarm offen und nicht bestätigt ist.
-- rmm_notification_log: was wann an wen ging (und was scheiterte). Zugleich die Wahrheit darüber,
--   was noch fällig ist (lib/alert-notifier.js).

CREATE TABLE IF NOT EXISTS rmm_notification_rules (
  id                     SERIAL PRIMARY KEY,
  name                   TEXT NOT NULL,
  enabled                BOOLEAN NOT NULL DEFAULT true,
  customer_id            INTEGER REFERENCES customers(id) ON DELETE CASCADE,   -- NULL = alle Kunden
  min_severity           TEXT NOT NULL DEFAULT 'error' CHECK (min_severity IN ('info', 'warning', 'error', 'critical')),
  channel                TEXT NOT NULL CHECK (channel IN ('email', 'teams', 'ntfy', 'webhook')),
  recipients             TEXT NOT NULL DEFAULT '',
  target_secret          TEXT NOT NULL DEFAULT '',
  quiet_start            SMALLINT CHECK (quiet_start BETWEEN 0 AND 23),
  quiet_end              SMALLINT CHECK (quiet_end BETWEEN 0 AND 23),
  quiet_except_critical  BOOLEAN NOT NULL DEFAULT true,
  repeat_minutes         INTEGER NOT NULL DEFAULT 0,
  notify_resolved        BOOLEAN NOT NULL DEFAULT true,
  created_by             TEXT NOT NULL DEFAULT '',
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS rmm_notification_log (
  id          BIGSERIAL PRIMARY KEY,
  rule_id     INTEGER NOT NULL REFERENCES rmm_notification_rules(id) ON DELETE CASCADE,
  alert_id    INTEGER REFERENCES rmm_alerts(id) ON DELETE CASCADE,   -- NULL = Testnachricht
  kind        TEXT NOT NULL,                                          -- opened | escalated | repeat | resolved | test
  ok          BOOLEAN NOT NULL,
  detail      TEXT NOT NULL DEFAULT '',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_notification_log_alert ON rmm_notification_log (alert_id, rule_id);
CREATE INDEX IF NOT EXISTS idx_notification_log_time ON rmm_notification_log (created_at DESC);
