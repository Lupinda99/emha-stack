-- 066_rmm_maintenance_series.sql — Wochenserien, „Patches bevorzugt ins Fenster“ und Ereignis-Marken am
-- vorhandenen Wartungsmodus (Paket G1 „Wartung-Delta“, 2026-10-02). Es bleibt bei EINER Tabelle
-- (rmm_maintenance, Migration 038): ACTIVE_SQL und DEVICE_IN_MAINTENANCE_SQL (lib/maintenance.js) sind
-- weiter die eine Wahrheit darüber, wann ein Gerät in Wartung steht.
--
-- recurrence     Serienzeile: { weekdays:[1..7], start_time:"HH:MM", duration_min, tz:"Europe/Berlin",
--                until:"JJJJ-MM-TT"|null }. Eine Zeile mit recurrence IST die Serie, sie ist selbst KEIN Fenster —
--                ACTIVE_SQL und windowsForDevices schließen sie über recurrence IS NULL aus. Ihre Spalten
--                starts_at/ends_at sind nur Buchführung (Beginn der Gültigkeit; ends_at nur wegen NOT NULL und
--                CHECK = starts_at + Dauer), sodass eine vergessene Abfrage höchstens ein Fenster lang stumm
--                schaltete, nie dauerhaft.
-- series_id      Kennung der Serie. Die Serienzeile und alle ihre konkreten Zeilen (recurrence NULL) tragen
--                dieselbe. Der Minutenjob (lib/maintenance-series.js) legt die konkreten Zeilen sieben Tage im
--                Voraus an; der Unique-Index macht das mehrfach ausführbar (zweimal laufen = dieselben Zeilen).
-- prefer_patching  „Patches bevorzugt in dieses Fenster“: die Patch-Engine (patch-engine.js) legt Installation und
--                Neustart auf den Beginn eines solchen Fensters, wenn es innerhalb der Ring-Frist liegt.
-- started_event_at / ended_event_at  Marken, damit maintenance.started/-ended (stack-events) genau einmal je
--                Fenster entstehen — der Minutenjob beansprucht den Wechsel atomar.
--
-- Rein additiv: neue Spalten (mit Vorgabe), Indizes, ein CHECK, der nur neue Zeilen betrifft. Bereits laufende oder
-- vergangene Fenster bekommen ihre Marken rückwirkend, damit sie keine nachträglichen Ereignisse auslösen.
-- Mehrfach ausführbar.

ALTER TABLE rmm_maintenance ADD COLUMN IF NOT EXISTS recurrence       JSONB;
ALTER TABLE rmm_maintenance ADD COLUMN IF NOT EXISTS series_id        UUID;
ALTER TABLE rmm_maintenance ADD COLUMN IF NOT EXISTS prefer_patching  BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE rmm_maintenance ADD COLUMN IF NOT EXISTS started_event_at TIMESTAMPTZ;
ALTER TABLE rmm_maintenance ADD COLUMN IF NOT EXISTS ended_event_at   TIMESTAMPTZ;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'rmm_maintenance_series_chk') THEN
    ALTER TABLE rmm_maintenance ADD CONSTRAINT rmm_maintenance_series_chk
      CHECK (recurrence IS NULL OR (series_id IS NOT NULL AND jsonb_typeof(recurrence) = 'object'));
  END IF;
END $$;

-- Genau eine Serienzeile je Serie.
CREATE UNIQUE INDEX IF NOT EXISTS uq_maintenance_series_master
  ON rmm_maintenance (series_id) WHERE recurrence IS NOT NULL;
-- UNIQUE (series_id, starts_at) für die konkreten Zeilen: dieselbe Serie legt denselben Beginn nie zweimal an.
CREATE UNIQUE INDEX IF NOT EXISTS uq_maintenance_series_start
  ON rmm_maintenance (series_id, starts_at) WHERE series_id IS NOT NULL AND recurrence IS NULL;
CREATE INDEX IF NOT EXISTS idx_maintenance_series ON rmm_maintenance (series_id) WHERE series_id IS NOT NULL;
-- Die Patch-Engine fragt künftige bevorzugte Fenster je Takt ab.
CREATE INDEX IF NOT EXISTS idx_maintenance_prefer
  ON rmm_maintenance (starts_at) WHERE prefer_patching AND recurrence IS NULL AND ended_at IS NULL;

-- Marken rückwirkend: was schon begonnen hat bzw. zu Ende ist, löst kein Ereignis mehr aus.
UPDATE rmm_maintenance SET started_event_at = starts_at
 WHERE recurrence IS NULL AND started_event_at IS NULL AND starts_at <= now();
UPDATE rmm_maintenance SET ended_event_at = LEAST(ends_at, COALESCE(ended_at, ends_at))
 WHERE recurrence IS NULL AND ended_event_at IS NULL AND LEAST(ends_at, COALESCE(ended_at, ends_at)) <= now();
