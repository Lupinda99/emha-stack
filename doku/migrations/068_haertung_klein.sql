-- 068_haertung_klein.sql — Paket H1 „Härtung klein“ (2026-10-02). Ein Paket, eine Nummer: die
-- Abschnitte kamen Commit für Commit dazu, bevor die Datei irgendwo angewendet war. Mehrfach
-- ausführbar (IF NOT EXISTS, CREATE OR REPLACE, Nachtrag nur für Zeilen ohne Wert).
--
-- 1. Enrollment-Token befristen (docs/betrieb/agent-sicherheit.md §9.3 Nr. 6). Bisher durfte
--    expires_at NULL sein („läuft nie ab“). Jetzt:
--    - Profile ohne Ablauf bekommen ihn nachgetragen. Aktive (enabled, nicht widerrufen): Ausstellung
--      + 90 Tage, aber mindestens heute + 7 Tage — ein laufender Rollout bricht nicht über Nacht ab.
--      Inaktive (widerrufen oder abgeschaltet): Ausstellung + 90 Tage. Je Profil ein Verlaufseintrag.
--    - expires_at ist Pflicht (NOT NULL), Vorgabe 30 Tage wie Formular und Download
--      (lib/enrollment-expiry.js).
--    - Trigger BEFORE INSERT: kein NULL und höchstens 90 Tage ab created_at — fängt jeden künftigen
--      Schreibweg, auch Skripte und Seeds. Bewusst nur beim Anlegen: ein nachgetragenes Altprofil
--      (Ausstellung lange her, Ablauf heute + 7) muss beim Registrieren (use_count) änderbar bleiben.
--    Alle Fristen in Stunden (24 × n), nicht in Kalendertagen: 'interval 90 days' hängt an der
--    Zeitzone der Sitzung und wäre über die Sommerzeit-Umstellung eine Stunde länger oder kürzer —
--    der Trigger lehnte dann im Frühjahr ein Formular mit genau 90 Tagen ab. Eine Minute Toleranz für
--    die Uhr zwischen App und Datenbank.
--    Registrierte Agenten sind nicht betroffen: ihr Credential ist kein Enrollment-Token.

WITH fixed AS (
  UPDATE rmm_enrollment_profiles p
     SET expires_at = CASE
           WHEN p.enabled AND p.revoked_at IS NULL
             THEN GREATEST(p.created_at + make_interval(hours => 24 * 90), now() + make_interval(hours => 24 * 7))
           ELSE p.created_at + make_interval(hours => 24 * 90)
         END
   WHERE p.expires_at IS NULL
  RETURNING p.id, p.customer_id, p.name, p.expires_at, (p.enabled AND p.revoked_at IS NULL) AS active
)
INSERT INTO audit_log (customer_id, customer_name, entity_type, entity_name, action, detail, actor)
SELECT f.customer_id, COALESCE(c.name, ''), 'rmm_enrollment_profiles', f.name, 'updated',
       CASE WHEN f.active
         THEN 'Migration 068: Enrollment-Token hatte kein Ablaufdatum — gilt jetzt bis '
              || to_char(f.expires_at AT TIME ZONE 'Europe/Berlin', 'DD.MM.YYYY')
              || ' (höchstens 90 Tage ab Ausstellung, mindestens 7 Tage ab heute). Bereits registrierte Agenten sind nicht betroffen.'
         ELSE 'Migration 068: Ablaufdatum nachgetragen ('
              || to_char(f.expires_at AT TIME ZONE 'Europe/Berlin', 'DD.MM.YYYY')
              || '); der Zugang war bereits widerrufen oder abgeschaltet.'
       END,
       'system'
  FROM fixed f
  LEFT JOIN customers c ON c.id = f.customer_id;

ALTER TABLE rmm_enrollment_profiles ALTER COLUMN expires_at SET DEFAULT (now() + make_interval(hours => 24 * 30));
ALTER TABLE rmm_enrollment_profiles ALTER COLUMN expires_at SET NOT NULL;

CREATE OR REPLACE FUNCTION rmm_enrollment_expiry_guard() RETURNS trigger AS $$
BEGIN
  IF NEW.expires_at IS NULL THEN
    RAISE EXCEPTION 'Enrollment-Token ohne Ablaufdatum sind nicht erlaubt (Migration 068).';
  END IF;
  IF NEW.expires_at > COALESCE(NEW.created_at, now()) + make_interval(hours => 24 * 90, mins => 1) THEN
    RAISE EXCEPTION 'Enrollment-Token sind höchstens 90 Tage ab Ausstellung gültig (Migration 068).';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_rmm_enrollment_expiry ON rmm_enrollment_profiles;
CREATE TRIGGER trg_rmm_enrollment_expiry BEFORE INSERT ON rmm_enrollment_profiles
  FOR EACH ROW EXECUTE FUNCTION rmm_enrollment_expiry_guard();

-- 2. Schwärzen im zentralen Protokoll beim endgültigen Löschen (Paket H1, Punkt 3;
--    docs/betrieb/aufbewahrung.md). purgeDeletedCustomers() merkt sich die zentrale Kennung des
--    abgeräumten Kunden hier und meldet sie settings (POST /api/internal/audit/redact, Dienst-Token,
--    lib/audit-redact.js). Die Zeile verschwindet erst nach Bestätigung; antwortet settings nicht,
--    versucht es der stündliche Aufräumlauf erneut. Nur die Kennung, nie ein Name.
CREATE TABLE IF NOT EXISTS audit_redact_queue (
  central_id  TEXT PRIMARY KEY,
  queued_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  attempts    INTEGER NOT NULL DEFAULT 0,
  last_try_at TIMESTAMPTZ,
  last_error  TEXT NOT NULL DEFAULT ''
);

-- 3. Fernsteuerungs-Abgleich ohne Endlosschleife (Paket H1, Punkt 5; lib/mesh-users.js). MeshCentral
--    beantwortet Rechte auf einen Knoten, den es nicht kennt, gar nicht — doku versuchte solche Paare
--    alle fünf Minuten erneut („2 Abgleich-Fehler“, dauerhaft). Jetzt je Recht:
--      mesh_missing_since  seit wann MeshCentral den Knoten nicht kennt (NULL = kennt ihn),
--      mesh_retry_at       nächster Versuch (einmal am Tag; NULL = im nächsten Lauf),
--      mesh_error          letzter Grund als Wort (ohne Geheimnisse; '' = kein Fehler).
--    Rein additiv, mehrfach ausführbar.
ALTER TABLE rmm_remote_grants ADD COLUMN IF NOT EXISTS mesh_missing_since TIMESTAMPTZ;
ALTER TABLE rmm_remote_grants ADD COLUMN IF NOT EXISTS mesh_retry_at TIMESTAMPTZ;
ALTER TABLE rmm_remote_grants ADD COLUMN IF NOT EXISTS mesh_error TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS idx_remote_grants_missing ON rmm_remote_grants (mesh_missing_since)
  WHERE NOT mesh_synced AND mesh_missing_since IS NOT NULL;
