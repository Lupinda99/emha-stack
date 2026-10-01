-- 060_rmm_exempt.sql — Inventar-Abgleich (Paket P6, 2026-10-01): Geräte, die bewusst ohne
-- RMM-Agent bleiben, und ein Index für die Liste „Unverknüpfte Agenten".
--
-- rmm_exempt*: Im Reiter „Verwaiste Geräte" (RMM › Abgleich) kann ein Arbeitsplatz, Notebook oder
-- Server mit Begründung als „ohne Agent (begründet)" markiert werden — etwa ein Messrechner ohne
-- Netz oder ein Leihgerät. Er verschwindet dann aus der Liste und zählt in der RMM-Abdeckung als
-- „bewusst ohne" statt als Lücke. Wer und wann steht zusätzlich im Prüfprotokoll (audit_log).
-- Wird später doch ein Agent verknüpft, hebt die Verknüpfung die Markierung auf
-- (rmm-reconcile-routes.js).
--
-- Rein additiv, mehrfach ausführbar (IF NOT EXISTS). Bestehende Zeilen bekommen false/''/NULL —
-- an der Abdeckung ändert sich dadurch nichts, bis jemand ein Gerät markiert.

ALTER TABLE general_devices ADD COLUMN IF NOT EXISTS rmm_exempt        BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE general_devices ADD COLUMN IF NOT EXISTS rmm_exempt_reason TEXT    NOT NULL DEFAULT '';
ALTER TABLE general_devices ADD COLUMN IF NOT EXISTS rmm_exempt_at     TIMESTAMPTZ;

-- Ohne Begründung keine Ausnahme: die Route prüft das vorher (400), die Bedingung hält es auch für
-- jeden anderen Schreibweg fest.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'general_devices_rmm_exempt_reason') THEN
    ALTER TABLE general_devices ADD CONSTRAINT general_devices_rmm_exempt_reason
      CHECK (NOT rmm_exempt OR btrim(rmm_exempt_reason) <> '');
  END IF;
END $$;

-- „Unverknüpfte Agenten" und „Konflikte" lesen nur Agenten ohne Gerät — ein kleiner Teilindex statt
-- eines Durchlaufs über alle Agenten.
CREATE INDEX IF NOT EXISTS idx_agents_without_device
  ON rmm_agents (customer_id) WHERE general_device_id IS NULL AND status IN ('active', 'quarantined');
