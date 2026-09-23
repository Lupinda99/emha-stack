-- 024_patching.sql — Windows-Patchmanagement (Masterplan Kap. 22, 90–94)
--
-- rmm_device_patches: was der Agent bei seiner letzten Suche als ausstehend gemeldet hat, je Gerät
-- und Update, mit Zustand (detected → installing → installed | failed | reboot_required). Ein
-- Update, das bei einer späteren Suche fehlt, gilt als installiert (oder ersetzt) — die Windows
-- Update API meldet nur Ausstehendes.
--
-- rmm_patch_approvals: Freigaben je Update, global (customer_id NULL) oder je Kunde. Die
-- Kundenzeile gewinnt. Ohne Zeile entscheidet die Richtlinie (patchAutoApprove) — bei patchMode
-- "approve" nur die ausdrückliche Freigabe.

CREATE TABLE IF NOT EXISTS rmm_device_patches (
  agent_id         INTEGER NOT NULL REFERENCES rmm_agents(id) ON DELETE CASCADE,
  update_id        TEXT NOT NULL,
  revision         INTEGER NOT NULL DEFAULT 0,
  title            TEXT NOT NULL DEFAULT '',
  kb               TEXT NOT NULL DEFAULT '',
  severity         TEXT NOT NULL DEFAULT '',          -- MsrcSeverity: Critical | Important | Moderate | Low | ''
  categories       TEXT[] NOT NULL DEFAULT '{}',
  update_type      INTEGER NOT NULL DEFAULT 1,         -- 1 Software, 2 Treiber
  size_mb          REAL,
  reboot_behavior  INTEGER NOT NULL DEFAULT 0,         -- 0 nie, 1 immer, 2 kann
  released_at      TIMESTAMPTZ,
  status           TEXT NOT NULL DEFAULT 'detected',
  first_seen_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  installed_at     TIMESTAMPTZ,
  attempts         INTEGER NOT NULL DEFAULT 0,
  last_result      TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (agent_id, update_id)
);
CREATE INDEX IF NOT EXISTS idx_device_patches_update ON rmm_device_patches (update_id);
CREATE INDEX IF NOT EXISTS idx_device_patches_open ON rmm_device_patches (agent_id) WHERE status IN ('detected', 'failed', 'installing');

CREATE TABLE IF NOT EXISTS rmm_patch_approvals (
  id           SERIAL PRIMARY KEY,
  update_id    TEXT NOT NULL,
  customer_id  INTEGER REFERENCES customers(id) ON DELETE CASCADE,   -- NULL = alle Kunden
  decision     TEXT NOT NULL CHECK (decision IN ('approved', 'declined', 'deferred')),
  defer_until  TIMESTAMPTZ,
  note         TEXT NOT NULL DEFAULT '',
  decided_by   TEXT NOT NULL DEFAULT '',
  decided_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_patch_approvals_scope ON rmm_patch_approvals (update_id, COALESCE(customer_id, 0));

-- Wie lange ein Befehl LAUFEN darf, getrennt davon, bis wann er STARTEN darf (expires_at). Eine
-- Update-Installation im Wartungsfenster muss dort beginnen, darf aber über dessen Ende hinaus
-- fertig werden; ohne diese Spalte verbuchte der Aufräumlauf sie mitten in der Arbeit als
-- abgelaufen, und das echte Ergebnis wurde danach mit 409 abgewiesen. 0 = wie bisher.
ALTER TABLE rmm_commands ADD COLUMN IF NOT EXISTS run_limit_seconds INTEGER NOT NULL DEFAULT 0;

ALTER TABLE rmm_agents ADD COLUMN IF NOT EXISTS last_patch_scan_at TIMESTAMPTZ;
ALTER TABLE rmm_agents ADD COLUMN IF NOT EXISTS last_patch_install_at TIMESTAMPTZ;
ALTER TABLE rmm_agents ADD COLUMN IF NOT EXISTS patch_pending_reboot BOOLEAN NOT NULL DEFAULT false;
