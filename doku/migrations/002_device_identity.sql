-- 002_device_identity.sql — stabile Geräteidentität (Masterplan Kap. 13, 52, 53)
--
-- Der Grund für diese Migration ist ein konkreter, reproduzierter Fehler: ein zweiter Importlauf
-- legt vorhandene Geräte erneut an. Die Ursache ist nicht das Matching, sondern die Datenlage —
-- general_devices kannte bisher nur name, ip_adresse und mac_adresse. Nach der Gewichtung in
-- Kap. 52 ist die MAC ein *mittleres* und der Hostname ein *schwaches* Signal: eine getauschte
-- Netzwerkkarte oder eine Umbenennung reicht, damit dasselbe Gerät als neues gilt.
--
-- Die vier Felder unten sind die starken Signale aus Kap. 52. Sie überleben Umbenennung,
-- Hardwaretausch (bis auf den Mainboardwechsel) und Neuinstallation — machine_guid überlebt
-- eine Neuinstallation allerdings NICHT, deshalb stehen mehrere nebeneinander statt eines
-- einzelnen "richtigen" Schlüssels.
--
-- Additiv und rückwärtskompatibel: die 124 bestehenden Geräte bekommen leere Werte und verhalten
-- sich exakt wie bisher. Gefüllt werden die Felder erst, wenn der Collector das erste Mal über ein
-- Gerät läuft — ab dann wird es sicher wiedererkannt. Kein bestehender Codepfad liest diese
-- Spalten, bevor device-match.js sie in derselben Änderung auswertet.

ALTER TABLE general_devices ADD COLUMN IF NOT EXISTS machine_guid   TEXT NOT NULL DEFAULT '';
ALTER TABLE general_devices ADD COLUMN IF NOT EXISTS smbios_uuid    TEXT NOT NULL DEFAULT '';
ALTER TABLE general_devices ADD COLUMN IF NOT EXISTS serial         TEXT NOT NULL DEFAULT '';
ALTER TABLE general_devices ADD COLUMN IF NOT EXISTS ad_object_guid TEXT NOT NULL DEFAULT '';

-- Woher der letzte automatische Datenstand kam und wann. Nicht für das Matching, sondern damit im
-- UI sichtbar ist, ob ein Gerät überhaupt schon einmal von einem Collector gesehen wurde — und
-- damit "seit 90 Tagen nicht mehr gesehen" später ohne neue Tabelle beantwortbar ist.
ALTER TABLE general_devices ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ;
ALTER TABLE general_devices ADD COLUMN IF NOT EXISTS last_source  TEXT NOT NULL DEFAULT '';

-- Partielle Indizes: der weitaus größte Teil des Bestands hat diese Felder auf '' stehen und soll
-- den Index gar nicht erst belegen. Gleichzeitig verhindert die Bedingung, dass ein Lookup auf ''
-- (also "unbekannt") überhaupt einen Treffer liefern kann — leer darf nie als Identität zählen.
CREATE INDEX IF NOT EXISTS idx_gd_machine_guid   ON general_devices (customer_id, machine_guid)   WHERE machine_guid <> '';
CREATE INDEX IF NOT EXISTS idx_gd_smbios_uuid    ON general_devices (customer_id, smbios_uuid)    WHERE smbios_uuid <> '';
CREATE INDEX IF NOT EXISTS idx_gd_serial         ON general_devices (customer_id, serial)         WHERE serial <> '';
CREATE INDEX IF NOT EXISTS idx_gd_ad_object_guid ON general_devices (customer_id, ad_object_guid) WHERE ad_object_guid <> '';
