-- Design-Welle 5 (Nutzerentscheidung 12-18): Tickets löschen = Papierkorb. Ein gelöschtes Ticket bekommt
-- deleted_at (ms) und deleted_by; jede Leseabfrage blendet es aus (test/trash-static.test.js), bis es
-- wiederhergestellt oder endgültig gelöscht wird. Rein additiv und nullable: bestehende Tickets bleiben
-- unverändert (NULL = nicht gelöscht), ältere Programmstände lesen die Spalten einfach nicht.
--
-- ticket_trash_log: Protokoll von Löschen, Wiederherstellen und endgültigem Löschen. Ohne Fremdschlüssel
-- auf tickets, damit der Eintrag das endgültige Löschen überlebt (ticket_events gehen per CASCADE mit).
-- Nur Nummer und zentrale Kundenkennung, kein Titel (kann Personendaten tragen). Quelle für das zentrale
-- Protokoll (lib/audit-source.js).
ALTER TABLE tickets ADD COLUMN deleted_at INTEGER;
ALTER TABLE tickets ADD COLUMN deleted_by TEXT;
CREATE INDEX IF NOT EXISTS idx_tickets_deleted ON tickets(deleted_at);
CREATE TABLE IF NOT EXISTS ticket_trash_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id INTEGER NOT NULL,
  ticket_number INTEGER NOT NULL,
  customer_central_id TEXT,
  action TEXT NOT NULL CHECK (action IN ('geloescht', 'wiederhergestellt', 'endgueltig_geloescht')),
  actor TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
