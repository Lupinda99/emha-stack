-- 052_rmm_swupdates.sql — Software-Updates von Drittanbietern (WinGet) als Richtlinie (Welle 1,
-- 2026-09-30; swupdates.js, swupdate-engine.js). Rein additiv.
--
-- rmm_swupdate_state: je Gerät und Paket der Stand aus der täglichen WinGet-Abfrage
--   (SOFTWARE_UPGRADES) und aus den Aktualisierungen (WINGET_UPGRADE). Anders als
--   rmm_device_software_upgrades (wird bei jedem Lauf ersetzt) bleibt eine Zeile nach der
--   Aktualisierung als 'installed' stehen: die Beobachtungszeit des nächsten Rings braucht den
--   Zeitpunkt, und die Übersicht zeigt „aktualisiert".
--   available_since: seit wann DIESE verfügbare Version gemeldet ist (Ringe zählen ab hier).
--   attempts: Versuche für die aktuelle verfügbare Version; fail_streak: Fehlschläge in Folge
--   (Alarm ab swUpdateAlertAfter).
-- rmm_swupdate_approvals: „Jetzt freigeben" bzw. „nie aktualisieren" je Paket, für einen Kunden
--   oder alle (customer_id NULL). Eine Freigabe gilt für alles, was beim Freigeben gemeldet war.
-- rmm_swupdate_log: Verlauf je Aktualisierung mit Ergebnis als Wort (Rückmeldung je Paket).
CREATE TABLE IF NOT EXISTS rmm_swupdate_state (
  agent_id           INTEGER NOT NULL REFERENCES rmm_agents(id) ON DELETE CASCADE,
  package_id         TEXT NOT NULL,
  name               TEXT NOT NULL DEFAULT '',
  source             TEXT NOT NULL DEFAULT 'winget',
  installed_version  TEXT NOT NULL DEFAULT '',
  available          TEXT NOT NULL DEFAULT '',
  truncated          BOOLEAN NOT NULL DEFAULT false,
  pinned             BOOLEAN NOT NULL DEFAULT false,
  status             TEXT NOT NULL DEFAULT 'detected' CHECK (status IN ('detected', 'installing', 'installed', 'reboot_required', 'failed')),
  first_seen_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  available_since    TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  installed_at       TIMESTAMPTZ,
  attempts           INTEGER NOT NULL DEFAULT 0,
  fail_streak        INTEGER NOT NULL DEFAULT 0,
  last_attempt_at    TIMESTAMPTZ,
  last_result        TEXT NOT NULL DEFAULT '',
  last_command_id    UUID,
  PRIMARY KEY (agent_id, package_id)
);
CREATE INDEX IF NOT EXISTS idx_swupdate_state_pkg ON rmm_swupdate_state (package_id);
CREATE INDEX IF NOT EXISTS idx_swupdate_state_open ON rmm_swupdate_state (agent_id) WHERE status IN ('detected', 'failed', 'installing');

CREATE TABLE IF NOT EXISTS rmm_swupdate_approvals (
  id           SERIAL PRIMARY KEY,
  customer_id  INTEGER REFERENCES customers(id) ON DELETE CASCADE,
  package_id   TEXT NOT NULL,
  decision     TEXT NOT NULL CHECK (decision IN ('approved', 'declined')),
  skip_rings   BOOLEAN NOT NULL DEFAULT true,
  note         TEXT NOT NULL DEFAULT '',
  decided_by   TEXT NOT NULL DEFAULT '',
  decided_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- Bedenkzeit (lib/rmm-hold.js): bei Kunden mit eingeschalteter Bedenkzeit wirkt eine Freigabe
  -- erst nach Ablauf — bis dahin lässt sie sich zurücknehmen, ohne dass etwas installiert wurde.
  effective_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_swupdate_approval ON rmm_swupdate_approvals (lower(package_id), COALESCE(customer_id, 0));

CREATE TABLE IF NOT EXISTS rmm_swupdate_log (
  id            BIGSERIAL PRIMARY KEY,
  customer_id   INTEGER REFERENCES customers(id) ON DELETE CASCADE,
  agent_id      INTEGER REFERENCES rmm_agents(id) ON DELETE CASCADE,
  hostname      TEXT NOT NULL DEFAULT '',
  package_id    TEXT NOT NULL,
  name          TEXT NOT NULL DEFAULT '',
  from_version  TEXT NOT NULL DEFAULT '',
  to_version    TEXT NOT NULL DEFAULT '',
  outcome       TEXT NOT NULL CHECK (outcome IN ('success', 'reboot', 'not_applicable', 'failed', 'cancelled')),
  reason        TEXT NOT NULL DEFAULT '',
  exit_code     INTEGER,
  command_id    UUID,
  created_by    TEXT NOT NULL DEFAULT '',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_swupdate_log_customer ON rmm_swupdate_log (customer_id, created_at DESC);

ALTER TABLE rmm_agents ADD COLUMN IF NOT EXISTS last_swupdate_install_at TIMESTAMPTZ;
