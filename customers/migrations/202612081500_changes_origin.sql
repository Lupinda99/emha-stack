-- Herkunft eines Protokolleintrags nach einer Zusammenführung (Durchklick 2026-12-08, F1).
-- Beim Zusammenführen wandert das Protokoll der Quelle in die Akte des Ziels. Ohne Herkunft ließ sich danach nicht
-- mehr sagen, welche Einträge aus der Quelle stammen: ein Konto mit Kundenkreis sah in der Akte des Ziels frühere
-- Namen einer Quelle außerhalb seines Kreises („Kunde angelegt: …“, Umbenennungen mit altem Wert).
-- origin_customer_id: Kennung des Kunden, in dessen Akte der Eintrag entstand; NULL = im heutigen Kunden entstanden.
-- Gesetzt wird sie nur beim Zusammenführen (lib/merge.js); eine Kette behält die erste Herkunft.
-- Einträge früherer Zusammenführungen bleiben NULL (für sie gilt weiter nur das Ersetzen des letzten Namens).
ALTER TABLE changes ADD COLUMN origin_customer_id TEXT;
