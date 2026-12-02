-- Audit C21 (2026-12-03): API-Schlüssel zusätzlich an die Authentik-uid des Besitzers binden.
-- Bisher hing ein Schlüssel nur am Benutzernamen; wird das Konto gelöscht und der Name neu vergeben,
-- galt der alte Schlüssel für das neue Konto. owner_uid wird beim Anlegen aus X-Authentik-Uid gesetzt.
-- Rein additiv und nullable: Altschlüssel ohne uid gelten wie bisher und bekommen die uid beim
-- nächsten erfolgreichen Abgleich mit settings (/api/internal/user-security) nachgetragen.
ALTER TABLE api_keys ADD COLUMN owner_uid TEXT;
