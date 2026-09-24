-- 030_agent_26.sql — Agent 2.6: Proben/Hardware, Softwarebestand + Schwachstellen, Neustart-
-- Rückfragen, Wiederherstellungsschlüssel/LAPS, SNMP-Überwachung (Masterplan Kap. 66, 90–100, 106)

-- Messwerte: Festplattenzustand und Hyper-V-VMs (aus dem 5-Minuten-Paket).
ALTER TABLE rmm_device_metrics ADD COLUMN IF NOT EXISTS disk_health JSONB;
ALTER TABLE rmm_device_metrics ADD COLUMN IF NOT EXISTS vms JSONB;

-- Softwarebestand je Agent: die jeweils letzte Liste (SOFTWARE_LIST) und die letzten WinGet-
-- Aktualisierungen (SOFTWARE_UPGRADES). Ersetzt bei jedem Lauf.
ALTER TABLE rmm_agents ADD COLUMN IF NOT EXISTS software_scanned_at TIMESTAMPTZ;
ALTER TABLE rmm_agents ADD COLUMN IF NOT EXISTS upgrades_scanned_at TIMESTAMPTZ;
CREATE TABLE IF NOT EXISTS rmm_device_software (
  agent_id      INTEGER NOT NULL REFERENCES rmm_agents(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  version       TEXT NOT NULL DEFAULT '',
  publisher     TEXT NOT NULL DEFAULT '',
  install_date  TEXT NOT NULL DEFAULT '',
  arch          TEXT NOT NULL DEFAULT '',
  name_key      TEXT NOT NULL,                       -- normalisierter Name für Abgleich und CVE-Zuordnung
  seen_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (agent_id, name, version)
);
CREATE INDEX IF NOT EXISTS idx_device_software_key ON rmm_device_software (name_key, version);
CREATE TABLE IF NOT EXISTS rmm_device_software_upgrades (
  agent_id      INTEGER NOT NULL REFERENCES rmm_agents(id) ON DELETE CASCADE,
  package_id    TEXT NOT NULL,
  name          TEXT NOT NULL DEFAULT '',
  version       TEXT NOT NULL DEFAULT '',
  available     TEXT NOT NULL DEFAULT '',
  seen_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (agent_id, package_id)
);

-- Schwachstellen (NVD): Zuordnung Programmname → CPE (vendor:product) und die Treffer je Version.
-- status: mapped | none (kein passender CPE) | ignored (von Hand ausgeschlossen)
CREATE TABLE IF NOT EXISTS rmm_software_cpe (
  name_key    TEXT PRIMARY KEY,
  vendor      TEXT NOT NULL DEFAULT '',
  product     TEXT NOT NULL DEFAULT '',
  title       TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL DEFAULT 'none',
  manual      BOOLEAN NOT NULL DEFAULT false,
  checked_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS rmm_software_cve_checks (
  name_key    TEXT NOT NULL,
  version     TEXT NOT NULL,
  checked_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  error       TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (name_key, version)
);
CREATE TABLE IF NOT EXISTS rmm_software_cves (
  name_key    TEXT NOT NULL,
  version     TEXT NOT NULL,
  cve_id      TEXT NOT NULL,
  cvss        REAL,
  severity    TEXT NOT NULL DEFAULT '',
  summary     TEXT NOT NULL DEFAULT '',
  published   TIMESTAMPTZ,
  kev         BOOLEAN NOT NULL DEFAULT false,       -- CISA: bekannt ausgenutzt
  PRIMARY KEY (name_key, version, cve_id)
);

-- Neustart mit Rückfrage und Aufschub (Kap. 94/99).
-- status: pending (wartet auf die nächste Rückfrage) | prompting (Rückfrage unterwegs) |
--         rebooting | done | cancelled
CREATE TABLE IF NOT EXISTS rmm_reboot_requests (
  id              SERIAL PRIMARY KEY,
  agent_id        INTEGER NOT NULL REFERENCES rmm_agents(id) ON DELETE CASCADE,
  customer_id     INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  reason          TEXT NOT NULL DEFAULT '',
  requested_by    TEXT NOT NULL DEFAULT '',
  deadline_at     TIMESTAMPTZ,                      -- NULL = nie erzwingen
  defer_minutes   INTEGER NOT NULL DEFAULT 60,
  next_prompt_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  status          TEXT NOT NULL DEFAULT 'pending',
  prompts         INTEGER NOT NULL DEFAULT 0,
  last_answer     TEXT NOT NULL DEFAULT '',
  last_command_id UUID,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at     TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_reboot_requests_open ON rmm_reboot_requests (agent_id) WHERE status IN ('pending', 'prompting', 'rebooting');

-- BitLocker-Wiederherstellungskennwörter und LAPS-Kennwörter (Kap. 100). secret_enc verschlüsselt,
-- AAD an den Kunden gebunden (Kundenübernahme: central-customers.js).
-- state: current | previous | pending (LAPS: beim Server hinterlegt, auf dem Gerät noch nicht bestätigt)
CREATE TABLE IF NOT EXISTS rmm_device_secrets (
  id            SERIAL PRIMARY KEY,
  agent_id      INTEGER NOT NULL REFERENCES rmm_agents(id) ON DELETE CASCADE,
  customer_id   INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  kind          TEXT NOT NULL CHECK (kind IN ('bitlocker', 'laps')),
  label         TEXT NOT NULL DEFAULT '',
  key_id        TEXT NOT NULL DEFAULT '',
  secret_enc    TEXT NOT NULL,
  state         TEXT NOT NULL DEFAULT 'current',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  confirmed_at  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_device_secrets_agent ON rmm_device_secrets (agent_id, kind, state);

-- SNMP-Überwachung (Kap. 106–108): ein dokumentiertes Gerät, abgefragt von einem Agenten am Standort.
CREATE TABLE IF NOT EXISTS rmm_snmp_targets (
  id                SERIAL PRIMARY KEY,
  customer_id       INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  general_device_id INTEGER NOT NULL REFERENCES general_devices(id) ON DELETE CASCADE,
  poller_agent_id   INTEGER REFERENCES rmm_agents(id) ON DELETE SET NULL,
  host              TEXT NOT NULL,
  community_enc     TEXT NOT NULL,
  profile           TEXT NOT NULL DEFAULT 'generic' CHECK (profile IN ('generic', 'printer', 'ups', 'switch')),
  enabled           BOOLEAN NOT NULL DEFAULT true,
  created_by        TEXT NOT NULL DEFAULT '',
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (general_device_id)
);
CREATE TABLE IF NOT EXISTS rmm_snmp_status (
  target_id     INTEGER PRIMARY KEY REFERENCES rmm_snmp_targets(id) ON DELETE CASCADE,
  collected_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  ok            BOOLEAN NOT NULL,
  error         TEXT NOT NULL DEFAULT '',
  data          JSONB NOT NULL DEFAULT '{}'
);
