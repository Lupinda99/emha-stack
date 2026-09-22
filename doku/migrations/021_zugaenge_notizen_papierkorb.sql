-- 021 (2026-09-22): Provider werden Zugänge, Notizen werden Dokumente, Papierkorb-Ablage.
-- Begründung: docs/superpowers/specs/2026-09-22-doku-runde3-design.md §4.2.
--
-- Diese Datei enthält AUSSCHLIESSLICH Schemaänderungen. Die beiden Zeilen-Überführungen
-- (Provider → Zugänge, Notizen → Dokumente) macht der JS-Datenschritt data-migrations.js,
-- der direkt nach runMigrations() läuft:
--   * Provider-Passwörter sind AAD-gebunden (fieldAad(tabelle, feld, kunde) in crypto-fields.js).
--     Die Tabelle ist Teil der AAD — ein in SQL kopiertes Chiffrat wäre unter der neuen Tabelle
--     nicht mehr entschlüsselbar. Der Datenschritt entschlüsselt mit der alten und verschlüsselt
--     mit der neuen AAD.
--   * Die Notizen-Überführung steht aus einem anderen Grund dort: nur so ist sie als Funktion
--     (migrateNotesToDocuments) gegen eine Wegwerf-Datenbank prüfbar, und der Slug entsteht mit
--     derselben slugify() wie jedes andere Dokument statt mit einer SQL-Nachbildung, die beim
--     nächsten Umbau auseinanderlaufen würde.
--
-- FOLGE FÜR schema_migrations: die Tabelle enthält ab jetzt neben den .sql-Dateinamen auch die
-- beiden Buchungszeilen der JS-Datenschritte ("021_providers_data.js", "021_notes_data.js"), zu
-- denen es keine Datei unter doku/migrations/ gibt — die Unveränderlichkeitsprüfung in
-- scripts/ci.sh überspringt .js-Versionen deshalb ausdrücklich.
--
-- providers/notes/note_steps werden NICHT gelöscht, sondern umbenannt. Es liegen echte Kundendaten
-- darin; die Löschung gehört in eine spätere Migration, frühestens 30 Tage nach dem Rollout.

-- --- Zugänge: Provider und Zugangsdaten werden ein Datensatztyp -------------------------------
ALTER TABLE access_credentials ADD COLUMN IF NOT EXISTS kategorie TEXT NOT NULL DEFAULT 'anwendung';
ALTER TABLE access_credentials DROP CONSTRAINT IF EXISTS access_credentials_kategorie_check;
ALTER TABLE access_credentials ADD CONSTRAINT access_credentials_kategorie_check
  CHECK (kategorie IN ('provider','anwendung','portal','sonstiges'));
ALTER TABLE access_credentials ADD COLUMN IF NOT EXISTS kundennummer TEXT NOT NULL DEFAULT '';
-- Herkunftsnachweis und zugleich die Idempotenz-Sperre des Datenschritts: eine Zeile, die schon
-- eine provider_legacy_id trägt, wird nicht ein zweites Mal angelegt. NULL für normale Zugänge,
-- deshalb ein partieller Unique-Index (NULL wäre sonst beliebig oft erlaubt, was hier stimmt,
-- aber ein voller Index hielte unnötig jede NULL-Zeile).
ALTER TABLE access_credentials ADD COLUMN IF NOT EXISTS provider_legacy_id INTEGER;
CREATE UNIQUE INDEX IF NOT EXISTS idx_access_credentials_provider_legacy
  ON access_credentials (provider_legacy_id) WHERE provider_legacy_id IS NOT NULL;

-- Die Zeilen kopiert data-migrations.js (AAD-Rekey), nicht SQL.
ALTER TABLE IF EXISTS providers RENAME TO providers_legacy;

-- --- Notizen werden Dokumente ------------------------------------------------------------------
-- Die Zeilen überführt data-migrations.js (migrateNotesToDocuments), siehe Kopf dieser Datei.
-- Herkunftsnachweis und Idempotenz-Sperre dieses Schritts, genau wie provider_legacy_id oben: ohne
-- sie hinge die Einmaligkeit allein am schema_migrations-Eintrag, und ein von Hand entfernter
-- Eintrag (oder ein zweiter Lauf gegen dieselbe Datenbank) legte jede Notiz ein zweites Mal als
-- Dokument an — mit durchnummeriertem Slug, also ohne dass irgendetwas auffiele. NULL für jedes
-- normal angelegte Dokument, deshalb ein partieller Unique-Index.
ALTER TABLE documents ADD COLUMN IF NOT EXISTS note_legacy_id INTEGER;
CREATE UNIQUE INDEX IF NOT EXISTS idx_documents_note_legacy
  ON documents (note_legacy_id) WHERE note_legacy_id IS NOT NULL;
