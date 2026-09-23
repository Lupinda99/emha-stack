-- 026_agent_releases.sql — Agent-Selbstupdate (Masterplan Kap. 24, 25, 96–98)
--
-- Ein Release ist eine MSI plus Manifest plus Signatur. Signiert wird NICHT auf dem Server,
-- sondern auf dem Arbeitsplatz des Betreibers (agent/release/sign-release.mjs); der Server prüft
-- die Signatur beim Hochladen nur zusätzlich, der Agent prüft sie verbindlich — und installiert nur
-- eine MSI mit gültiger Authenticode-Signatur (Nutzerentscheidung 2026-09-23).
--
-- rollout_ring: bis zu welchem Ring das Release angeboten wird (0 intern … 3 alle, Kap. 25/97).
-- Ein Agent mit Richtlinie updateRing r bekommt es, sobald rollout_ring >= r.

CREATE TABLE IF NOT EXISTS rmm_agent_releases (
  id            SERIAL PRIMARY KEY,
  version       TEXT NOT NULL,
  channel       TEXT NOT NULL CHECK (channel IN ('stable', 'beta', 'dev')),
  sha256        TEXT NOT NULL,
  size          BIGINT NOT NULL,
  manifest      TEXT NOT NULL,       -- genau der signierte Text, Byte für Byte
  signature     TEXT NOT NULL,       -- Base64, ECDSA P-256 / SHA-256, IEEE P1363
  authenticode  BOOLEAN NOT NULL DEFAULT false,   -- beim Hochladen erkannt (Hinweis, keine Prüfung)
  rollout_ring  INTEGER NOT NULL DEFAULT 0 CHECK (rollout_ring BETWEEN 0 AND 3),
  published_by  TEXT NOT NULL DEFAULT '',
  published_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  withdrawn_at  TIMESTAMPTZ,
  UNIQUE (version, channel)
);

-- Stand des Selbstupdates je Agent: offered | downloaded | blocked | installing | installed |
-- rolled_back | failed — mit Begründung, damit "warum hat sich Gerät X nicht aktualisiert" eine
-- Antwort hat (Kap. 98: "Update Failed Alert").
ALTER TABLE rmm_agents ADD COLUMN IF NOT EXISTS update_state TEXT NOT NULL DEFAULT '';
ALTER TABLE rmm_agents ADD COLUMN IF NOT EXISTS update_detail TEXT NOT NULL DEFAULT '';
ALTER TABLE rmm_agents ADD COLUMN IF NOT EXISTS update_version TEXT NOT NULL DEFAULT '';
ALTER TABLE rmm_agents ADD COLUMN IF NOT EXISTS update_at TIMESTAMPTZ;
