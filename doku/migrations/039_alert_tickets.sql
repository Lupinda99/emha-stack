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

-- Meldungen, die tickets gerade nicht angenommen hat (lib/alert-tickets.js): Wiederholung mit
-- Backoff, höchstens eine je externer ID; `version` zählt Ersetzungen, damit ein Wiederholungslauf
-- nie eine inzwischen neuere Meldung löscht. Verschwindet der Alarm, geht die Meldung mit.
CREATE TABLE IF NOT EXISTS rmm_ticket_outbox (
  external_id TEXT PRIMARY KEY,
  alert_id    INTEGER NOT NULL REFERENCES rmm_alerts(id) ON DELETE CASCADE,
  state       TEXT NOT NULL CHECK (state IN ('firing', 'resolved')),
  attempts    INTEGER NOT NULL DEFAULT 0,
  version     INTEGER NOT NULL DEFAULT 1,
  next_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_error  TEXT NOT NULL DEFAULT '',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ticket_outbox_due ON rmm_ticket_outbox (next_at);
