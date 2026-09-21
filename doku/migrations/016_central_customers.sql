-- 016_central_customers.sql — Anbindung an den zentralen Kundenstamm (customers.<domain>) +
-- Erneuerungs-Erinnerung für Zugangsdaten (Auftrag 2026-09-21, Design siehe
-- docs/superpowers/specs/2026-09-21-kundenstamm-design.md, docs/module/customers.md).
--
-- Nur ADD COLUMN — wie 014/015 auf einer Datenbank mit echten Kundendaten. doku bleibt Cache: die
-- fünf Sync-Spalten sind exakt die, die lib/customers-sync.js' pgAdapter erwartet
-- (central_id/number/active/central_version); Fremdschlüssel (general_devices.customer_id usw.)
-- zeigen weiterhin auf customers.id und bleiben unverändert — ein Merge im Kundenstamm remappt sie
-- in doku NICHT automatisch (server.js pgAdapter(..., { refs: [] })), weil ein automatisches
-- Zusammenführen von IT-Dokumentation (Geräte, Zugangsdaten, Lizenzen) zweier Kunden ohne
-- menschliche Prüfung bei echten Kundendaten das größere Risiko ist als eine Zeile, die von Hand
-- nachgezogen werden muss.
ALTER TABLE customers ADD COLUMN IF NOT EXISTS central_id TEXT UNIQUE;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS number TEXT;
-- DEFAULT TRUE: jede bestehende Zeile gilt bis zum ersten Abgleich als aktiv — sonst verschwände
-- die gesamte vorhandene Kundenliste optisch, bevor die Übernahme (adopt()) überhaupt gelaufen ist.
ALTER TABLE customers ADD COLUMN IF NOT EXISTS active BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS central_version INTEGER;

-- Erneuerungs-Erinnerung für Zugangsdaten: "alle n Tage neu vergeben" statt eines festen
-- Ablaufdatums (das für Passwörter, anders als Lizenzen und Zertifikate, selten bekannt ist) —
-- last_rotated_at (oder ersatzweise created_at, wenn noch nie rotiert wurde) plus
-- rotation_interval_days ergibt das nächste Fälligkeitsdatum, das GET /api/ablauf einsammelt.
ALTER TABLE access_credentials ADD COLUMN IF NOT EXISTS rotation_interval_days INTEGER;
ALTER TABLE access_credentials ADD COLUMN IF NOT EXISTS last_rotated_at TIMESTAMPTZ;
