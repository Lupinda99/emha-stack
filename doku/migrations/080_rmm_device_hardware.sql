-- 080_rmm_device_hardware.sql — Inventar-Tiefe ab Agent 2.9 (Paket rp-agent29, Spec agent-29 Paket A).
-- Rein additiv.
--
-- rmm_device_hardware: der Block `hardware` des Vollinventars (Formatversion 4) je Agent, der zuletzt gemeldete
--   Stand in BEREINIGTER Form (lib/hardware-inventory.js normalizeHardware — Typen, Längen, Listen begrenzt;
--   ein abgelehnter Block wird nicht gespeichert). Eigene Tabelle statt Lesen aus rmm_inventory_uploads: die
--   Rohinventare werden ersetzt und nach 7 bzw. 90 Tagen gelöscht (retention.js), und Gruppenregeln, Checks,
--   Grundschutz und Compliance-Bericht lesen je Gerät nur diese wenigen Kilobyte statt eines Inventars von
--   bis zu 8 MB. Ein Inventar ohne Block (Agent vor 2.9) lässt den gespeicherten Stand stehen — wie
--   rmm_device_security (Migration 067). Mit dem Agenten wird auch die Zeile gelöscht (CASCADE).
--
-- rmm_policy_rules: zwei neue Regelarten für den Grundschutz — tpm_ready (TPM 2.0 vorhanden und bereit) und
--   secure_boot_on (Secure Boot an). Die Prüfung der Werte bleibt in lib/compliance.js validateRules.

CREATE TABLE IF NOT EXISTS rmm_device_hardware (
  agent_id      INTEGER PRIMARY KEY REFERENCES rmm_agents(id) ON DELETE CASCADE,
  data          JSONB NOT NULL DEFAULT '{}'::jsonb,
  collected_at  TIMESTAMPTZ,
  received_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT rmm_device_hardware_data_check CHECK (jsonb_typeof(data) = 'object')
);

ALTER TABLE rmm_policy_rules DROP CONSTRAINT IF EXISTS rmm_policy_rules_kind_check;
ALTER TABLE rmm_policy_rules ADD CONSTRAINT rmm_policy_rules_kind_check CHECK (kind IN (
  'required_software', 'forbidden_software', 'min_version', 'av_active', 'av_signatures_max_days',
  'backup_last_success_max_days', 'patch_backlog_max_days', 'reboot_pending_max_days', 'disk_encryption',
  'local_admins_allowlist', 'rdp_disabled_or_nla', 'smb1_disabled', 'defender_tamper_protection',
  'firewall_all_profiles', 'screen_lock_max_minutes', 'tpm_ready', 'secure_boot_on'));

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'doku') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON rmm_device_hardware TO doku;
  END IF;
END $$;
