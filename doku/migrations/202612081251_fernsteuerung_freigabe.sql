-- Fernsteuerung im Kundenkreis, zweite Runde (Auftrag kke-fern2, Weg S): Konten mit Kundenbeschränkung
-- bekommen statt einer MeshCentral-Sitzung eine Gerätefreigabe, angelegt vom Freigabe-Benutzer
-- `user//s-<12 Hex>` derselben Person (lib/mesh-control.js shareUserFor).
--
-- rmm_remote_grants: publicid der Freigabe (zum Löschen) und SHA-256 des Einladungs-`c` (die Schranke
-- vergleicht den Hash; das `c` selbst wird nicht gespeichert). Leer bei allen übrigen Rechten.
-- rmm_remote_sessions.scope_reset_at: wann eine Sitzung wegen Kundenkreis getrennt wurde (je Sitzung nur
-- einmal, Review-Befund 3).
-- rmm_mesh_users: je Person jetzt bis zu zwei Konten (t- und s-) mit derselben Authentik-UID; eindeutig
-- bleibt die UID je Kontoart. Alles nullable bzw. ohne neue Pflichtfelder: alter Code läuft weiter.
ALTER TABLE rmm_remote_grants
  ADD COLUMN IF NOT EXISTS share_public_id TEXT,
  ADD COLUMN IF NOT EXISTS share_cookie_sha256 TEXT;
CREATE INDEX IF NOT EXISTS idx_remote_grants_share ON rmm_remote_grants (mesh_user, share_cookie_sha256)
  WHERE share_cookie_sha256 IS NOT NULL;

ALTER TABLE rmm_remote_sessions ADD COLUMN IF NOT EXISTS scope_reset_at TIMESTAMPTZ;

CREATE UNIQUE INDEX IF NOT EXISTS idx_mesh_users_uid_kind ON rmm_mesh_users (authentik_uid, (substr(mesh_user, 1, 8)));
DROP INDEX IF EXISTS idx_mesh_users_uid;
