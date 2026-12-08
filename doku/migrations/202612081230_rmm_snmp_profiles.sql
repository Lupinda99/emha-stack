-- Agent 2.9, RMM-Abgleich Nr. 16: eigene SNMP-OIDs in Profilen (Spec emha-plans/2026-12-08-spec-agent-snmp.md).
-- Profile sind global (keine Kundendaten, keine Geheimnisse); ein SNMP-Ziel bekommt zusätzlich zum eingebauten
-- Profil (generic/printer/ups/switch) optional ein OID-Profil. Abwärtskompatibel: neue Tabelle, neue Spalte mit NULL.
CREATE TABLE IF NOT EXISTS rmm_snmp_profiles (
  id           SERIAL PRIMARY KEY,
  name         TEXT NOT NULL,
  kind         TEXT NOT NULL DEFAULT 'custom' CHECK (kind IN ('firewall', 'nas', 'ap', 'custom')),
  description  TEXT NOT NULL DEFAULT '',
  builtin_key  TEXT UNIQUE,
  oids         JSONB NOT NULL DEFAULT '[]',
  created_by   TEXT NOT NULL DEFAULT '',
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by   TEXT NOT NULL DEFAULT '',
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_rmm_snmp_profiles_name ON rmm_snmp_profiles (lower(name));

ALTER TABLE rmm_snmp_targets ADD COLUMN IF NOT EXISTS oid_profile_id INTEGER REFERENCES rmm_snmp_profiles(id);
CREATE INDEX IF NOT EXISTS idx_rmm_snmp_targets_oid_profile ON rmm_snmp_targets (oid_profile_id) WHERE oid_profile_id IS NOT NULL;

-- Mitgelieferte Profile (schreibgeschützt; gleich mit doku/rmm/snmp-oids.js BUILTIN_PROFILES, geprüft von agent29-snmp.test.js).
INSERT INTO rmm_snmp_profiles (builtin_key, name, kind, description, oids, created_by, updated_by)
SELECT v.builtin_key, v.name, v.kind, v.description, v.oids, 'system', 'system' FROM (VALUES
  ('fortigate', 'FortiGate', 'firewall', 'Fortinet FortiGate: CPU, Arbeitsspeicher, Sitzungen (FORTINET-FORTIGATE-MIB).', '[{"oid":"1.3.6.1.4.1.12356.101.4.1.3.0","label":"CPU","kind":"gauge","unit":"%","walk":false,"warnAbove":90},{"oid":"1.3.6.1.4.1.12356.101.4.1.4.0","label":"Arbeitsspeicher","kind":"gauge","unit":"%","walk":false,"warnAbove":90},{"oid":"1.3.6.1.4.1.12356.101.4.1.8.0","label":"Sitzungen","kind":"gauge","unit":"","walk":false}]'::jsonb),
  ('synology', 'Synology', 'nas', 'Synology DiskStation: Systemstatus, Temperatur, RAID (SYNOLOGY-SYSTEM-MIB, -RAID-MIB). 1 = normal.', '[{"oid":"1.3.6.1.4.1.6574.1.1.0","label":"Systemstatus","kind":"gauge","unit":"","walk":false,"warnAbove":1},{"oid":"1.3.6.1.4.1.6574.1.2.0","label":"Temperatur","kind":"gauge","unit":"°C","walk":false,"warnAbove":60},{"oid":"1.3.6.1.4.1.6574.3.1.1.3","label":"RAID-Status (schlechtester)","kind":"gauge","unit":"","walk":true,"agg":"max","warnAbove":1}]'::jsonb),
  ('unifi-ap', 'UniFi-AP', 'ap', 'Ubiquiti UniFi Access Point: angemeldete Clients und Datenrate über alle Funknetze (UBNT-UniFi-MIB).', '[{"oid":"1.3.6.1.4.1.41112.1.6.1.2.1.8","label":"Clients","kind":"gauge","unit":"","walk":true,"agg":"sum"},{"oid":"1.3.6.1.4.1.41112.1.6.1.2.1.10","label":"Empfang","kind":"counter","unit":"B/s","walk":true,"agg":"sum"},{"oid":"1.3.6.1.4.1.41112.1.6.1.2.1.16","label":"Senden","kind":"counter","unit":"B/s","walk":true,"agg":"sum"}]'::jsonb)
) AS v(builtin_key, name, kind, description, oids)
WHERE NOT EXISTS (SELECT 1 FROM rmm_snmp_profiles p WHERE p.builtin_key = v.builtin_key OR lower(p.name) = lower(v.name));
