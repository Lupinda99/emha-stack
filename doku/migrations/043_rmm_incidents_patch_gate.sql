-- 043_rmm_incidents_patch_gate.sql — Vorfall-Modus und Patch-Notbremse (Tiefen-Audit A8, P1-1/P1-3).
-- Additiv; keine bestehende Zeile wird verändert.
--
-- rmm_incidents: ein Vorfall je Gerät (Ransomware-Verdacht o. Ä.). Solange er offen ist, hält die
--   Automatik für das Gerät an (automation_paused, ausgewertet in command-queue.js), und die
--   Geräteakte zeigt ein Banner. isolation hält den Stand der Netz-Isolierung durch die
--   Bibliotheksskripte isolate-device / unisolate-device fest.
-- rmm_incident_events: Zeitleiste des Vorfalls. Beauftragte Befehle (Isolieren, Beweise) hängen
--   über command_id am Befehl; ihr Ergebnis wird beim Abschluss hierher KOPIERT (data), weil
--   rmm_commands.result nach einem Tag geleert wird (retention.js) — Beweise sollen bleiben.
-- rmm_patch_holds: ein Update ist zurückgehalten — vom Gesundheits-Tor (source 'gate'), von Hand
--   (source 'manual') oder als Rückzug einer Freigabe (source 'withdraw'). Solange eine Zeile ohne
--   lifted_at besteht, installiert die Automatik das Update nirgends (patch-engine.js). Aufheben
--   setzt lifted_at; die Zeile bleibt als Verlauf.

CREATE TABLE IF NOT EXISTS rmm_incidents (
  id                SERIAL PRIMARY KEY,
  customer_id       INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  general_device_id INTEGER REFERENCES general_devices(id) ON DELETE SET NULL,
  agent_id          INTEGER REFERENCES rmm_agents(id) ON DELETE SET NULL,
  device_name       TEXT NOT NULL DEFAULT '',                 -- denormalisiert, überlebt Löschung
  kind              TEXT NOT NULL DEFAULT 'ransomware' CHECK (kind IN ('ransomware', 'malware', 'account', 'other')),
  status            TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  summary           TEXT NOT NULL DEFAULT '',
  isolation         TEXT NOT NULL DEFAULT 'none'
                    CHECK (isolation IN ('none', 'requested', 'isolated', 'failed', 'release-requested', 'released')),
  isolated_at       TIMESTAMPTZ,
  released_at       TIMESTAMPTZ,
  automation_paused BOOLEAN NOT NULL DEFAULT true,
  alert_id          INTEGER REFERENCES rmm_alerts(id) ON DELETE SET NULL,
  ticket_label      TEXT NOT NULL DEFAULT '',
  ticket_url        TEXT NOT NULL DEFAULT '',
  opened_by         TEXT NOT NULL DEFAULT '',
  opened_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_by         TEXT NOT NULL DEFAULT '',
  closed_at         TIMESTAMPTZ,
  close_note        TEXT NOT NULL DEFAULT ''
);
-- Höchstens ein offener Vorfall je Gerät.
CREATE UNIQUE INDEX IF NOT EXISTS idx_incidents_open_device
  ON rmm_incidents (general_device_id) WHERE status = 'open' AND general_device_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_incidents_customer ON rmm_incidents (customer_id, opened_at DESC);

CREATE TABLE IF NOT EXISTS rmm_incident_events (
  id           BIGSERIAL PRIMARY KEY,
  incident_id  INTEGER NOT NULL REFERENCES rmm_incidents(id) ON DELETE CASCADE,
  at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- opened | command | ticket | note | isolation | automation | closed
  kind         TEXT NOT NULL,
  -- bei kind 'command': isolate | release | snapshot | processes | events-defender | events-security | events-system
  role         TEXT NOT NULL DEFAULT '',
  title        TEXT NOT NULL DEFAULT '',
  detail       TEXT NOT NULL DEFAULT '',
  command_id   UUID,
  status       TEXT NOT NULL DEFAULT '',
  finished_at  TIMESTAMPTZ,
  data         JSONB,
  actor        TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_incident_events_incident ON rmm_incident_events (incident_id, at);
CREATE INDEX IF NOT EXISTS idx_incident_events_command ON rmm_incident_events (command_id) WHERE command_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS rmm_patch_holds (
  id           SERIAL PRIMARY KEY,
  update_id    TEXT NOT NULL,
  customer_id  INTEGER REFERENCES customers(id) ON DELETE CASCADE,   -- NULL = alle Kunden
  source       TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('gate', 'manual', 'withdraw')),
  reason       TEXT NOT NULL DEFAULT '',
  stats        JSONB,
  held_by      TEXT NOT NULL DEFAULT '',
  held_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  lifted_by    TEXT NOT NULL DEFAULT '',
  lifted_at    TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_patch_holds_live ON rmm_patch_holds (update_id, COALESCE(customer_id, 0)) WHERE lifted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_patch_holds_update ON rmm_patch_holds (update_id, held_at DESC);

-- Zeitpunkt des letzten Installationsergebnisses je Gerät und Update (patch-engine.js
-- ingestInstall). Das Gesundheits-Tor zählt ein „failed" nur, wenn der Versuch im Beobachtungs-
-- fenster lag — last_seen_at ändert sich bei jeder täglichen Suche und taugt dafür nicht.
ALTER TABLE rmm_device_patches ADD COLUMN IF NOT EXISTS last_attempt_at TIMESTAMPTZ;
