-- 032_device_warranty.sql — Garantie/Ablauf am Gerät (Geräteakte, Paket T2, 2026-09-24).
--
-- Die Geräteakte-Liste soll laut Spec eine Spalte "Garantie bis" zeigen und "Garantie abgelaufen"
-- als Problem zählen. Es gab dafür noch kein Feld: general_devices kennt Identität (002) und
-- Stammdaten (001), aber kein Ablaufdatum — Garantien/Wartungsverträge lebten bisher nur als
-- freie Asset-Datensätze (Migration 015, z. B. "Wartungsvertrag") ohne festen Gerätebezug.
--
-- TEXT statt DATE, bewusst wie licenses.ablaufdatum/assets' "date"-Felder (Migration 001/015):
-- general_devices reitet mit diesem Feld auf registerRecordType()'s generischem String-CRUD-Pfad
-- (server.js) mit — der behandelt jedes Feld standardmäßig als getrimmten String und schreibt bei
-- leerer Eingabe ''. Eine echte DATE-Spalte bräuchte dort einen eigenen dateFields-Mechanismus wie
-- intFields/enumFields; TEXT mit demselben Prüfmuster (`^\d{4}-\d{2}-\d{2}$`), das
-- expiringLicenseRows/assets-routes.js schon für genau diesen Fall benutzen, ist die additive,
-- risikoarme Wahl und bleibt mit dem übrigen Datumsmuster der App konsistent.
--
-- Additiv: bestehende 124+ Geräte bleiben mit '' (kein Ablauf bekannt), kein bestehender Codepfad
-- liest die Spalte, bevor diese Änderung sie auswertet. Nur general_devices, nicht das
-- Rack-Elevation-Inventar (devices) — ein unverknüpftes Schrankgerät hat ohnehin kaum Stammdaten
-- und wird nach dem Verknüpfen (general_devices.linked_device_id) über seine general_devices-Zeile
-- geführt.
ALTER TABLE general_devices ADD COLUMN IF NOT EXISTS warranty_until TEXT NOT NULL DEFAULT '';

-- Für die "nur mit Problemen"-Filterung günstig, kostet bei leerem Feld (der Regelfall) nichts.
CREATE INDEX IF NOT EXISTS idx_general_devices_warranty ON general_devices (warranty_until) WHERE warranty_until <> '';
