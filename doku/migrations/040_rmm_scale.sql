-- 040_rmm_scale.sql — Datenbank für 3.000 Geräte (Tiefe-Audit A8, P0-1 und Szenario 19) und
-- ein aktiver Agent je Gerät (P0-4).
--
-- Warum ohne CREATE INDEX CONCURRENTLY: runMigrations() in server.js fährt jede Datei in genau
-- einer Transaktion (Schemaänderung + Eintrag in schema_migrations, alles oder nichts), und
-- CONCURRENTLY ist in einer Transaktion verboten. Die Indizes entstehen deshalb normal und sperren
-- Schreibzugriffe auf ihre Tabelle für die Dauer des Aufbaus. Gemessen auf der Wegwerf-Kopie mit
-- 864.000 Befehlen, 2,6 Mio. Messwerten und 24.000 Inventaren: 5,4 s für die ganze Datei; beim
-- heutigen Bestand (Demo-Daten) Millisekunden. Wer das bei einem großen Bestand
-- nicht will, legt die Indizes vorher von Hand mit CONCURRENTLY an — IF NOT EXISTS überspringt sie
-- dann hier.

-- --- Befehle -------------------------------------------------------------------------------------
-- Poll-Aufräumen, expireStaleCommands, Neustart-Bremse: nur offene Befehle, klein und heiß.
CREATE INDEX IF NOT EXISTS idx_commands_open
  ON rmm_commands (agent_id) WHERE status IN ('queued', 'delivered', 'running');
CREATE INDEX IF NOT EXISTS idx_commands_type_open
  ON rmm_commands (type) WHERE status IN ('queued', 'delivered', 'running');
-- Befehlsverlauf je Agent und „letztes Prüfskript-Ergebnis" (Audit nur bei Statuswechsel).
CREATE INDEX IF NOT EXISTS idx_commands_agent
  ON rmm_commands (agent_id, created_at DESC);
-- Aufbewahrung (stündlich): Löschen nach created_at, Leeren der Werkzeug-Ergebnisse. BRIN ist bei
-- einer Tabelle, die in Zeitreihenfolge wächst, ein paar hundert KB statt eines B-Baums über
-- 26 Mio. Zeilen.
CREATE INDEX IF NOT EXISTS idx_commands_created_brin
  ON rmm_commands USING brin (created_at);
CREATE INDEX IF NOT EXISTS idx_commands_result
  ON rmm_commands (created_at) WHERE result IS NOT NULL;

-- --- Messwerte -----------------------------------------------------------------------------------
-- Verdichtung (nur die letzten Stunden) und Aufbewahrung: ohne diesen Index las die stündliche
-- Verdichtung die ganze Tabelle (Wegwerf-DB, 3 Tage: 23 s, 1,4 Mio. Puffer).
CREATE INDEX IF NOT EXISTS idx_metrics_collected_brin
  ON rmm_device_metrics USING brin (collected_at) WITH (pages_per_range = 32);
-- Eingangszeit wächst mit der Einfügereihenfolge: darüber findet die Verdichtung die (Gerät,
-- Stunde)-Paare, zu denen seit den letzten Läufen etwas angekommen ist — auch nachgereichte.
CREATE INDEX IF NOT EXISTS idx_metrics_received_brin
  ON rmm_device_metrics USING brin (received_at) WITH (pages_per_range = 32);

-- Stundenwerte: Spitzen und alle Laufwerke (bisher nur C:), dazu BRIN für Tagesverdichtung und
-- Aufbewahrung.
ALTER TABLE rmm_device_metrics_hourly ADD COLUMN IF NOT EXISTS cpu_max   REAL;
ALTER TABLE rmm_device_metrics_hourly ADD COLUMN IF NOT EXISTS mem_max   REAL;
-- {"C:": 12.5, "D:": 71.0} — kleinster freier Anteil in Prozent je Laufwerk in dieser Stunde.
ALTER TABLE rmm_device_metrics_hourly ADD COLUMN IF NOT EXISTS disks_min JSONB;
CREATE INDEX IF NOT EXISTS idx_metrics_hourly_brin
  ON rmm_device_metrics_hourly USING brin (hour);

