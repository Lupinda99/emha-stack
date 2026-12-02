-- Audit C15 (2026-12-02): Ersteller eines Eintrags zusätzlich an die unveränderliche Authentik-uid
-- binden. Löschen und Freigabelinks prüfen die uid zuerst; Einträge ohne uid (Altbestand, Import,
-- aus Tickets) bleiben über created_by (E-Mail bzw. Benutzername) erreichbar.
ALTER TABLE entries ADD COLUMN IF NOT EXISTS created_by_uid TEXT;
