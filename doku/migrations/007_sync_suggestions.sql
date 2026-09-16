-- 007_sync_suggestions.sql — persistierte Doku-Vorschläge (Masterplan Kap. 54, 55, 122)
--
-- Bisher entstanden Vorschläge nur flüchtig im Import-Dialog: wer den Eingangskorb nicht öffnete,
-- sah nie, dass ein Gerät inzwischen eine andere IP hat. Jetzt erzeugt jeder Inventar-Eingang eines
-- verknüpften Agenten Vorschläge, die am Gerät liegen bleiben, bis ein Mensch entscheidet.
-- Geschrieben wird in die Dokumentation weiterhin nur durch diese Entscheidung — oder durch eine
-- Feldregel, die ein Mensch vorher ausdrücklich gesetzt hat ("künftig automatisch", Kap. 54).
--
-- site_id aus Kap. 55 heißt hier location_id (vereinbarte Abweichung vom Masterplan).
CREATE TABLE IF NOT EXISTS rmm_sync_suggestions (
  id                SERIAL PRIMARY KEY,
  customer_id       INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  location_id       INTEGER REFERENCES locations(id) ON DELETE SET NULL,
  general_device_id INTEGER NOT NULL REFERENCES general_devices(id) ON DELETE CASCADE,
  agent_id          INTEGER REFERENCES rmm_agents(id) ON DELETE SET NULL,
  upload_id         INTEGER REFERENCES rmm_inventory_uploads(id) ON DELETE SET NULL,
  field_name        TEXT NOT NULL,
  documented_value  TEXT NOT NULL DEFAULT '',
  detected_value    TEXT NOT NULL DEFAULT '',
  -- fill | conflict | append  (aus device-match.diffFields)
  kind              TEXT NOT NULL,
  -- pending | accepted | ignored | superseded  (Kap. 55)
  status            TEXT NOT NULL DEFAULT 'pending',
  detected_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  reviewed_at       TIMESTAMPTZ,
  reviewed_by       TEXT NOT NULL DEFAULT ''
);
-- "Ein neuer Agent-Wert ersetzt einen alten offenen Vorschlag desselben Feldes": genau ein
-- offener Vorschlag je Gerät und Feld.
CREATE UNIQUE INDEX IF NOT EXISTS idx_sync_pending_unique
  ON rmm_sync_suggestions (general_device_id, field_name) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_sync_customer_pending
  ON rmm_sync_suggestions (customer_id) WHERE status = 'pending';

-- "Für dieses Feld künftig automatisch übernehmen" (Kap. 54, dritte Aktion). Pro Gerät und Feld;
-- ein Eintrag mit general_device_id NULL gilt kundenweit. Nur Felder aus IMPORT_FIELDS in
-- device-match.js können hier je landen — passwort/username sind dort nicht enthalten.
CREATE TABLE IF NOT EXISTS rmm_sync_field_rules (
  id                SERIAL PRIMARY KEY,
  customer_id       INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  general_device_id INTEGER REFERENCES general_devices(id) ON DELETE CASCADE,
  field_name        TEXT NOT NULL,
  created_by        TEXT NOT NULL DEFAULT '',
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
-- UNIQUE mit NULL-fähiger Spalte greift in Postgres nicht für NULL = NULL, deshalb zwei partielle
-- Indizes: einer je Gerät, einer kundenweit.
CREATE UNIQUE INDEX IF NOT EXISTS idx_sync_rules_device
  ON rmm_sync_field_rules (customer_id, general_device_id, field_name) WHERE general_device_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_sync_rules_customer
  ON rmm_sync_field_rules (customer_id, field_name) WHERE general_device_id IS NULL;
