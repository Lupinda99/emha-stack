-- 067_grundschutz.sql — Grundschutz: Soll-Vorgaben an den Richtlinien, Abgleich je Gerät, Sicherheits-
-- block des Inventars (Paket G2 „Grundschutz“, Welle G 2026-10-02; lib/compliance.js, lib/compliance-store.js).
-- Rein additiv.
--
-- rmm_policy_rules: Soll-Vorgaben hängen an einer Ebene der vorhandenen Richtlinien (rmm_policies,
--   Migration 022) — keine zweite Richtlinienwelt. Je Ebene und Regelart höchstens EINE Zeile (wie eine
--   Einstellung der Richtlinie): die genaueste Ebene gewinnt, eine abgeschaltete Zeile (active = false)
--   auf einer tieferen Ebene nimmt die Vorgabe von oben für diese Geräte zurück. config ist geprüft
--   (lib/compliance.js validateRules: Muster ≤ 200 Zeichen, Listen ≤ 100 Einträge, Zahlenbereiche).
--   Wird die Ebene gelöscht (Standort, Gerät, Kunde), gehen ihre Vorgaben per CASCADE mit.
--
-- rmm_compliance: Ergebnis des Abgleichs je Agent und Regel. state ok | deviation | unknown; detail ist
--   der Befund in Worten (nie ein Geheimnis); first_at = seit wann dieser Zustand besteht (bleibt bei
--   jedem weiteren Lauf mit demselben Zustand stehen), last_at = letzter Lauf. Abgeleitete Daten: der
--   Tagesjob (05:45 Berlin) und der Lauf nach jedem Inventar rechnen sie neu.
--
-- rmm_device_security: der Block `security` des Inventars ab Agent 2.8 (Feldnamen verbindlich in
--   docs/rmm/grundschutz-felder.md), je Agent der zuletzt gemeldete Stand in bereinigter Form. Schon
--   jetzt angenommen, damit 2.8 ohne weitere Migration liefern kann.

CREATE TABLE IF NOT EXISTS rmm_policy_rules (
  id          SERIAL PRIMARY KEY,
  policy_id   INTEGER NOT NULL REFERENCES rmm_policies(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL,
  config      JSONB NOT NULL DEFAULT '{}'::jsonb,
  severity    TEXT NOT NULL DEFAULT 'medium',
  active      BOOLEAN NOT NULL DEFAULT true,
  updated_by  TEXT NOT NULL DEFAULT '',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT rmm_policy_rules_kind_check CHECK (kind IN (
    'required_software', 'forbidden_software', 'min_version', 'av_active', 'av_signatures_max_days',
    'backup_last_success_max_days', 'patch_backlog_max_days', 'reboot_pending_max_days', 'disk_encryption',
    'local_admins_allowlist', 'rdp_disabled_or_nla', 'smb1_disabled', 'defender_tamper_protection',
    'firewall_all_profiles', 'screen_lock_max_minutes')),
  CONSTRAINT rmm_policy_rules_severity_check CHECK (severity IN ('low', 'medium', 'high')),
  CONSTRAINT rmm_policy_rules_config_check CHECK (jsonb_typeof(config) = 'object'),
  UNIQUE (policy_id, kind)
);

CREATE TABLE IF NOT EXISTS rmm_compliance (
  id        SERIAL PRIMARY KEY,
  agent_id  INTEGER NOT NULL REFERENCES rmm_agents(id) ON DELETE CASCADE,
  rule_id   INTEGER NOT NULL REFERENCES rmm_policy_rules(id) ON DELETE CASCADE,
  state     TEXT NOT NULL CHECK (state IN ('ok', 'deviation', 'unknown')),
  detail    JSONB NOT NULL DEFAULT '{}'::jsonb,
  first_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (agent_id, rule_id)
);
CREATE INDEX IF NOT EXISTS idx_rmm_compliance_rule ON rmm_compliance (rule_id);
CREATE INDEX IF NOT EXISTS idx_rmm_compliance_deviation ON rmm_compliance (agent_id) WHERE state = 'deviation';

CREATE TABLE IF NOT EXISTS rmm_device_security (
  agent_id      INTEGER PRIMARY KEY REFERENCES rmm_agents(id) ON DELETE CASCADE,
  data          JSONB NOT NULL DEFAULT '{}'::jsonb,
  collected_at  TIMESTAMPTZ,
  received_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
