-- 047_ticket_outbox_stale.sql — Alarm ↔ Ticket (Re-Audit R1, Paket S4, Befund N8).
--
-- „Zustand seit über 24 h unbekannt → geschlossen" ist keine Erholung: doku meldet dafür an tickets
-- den neuen Zustand 'stale' (nur interne Notiz, kein Auto-Lösen). Die Wiederholungs-Warteschlange
-- muss ihn halten können. Nur die CHECK-Bedingung wird erweitert; vorhandene Zeilen bleiben gültig.
ALTER TABLE rmm_ticket_outbox DROP CONSTRAINT IF EXISTS rmm_ticket_outbox_state_check;
ALTER TABLE rmm_ticket_outbox ADD CONSTRAINT rmm_ticket_outbox_state_check CHECK (state IN ('firing', 'resolved', 'stale'));
