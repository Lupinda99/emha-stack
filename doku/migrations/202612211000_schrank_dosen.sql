-- Schrank: Patchen und Gebäudeverkabelung (2026-12-21).
--
-- 1. connections.cable_color: Mantelfarbe des Kabels als Wort ('' = nicht angegeben). Reine Dokumentation („das gelbe
--    Kabel"); gezeichnet wird ein Kabel weiter in der Farbe seines Zwecks (purpose). Werteliste wie
--    public/racks-patch.js COLORS.
--
-- 2. patch_outlets: was HINTEN an einem Patchfeld-Port aufgelegt ist (Gebäudeverkabelung, optional).
--    Ein Patchfeld-Port gilt als durchgehend: vorn steckt das Patchkabel (eine Zeile in connections, wie bisher),
--    hinten liegt das fest verlegte Installationskabel auf. Es endet
--      - an einer Dose (label = Bezeichnung „2.14", room = Raum/Ort als Text, location_id = Standort des Kunden), oder
--      - an einem Port eines anderen Patchfelds (peer_port_id; Strecke zwischen zwei Verteilern). Eine solche Strecke
--        steht in ZWEI Zeilen, eine je Ende (A→B und B→A), damit jede Port-Rückseite genau eine Zeile hat.
--    Höchstens eine Zeile je Port (UNIQUE port_id). Ob der Port zu einem Patchfeld gehört, prüft die Route
--    (rack-patch-routes.js) vor dem Speichern unter Sperre der Ports.
--
-- Bestand: unverändert. Vorhandene Verbindungen bleiben, was sie sind (vorn gesteckt); kein Port bekommt eine
-- Rückseite, bis sie jemand einträgt. Wer die Gebäudeverkabelung nicht nutzt, sieht nichts davon.
-- Löschen: mit dem Port (CASCADE, d. h. mit Gerät/Schrank – die Papierkorb-Nutzlast in trash.js nimmt die Zeilen mit
-- und stellt sie wieder her) und mit dem Kunden (CASCADE beim endgültigen Löschen).

ALTER TABLE connections ADD COLUMN IF NOT EXISTS cable_color TEXT NOT NULL DEFAULT ''
  CHECK (cable_color IN ('', 'blau', 'gelb', 'gruen', 'rot', 'grau', 'schwarz', 'weiss', 'orange', 'violett', 'rosa', 'braun', 'tuerkis'));

CREATE TABLE IF NOT EXISTS patch_outlets (
  id SERIAL PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  port_id INTEGER NOT NULL UNIQUE REFERENCES ports(id) ON DELETE CASCADE,
  label TEXT NOT NULL DEFAULT '' CHECK (char_length(label) <= 40),
  room TEXT NOT NULL DEFAULT '' CHECK (char_length(room) <= 120),
  location_id INTEGER REFERENCES locations(id) ON DELETE SET NULL,
  note TEXT NOT NULL DEFAULT '' CHECK (char_length(note) <= 500),
  peer_port_id INTEGER REFERENCES ports(id) ON DELETE CASCADE,
  created_by TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (peer_port_id IS NULL OR peer_port_id <> port_id),
  -- Entweder Dose (Bezeichnung) oder Strecke zu einem anderen Patchfeld, nie beides, nie nichts.
  CHECK ((peer_port_id IS NULL AND char_length(label) >= 1) OR (peer_port_id IS NOT NULL AND label = ''))
);
CREATE INDEX IF NOT EXISTS idx_patch_outlets_customer ON patch_outlets (customer_id);
CREATE INDEX IF NOT EXISTS idx_patch_outlets_peer ON patch_outlets (peer_port_id) WHERE peer_port_id IS NOT NULL;
