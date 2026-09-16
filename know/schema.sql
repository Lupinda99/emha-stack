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

-- Mandantenfähigkeit light (2026-09-16): "visibility" ist intern/kunde/alle (siehe VISIBILITIES in
-- server.js), "customer" ein reines Freitextfeld mit Autocomplete aus vorhandenen Werten im
-- Frontend -- KEINE Anbindung an doku, absichtlich getrennt gehalten. Nur bei visibility='kunde'
-- gefüllt, sonst leer (siehe Validierung in server.js).
ALTER TABLE entries ADD COLUMN IF NOT EXISTS visibility TEXT NOT NULL DEFAULT 'intern';
ALTER TABLE entries ADD COLUMN IF NOT EXISTS customer TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_entries_search_trgm ON entries USING gin (search_text gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_entries_category ON entries (category);
CREATE INDEX IF NOT EXISTS idx_entries_tags ON entries USING gin (tags);
CREATE INDEX IF NOT EXISTS idx_entries_pinned ON entries (pinned);
CREATE INDEX IF NOT EXISTS idx_entries_visibility ON entries (visibility);
CREATE INDEX IF NOT EXISTS idx_entries_customer ON entries (customer) WHERE customer <> '';

-- Richtige Volltextsuche (2026-09-16) neben dem bisherigen Trigram-Index: gewichtet Titel am
-- staerksten, dann Tags, dann Problem/Loesung, dann Kategorie/Kunde. solution_steps ist JSONB --
-- generierte Spalten duerfen keine Subqueries enthalten, darum ::text (die JSON-Syntaxzeichen sind
-- fuer den Textsuche-Parser ohnehin nur Trennzeichen und stoeren nicht).
ALTER TABLE entries ADD COLUMN IF NOT EXISTS search_tsv tsvector GENERATED ALWAYS AS (
  setweight(to_tsvector('german', coalesce(title, '')), 'A') ||
  setweight(to_tsvector('german', coalesce(array_to_string(tags, ' '), '')), 'B') ||
  setweight(to_tsvector('german', coalesce(context, '') || ' ' || coalesce(solution_steps::text, '')), 'C') ||
  setweight(to_tsvector('german', coalesce(category, '') || ' ' || coalesce(customer, '')), 'D')
) STORED;
CREATE INDEX IF NOT EXISTS idx_entries_search_tsv ON entries USING gin (search_tsv);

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
