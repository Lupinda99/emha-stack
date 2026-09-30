-- 058_rmm_overview_indexes.sql — Indizes für die Reiter Patching, Software und Aktivitäten
-- (rmm-overview-routes.js, lib/rmm-overview-data.js). Nur Indizes, rein additiv, mehrfach
-- ausführbar (IF NOT EXISTS). Keine Tabelle und keine Spalte ändert sich.
--
-- Wozu: der Verlauf über alle Geräte, je Kunde und je Gerät sortiert nach Zeit und liest immer nur
-- die neuesten Zeilen (LIMIT). Ohne Zeitindex hieße das bei 3000 Geräten: die ganze Tabelle lesen
-- und sortieren. Befehle: die Abfrage lässt Bestandsabfragen (Quelle inventory) und Prüfabfragen
-- (Quelle check — Virenschutz, Datensicherung) weg; sie machen den Löwenanteil der Zeilen aus und
-- gehören nicht in einen Verlauf. Die Teilindizes tragen dieselbe Bedingung und bleiben klein.
--
-- Wie in 040: die Indizes entstehen normal und sperren Schreibzugriffe auf ihre Tabelle für die
-- Dauer des Aufbaus (runMigrations() fährt jede Datei in einer Transaktion, CONCURRENTLY ist dort
-- verboten). Wer das bei einem großen Bestand nicht will, legt sie vorher von Hand mit CONCURRENTLY
-- an — IF NOT EXISTS überspringt sie dann hier.

-- Befehle: fertige Befehle nach Ende, global / je Kunde / je Agent.
CREATE INDEX IF NOT EXISTS idx_commands_feed_finished
  ON rmm_commands (finished_at DESC) WHERE finished_at IS NOT NULL AND source NOT IN ('inventory', 'check');
CREATE INDEX IF NOT EXISTS idx_commands_feed_customer
  ON rmm_commands (customer_id, finished_at DESC) WHERE finished_at IS NOT NULL AND source NOT IN ('inventory', 'check');
CREATE INDEX IF NOT EXISTS idx_commands_feed_agent
  ON rmm_commands (agent_id, finished_at DESC) WHERE finished_at IS NOT NULL AND source NOT IN ('inventory', 'check');

-- Alarme: geöffnet, bestätigt und behoben sind je ein Ereignis mit eigener Zeit.
CREATE INDEX IF NOT EXISTS idx_alerts_opened ON rmm_alerts (opened_at DESC);
CREATE INDEX IF NOT EXISTS idx_alerts_customer_opened ON rmm_alerts (customer_id, opened_at DESC);
CREATE INDEX IF NOT EXISTS idx_alerts_acknowledged ON rmm_alerts (acknowledged_at DESC) WHERE acknowledged_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_alerts_resolved ON rmm_alerts (resolved_at DESC) WHERE resolved_at IS NOT NULL;

-- Software-Update-Verlauf: global und je Gerät (je Kunde gibt es idx_swupdate_log_customer). Dazu command_id:
-- die Befehlsabfrage schließt WinGet-Aktualisierungen mit Verlaufszeile aus und schlägt je Befehl nach; ohne
-- Index wäre das ein Lauf über den ganzen Verlauf je Befehl.
CREATE INDEX IF NOT EXISTS idx_swupdate_log_created ON rmm_swupdate_log (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_swupdate_log_agent ON rmm_swupdate_log (agent_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_swupdate_log_command ON rmm_swupdate_log (command_id) WHERE command_id IS NOT NULL;

-- Doku-Verlauf je Kunde nach Zeit (bisher nur idx_audit_created global und idx_audit_customer ohne Zeit).
CREATE INDEX IF NOT EXISTS idx_audit_customer_created ON audit_log (customer_id, created_at DESC);

-- Karte „Ausgeführte Aktionen": Windows-Updates, die im Zeitraum installiert wurden.
CREATE INDEX IF NOT EXISTS idx_device_patches_installed ON rmm_device_patches (installed_at DESC) WHERE installed_at IS NOT NULL;
