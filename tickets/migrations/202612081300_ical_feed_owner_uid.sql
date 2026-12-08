-- Kundenkreis-Entscheidungen A2 (2026-12-08, Review Nr. 1): Kalender-Abo-Link zusätzlich an die
-- Authentik-uid des Besitzers binden. Bisher hing der Link nur am Benutzernamen; wird das Konto gelöscht
-- und der Name neu vergeben, lieferte der alte Link die Termine der NEUEN Person an die alte.
-- owner_uid wird beim Anlegen/Erneuern aus X-Authentik-Uid gesetzt. Rein additiv und nullable:
-- Altlinks ohne uid bleiben bei SCOPE_ENFORCE=off unverändert; bei "on" liefern sie keinen Termin
-- mit Kunde, bis der Besitzer selbst einen neuen Link erzeugt (der Bindung an das eigene Konto trägt).
ALTER TABLE ical_feeds ADD COLUMN owner_uid TEXT;
