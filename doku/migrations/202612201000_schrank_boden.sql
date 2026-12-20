-- Schrank: Fachböden mit Tischgeräten (2026-12-20).
--
-- Ein Fachboden ist ein Schrankgerät mit einem Bibliotheksmodell der Art „fachboden" (public/racks-library.js);
-- er belegt seine HE wie bisher. Ein Tischgerät (FRITZ!Box, kleine NAS, Tower-USV …) steht auf einem Boden:
--   devices.shelf_id    → der Boden (ein Gerät desselben Schranks), NULL = normales Schrankgerät
--   devices.shelf_x_mm  → Abstand der linken Gerätekante von der linken Kante der Nutzbreite (Blick von vorn)
--   devices.width_mm, devices.height_mm → eigene Maße (Tiefe steht schon in depth_mm); fehlen sie, gelten die
--                         Maße des Bibliotheksmodells
-- position_u und mount_side eines Tischgeräts sind die des Bodens (die Route hält sie gleich), es belegt
-- selbst keine HE — jede HE-Prüfung schließt `shelf_id IS NOT NULL` aus.
--
-- Nur additiv: alle Spalten nullable, Bestand bleibt unverändert (kein Gerät steht auf einem Boden). Die alte
-- Programmversion kennt die Spalten nicht und lässt sie leer. Der Fremdschlüssel ist bewusst ohne CASCADE:
-- ein Boden mit Geräten lässt sich nicht still löschen (die Route legt zuerst die Geräte in den Papierkorb);
-- beim Löschen des ganzen Schranks gehen Boden und Geräte in derselben Anweisung, das ist erlaubt.
-- Die Grenzen stehen zusätzlich in public/racks-shelf.js (LIMITS), wo die Anfrage vorher abgelehnt wird.

ALTER TABLE devices ADD COLUMN IF NOT EXISTS shelf_id INTEGER REFERENCES devices(id);
ALTER TABLE devices ADD COLUMN IF NOT EXISTS shelf_x_mm INTEGER
  CHECK (shelf_x_mm IS NULL OR shelf_x_mm BETWEEN 0 AND 2000);
ALTER TABLE devices ADD COLUMN IF NOT EXISTS width_mm INTEGER
  CHECK (width_mm IS NULL OR width_mm BETWEEN 10 AND 2000);
ALTER TABLE devices ADD COLUMN IF NOT EXISTS height_mm INTEGER
  CHECK (height_mm IS NULL OR height_mm BETWEEN 5 AND 2000);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'devices_shelf_not_self') THEN
    ALTER TABLE devices ADD CONSTRAINT devices_shelf_not_self CHECK (shelf_id IS NULL OR shelf_id <> id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'devices_shelf_has_x') THEN
    ALTER TABLE devices ADD CONSTRAINT devices_shelf_has_x CHECK (shelf_id IS NULL OR shelf_x_mm IS NOT NULL);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_devices_shelf ON devices (shelf_id) WHERE shelf_id IS NOT NULL;
