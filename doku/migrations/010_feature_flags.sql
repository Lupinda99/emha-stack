-- 010_feature_flags.sql — Freischaltung riskanter Funktionen je Ebene (Masterplan Kap. 154)
--
-- "Neue Hochrisiko-Funktion nicht automatisch für alle 3000 Geräte freischalten." Ein Flag gilt
-- global, je Kunde, je Standort oder je Gerät; die spezifischste Ebene gewinnt (feature-flags.js).
-- Der erste Nutzer ist der Neustart-Befehl: standardmäßig AUS, und ein rmm-admin schaltet ihn dort
-- frei, wo er wirklich gebraucht wird.
CREATE TABLE IF NOT EXISTS rmm_feature_flags (
  id          SERIAL PRIMARY KEY,
  flag        TEXT NOT NULL,                       -- reboot_command | service_restart_command | auto_remediation
  -- global | customer | location | device ; scope_id NULL bei global
  scope       TEXT NOT NULL DEFAULT 'global',
  scope_id    INTEGER,
  enabled     BOOLEAN NOT NULL DEFAULT false,
  updated_by  TEXT NOT NULL DEFAULT '',
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- Genau eine Zeile je Flag und Ebene; NULL-Scope braucht einen eigenen partiellen Index.
CREATE UNIQUE INDEX IF NOT EXISTS idx_flags_scoped ON rmm_feature_flags (flag, scope, scope_id) WHERE scope_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_flags_global ON rmm_feature_flags (flag) WHERE scope = 'global';

INSERT INTO rmm_feature_flags (flag, scope, enabled) VALUES
  ('reboot_command', 'global', false),
  ('service_restart_command', 'global', true),
  ('auto_remediation', 'global', false)
ON CONFLICT DO NOTHING;