ALTER TABLE IF EXISTS notes RENAME TO notes_legacy;
ALTER TABLE IF EXISTS note_steps RENAME TO note_steps_legacy;

-- --- Asset-Arten, die in den Geräte-Welten aufgehen ---------------------------------------------
-- Drucker/MFP, Firewall und Telefonanlage sind Geräte und gehören ins Inventar, nicht in die
-- flexiblen Assets. Gelöscht wird nur, was wirklich leer ist — eine Art mit Assets daran bleibt
-- stehen (der Fremdschlüssel assets.type_id ist ohnehin RESTRICT). Die Seed-Liste in 015 wird
-- nicht angefasst: eine angewendete Migration ist unveränderlich.
DELETE FROM asset_types t WHERE t.name IN ('Drucker/MFP','Firewall','Telefonanlage')
  AND NOT EXISTS (SELECT 1 FROM assets a WHERE a.type_id = t.id);

-- --- Papierkorb für die Datensatztypen der IT-Dokumentation ------------------------------------
-- Bewusst eine Ablage statt deleted_at-Spalten auf fünf Tabellen: ein deleted_at müsste in jeder
-- der vielen Abfragen in server.js gefiltert werden, und eine vergessene Stelle zeigte gelöschte
-- Daten wieder an. Hier ist die Zeile aus der Haupttabelle verschwunden — sichtbar nur, wer den
-- Papierkorb aufmacht.
--
-- payload trägt die ganze Zeile inklusive Chiffrat plus tags/relations/attachments, damit das
-- Wiederherstellen keine zweite Quelle braucht. Das Chiffrat bleibt AAD-gebunden (gleiche
-- Tabelle, gleicher Kunde) und ist nach dem Zurückschreiben unverändert entschlüsselbar.
--
-- KEIN UNIQUE (table_name, record_id): eine id kann nach dem Löschen neu vergeben und dann selbst
-- wieder gelöscht werden — zwei Papierkorbeinträge für dieselbe (table_name, record_id) sind dann
-- beide echt und beide gültig (der ältere über den ursprünglichen, der neuere über den
-- nachgeborenen Datensatz). Ein UNIQUE-Zwang hätte den zweiten Eintrag entweder abgelehnt oder
-- (mit ON CONFLICT DO UPDATE) den ersten überschrieben und damit den ursprünglichen Datensatz
-- unwiederbringlich verloren (Review Runde 1, Befund kritisch 1) — nur ein einfacher Index für den
-- Nachschlag beim Löschen/Auflisten, keine Eindeutigkeitsbeschränkung.
CREATE TABLE IF NOT EXISTS record_trash (
  id SERIAL PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  table_name TEXT NOT NULL,
  record_id INTEGER NOT NULL,
  payload JSONB NOT NULL,
  deleted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_by TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_record_trash_record ON record_trash (table_name, record_id);
CREATE INDEX IF NOT EXISTS idx_record_trash_customer ON record_trash (customer_id, deleted_at DESC);

-- 014 und 015 schreiben, dass Migrationen hier keine GRANTs vergeben: runMigrations() läuft mit der
-- App-Rolle "doku", die damit Eigentümerin jeder angelegten Tabelle ist und ohnehin alles darf.
-- Das stimmt für den normalen Weg — es stimmt NICHT, wenn das Schema einmal von Hand oder aus einer
-- Sicherung als Superuser eingespielt wird: dann gehört die Tabelle jemand anderem und "doku"
-- käme nicht an den Papierkorb, also an gelöschte Kundendaten, die niemand mehr wiederherstellen
-- könnte. Für die eine Tabelle, an der das wirklich weh täte, wird das hier ausgeschlossen;
-- Präzedenz für ein GRANT in einer Migration ist 008_audit_setnull_grant.sql. Im Test-Cluster legt
-- test-db.js die Rolle vorher an, der GRANT greift also auch dort nicht ins Leere.
GRANT SELECT, INSERT, UPDATE, DELETE ON record_trash TO doku;
GRANT USAGE, SELECT ON SEQUENCE record_trash_id_seq TO doku;
