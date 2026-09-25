-- 036_secret_history.sql — Passwort-Historie (Paket doku-passwort, Tiefen-Audit A1 P1
-- „Passwort-Abruf je Datensatz und Passwort-Historie").
--
-- Wird ein Passwort geändert, wandert das bisherige Chiffrat UNVERÄNDERT hierher: dieselben Bytes,
-- dieselbe AAD-Bindung (fieldAad(table_name, field, customer_id), crypto-fields.js). Es wird also
-- nie entschlüsselt und neu verschlüsselt, um in die Historie zu kommen. Lesbar ist eine frühere
-- Fassung nur über den Einzelabruf POST /api/secret-history/:id/reveal (Recht doku.secrets, je
-- Abruf ein Verlaufseintrag).
--
--   table_name   Fachtabelle des Geheimnisses (access_credentials, general_devices, it_users,
--                licenses, wlans, network_overview) — nur Werte aus secret-routes.js, nie aus einer
--                Anfrage.
--   record_id    id der Zeile; bei network_overview die location_id (deren Primärschlüssel).
--   field        verschlüsselte Spalte (passwort, bemerkung_user_passwort, domaenen_admin_passwort).
--   customer_id  Kunde, an den die AAD gebunden ist. Mit ON DELETE CASCADE: ein endgültig
--                gelöschter Kunde nimmt seine Historie mit. Die Kundenübernahme hängt die Zeilen
--                über takeoverTables() generisch um, lib/secret-history.js schlüsselt sie vorher um.
--   value_enc    das frühere Chiffrat (nie leer: ein leeres Passwort hat keine Fassung).
--
-- Aufbewahrung: höchstens 10 Fassungen je Datensatz und Feld (lib/secret-history.js KEEP).
-- Papierkorb: Die Zeilen bleiben stehen, solange der Datensatz im Papierkorb liegt (Wiederherstellen
-- behält die id), und werden beim stündlichen Aufräumen entfernt, sobald es weder den Datensatz noch
-- seinen Papierkorb-Eintrag gibt (purgeOrphans).

CREATE TABLE IF NOT EXISTS secret_history (
  id           BIGSERIAL PRIMARY KEY,
  customer_id  INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  table_name   TEXT NOT NULL,
  record_id    INTEGER NOT NULL,
  field        TEXT NOT NULL,
  value_enc    TEXT NOT NULL CHECK (value_enc <> ''),
  replaced_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  replaced_by  TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_secret_history_record ON secret_history (table_name, record_id, field, replaced_at DESC);
CREATE INDEX IF NOT EXISTS idx_secret_history_customer ON secret_history (customer_id);

-- Wie 021_zugaenge_notizen_papierkorb.sql: die App-Rolle braucht die Rechte ausdrücklich.
GRANT SELECT, INSERT, UPDATE, DELETE ON secret_history TO doku;
GRANT USAGE, SELECT ON SEQUENCE secret_history_id_seq TO doku;
