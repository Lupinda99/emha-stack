-- Schrank- und Kabelverwaltung, Stufe 2 (2026-12-19): Modellbibliothek.
--
-- Ein Gerät im Schrank und eine Gerätevorlage können auf ein Modell der eingebauten Bibliothek
-- (public/racks-library.js) verweisen. Das Modell liefert nur das Raster der Ports (wo sitzt welcher
-- Port auf Front/Rückseite); Höhe, Tiefe und Portanzahlen bleiben die Werte des Geräts.
--
-- Nur additiv: eine nullable Spalte je Tabelle, die alte Programmversion kennt sie nicht und lässt
-- sie leer (= kein Modell, Ersatzraster aus der Portanzahl). Die Kennung wird im Code gegen die
-- Bibliothek geprüft, bevor sie gespeichert wird; der CHECK hier ist nur die letzte Sicherung gegen
-- Müll (Kleinbuchstaben, Ziffern, Bindestrich).

ALTER TABLE devices ADD COLUMN IF NOT EXISTS library_model TEXT
  CHECK (library_model IS NULL OR library_model ~ '^[a-z0-9][a-z0-9-]{0,63}$');

ALTER TABLE device_templates ADD COLUMN IF NOT EXISTS library_model TEXT
  CHECK (library_model IS NULL OR library_model ~ '^[a-z0-9][a-z0-9-]{0,63}$');
