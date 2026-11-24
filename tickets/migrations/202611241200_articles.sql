-- Artikelstamm (2026-11-24): wiederkehrende Positionen (Hardware, Lizenzen, Pauschalen) einmal
-- pflegen und in Angeboten und Ticket-Materialien auswählen. Rein additiv. Die Auswahl KOPIERT die
-- Werte in die Position (keine Fremdschlüssel-Kopplung): eine spätere Preisänderung im Stamm
-- ändert nie ein bestehendes Angebot oder Material.
-- Preis netto in Cent (NULL = Preis offen), Steuersatz in Basispunkten (1900 = 19 %), gelöscht wird
-- nie, nur deaktiviert.
CREATE TABLE IF NOT EXISTS articles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  article_no TEXT NOT NULL COLLATE NOCASE UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  unit TEXT NOT NULL DEFAULT 'Stk',
  unit_price_cents INTEGER,
  tax_rate_bp INTEGER NOT NULL DEFAULT 1900,
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_articles_name ON articles(name COLLATE NOCASE);
