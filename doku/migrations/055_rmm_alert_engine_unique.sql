-- 055_rmm_alert_engine_unique.sql — höchstens EIN offener Alarm je Überwachungs-Art und Ticket-ID
-- (Welle 4, Nachprüfung 2026-09-30; backup-engine.js, av-engine.js, lib/engine-lock.js).
--
-- Die Takte der Backup- und der Virenschutz-Überwachung und die Auswertung eines eingehenden
-- Ergebnisses (ingestIfOwn) konnten denselben Agenten gleichzeitig bewerten; beide sahen „kein
-- offener Alarm" und legten je einen an. Behoben ist das durch die gemeinsame Sperre im Code; dieser
-- Index ist die zweite Sicherung in der Datenbank (die Engines legen mit ON CONFLICT DO NOTHING an
-- und nehmen dann den vorhandenen Alarm).
--
-- Vorher: falls es schon Doppelte gibt, bleibt je (kind, ticket_external_id) der jüngste offene
-- Alarm offen, die älteren werden automatisch geschlossen — sonst ließe sich der Index nicht anlegen.
-- Nur die Arten 'backup' und 'av': andere Alarmarten haben eigene Regeln (Check-Alarme:
-- idx_alerts_live_unique aus 011).
UPDATE rmm_alerts a
   SET status = 'resolved', resolved_at = now(), resolved_by = 'auto',
       detail = a.detail || ' — geschlossen: doppelt angelegt, zusammengeführt (Migration 055)'
 WHERE a.kind IN ('backup', 'av') AND a.ticket_external_id <> ''
   AND a.status IN ('open', 'acknowledged', 'suppressed')
   AND EXISTS (
     SELECT 1 FROM rmm_alerts b
      WHERE b.kind = a.kind AND b.ticket_external_id = a.ticket_external_id
        AND b.status IN ('open', 'acknowledged', 'suppressed') AND b.id > a.id);

CREATE UNIQUE INDEX IF NOT EXISTS idx_alerts_engine_open_unique
  ON rmm_alerts (kind, ticket_external_id)
  WHERE kind IN ('backup', 'av') AND ticket_external_id <> '' AND status IN ('open', 'acknowledged', 'suppressed');
