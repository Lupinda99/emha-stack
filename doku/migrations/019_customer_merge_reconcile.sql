-- 019_customer_merge_reconcile.sql — Merge-Befunde aus dem Kundenstamm nachvollziehbar machen
-- (Ops-Console-Runde 2026-09-22, Architektur Z4, Vertrag Abschnitt 1.1).
--
-- Ausgangslage: doku hängt am Kundenstamm mit `refs: []` (server.js, createCustomerSync) — führt
-- der Kundenstamm zwei Kunden zusammen, bleiben dokus Fremdschlüssel (general_devices,
-- locations, documents, assets, access_credentials, licenses …) auf der QUELLZEILE stehen. Die
-- Quellzeile wird nur inaktiv gesetzt. Bisher stand diese Information ausschließlich im
-- Containerlog und war nach einem Neustart weg.
--
-- Ab hier merkt sich doku den Befund in der Kundenzeile selbst: `merged_into_central_id` ist die
-- zentrale ID des ZIELkunden, `merge_seen_at` der Zeitpunkt, zu dem doku das bemerkt hat. Das
-- eigentliche Umhängen der Datensätze bleibt eine bewusste Handlung in der Oberfläche
-- („Datensätze von X nach Y übernehmen", mit Vorschau und Bestätigung) — hinter diesen Tabellen
-- liegen echte Kundendaten, ein Automatismus wäre hier das größere Risiko.
--
-- REIN ADDITIV: nur ADD COLUMN IF NOT EXISTS und ein partieller Index. Kein UPDATE auf
-- Fachtabellen, kein DELETE, keine Änderung bestehender Spalten, keine Änderung an 016
-- (angewendete Migrationen sind unveränderlich, Bauregel 19). Die Zeilenzahl jeder Tabelle ist
-- vor und nach dieser Migration identisch — genau das prüft die Probe auf der Wegwerf-Kopie
-- (siehe docs/plans/2026-09-22-umsetzung-doku-console.md, Abschnitt „Migrationsprobe").
ALTER TABLE customers ADD COLUMN IF NOT EXISTS merged_into_central_id TEXT;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS merge_seen_at TIMESTAMPTZ;

-- Partiell: die Spalte ist bei praktisch allen Zeilen NULL, ein vollständiger Index wäre fast
-- ausschließlich Leerraum. Gelesen wird er von GET /api/internal/reconcile (Merge-Quellen mit
-- Daten) und von der Übernahme-Vorschau in der Oberfläche.
CREATE INDEX IF NOT EXISTS idx_customers_merged_central ON customers (merged_into_central_id)
  WHERE merged_into_central_id IS NOT NULL;