-- Tageswerte (Roh → Stunde → Tag). Tag in deutscher Ortszeit.
CREATE TABLE IF NOT EXISTS rmm_device_metrics_daily (
  general_device_id INTEGER NOT NULL REFERENCES general_devices(id) ON DELETE CASCADE,
  day               DATE NOT NULL,
  cpu_avg           REAL,
  cpu_max           REAL,
  mem_avg           REAL,
  mem_max           REAL,
  disk_c_free_min   REAL,
  disks_min         JSONB,
  samples           INTEGER NOT NULL,
  PRIMARY KEY (general_device_id, day)
);
GRANT SELECT, INSERT, UPDATE, DELETE ON rmm_device_metrics_daily TO doku;

-- --- Inventar-Eingang ----------------------------------------------------------------------------
-- Neuer Status 'superseded': ein neueres Inventar desselben Agenten ist da. Die Spalte hat keinen
-- CHECK (003_agent_ingest.sql), es braucht also keine Schemaänderung — nur die Bereinigung.
CREATE INDEX IF NOT EXISTS idx_uploads_agent
  ON rmm_inventory_uploads (agent_id, received_at DESC);
CREATE INDEX IF NOT EXISTS idx_uploads_status_received
  ON rmm_inventory_uploads (status, received_at);
-- Altbestand: je Agent bleibt der neueste offene Eingang offen, ältere offene werden ersetzt.
-- Nichts wird hier gelöscht; die Aufbewahrung entfernt ersetzte Eingänge nach 7 Tagen.
UPDATE rmm_inventory_uploads u
   SET status = 'superseded', reviewed_at = now(), reviewed_by = 'Migration 040'
 WHERE u.status = 'pending' AND u.agent_id IS NOT NULL
   AND EXISTS (SELECT 1 FROM rmm_inventory_uploads n
                WHERE n.agent_id = u.agent_id AND n.status = 'pending'
                  AND (n.received_at, n.id) > (u.received_at, u.id));

-- --- Ein aktiver Agent je Gerät (P0-4) -----------------------------------------------------------
-- Wo ein Agent hätte verknüpft werden sollen, das Gerät aber schon einen aktiven hat, steht das
-- Gerät hier statt in general_device_id. Die Lebenszyklus-Ansicht zeigt beide als Dublette.
ALTER TABLE rmm_agents ADD COLUMN IF NOT EXISTS link_conflict_device_id INTEGER REFERENCES general_devices(id) ON DELETE SET NULL;
ALTER TABLE rmm_agents ADD COLUMN IF NOT EXISTS link_conflict_at TIMESTAMPTZ;

-- Bereinigung vor dem Index: hängen heute mehrere aktive/quarantänierte Agenten am selben Gerät,
-- bleibt einer verknüpft: aktive vor Quarantäne, dann der zuletzt gesehene. Die übrigen verlieren die Verknüpfung (Status und
-- Credential bleiben unverändert — nichts wird gesperrt) und stehen mit dem Gerät als Konflikt in
-- der Dublettenliste. Jede Lösung bekommt einen Audit-Eintrag.
WITH ranked AS (
  SELECT id, row_number() OVER (
           PARTITION BY general_device_id
           ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'quarantined' THEN 1 ELSE 2 END,
                    COALESCE(last_heartbeat_at, last_seen_at, enrolled_at) DESC NULLS LAST, id DESC) AS rn
    FROM rmm_agents
   WHERE status IN ('active', 'quarantined') AND general_device_id IS NOT NULL
), moved AS (
  UPDATE rmm_agents a
     SET link_conflict_device_id = a.general_device_id, link_conflict_at = now(), general_device_id = NULL
    FROM ranked r
   WHERE r.id = a.id AND r.rn > 1
  RETURNING a.id, a.customer_id, a.hostname, a.link_conflict_device_id
)
INSERT INTO audit_log (customer_id, entity_type, entity_name, action, detail, actor, agent_id, device_id)
SELECT customer_id, 'rmm_agents', hostname, 'unlinked',
       'Migration 040: zweiter aktiver Agent am selben Gerät — Zuordnung gelöst, steht unter Agent-Lebenszyklus › Dubletten',
       'system', id, link_conflict_device_id
  FROM moved;

CREATE UNIQUE INDEX IF NOT EXISTS uq_agents_one_active_per_device
  ON rmm_agents (general_device_id)
  WHERE status IN ('active', 'quarantined') AND general_device_id IS NOT NULL;
