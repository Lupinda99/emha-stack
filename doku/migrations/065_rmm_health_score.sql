-- 065_rmm_health_score.sql — Gesundheitsscore je Gerät und Kunde (Paket D1, 2026-10-01).
-- (063 und 064 belegen parallele Pakete; diese Datei ist von ihnen unabhängig.)
--
-- rmm_health_daily: ein Wert 0–100 je Agent und Tag (Tag in deutscher Ortszeit) mit den Gründen der
--   Abzüge als JSON-Liste [{ key, points, text }] (lib/health-score.js). Geschrieben vom Tagesjob
--   (05:30, beim ersten Start des Tages nachgeholt, lib/health-score-store.js); ein zweiter Lauf am
--   selben Tag überschreibt die Zeile (ON CONFLICT), daher idempotent. Die Geräteseite rechnet
--   zusätzlich live; der Verlauf (30 Tage) und die Unterschreitung der Schwelle 60
--   (Ereignis device.health_dropped, einmal je Unterschreitung) lesen diese Tabelle.
-- rmm_health_customer_daily: Mittel der aktiven, nicht ausgenommenen Geräte eines Kunden je Tag und
--   die Zahl der Geräte, über die gemittelt wurde. Ein Kunde ohne solche Geräte bekommt keine Zeile.
--
-- Aufbewahrung 400 Tage (retention.js). Rein additiv, mehrfach ausführbar (IF NOT EXISTS).

CREATE TABLE IF NOT EXISTS rmm_health_daily (
  agent_id     INTEGER NOT NULL REFERENCES rmm_agents(id) ON DELETE CASCADE,
  day          DATE NOT NULL,
  score        SMALLINT NOT NULL CHECK (score BETWEEN 0 AND 100),
  reasons_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (agent_id, day)
);
-- Lagebild und Aufbewahrung lesen nach Tag über alle Agenten.
CREATE INDEX IF NOT EXISTS idx_health_daily_day ON rmm_health_daily (day);

CREATE TABLE IF NOT EXISTS rmm_health_customer_daily (
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  day         DATE NOT NULL,
  score       SMALLINT NOT NULL CHECK (score BETWEEN 0 AND 100),
  devices     INTEGER NOT NULL CHECK (devices > 0),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (customer_id, day)
);
CREATE INDEX IF NOT EXISTS idx_health_customer_daily_day ON rmm_health_customer_daily (day);

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'doku') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON rmm_health_daily, rmm_health_customer_daily TO doku;
  END IF;
END $$;
