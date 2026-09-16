-- 003_agent_ingest.sql — Enrollment, Rohdaten-Landezone und Messwerte
-- (Masterplan Kap. 48-52, 55, 131, 141, 155)
--
-- Das hier ist der erste Weg, auf dem Daten nach emha.app kommen, ohne dass ein Mensch sie
-- hochlädt. Entsprechend vorsichtig ist der Zuschnitt:
--
--   * Ein Enrollment-Token ist NICHT die dauerhafte Identität eines Geräts (Kap. 49). Er dient
--     einmalig der Registrierung; danach hat jedes Gerät ein eigenes Credential. Ein geleaktes
--     Installationspaket führt damit nicht zur Übernahme bereits registrierter Geräte.
--   * Hochgeladenes Inventar landet in einer Rohdatentabelle und NIE direkt in den Doku-Tabellen.
--     Ein gestohlenes Credential kann damit Daten einreichen, aber nichts überschreiben — die
--     Dokumentation ändert weiterhin ausschließlich ein Mensch im Review (Kap. 54).
--   * Gespeichert werden ausschließlich Hashes, nie ein Token oder Credential im Klartext.

-- --- Enrollment-Profile (Kap. 50) -----------------------------------------------------------
CREATE TABLE IF NOT EXISTS rmm_enrollment_profiles (
  id            SERIAL PRIMARY KEY,
  customer_id   INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  location_id   INTEGER REFERENCES locations(id) ON DELETE SET NULL,
  name          TEXT NOT NULL DEFAULT '',
  token_hash    TEXT NOT NULL UNIQUE,
  enabled       BOOLEAN NOT NULL DEFAULT true,
  expires_at    TIMESTAMPTZ,
  max_uses      INTEGER,
  use_count     INTEGER NOT NULL DEFAULT 0,
  last_used_at  TIMESTAMPTZ,
  revoked_at    TIMESTAMPTZ,
  created_by    TEXT NOT NULL DEFAULT '',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_enroll_customer ON rmm_enrollment_profiles (customer_id);

-- --- Registrierte Agenten (Kap. 49, 141, 155.1/155.2) ---------------------------------------
-- rmm_agents und rmm_agent_credentials aus Kap. 141 sind hier zu einer Tabelle zusammengelegt:
-- solange es genau ein gültiges Credential pro Agent gibt, wäre die zweite Tabelle eine leere
-- Indirektion. Sobald Credential-Rotation mit Überlappung dazukommt (zwei gleichzeitig gültige),
-- wird sie ausgelagert — dann in einer eigenen Migration.
CREATE TABLE IF NOT EXISTS rmm_agents (
  id                SERIAL PRIMARY KEY,
  customer_id       INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  location_id       INTEGER REFERENCES locations(id) ON DELETE SET NULL,
  profile_id        INTEGER REFERENCES rmm_enrollment_profiles(id) ON DELETE SET NULL,
  -- Die Verknüpfung zum dokumentierten Gerät. Bewusst NULL-fähig: meldet sich ein Gerät, das in
  -- der Dokumentation noch nicht existiert, wird es NICHT automatisch angelegt (Kap. 54) — es
  -- taucht stattdessen als offener Vorschlag auf.
  general_device_id INTEGER REFERENCES general_devices(id) ON DELETE SET NULL,

  hostname          TEXT NOT NULL DEFAULT '',
  machine_guid      TEXT NOT NULL DEFAULT '',
  smbios_uuid       TEXT NOT NULL DEFAULT '',
  serial            TEXT NOT NULL DEFAULT '',

  credential_hash   TEXT NOT NULL UNIQUE,
  agent_version     TEXT NOT NULL DEFAULT '',
  -- active | disabled | revoked | quarantined  (Kap. 115, 116)
  status            TEXT NOT NULL DEFAULT 'active',

  enrolled_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at      TIMESTAMPTZ,
  revoked_at        TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_agents_customer ON rmm_agents (customer_id);
CREATE INDEX IF NOT EXISTS idx_agents_device ON rmm_agents (general_device_id);
-- Ein Gerät registriert sich nach einer Neuinstallation erneut; die MachineGuid ist dann neu, die
-- SMBIOS-UUID nicht. Beide partiell eindeutig pro Kunde, damit dieselbe Maschine nicht zweimal als
-- Agent existiert.
CREATE UNIQUE INDEX IF NOT EXISTS idx_agents_machine_guid
  ON rmm_agents (customer_id, machine_guid) WHERE machine_guid <> '';
CREATE UNIQUE INDEX IF NOT EXISTS idx_agents_smbios
  ON rmm_agents (customer_id, smbios_uuid) WHERE smbios_uuid <> '';

-- --- Rohdaten-Landezone (Kap. 55) -----------------------------------------------------------
-- Alles, was ein Agent an Inventar schickt, landet hier und wartet auf einen Menschen.
CREATE TABLE IF NOT EXISTS rmm_inventory_uploads (
  id                SERIAL PRIMARY KEY,
  customer_id       INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  location_id       INTEGER REFERENCES locations(id) ON DELETE SET NULL,
  agent_id          INTEGER REFERENCES rmm_agents(id) ON DELETE SET NULL,
  schema_version    INTEGER NOT NULL DEFAULT 0,
  collector_version TEXT NOT NULL DEFAULT '',
  source_host       TEXT NOT NULL DEFAULT '',
  payload           JSONB NOT NULL,
  -- pending | reviewed | discarded
  status            TEXT NOT NULL DEFAULT 'pending',
  received_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  reviewed_at       TIMESTAMPTZ,
  reviewed_by       TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_uploads_customer_status
  ON rmm_inventory_uploads (customer_id, status, received_at DESC);

-- --- Messwerte (Kap. 16, 131) ---------------------------------------------------------------
-- Absichtlich schmal. Was hier alle fünf Minuten ankommt, liegt bei 3000 Geräten bei rund
-- 860.000 Zeilen pro Tag — jede zusätzliche Spalte kostet also spürbar. Alles, was nicht für
-- "wie geht es diesem Gerät gerade" gebraucht wird, gehört ins Inventar und nicht hierher.
CREATE TABLE IF NOT EXISTS rmm_device_metrics (
  id                BIGSERIAL PRIMARY KEY,
  general_device_id INTEGER NOT NULL REFERENCES general_devices(id) ON DELETE CASCADE,
  agent_id          INTEGER REFERENCES rmm_agents(id) ON DELETE SET NULL,
  collected_at      TIMESTAMPTZ NOT NULL,
  received_at       TIMESTAMPTZ NOT NULL DEFAULT now(),

  cpu_percent       REAL,
  mem_percent       REAL,
  mem_total_gb      REAL,
  -- [{ "drive": "C:", "freeGb": 41.2, "totalGb": 237.0 }] — als JSONB, weil die Anzahl der
  -- Laufwerke je Gerät verschieden ist und eine eigene Tabelle dafür die Schreiblast verdoppeln
  -- würde, ohne dass je einzeln danach gefragt wird.
  disks             JSONB,
  uptime_seconds    BIGINT,
  logged_on_user    TEXT NOT NULL DEFAULT '',
  pending_reboot    BOOLEAN,
  defender_ok       BOOLEAN,
  firewall_ok       BOOLEAN,
  bitlocker         TEXT NOT NULL DEFAULT ''
);
-- Die einzige Abfrage, die häufig läuft: "der neueste Wert je Gerät" für die Geräteansicht.
CREATE INDEX IF NOT EXISTS idx_metrics_device_time
  ON rmm_device_metrics (general_device_id, collected_at DESC);
