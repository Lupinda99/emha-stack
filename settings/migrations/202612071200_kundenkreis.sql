-- Kundenkreis je Benutzer oder Rolle (Spec „Rechte je Kunde", Abschnitt 2.1; lib/scopes.js).
--
-- Keine Zeile in scope_subjects heißt „alle Kunden". Diese Migration legt bewusst keine Zeilen an:
-- für niemanden ändert sich etwas, bis ein Admin einen Kundenkreis einträgt.
--
--   scope_subjects  je Benutzer (subject = exakter Authentik-Benutzername) oder Rolle (subject =
--                   roles.id als Text) ein Modus. subject_uid nur bei Benutzern: Authentik-Uid beim
--                   Speichern; meldet ein Aufrufer eine andere Uid, gilt „beschränkt, leer".
--   scope_targets   Ziele eines beschränkten Kreises: ein Kunde (customer_id = zentrale Kennung des
--                   Kundenstamms), eine Kundengruppe (target_ref = Gruppenkennung des Kundenstamms)
--                   oder ein Standort (customer_id + target_ref = Standortkennung aus doku; erst Welle 3).
-- Zeitstempel wie überall in settings: Unix-Millisekunden.

CREATE TABLE IF NOT EXISTS scope_subjects (
  subject_type TEXT NOT NULL CHECK (subject_type IN ('user', 'role')),
  subject TEXT NOT NULL CHECK (length(subject) BETWEEN 1 AND 150),
  mode TEXT NOT NULL CHECK (mode IN ('alle', 'beschraenkt')),
  subject_uid TEXT,
  updated_at INTEGER NOT NULL,
  updated_by TEXT,
  PRIMARY KEY (subject_type, subject)
);

CREATE TABLE IF NOT EXISTS scope_targets (
  subject_type TEXT NOT NULL,
  subject TEXT NOT NULL,
  target_type TEXT NOT NULL CHECK (target_type IN ('customer', 'group', 'location')),
  customer_id TEXT,
  target_ref TEXT,
  created_at INTEGER NOT NULL,
  created_by TEXT,
  FOREIGN KEY (subject_type, subject) REFERENCES scope_subjects (subject_type, subject) ON DELETE CASCADE,
  CHECK (
    (target_type = 'customer' AND customer_id IS NOT NULL AND target_ref IS NULL)
    OR (target_type = 'group' AND customer_id IS NULL AND target_ref IS NOT NULL)
    OR (target_type = 'location' AND customer_id IS NOT NULL AND target_ref IS NOT NULL)
  )
);

-- Eindeutigkeit über alle fünf Spalten. SQLite hält NULL in einer UNIQUE-Bedingung für verschieden,
-- daher als Ausdrucksindex mit IFNULL statt als UNIQUE-Klausel der Tabelle.
CREATE UNIQUE INDEX IF NOT EXISTS scope_targets_unique
  ON scope_targets (subject_type, subject, target_type, IFNULL(customer_id, ''), IFNULL(target_ref, ''));
CREATE INDEX IF NOT EXISTS scope_targets_group ON scope_targets (target_type, target_ref);
