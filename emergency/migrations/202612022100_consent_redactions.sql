-- Audit E5 (2026-12-02): Kontakte, deren Einwilligung widerrufen war und die danach gelöscht oder
-- ohne erneute Einwilligung entmarkiert wurden. Freigegebene Fassungen (Portal, PDF) schwärzen
-- deren Nummern weiter; nur eine erneute Einwilligung im Abgleich entfernt den Eintrag.
CREATE TABLE IF NOT EXISTS consent_redactions (
  customer_id INTEGER NOT NULL,
  contact_id INTEGER NOT NULL,
  source_username TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  PRIMARY KEY (customer_id, contact_id)
);
