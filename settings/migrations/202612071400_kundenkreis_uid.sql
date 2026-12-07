-- Kundenkreis: Benutzerzeilen auch über die Authentik-Uid finden (Sicherheits-Review M1).
--
-- lib/scopes.js sucht eine Benutzerzeile zuerst über subject_uid (die beim Speichern gemerkte
-- Authentik-Uid): wird ein Konto in Authentik umbenannt, gilt weiter seine Zeile unter dem alten
-- Namen — eine Umbenennung hebt einen Kundenkreis nicht still auf.
CREATE INDEX IF NOT EXISTS scope_subjects_uid ON scope_subjects (subject_uid) WHERE subject_uid IS NOT NULL;
