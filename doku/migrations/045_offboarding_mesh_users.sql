-- 045_offboarding_mesh_users.sql — Offboarding Techniker und MeshCentral-Benutzer je Techniker
-- (Tiefe-Audit A8, Paket P1-4, Szenarien 7 und 8). Rein additiv.
--
-- rmm_mesh_users: je Authentik-Nutzer EIN MeshCentral-Benutzer user//t-<UID-Präfix>, kein
--   Site-Admin, Zufallskennwort (von MeshCentral erzeugt, nirgends gespeichert). doku legt ihn beim
--   ersten Sitzungsstart an und löscht ihn beim Offboarding bzw. im Aufräumlauf.
-- rmm_remote_grants: Recht dieses Benutzers auf GENAU einen Knoten je Modus, zeitlich begrenzt.
--   MeshCentral bekommt je (Benutzer, Knoten) die Vereinigung der noch gültigen Modi.
--   mesh_synced: erst wenn MeshCentral den Stand bestätigt hat, gilt ein Recht als gesetzt bzw. entzogen.
-- rmm_remote_sessions.mesh_user / closed_at: welcher Mesh-Benutzer die Sitzung hatte, wann ihr
--   Recht endete (abgelaufen oder entzogen).
-- audit_log.record_table / record_id: welcher Datensatz aufgedeckt wurde (Passwort-Einzelabruf) —
--   Grundlage für „rotieren empfohlen" beim Offboarding. Ältere Einträge haben NULL.
-- secret_rotation_flags: „rotieren empfohlen" je Datensatz und Feld; erledigt sich, sobald ein neuer
--   Wert gespeichert wird (secret_history) oder jemand es von Hand abhakt.
-- rmm_jobs.owner: wer für einen Job mit Zeitplan einsteht. Leer = created_by (Altbestand).
-- customer_offboarding: Checkliste „Kunde kündigt" (Szenario 8), je Kunde und Schritt.

CREATE TABLE IF NOT EXISTS rmm_mesh_users (
  mesh_user     TEXT PRIMARY KEY,                 -- user//t-<12 hex>
  authentik_uid TEXT NOT NULL,
  username      TEXT NOT NULL DEFAULT '',
  email         TEXT NOT NULL DEFAULT '',
  display_name  TEXT NOT NULL DEFAULT '',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at    TIMESTAMPTZ,
  deleted_by    TEXT NOT NULL DEFAULT '',
  deleted_reason TEXT NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_mesh_users_uid ON rmm_mesh_users (authentik_uid);

ALTER TABLE rmm_remote_sessions ADD COLUMN IF NOT EXISTS mesh_user TEXT NOT NULL DEFAULT '';
ALTER TABLE rmm_remote_sessions ADD COLUMN IF NOT EXISTS closed_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_remote_sessions_open ON rmm_remote_sessions (opened_by) WHERE closed_at IS NULL;

CREATE TABLE IF NOT EXISTS rmm_remote_grants (
  id            BIGSERIAL PRIMARY KEY,
  session_id    BIGINT REFERENCES rmm_remote_sessions(id) ON DELETE SET NULL,
  agent_id      INTEGER REFERENCES rmm_agents(id) ON DELETE SET NULL,
  mesh_user     TEXT NOT NULL,
  node_id       TEXT NOT NULL,
  mode          TEXT NOT NULL CHECK (mode IN ('desktop', 'terminal', 'files')),
  granted_by    TEXT NOT NULL DEFAULT '',
  granted_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at    TIMESTAMPTZ NOT NULL,
  revoked_at    TIMESTAMPTZ,
  revoked_by    TEXT NOT NULL DEFAULT '',
  revoke_reason TEXT NOT NULL DEFAULT '',         -- abgelaufen | entzogen | offboarding | fehler | …
  -- true = MeshCentral hat den aktuellen Stand dieses Rechts bestätigt (gesetzt bzw. entzogen).
  -- Entzogen gilt ein Recht erst mit revoked_at UND mesh_synced; der Aufräumlauf zieht nach.
  mesh_synced   BOOLEAN NOT NULL DEFAULT false
);
CREATE INDEX IF NOT EXISTS idx_remote_grants_active ON rmm_remote_grants (mesh_user, node_id) WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_remote_grants_expiry ON rmm_remote_grants (expires_at) WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_remote_grants_unsynced ON rmm_remote_grants (mesh_user, node_id) WHERE NOT mesh_synced;

ALTER TABLE audit_log ADD COLUMN IF NOT EXISTS record_table TEXT;
ALTER TABLE audit_log ADD COLUMN IF NOT EXISTS record_id    INTEGER;
CREATE INDEX IF NOT EXISTS idx_audit_secret_reveals ON audit_log (actor, created_at DESC) WHERE action IN ('secret-revealed', 'secret-copied');

CREATE TABLE IF NOT EXISTS secret_rotation_flags (
  id           BIGSERIAL PRIMARY KEY,
  table_name   TEXT NOT NULL,
  record_id    INTEGER NOT NULL,
  field        TEXT NOT NULL,
  customer_id  INTEGER REFERENCES customers(id) ON DELETE CASCADE,
  reason       TEXT NOT NULL DEFAULT '',
  flagged_by   TEXT NOT NULL DEFAULT '',
  flagged_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  cleared_at   TIMESTAMPTZ,
  cleared_by   TEXT NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_rotation_flags_open ON secret_rotation_flags (table_name, record_id, field) WHERE cleared_at IS NULL;

ALTER TABLE rmm_jobs ADD COLUMN IF NOT EXISTS owner TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS customer_offboarding (
  customer_id  INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  step         TEXT NOT NULL,
  done_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  done_by      TEXT NOT NULL DEFAULT '',
  note         TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (customer_id, step)
);
