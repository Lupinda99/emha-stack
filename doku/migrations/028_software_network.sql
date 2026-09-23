-- 028_software_network.sql — Softwarekatalog, Netzwerksuche (Masterplan Kap. 21, 95, 106–108)
--
-- rmm_software_catalog: welche WinGet-Pakete ein Techniker mit einem Klick verteilen darf. Global
--   (customer_id NULL) oder nur für einen Kunden. Installieren geht ausschließlich aus dieser
--   Liste — eine frei getippte Paket-ID wäre ein Weg, beliebige Software auf Kundenrechner zu
--   bringen. Archivierte Einträge bleiben für die Historie stehen.
-- rmm_network_scans: Ergebnis einer Netzwerksuche durch einen Agenten, je Standort das jüngste
--   zählt. Geräte darin sind Beobachtungen, keine Doku — übernommen wird nur auf Klick.

CREATE TABLE IF NOT EXISTS rmm_software_catalog (
  id           SERIAL PRIMARY KEY,
  customer_id  INTEGER REFERENCES customers(id) ON DELETE CASCADE,   -- NULL = alle Kunden
  name         TEXT NOT NULL,
  winget_id    TEXT NOT NULL,
  version      TEXT NOT NULL DEFAULT '',                              -- leer = jeweils neueste
  description  TEXT NOT NULL DEFAULT '',
  created_by   TEXT NOT NULL DEFAULT '',
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  archived_at  TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_software_catalog_unique
  ON rmm_software_catalog (COALESCE(customer_id, 0), lower(winget_id)) WHERE archived_at IS NULL;

CREATE TABLE IF NOT EXISTS rmm_network_scans (
  id           BIGSERIAL PRIMARY KEY,
  customer_id  INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  location_id  INTEGER REFERENCES locations(id) ON DELETE SET NULL,
  agent_id     INTEGER REFERENCES rmm_agents(id) ON DELETE SET NULL,
  command_id   UUID,
  network      TEXT NOT NULL DEFAULT '',
  devices      JSONB NOT NULL DEFAULT '[]',
  created_by   TEXT NOT NULL DEFAULT '',
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_network_scans_agent ON rmm_network_scans (agent_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_network_scans_customer ON rmm_network_scans (customer_id, created_at DESC);
