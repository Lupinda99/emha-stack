-- Fernsteuerung im Kundenkreis, dritte Runde (Review kke-fern2, Befund 5): eine Gerätefreigabe, die sich
-- beim Entzug nicht löschen ließ, bleibt gemerkt und wird im minütlichen Lauf wieder versucht
-- (lib/mesh-users.js retryShareRemovals). share_removed_at: MeshCentral hat das Löschen bestätigt (oder
-- kannte die Freigabe nicht mehr); share_remove_failures: Fehlversuche, ab 5 Eintrag im Verlauf und
-- Befund „nicht abgleichbar“. Nur Zusätze: alter Code läuft weiter.
ALTER TABLE rmm_remote_grants
  ADD COLUMN IF NOT EXISTS share_removed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS share_remove_failures INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_remote_grants_share_pending ON rmm_remote_grants (id)
  WHERE share_public_id IS NOT NULL AND share_removed_at IS NULL;
