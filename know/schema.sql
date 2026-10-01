-- Anzeigenamen der Autoren: created_by/changed_by speichern die Kennung (E-Mail bzw. Benutzername).
-- Den Namen liefert Authentik nur im Kopf der jeweiligen Anfrage, deshalb merkt sich know ihn beim
-- Öffnen der App (/api/me). Unbekannte Kennungen werden weiter so angezeigt, wie sie gespeichert sind.
CREATE TABLE IF NOT EXISTS people (
  key TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS entries (
  id SERIAL PRIMARY KEY,
  title TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'Sonstiges',
  tags TEXT[] NOT NULL DEFAULT '{}',
  context TEXT NOT NULL DEFAULT '',
  solution_steps JSONB NOT NULL DEFAULT '[]',
  raw_input TEXT NOT NULL,
  pinned BOOLEAN NOT NULL DEFAULT false,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  search_text TEXT GENERATED ALWAYS AS (
    title || ' ' || category || ' ' || context
  ) STORED
);

-- "Zuletzt geprüft" (2026-09-12) -- lets staff mark an entry as still-accurate; with no value it's
-- simply "never verified", not a false "verified at creation time" default.
ALTER TABLE entries ADD COLUMN IF NOT EXISTS last_verified_at TIMESTAMPTZ;
-- Wer zuletzt geprüft hat (2026-09-16, Review-Zyklus-Ausbau) -- vorher nur "wann", nicht "von wem".
ALTER TABLE entries ADD COLUMN IF NOT EXISTS last_verified_by TEXT;

-- Mandantenfähigkeit light (2026-09-16): "visibility" ist intern/kunde/alle (siehe VISIBILITIES in
-- server.js), "customer" ein reines Freitextfeld mit Autocomplete aus vorhandenen Werten im
-- Frontend -- KEINE Anbindung an doku, absichtlich getrennt gehalten. Nur bei visibility='kunde'
-- gefüllt, sonst leer (siehe Validierung in server.js).
ALTER TABLE entries ADD COLUMN IF NOT EXISTS visibility TEXT NOT NULL DEFAULT 'intern';
ALTER TABLE entries ADD COLUMN IF NOT EXISTS customer TEXT NOT NULL DEFAULT '';

-- Verknüpfung zum zentralen Kundenstamm (2026-09-21, docs/superpowers/plans/
-- 2026-09-21-kundenstamm-integration-auftrag.md, Variante B): know bleibt bei einem reinen
-- Freitext-Kundennamen (siehe `customer` oben, KEINE lokale Kundentabelle/Kopie von
-- customers/client/customers-sync.js), bekommt aber zusätzlich die central_id aus dem
-- Kundenstamm-Dienst, wenn beim Anlegen/Bearbeiten aus dem Auswahlfeld (statt Freitext) gewählt
-- wurde. NULL bleibt für jeden Eintrag, der nie mit dem Kundenstamm abgeglichen wurde -- rein
-- additiv, keine bestehende Spalte/Zeile wird angefasst.
ALTER TABLE entries ADD COLUMN IF NOT EXISTS customer_central_id TEXT;
CREATE INDEX IF NOT EXISTS idx_entries_customer_central_id ON entries (customer_central_id) WHERE customer_central_id IS NOT NULL;

-- Eintragsvorlagen (2026-09-16, siehe lib/templates.js): steuert nur Feldbeschriftung/Darstellung
-- (z.B. Checkliste statt nummerierter Liste) und das Zielschema für den KI-Strukturierer -- das
-- gespeicherte Feldschema selbst bleibt für alle Vorlagen gleich.
ALTER TABLE entries ADD COLUMN IF NOT EXISTS template TEXT NOT NULL DEFAULT 'stoerung_loesung';

-- Herkunft aus einem Ticket (Ausbau-Runde 2026-09-24 "Rückverweise"): POST
-- /api/internal/entries/from-ticket (siehe server.js, lib/ticketEntry.js) trug die Ticketnummer
-- bisher nur in created_by ein ("... (Ticket <Nr>)"), die Ticket-URL ging komplett verloren --
-- die Detailansicht konnte "Entstanden aus Ticket" nie verlinken. Rein additiv: Altbestand (vor
-- diesem Feld angelegte Einträge, und jeder Eintrag, der nicht aus einem Ticket entstand) bleibt
-- NULL, die Oberfläche zeigt den Hinweis nur, wenn beides gesetzt ist.
ALTER TABLE entries ADD COLUMN IF NOT EXISTS ticket_number TEXT;
ALTER TABLE entries ADD COLUMN IF NOT EXISTS ticket_url TEXT;

CREATE INDEX IF NOT EXISTS idx_entries_search_trgm ON entries USING gin (search_text gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_entries_category ON entries (category);
CREATE INDEX IF NOT EXISTS idx_entries_tags ON entries USING gin (tags);
CREATE INDEX IF NOT EXISTS idx_entries_pinned ON entries (pinned);
CREATE INDEX IF NOT EXISTS idx_entries_visibility ON entries (visibility);
CREATE INDEX IF NOT EXISTS idx_entries_customer ON entries (customer) WHERE customer <> '';

-- solution_steps ist JSONB ("["Schritt 1", "Schritt 2"]") -- ::text würde die JSON-Syntax
-- (Anführungszeichen, \n-Escapes) mit in Suchindex UND in die ts_headline-Ausschnitte in server.js
-- durchschleifen (live so gesehen: Snippets mit rohen \n/\"-Zeichen). Dieser Helfer verbindet die
-- Schritte stattdessen zu sauberem Fließtext, von beiden Stellen genutzt.
CREATE OR REPLACE FUNCTION jsonb_text_array_join(arr JSONB, sep TEXT DEFAULT ' ') RETURNS TEXT AS $$
  SELECT string_agg(value, sep) FROM jsonb_array_elements_text(coalesce(arr, '[]'::jsonb));
$$ LANGUAGE sql IMMUTABLE;

-- Richtige Volltextsuche (2026-09-16) neben dem bisherigen Trigram-Index: gewichtet Titel am
-- staerksten, dann Tags, dann Problem/Loesung, dann Kategorie/Kunde. Kein GENERATED-Spalte:
-- to_tsvector(regconfig, text) ist STABLE, keine IMMUTABLE Funktion (die Textsuchekonfiguration
-- koennte sich theoretisch aendern) -- Postgres verweigert das als Generierungsausdruck
-- ("generation expression is not immutable"). Trigger statt dessen.
ALTER TABLE entries ADD COLUMN IF NOT EXISTS search_tsv tsvector;

CREATE OR REPLACE FUNCTION entries_search_tsv_update() RETURNS trigger AS $$
BEGIN
  NEW.search_tsv :=
    setweight(to_tsvector('german', coalesce(NEW.title, '')), 'A') ||
    setweight(to_tsvector('german', coalesce(array_to_string(NEW.tags, ' '), '')), 'B') ||
    setweight(to_tsvector('german', coalesce(NEW.context, '') || ' ' || coalesce(jsonb_text_array_join(NEW.solution_steps), '')), 'C') ||
    setweight(to_tsvector('german', coalesce(NEW.category, '') || ' ' || coalesce(NEW.customer, '')), 'D');
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_entries_search_tsv ON entries;
CREATE TRIGGER trg_entries_search_tsv BEFORE INSERT OR UPDATE ON entries
  FOR EACH ROW EXECUTE FUNCTION entries_search_tsv_update();

CREATE INDEX IF NOT EXISTS idx_entries_search_tsv ON entries USING gin (search_tsv);

-- No-Op-Update stößt den Trigger für alle Zeilen an, ohne den Suchausdruck hier ein zweites Mal zu
-- duplizieren -- läuft bei jedem Start, aber bei KB-Größenordnung (nicht Millionen Zeilen) ist das
-- vernachlässigbar und macht die Spalte robust gegen künftige Änderungen an der Trigger-Funktion,
-- statt nur einmalig neue/NULL-Zeilen nachzuziehen.
UPDATE entries SET id = id;

CREATE TABLE IF NOT EXISTS attachments (
  id SERIAL PRIMARY KEY,
  entry_id INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  original_name TEXT NOT NULL,
  mime_type TEXT,
  size_bytes INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- "War das hilfreich?" feedback per entry (2026-09-12) — anonymous aggregate, not tied to a user,
-- since the point is a quality signal on the entry, not who clicked what.
CREATE TABLE IF NOT EXISTS entry_feedback (
  id SERIAL PRIMARY KEY,
  entry_id INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
  helpful BOOLEAN NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_entry_feedback_entry ON entry_feedback (entry_id);

-- Assistant question log (2026-09-12) -- lets an admin see which questions the KB has no good
-- answer for, i.e. real gaps in the knowledge base rather than guessing from memory.
CREATE TABLE IF NOT EXISTS assistant_log (
  id SERIAL PRIMARY KEY,
  question TEXT NOT NULL,
  found BOOLEAN NOT NULL,
  source_count INTEGER NOT NULL DEFAULT 0,
  asked_by TEXT,
  asked_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_assistant_log_found ON assistant_log (found);

-- Caches the AI-parsed candidate list from a bulk import (Excel/PDF/Text) by file content hash
-- (2026-09-12) -- re-uploading the exact same file (an accidental double-click, or trying again
-- after closing the preview without committing) reuses the cached result instead of spending
-- tokens on an identical AI call again.
CREATE TABLE IF NOT EXISTS import_cache (
  file_hash TEXT PRIMARY KEY,
  candidates JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- "Siehe auch"-Verknüpfungen zwischen Einträgen (2026-09-16). Eine Richtung wird gespeichert (wer
-- verlinkt hat), die Gegenseite ("Verlinkt von") wird in server.js beim Lesen automatisch aus
-- derselben Zeile abgeleitet statt einer zweiten, symmetrischen Zeile -- eine Verknüpfung, ein
-- Datensatz. Löschen eines der beiden Einträge räumt die Verknüpfung per CASCADE mit auf.
CREATE TABLE IF NOT EXISTS entry_links (
  entry_id INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
  linked_entry_id INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (entry_id, linked_entry_id),
  CHECK (entry_id <> linked_entry_id)
);
CREATE INDEX IF NOT EXISTS idx_entry_links_linked ON entry_links (linked_entry_id);

-- Versionshistorie (2026-09-16): eine Zeile pro Bearbeitung, mit dem Inhalt VOR dieser Bearbeitung
-- (nicht danach) -- changed_by/changed_at dokumentieren also "wer hat das hier geändert und
-- wann", der aktuelle Stand steht weiterhin nur in entries selbst. Server.js schreibt eine Zeile
-- direkt vor jedem PATCH/Restore (siehe snapshotVersion in server.js).
CREATE TABLE IF NOT EXISTS entry_versions (
  id SERIAL PRIMARY KEY,
  entry_id INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  tags TEXT[] NOT NULL DEFAULT '{}',
  context TEXT NOT NULL DEFAULT '',
  solution_steps JSONB NOT NULL DEFAULT '[]',
  visibility TEXT NOT NULL DEFAULT 'intern',
  customer TEXT NOT NULL DEFAULT '',
  template TEXT NOT NULL DEFAULT 'stoerung_loesung',
  changed_by TEXT,
  changed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_entry_versions_entry ON entry_versions (entry_id, changed_at DESC);

-- Prüfintervall je Kategorie (2026-09-16), Standard 12 Monate wenn keine Zeile existiert (siehe
-- server.js) -- absichtlich keine feste Kategorie-Liste/FK hier, CATEGORIES lebt in server.js und
-- eine hier fehlende Kategorie fällt einfach auf 12 zurück statt einen Fehler zu werfen.
CREATE TABLE IF NOT EXISTS review_intervals (
  category TEXT PRIMARY KEY,
  months INTEGER NOT NULL DEFAULT 12
);

-- Read-only-Freigabelinks (2026-09-16): eigener öffentlicher Pfad /share/:token in server.js +
-- eigenem Caddy-Block, KEINE Anbindung an share.emha.app/go.emha.app. token trägt die Berechtigung
-- (kein SSO), Widerruf/Ablauf machen ihn ungültig, view_count/last_viewed_at sind der Zähler.
CREATE TABLE IF NOT EXISTS share_links (
  id SERIAL PRIMARY KEY,
  entry_id INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
  token TEXT NOT NULL UNIQUE,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  view_count INTEGER NOT NULL DEFAULT 0,
  last_viewed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_share_links_entry ON share_links (entry_id);

-- Tiefe-Runde 2026-09-26 (K1): Kundenbezug über die zentrale Kennung. Rein additiv:
--   customer_link_source  wie die Kennung an den Eintrag kam, wenn nicht von Hand gewählt:
--                         'auto-name' (nachträglicher Namensabgleich beim Start, server.js
--                         linkCustomerEntries), 'import-name' (Import). NULL = von Hand/Altbestand.
--                         Macht die automatische Befüllung nachvollziehbar und umkehrbar.
--   customer_link_issues  Kundeneinträge ohne eindeutige Zuordnung (mehrdeutig/unbekannt) — werden
--                         gemeldet statt geraten.
ALTER TABLE entries ADD COLUMN IF NOT EXISTS customer_link_source TEXT;
CREATE TABLE IF NOT EXISTS customer_link_issues (
  entry_id INTEGER PRIMARY KEY REFERENCES entries(id) ON DELETE CASCADE,
  customer TEXT NOT NULL,
  reason TEXT NOT NULL,
  candidates JSONB NOT NULL DEFAULT '[]',
  checked_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Ereignisprotokoll (Tiefe-Runde 2026-09-26): Löschen, Anhang entfernt, Freigabelink erstellt/
-- widerrufen, Export, Sichtbarkeit geändert. entry_id bewusst ohne Fremdschlüssel — die Zeile
-- überlebt das Löschen des Eintrags.
CREATE TABLE IF NOT EXISTS entry_events (
  id SERIAL PRIMARY KEY,
  entry_id INTEGER,
  entry_title TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL,
  detail JSONB NOT NULL DEFAULT '{}',
  actor TEXT NOT NULL DEFAULT '',
  at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_entry_events_entry ON entry_events (entry_id, at DESC);

-- Kundenportal (Tiefe-Runde portal-inhalte, Audit A5 K2): Schalter „Im Kundenportal zeigen“ je
-- Eintrag und je Anhang (Vorgabe aus), freigeschaltete Handbuch-Kundenkapitel (Zeile vorhanden =
-- sichtbar). Das Portal sieht einen Eintrag nur mit Schalter UND visibility 'alle' bzw. 'kunde' mit
-- genau seiner Kundenkennung (lib/customer-portal.js). Rein additiv.
ALTER TABLE entries ADD COLUMN IF NOT EXISTS portal_visible BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS idx_entries_portal ON entries (customer_central_id) WHERE portal_visible;
ALTER TABLE attachments ADD COLUMN IF NOT EXISTS portal_visible BOOLEAN NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS handbook_portal (
  slug TEXT PRIMARY KEY,
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Re-Audit R3 K-R1 (2026-09-26): festgeschriebene Portal-Fassung. Das Kundenportal liest nur diese
-- Spalten (lib/customer-portal.js), nie den Arbeitsstand. Befüllt beim Freigeben (PATCH
-- /api/entries/:id/portal mit visible=true, Recht „know.portal“); Bearbeiten und Wiederherstellen
-- ändern sie nicht. Rein additiv. Übernahme: bereits sichtbare Einträge bekommen einmalig ihren
-- jetzigen Stand als Fassung (= genau das, was der Kunde bis zum Update sah), Freigeber „übernommen“.
ALTER TABLE entries ADD COLUMN IF NOT EXISTS portal_title TEXT;
ALTER TABLE entries ADD COLUMN IF NOT EXISTS portal_category TEXT;
ALTER TABLE entries ADD COLUMN IF NOT EXISTS portal_template TEXT;
ALTER TABLE entries ADD COLUMN IF NOT EXISTS portal_context TEXT;
ALTER TABLE entries ADD COLUMN IF NOT EXISTS portal_steps JSONB;
ALTER TABLE entries ADD COLUMN IF NOT EXISTS portal_released_at TIMESTAMPTZ;
ALTER TABLE entries ADD COLUMN IF NOT EXISTS portal_released_by TEXT;
UPDATE entries
   SET portal_title = title, portal_category = category, portal_template = template, portal_context = context,
       portal_steps = solution_steps, portal_released_at = now(), portal_released_by = 'übernommen'
 WHERE portal_visible AND portal_released_at IS NULL;

-- Ereignis-Rückgrat (2026-10-01, lib/know-events.js): Outbox der gemeinsamen Bibliothek
-- (lib/stack-events.js pgOutbox, Zeitstempel in ms) und der Merkzettel für „Prüfung fällig" —
-- je Eintrag und Fälligkeitstag genau ein Ereignis knowledge.review_due. Rein additiv.
CREATE TABLE IF NOT EXISTS event_outbox (
  event_id TEXT PRIMARY KEY,
  payload_json TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_try_at BIGINT NOT NULL,
  dead_at BIGINT,
  last_error TEXT,
  created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_event_outbox_due ON event_outbox (dead_at, next_try_at);
CREATE TABLE IF NOT EXISTS entry_review_notices (
  entry_id INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
  due_key TEXT NOT NULL,
  noticed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (entry_id, due_key)
);
