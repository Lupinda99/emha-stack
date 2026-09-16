-- 012_soft_delete.sql — Löschen wird zu "als gelöscht markieren" (Masterplan Kap. 34)
--
-- Ein versehentlicher Klick auf "Kunde löschen" darf nicht mehr 125 Geräte samt Passwörtern
-- unwiederbringlich entfernen. Listen und Detailansichten filtern deleted_at IS NULL; ein Admin
-- kann 30 Tage lang wiederherstellen (POST /api/customers/:id/restore). Danach räumt der
-- Aufräumjob endgültig auf (retention.js) — inklusive der Anhänge auf der Platte.
--
-- Nur Kunden. Einzelne Geräte werden weiterhin hart gelöscht: sie hängen an einem Kunden, der
-- selbst geschützt ist, und ein Gerät ist in Minuten neu angelegt — ein Kunde nicht.
ALTER TABLE customers ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS deleted_by TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS idx_customers_alive ON customers (lower(name)) WHERE deleted_at IS NULL;
