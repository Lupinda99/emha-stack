-- 032_script_library_adoption.sql — Skript-Vorlagenbibliothek (Paket M): Herkunft eines
-- übernommenen Skripts.
--
-- Die Bibliothek selbst liegt als Datei im Repo (data/script-library/index.json + *.ps1, siehe
-- script-library.js), nicht in der Datenbank — hier wird nur gemerkt, aus welchem Bibliothekseintrag
-- und welcher Bibliotheksfassung ein rmm_scripts-Objekt zuletzt übernommen wurde, damit die
-- Oberfläche "Neue Bibliotheksversion verfügbar" anzeigen kann (library_version < aktuelle
-- index.json-Version desselben Eintrags). library_id ist NULL für jedes selbst angelegte Skript.

ALTER TABLE rmm_scripts ADD COLUMN IF NOT EXISTS library_id TEXT;
ALTER TABLE rmm_scripts ADD COLUMN IF NOT EXISTS library_version INTEGER;

CREATE INDEX IF NOT EXISTS idx_scripts_library ON rmm_scripts (library_id) WHERE library_id IS NOT NULL;
