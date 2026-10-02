-- 069_rmm_signing_keys.sql — Signierte RMM-Befehle, Teil 1: Schlüssel und Signaturspalten
-- (Paket H2, 2026-10-02; Signaturformat v1, docs/rmm/signatur-format.md). Mehrfach ausführbar.
--
-- 1. rmm_signing_keys: WebAuthn-Schlüssel der Techniker (Windows Hello/TPM oder Sicherheitsschlüssel),
--    nur ES256 (P-256), gespeichert als SPKI-DER (base64). kid = Credential-ID (base64url). Ein Schlüssel
--    wird nie gelöscht, nur widerrufen: er steht in älteren, signierten Vertrauenslisten und an
--    Signaturen alter Befehle und Skriptversionen. sign_count: Signaturzähler des Authenticators —
--    ein Rückschritt sperrt den Schlüssel (Verdacht auf Klon). username = Anmeldename wie im Verlauf
--    (E-Mail vor Benutzername, server.js currentUser).
-- 2. rmm_commands: Befehlssignatur (Signaturobjekt §3, vom Server geprüft), kid der Signatur (bei
--    RUN_SCRIPT die der Skriptversion), wer wann signiert hat, ausstehende Nutzlast (Zustand
--    awaiting_signature, command-state.js), Pflicht und Modus beim Anlegen (für Anzeige und Attention
--    „unsignierte Befehle in 24 h") und signature_state = Ergebnis der Prüfung auf dem Gerät
--    (Ergebnisfeld signature des Agenten 2.8, Format §4 und Festlegung §7.8).
-- 3. rmm_script_versions: Signatur der Version (kind script, Format §2). Der Unveränderlichkeits-
--    Trigger aus Migration 023 lässt ab jetzt GENAU die Signaturspalten zu (signieren, nach einem
--    Widerruf neu signieren) — Text, Hash, Parameter, Zeitlimit und alles Übrige bleiben unveränderlich,
--    auch Spalten, die künftige Migrationen ergänzen (Vergleich über to_jsonb ohne Signaturspalten).

CREATE TABLE IF NOT EXISTS rmm_signing_keys (
  id              SERIAL PRIMARY KEY,
  username        TEXT NOT NULL CHECK (length(username) BETWEEN 1 AND 200),
  kid             TEXT NOT NULL UNIQUE CHECK (kid ~ '^[A-Za-z0-9_-]+$' AND length(kid) BETWEEN 2 AND 1400),
  spki            TEXT NOT NULL CHECK (spki ~ '^[A-Za-z0-9+/]+={0,2}$'),
  name            TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  aaguid          TEXT NOT NULL DEFAULT '',
  sign_count      BIGINT NOT NULL DEFAULT 0 CHECK (sign_count >= 0),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at      TIMESTAMPTZ,
  revoked_by      TEXT,
  revoked_reason  TEXT,
  last_used_at    TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_signing_keys_user ON rmm_signing_keys (username);

ALTER TABLE rmm_commands ADD COLUMN IF NOT EXISTS signature JSONB;
ALTER TABLE rmm_commands ADD COLUMN IF NOT EXISTS signature_kid TEXT;
ALTER TABLE rmm_commands ADD COLUMN IF NOT EXISTS signed_by TEXT;
ALTER TABLE rmm_commands ADD COLUMN IF NOT EXISTS signed_at TIMESTAMPTZ;
ALTER TABLE rmm_commands ADD COLUMN IF NOT EXISTS signature_payload TEXT;
ALTER TABLE rmm_commands ADD COLUMN IF NOT EXISTS signature_required BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE rmm_commands ADD COLUMN IF NOT EXISTS signature_mode TEXT NOT NULL DEFAULT 'off';
ALTER TABLE rmm_commands ADD COLUMN IF NOT EXISTS signature_state TEXT;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'rmm_commands_signature_mode_check') THEN
    ALTER TABLE rmm_commands ADD CONSTRAINT rmm_commands_signature_mode_check
      CHECK (signature_mode IN ('off', 'warn', 'enforce'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'rmm_commands_signature_state_check') THEN
    ALTER TABLE rmm_commands ADD CONSTRAINT rmm_commands_signature_state_check
      CHECK (signature_state IS NULL OR signature_state IN ('ok', 'missing', 'invalid', 'unknown_key', 'expired', 'mismatch', 'no_trustlist'));
  END IF;
END $$;
-- Aufräumen nach 5 Minuten ohne Signatur (lib/signing.js expireAwaiting) und Attention je Kunde.
CREATE INDEX IF NOT EXISTS idx_commands_awaiting_signature ON rmm_commands (created_at) WHERE status = 'awaiting_signature';
CREATE INDEX IF NOT EXISTS idx_commands_signature_watch ON rmm_commands (customer_id, created_at) WHERE signature_required AND signature_mode <> 'off';

ALTER TABLE rmm_script_versions ADD COLUMN IF NOT EXISTS signature JSONB;
ALTER TABLE rmm_script_versions ADD COLUMN IF NOT EXISTS signature_kid TEXT;
ALTER TABLE rmm_script_versions ADD COLUMN IF NOT EXISTS signed_by TEXT;
ALTER TABLE rmm_script_versions ADD COLUMN IF NOT EXISTS signed_at TIMESTAMPTZ;

CREATE OR REPLACE FUNCTION rmm_script_versions_immutable() RETURNS trigger AS $$
BEGIN
  -- Seit Migration 069: nur die Signaturspalten dürfen sich ändern.
  IF (to_jsonb(NEW) - ARRAY['signature', 'signature_kid', 'signed_by', 'signed_at'])
     = (to_jsonb(OLD) - ARRAY['signature', 'signature_kid', 'signed_by', 'signed_at']) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Skriptversionen sind nach dem Veröffentlichen unveränderlich (Masterplan Kap. 87)';
END;
$$ LANGUAGE plpgsql;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'doku') THEN
    GRANT SELECT, INSERT, UPDATE ON rmm_signing_keys TO doku;
    GRANT USAGE, SELECT ON SEQUENCE rmm_signing_keys_id_seq TO doku;
  END IF;
END $$;
