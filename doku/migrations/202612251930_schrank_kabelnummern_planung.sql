-- Schrank: Kabelnummern und Planung (2026-12-25).
--
-- 1. connections.cable_no: die Nummer, die auf dem Etikett am Kabel steht ('' = keine). Frei wählbarer Text („107“, „K-012“), je Kunde
--    einmalig ohne Rücksicht auf Groß- und Kleinschreibung. Das prüft der Server unter Sperre der Kundenzeile (lib/cable-numbers.js); ein
--    Index ginge nur mit einer Kundenspalte, die ein Kabel nicht hat.
--    customers.cable_no_next: die nächste Nummer. Gesetzt = neue Kabel dieses Kunden bekommen sie von selbst; leer = der Kunde
--    nummeriert nicht.
--
-- 2. Geplantes: ein Gerät oder Kabel steht schon in der Doku, ist aber noch nicht eingebaut bzw. gesteckt.
--      planned        belegt seinen Platz bzw. seine Anschlüsse, zählt sonst aber nirgends als vorhanden (Strom, „Was hängt daran?“,
--                     Netzwerkplan, Gerätelisten). Ein Kabel an einem geplanten Gerät ist immer selbst geplant.
--      plan_note      für wann oder wofür („Januar“), nur am Gerät
--      plan_done_at   wann es vor Ort abgehakt wurde, plan_done_by von wem – die Planliste zeigt damit ihren Fortschritt
--
-- Bestand: unverändert. Kein Kabel bekommt eine Nummer, nichts ist geplant, bis es jemand einträgt.

ALTER TABLE connections ADD COLUMN IF NOT EXISTS cable_no TEXT NOT NULL DEFAULT '' CHECK (char_length(cable_no) <= 20);
ALTER TABLE customers ADD COLUMN IF NOT EXISTS cable_no_next TEXT CHECK (cable_no_next IS NULL OR char_length(cable_no_next) BETWEEN 1 AND 20);

ALTER TABLE connections ADD COLUMN IF NOT EXISTS planned BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE connections ADD COLUMN IF NOT EXISTS plan_done_at TIMESTAMPTZ;
ALTER TABLE connections ADD COLUMN IF NOT EXISTS plan_done_by TEXT NOT NULL DEFAULT '';

ALTER TABLE devices ADD COLUMN IF NOT EXISTS planned BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS plan_note TEXT NOT NULL DEFAULT '' CHECK (char_length(plan_note) <= 80);
ALTER TABLE devices ADD COLUMN IF NOT EXISTS plan_done_at TIMESTAMPTZ;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS plan_done_by TEXT NOT NULL DEFAULT '';
