-- 061_auto_vorgaenge.sql — Paket P7 auto-vorgaenge (2026-10-01): „Bei Alarm ein Ticket anlegen" je
-- Check als Dreistufe statt an/aus.
--
--   inherit  Kundenvorgabe: der Kundenschalter „Automatische Vorgänge aus Störungen und Alarmen"
--            in der Kundenakte (customers, Vorgabe an) entscheidet (lib/alert-tickets.js).
--   always   immer ein Ticket, egal wie der Kunde eingestellt ist.
--   never    nie ein Ticket aus diesem Check.
--
-- Verlustfrei: an (create_ticket = true) → always, aus (false, die Vorgabe seit 039) → inherit.
-- Die alte Spalte entfällt in derselben Transaktion, damit kein Code mehr versehentlich den
-- Wahrheitswert liest (ein vergessener Zugriff fällt sofort auf statt still „immer an" zu sein).
-- (059 und 060 belegen parallele Pakete; die Datei ist von ihnen unabhängig.)

ALTER TABLE rmm_checks ADD COLUMN IF NOT EXISTS ticket_mode TEXT NOT NULL DEFAULT 'inherit';

UPDATE rmm_checks SET ticket_mode = CASE WHEN create_ticket THEN 'always' ELSE 'inherit' END;

ALTER TABLE rmm_checks ADD CONSTRAINT rmm_checks_ticket_mode_check CHECK (ticket_mode IN ('inherit', 'always', 'never'));

ALTER TABLE rmm_checks DROP COLUMN create_ticket;
