-- 025_files_registry_terminal.sql — Dateiübertragung und Live-Terminal (Masterplan Kap. 80, 81, 86)
--
-- rmm_file_transfers: eine Übertragung zwischen Browser und Gerät, IMMER über den Server und nie
-- durch rmm_commands.payload (Kap. 80: "Große Dateiübertragungen laufen nicht durch …payload").
-- Kurzlebig (expires_at), an Agent, Benutzer und Pfad gebunden (Kap. 81), SHA-256 am Ende.
-- Die Datei selbst liegt im Upload-Volume unter transfers/<id> und wird mit der Zeile entfernt.
--
-- rmm_terminal_sessions / rmm_terminal_input: das Live-Terminal läuft über einen eigenen Kanal
-- (lib/terminal-hub.js), nicht über die Befehlswarteschlange (Kap. 86: "Interactive Mode nutzt den
-- Remote-/Realtime-Kanal"). Jede Eingabe wird protokolliert (Kap. 30) — die Ausgabe nicht, sie
-- kann beliebig groß sein und gehört nicht dauerhaft in die Datenbank.

CREATE TABLE IF NOT EXISTS rmm_file_transfers (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id     INTEGER NOT NULL REFERENCES rmm_agents(id) ON DELETE CASCADE,
  customer_id  INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  direction    TEXT NOT NULL CHECK (direction IN ('from_device', 'to_device')),
  path         TEXT NOT NULL,                 -- Pfad auf dem Gerät
  file_name    TEXT NOT NULL DEFAULT '',
  size         BIGINT NOT NULL DEFAULT 0,
  received     BIGINT NOT NULL DEFAULT 0,
  sha256       TEXT NOT NULL DEFAULT '',
  status       TEXT NOT NULL DEFAULT 'pending', -- pending | transferring | ready | done | failed | expired
  detail       TEXT NOT NULL DEFAULT '',
  command_id   UUID,
  created_by   TEXT NOT NULL DEFAULT '',
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at   TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_file_transfers_agent ON rmm_file_transfers (agent_id, created_at DESC);

CREATE TABLE IF NOT EXISTS rmm_terminal_sessions (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id      INTEGER NOT NULL REFERENCES rmm_agents(id) ON DELETE CASCADE,
  customer_id   INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  shell         TEXT NOT NULL CHECK (shell IN ('powershell', 'cmd')),
  opened_by     TEXT NOT NULL,
  opened_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_at     TIMESTAMPTZ,
  close_reason  TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_terminal_sessions_agent ON rmm_terminal_sessions (agent_id, opened_at DESC);

CREATE TABLE IF NOT EXISTS rmm_terminal_input (
  id          BIGSERIAL PRIMARY KEY,
  session_id  UUID NOT NULL REFERENCES rmm_terminal_sessions(id) ON DELETE CASCADE,
  at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  text        TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_terminal_input_session ON rmm_terminal_input (session_id, at);
