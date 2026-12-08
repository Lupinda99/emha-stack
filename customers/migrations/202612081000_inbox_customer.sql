-- Glocke (Posteingang) hält den Kundenkreis ein (Befund O5, 2026-12-08).
-- customer_id: zentrale Kundenkennung der Meldung (NULL = Meldung ohne Kunden).
-- scoped: 1 = Zeile wurde mit dem Vertrag „settings gibt customerId mit" geschrieben; nur dann heißt
-- customer_id NULL wirklich „ohne Kunden". Alte Zeilen bleiben 0 und sind für beschränkte Konten
-- unsichtbar (Aufbewahrung 90 Tage, lib/console/inbox.js).
ALTER TABLE inbox_items ADD COLUMN customer_id TEXT;
ALTER TABLE inbox_items ADD COLUMN scoped INTEGER NOT NULL DEFAULT 0;
