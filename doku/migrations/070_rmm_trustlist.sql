-- 070_rmm_trustlist.sql — Signierte RMM-Befehle, Teil 2: Vertrauensliste und Automatik-Sperren
-- (Paket H2, 2026-10-02; Signaturformat v1 §1 und §5). Mehrfach ausführbar.
--
-- 1. rmm_trustlist: jede hochgeladene, offline signierte Vertrauensliste (Signierskript
--    agent/release/sign-trustlist.mjs, derselbe Schlüssel wie die Agent-Releases). body = der signierte
--    Teil (trustlist), sig = ECDSA-P-256 über dessen kanonisches JSON. Gilt die Liste mit dem jüngsten
--    generated_at; ältere bleiben als Verlauf und sind unveränderlich (Trigger). doku prüft die Signatur
--    beim Hochladen UND bei jedem Laden erneut gegen den Release-Schlüssel (doku/agent-update-public.pem) —
--    eine von Hand eingefügte Zeile ohne gültige Signatur zählt nie. etag: Stand für den Agenten
--    (GET /api/agent/v1/trustlist, Heartbeat trustlistEtag).
-- 2. rmm_signature_blocks: was die Automatik (Jobs, Prüfskripte, Behebung, Patch-, Backup-,
--    Virenschutz-Abfragen) im Modus „erzwingen" nicht einreihen durfte, weil die Skriptversion bzw. der
--    Befehl unsigniert war — Grundlage der Attention „n Skripte unsigniert – Automatik ausgesetzt".
--    Je Kunde, Art, Bezug und Herkunft eine Zeile mit Zähler; nach 30 Tagen ohne neuen Versuch weg.
-- Der Modus selbst (signedCommands off|warn|enforce) ist eine gewöhnliche Richtlinien-Einstellung in
-- rmm_policies.settings (jsonb, Migration 022) — dafür braucht es keine Spalte.

CREATE TABLE IF NOT EXISTS rmm_trustlist (
  id            SERIAL PRIMARY KEY,
  body          JSONB NOT NULL,
  sig           TEXT NOT NULL,
  signed_at     TEXT NOT NULL DEFAULT '',
  rp_id         TEXT NOT NULL,
  generated_at  TIMESTAMPTZ NOT NULL,
  active_keys   INTEGER NOT NULL DEFAULT 0 CHECK (active_keys >= 0),
  total_keys    INTEGER NOT NULL DEFAULT 0 CHECK (total_keys >= 0),
  etag          TEXT NOT NULL UNIQUE CHECK (etag ~ '^"[0-9a-f]{32}"$'),
  uploaded_by   TEXT NOT NULL,
  uploaded_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_trustlist_current ON rmm_trustlist (generated_at DESC, id DESC);

CREATE OR REPLACE FUNCTION rmm_trustlist_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Hochgeladene Vertrauenslisten sind unveränderlich — eine neue Liste hochladen';
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_trustlist_immutable ON rmm_trustlist;
CREATE TRIGGER trg_trustlist_immutable BEFORE UPDATE ON rmm_trustlist
  FOR EACH ROW EXECUTE FUNCTION rmm_trustlist_immutable();

CREATE TABLE IF NOT EXISTS rmm_signature_blocks (
  customer_id        INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  kind               TEXT NOT NULL CHECK (kind IN ('script', 'command')),
  ref                TEXT NOT NULL,
  script_version_id  INTEGER REFERENCES rmm_script_versions(id) ON DELETE CASCADE,
  source             TEXT NOT NULL,
  attempts           INTEGER NOT NULL DEFAULT 1 CHECK (attempts >= 1),
  first_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_reason        TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (customer_id, kind, ref, source)
);
CREATE INDEX IF NOT EXISTS idx_signature_blocks_recent ON rmm_signature_blocks (last_at);

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'doku') THEN
    GRANT SELECT, INSERT ON rmm_trustlist TO doku;
    GRANT USAGE, SELECT ON SEQUENCE rmm_trustlist_id_seq TO doku;
    GRANT SELECT, INSERT, UPDATE, DELETE ON rmm_signature_blocks TO doku;
  END IF;
END $$;
