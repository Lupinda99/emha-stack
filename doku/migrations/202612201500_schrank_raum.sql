-- Schrank: Räume mit mehreren Schränken nebeneinander (2026-12-20).
--
-- Ein Raum (Serverraum, Technikraum …) gehört zu einem Kunden und – wie ein Schrank – zu einem seiner Standorte.
-- Er hat eine oder mehrere Reihen (row_names, Reihe 1 = erste Zeile der Liste). Ein Schrank steht in höchstens einem
-- Raum, in einer Reihe, an einem Platz (room_pos 1 = ganz links, Blick von vorn). Schränke ohne Raum bleiben gültig
-- (alle drei Spalten NULL).
--
-- Nur additiv und ohne Datenänderung: der Bestand bleibt „ohne Raum“. Überführt wird nur auf Zuruf in der Oberfläche
-- („Schränke in einen Raum legen“), rückgängig über den Papierkorb des Raums.
--
-- Fremdschlüssel racks.room_id bewusst OHNE Löschaktion (NO ACTION): ein Raum geht nur über die Route in den
-- Papierkorb, und die nimmt vorher alle Schränke heraus (Raum, Reihe und Platz zusammen auf NULL) – ein
-- ON DELETE SET NULL ließe Reihe und Platz stehen. Beim endgültigen Löschen eines Kunden gehen Schränke und Räume
-- in derselben Anweisung (CASCADE vom Kunden), die Prüfung am Ende der Anweisung findet dann nichts mehr.
--
-- Ein Platz ist eindeutig je Raum und Reihe. Die Eindeutigkeit ist DEFERRABLE INITIALLY DEFERRED: beim Einsortieren
-- rücken die Nachbarn innerhalb einer Transaktion auf, geprüft wird beim COMMIT. Gleichzeitige Verschiebungen sperrt
-- die Route zusätzlich über FOR UPDATE auf dem Raum. Die Grenzen stehen auch in public/racks-room.js (LIMITS), wo
-- die Anfrage vorher abgelehnt wird.

CREATE TABLE IF NOT EXISTS rack_rooms (
  id SERIAL PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  location_id INTEGER REFERENCES locations(id) ON DELETE SET NULL,
  name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  notes TEXT NOT NULL DEFAULT '' CHECK (char_length(notes) <= 4000),
  row_names TEXT[] NOT NULL DEFAULT ARRAY['Reihe 1']::TEXT[]
    CHECK (cardinality(row_names) BETWEEN 1 AND 12),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_rack_rooms_customer ON rack_rooms (customer_id);
CREATE INDEX IF NOT EXISTS idx_rack_rooms_location ON rack_rooms (location_id);

ALTER TABLE racks ADD COLUMN IF NOT EXISTS room_id INTEGER REFERENCES rack_rooms(id);
ALTER TABLE racks ADD COLUMN IF NOT EXISTS room_row INTEGER CHECK (room_row IS NULL OR room_row BETWEEN 1 AND 12);
ALTER TABLE racks ADD COLUMN IF NOT EXISTS room_pos INTEGER CHECK (room_pos IS NULL OR room_pos BETWEEN 1 AND 200);
CREATE INDEX IF NOT EXISTS idx_racks_room ON racks (room_id) WHERE room_id IS NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'racks_room_place_complete') THEN
    ALTER TABLE racks ADD CONSTRAINT racks_room_place_complete
      CHECK (room_id IS NULL OR (room_row IS NOT NULL AND room_pos IS NOT NULL));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'racks_room_slot_key') THEN
    ALTER TABLE racks ADD CONSTRAINT racks_room_slot_key
      UNIQUE (room_id, room_row, room_pos) DEFERRABLE INITIALLY DEFERRED;
  END IF;
END $$;
