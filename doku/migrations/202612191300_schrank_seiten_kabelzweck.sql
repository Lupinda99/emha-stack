-- Schrank- und Kabelverwaltung, Stufe 1 (2026-12-19): Einbauseite und Tiefe, Leistung und
-- Stromanschlüsse, Kabelzweck und Kabellänge.
--
-- Nur additiv: jede neue Spalte ist nullable oder hat einen Vorgabewert, die alte Programmversion
-- schreibt ihre Spalten unverändert weiter (sie kennt die neuen nicht und lässt sie auf der Vorgabe).
-- Alle Geräte, die es schon gibt, sitzen damit vorn ('front'), alle Verbindungen haben den leeren
-- Zweck (Anzeige „Daten"). Die Grenzen stehen zusätzlich in public/racks-model.js (LIMITS), wo die
-- Anfrage VOR dem Speichern abgelehnt wird; die CHECKs hier sind die letzte Sicherung.
--
-- Stromanschlüsse sind normale Ports mit kind = 'power' (ports.kind ist TEXT ohne CHECK, bisher
-- 'rj45' und 'sfp'); ihre Nummern zählen hinter RJ45 und SFP weiter, wie SFP hinter RJ45.

ALTER TABLE racks ADD COLUMN IF NOT EXISTS depth_mm INTEGER
  CHECK (depth_mm IS NULL OR depth_mm BETWEEN 100 AND 2000);

ALTER TABLE devices ADD COLUMN IF NOT EXISTS mount_side TEXT NOT NULL DEFAULT 'front'
  CHECK (mount_side IN ('front', 'rear'));
ALTER TABLE devices ADD COLUMN IF NOT EXISTS depth_mm INTEGER
  CHECK (depth_mm IS NULL OR depth_mm BETWEEN 10 AND 2000);
ALTER TABLE devices ADD COLUMN IF NOT EXISTS power_w INTEGER
  CHECK (power_w IS NULL OR power_w BETWEEN 0 AND 100000);
ALTER TABLE devices ADD COLUMN IF NOT EXISTS power_port_count INTEGER NOT NULL DEFAULT 0
  CHECK (power_port_count BETWEEN 0 AND 96);

-- Vorlagen tragen dieselben Werte, damit „Steckdosenleiste 8-fach" oder „Server 2 HE, 650 mm,
-- 350 W" beim Schnell-Hinzufügen komplett ankommt.
ALTER TABLE device_templates ADD COLUMN IF NOT EXISTS depth_mm INTEGER
  CHECK (depth_mm IS NULL OR depth_mm BETWEEN 10 AND 2000);
ALTER TABLE device_templates ADD COLUMN IF NOT EXISTS power_w INTEGER
  CHECK (power_w IS NULL OR power_w BETWEEN 0 AND 100000);
ALTER TABLE device_templates ADD COLUMN IF NOT EXISTS power_port_count INTEGER NOT NULL DEFAULT 0
  CHECK (power_port_count BETWEEN 0 AND 96);

ALTER TABLE connections ADD COLUMN IF NOT EXISTS purpose TEXT NOT NULL DEFAULT ''
  CHECK (purpose IN ('', 'daten', 'management', 'uplink', 'ha', 'storage', 'strom_a', 'strom_b', 'sonstiges'));
ALTER TABLE connections ADD COLUMN IF NOT EXISTS length_cm INTEGER
  CHECK (length_cm IS NULL OR length_cm BETWEEN 1 AND 100000);
