-- Schrank: Kabel direkt zu einem Gerät, das in keinem Schrank hängt (2026-12-24).
--
-- PC, Drucker, Kamera oder Access Point stecken oft ohne Patchfeld und Dose direkt am Switch. Ein solches Kabel hat nur EINEN
-- Anschluss in der Datenbank:
--   port_a_id      der Anschluss im Schrank (wie bisher)
--   port_b_id      leer – das andere Ende steckt in einem Gerät, dessen Anschlüsse niemand führt
--   end_device_id  dieses Gerät im Inventar (general_devices), falls es dort steht
--   end_name       sein Name; bei einem Inventargerät der Stand beim Stecken, angezeigt wird dessen heutiger Name. Er bleibt, wenn
--                  das Inventargerät gelöscht wird (end_device_id wird dann leer).
--   end_room       Raum/Ort als Text
-- Alles andere (VLAN, Zweck, Farbe, Länge …) gilt wie bei jedem Kabel.
--
-- Bestand: unverändert. Jedes vorhandene Kabel behält beide Anschlüsse und bekommt leere end_-Felder.

ALTER TABLE connections ALTER COLUMN port_b_id DROP NOT NULL;
ALTER TABLE connections ADD COLUMN IF NOT EXISTS end_device_id INTEGER REFERENCES general_devices(id) ON DELETE SET NULL;
ALTER TABLE connections ADD COLUMN IF NOT EXISTS end_name TEXT NOT NULL DEFAULT '' CHECK (char_length(end_name) <= 200);
ALTER TABLE connections ADD COLUMN IF NOT EXISTS end_room TEXT NOT NULL DEFAULT '' CHECK (char_length(end_room) <= 120);

-- Entweder ein zweiter Anschluss oder ein benanntes Gerät, nie beides, nie nichts.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'connections_far_end') THEN
    ALTER TABLE connections ADD CONSTRAINT connections_far_end CHECK (
      (port_b_id IS NOT NULL AND end_device_id IS NULL AND end_name = '' AND end_room = '')
      OR (port_b_id IS NULL AND end_name <> '')
    );
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_connections_end_device ON connections (end_device_id) WHERE end_device_id IS NOT NULL;
