-- Kunden-Starter (docs/superpowers/specs/2026-11-20-kunden-starter-design.md):
-- 1. Standorte bekommen eine Adresse, Zugangshinweise und die ungefähre Zahl der Arbeitsplätze
--    (alle nullable, additiv).
-- 2. Entwürfe des Starters: Inhalt als jsonb, alle Geheimnisse eines Entwurfs als ein verschlüsselter
--    Blob (secrets_enc, AAD starter_drafts:secrets_enc:<id>). version schützt vor stillem Überschreiben
--    aus einem zweiten Tab. Entwürfe älter als 30 Tage löscht die App.

ALTER TABLE locations ADD COLUMN IF NOT EXISTS street TEXT;
ALTER TABLE locations ADD COLUMN IF NOT EXISTS zip TEXT;
ALTER TABLE locations ADD COLUMN IF NOT EXISTS city TEXT;
ALTER TABLE locations ADD COLUMN IF NOT EXISTS access_notes TEXT;
ALTER TABLE locations ADD COLUMN IF NOT EXISTS workplaces INTEGER;

CREATE TABLE IF NOT EXISTS starter_drafts (
  id SERIAL PRIMARY KEY,
  created_by TEXT NOT NULL,
  title TEXT,
  payload JSONB NOT NULL DEFAULT '{}',
  secrets_enc TEXT,
  status TEXT NOT NULL DEFAULT 'entwurf' CHECK (status IN ('entwurf', 'nacharbeit')),
  result JSONB,
  central_id UUID,
  local_customer_id INTEGER,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_starter_drafts_owner ON starter_drafts (created_by, updated_at DESC);

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'doku') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON starter_drafts TO doku;
    GRANT USAGE, SELECT ON SEQUENCE starter_drafts_id_seq TO doku;
  END IF;
END $$;
