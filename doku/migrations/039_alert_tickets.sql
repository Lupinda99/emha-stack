-- 039_alert_tickets.sql — RMM-Alarm → Ticket (Tiefe-Runde, Paket alarm-ticket; Audit A2 R1).
--
-- Auto-Regel je Check (Vorgabe aus: bestehende Checks verhalten sich unverändert) und der
-- Rückverweis vom Alarm auf das Ticket, das tickets dazu gemeldet hat (Nummer + Link). Ein Ticket
-- entsteht in tickets (POST /api/internal/alerts); hier steht nur, welches.
--
-- Bewusst 039, nicht 038: 038 belegt der parallele Zweig feat/rmm-tiefe (Arbeitsliste/Wartung).
-- Rein additiv; keine bestehende Zeile wird verändert.
ALTER TABLE rmm_checks ADD COLUMN IF NOT EXISTS create_ticket BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE rmm_alerts ADD COLUMN IF NOT EXISTS ticket_label TEXT NOT NULL DEFAULT '';
ALTER TABLE rmm_alerts ADD COLUMN IF NOT EXISTS ticket_url   TEXT NOT NULL DEFAULT '';
