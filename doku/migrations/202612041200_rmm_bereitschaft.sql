-- Bereitschaftsplan und Eskalationsstufen für RMM-Alarme (RMM-Abgleich Nr. 24; lib/oncall.js,
-- lib/escalation.js, rmm/oncall-routes.js). Rein additiv: Regeln ohne Stufen arbeiten unverändert.
--
-- rmm_oncall_plans      benannte Pläne mit festem Rückfall-Empfänger; last_unstaffed_*: zuletzt
--                       war bei einer fälligen Stufe niemand im Dienst und kein Rückfall da (Warnung).
-- rmm_oncall_shifts     Schichten: Person, Wochentage (1 = Mo … 7 = So), Minuten seit Mitternacht in
--                       Europe/Berlin; end_minute <= start_minute heißt „über Mitternacht“ (gleich = 24 h).
-- rmm_oncall_overrides  datierte Ausnahmen (Vertretung von–bis); replaces_name leer = ersetzt alle.
-- rmm_notification_stages  Stufen einer Alarmregel: Stufe 1 sofort, jede weitere delay_minutes nach
--                       der vorherigen; Ziel fest (recipients) oder „wer Dienst hat“ (plan_id).
--                       Ein Plan in Benutzung lässt sich nicht löschen (RESTRICT).
-- rmm_escalation_fires  je (Alarm, Regel, Stufe, Art) höchstens eine Zeile — die Sperre gegen
--                       Doppelversand über Neustarts und Instanzen hinweg.

CREATE TABLE IF NOT EXISTS rmm_oncall_plans (
  id                     SERIAL PRIMARY KEY,
  name                   TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  fallback_name          TEXT NOT NULL DEFAULT '',
  fallback_email         TEXT NOT NULL DEFAULT '',
  fallback_phone         TEXT NOT NULL DEFAULT '',
  last_unstaffed_at      TIMESTAMPTZ,
  last_unstaffed_detail  TEXT NOT NULL DEFAULT '',
  created_by             TEXT NOT NULL DEFAULT '',
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_rmm_oncall_plans_name ON rmm_oncall_plans (lower(name));

CREATE TABLE IF NOT EXISTS rmm_oncall_shifts (
  id            SERIAL PRIMARY KEY,
  plan_id       INTEGER NOT NULL REFERENCES rmm_oncall_plans(id) ON DELETE CASCADE,
  position      SMALLINT NOT NULL DEFAULT 0,
  person_name   TEXT NOT NULL,
  email         TEXT NOT NULL DEFAULT '',
  phone         TEXT NOT NULL DEFAULT '',
  weekdays      SMALLINT[] NOT NULL CHECK (cardinality(weekdays) BETWEEN 1 AND 7 AND weekdays <@ ARRAY[1, 2, 3, 4, 5, 6, 7]::smallint[]),
  start_minute  SMALLINT NOT NULL CHECK (start_minute BETWEEN 0 AND 1439),
  end_minute    SMALLINT NOT NULL CHECK (end_minute BETWEEN 0 AND 1439)
);
CREATE INDEX IF NOT EXISTS idx_rmm_oncall_shifts_plan ON rmm_oncall_shifts (plan_id);

CREATE TABLE IF NOT EXISTS rmm_oncall_overrides (
  id             SERIAL PRIMARY KEY,
  plan_id        INTEGER NOT NULL REFERENCES rmm_oncall_plans(id) ON DELETE CASCADE,
  person_name    TEXT NOT NULL,
  email          TEXT NOT NULL DEFAULT '',
  phone          TEXT NOT NULL DEFAULT '',
  replaces_name  TEXT NOT NULL DEFAULT '',
  starts_at      TIMESTAMPTZ NOT NULL,
  ends_at        TIMESTAMPTZ NOT NULL,
  note           TEXT NOT NULL DEFAULT '',
  CHECK (ends_at > starts_at)
);
CREATE INDEX IF NOT EXISTS idx_rmm_oncall_overrides_plan ON rmm_oncall_overrides (plan_id, ends_at);

CREATE TABLE IF NOT EXISTS rmm_notification_stages (
  id             SERIAL PRIMARY KEY,
  rule_id        INTEGER NOT NULL REFERENCES rmm_notification_rules(id) ON DELETE CASCADE,
  stage_no       SMALLINT NOT NULL CHECK (stage_no BETWEEN 1 AND 5),
  delay_minutes  INTEGER NOT NULL,
  channel        TEXT NOT NULL CHECK (channel IN ('email', 'sms')),
  target         TEXT NOT NULL CHECK (target IN ('fixed', 'oncall')),
  recipients     TEXT NOT NULL DEFAULT '',
  plan_id        INTEGER REFERENCES rmm_oncall_plans(id) ON DELETE RESTRICT,
  CHECK ((stage_no = 1 AND delay_minutes = 0) OR (stage_no > 1 AND delay_minutes BETWEEN 1 AND 1440)),
  CHECK ((target = 'oncall' AND plan_id IS NOT NULL) OR (target = 'fixed' AND plan_id IS NULL AND recipients <> '')),
  UNIQUE (rule_id, stage_no)
);
CREATE INDEX IF NOT EXISTS idx_rmm_notification_stages_plan ON rmm_notification_stages (plan_id);

CREATE TABLE IF NOT EXISTS rmm_escalation_fires (
  id            BIGSERIAL PRIMARY KEY,
  alert_id      INTEGER NOT NULL REFERENCES rmm_alerts(id) ON DELETE CASCADE,
  rule_id       INTEGER NOT NULL REFERENCES rmm_notification_rules(id) ON DELETE CASCADE,
  stage_no      SMALLINT NOT NULL,
  kind          TEXT NOT NULL CHECK (kind IN ('stage', 'resolved')),
  status        TEXT NOT NULL CHECK (status IN ('sending', 'sent', 'skipped', 'failed', 'unstaffed')),
  attempts      SMALLINT NOT NULL DEFAULT 1,
  channel       TEXT NOT NULL DEFAULT '',
  recipients    TEXT NOT NULL DEFAULT '',
  target_label  TEXT NOT NULL DEFAULT '',
  detail        TEXT NOT NULL DEFAULT '',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (alert_id, rule_id, stage_no, kind)
);
CREATE INDEX IF NOT EXISTS idx_rmm_escalation_fires_rule ON rmm_escalation_fires (rule_id);

-- Kanal je Zustellung: der SMS-Tagesdeckel zählt nur SMS, auch wenn eine E-Mail-Regel eine SMS-Stufe hat.
-- Leer = Zeile aus der Zeit davor.
ALTER TABLE rmm_notification_log ADD COLUMN IF NOT EXISTS channel TEXT NOT NULL DEFAULT '';
