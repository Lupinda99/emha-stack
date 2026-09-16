-- 009_agent_commands.sql — Heartbeat, Befehlswarteschlange, Agent-Versionen
-- (Masterplan Kap. 9, 103, 127–130, 153)
--
-- Bis hierher konnte ein Agent nur Daten einreichen. Ab jetzt kann ihm der Server etwas sagen.
-- Die Sicherheitsgrenze, die vorher "es gibt keine Befehle" hieß, wandert in drei Mechanismen:
--   1. fester Befehlskatalog in command-state.js (kein Script, keine Shell) — was dort nicht
--      steht, kann kein Techniker anlegen und kein Agent ausführen,
--   2. jeder Befehl hat Ziel-Agent, weltweit eindeutige ID und Ablauf (Kap. 155.9), der Agent
--      führt eine ID genau einmal aus (Kap. 155.10, lokale Historie),
--   3. Anlegen verlangt das Recht rmm.command.<typ> (permissions.js) und wird auditiert.

ALTER TABLE rmm_agents ADD COLUMN IF NOT EXISTS last_heartbeat_at TIMESTAMPTZ;
-- '' | ok | pending_reboot | degraded — was der Agent selbst über sich sagt
ALTER TABLE rmm_agents ADD COLUMN IF NOT EXISTS heartbeat_state   TEXT NOT NULL DEFAULT '';
-- true = läuft als Dienst (Heartbeat/Befehle), false = nur geplante Aufgaben (Collector 1.x)
ALTER TABLE rmm_agents ADD COLUMN IF NOT EXISTS service_mode      BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS idx_agents_heartbeat ON rmm_agents (last_heartbeat_at);

-- Persistente Queue in Postgres (Kap. 103). Kein Broker; der Vertrag (poll/result) ist so
-- geschnitten, dass später ein Broker die Zustellung übernehmen kann, ohne den Agent zu ändern.
CREATE TABLE IF NOT EXISTS rmm_commands (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id   INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  agent_id      INTEGER NOT NULL REFERENCES rmm_agents(id) ON DELETE CASCADE,
  -- RUN_INVENTORY | RUN_METRICS | RESTART_SERVICE | REBOOT  (Katalog in command-state.js)
  type          TEXT NOT NULL,
  -- z.B. {"service":"Spooler"}; der Server prüft gegen den Katalog und begrenzt auf 4 KB
  params        JSONB NOT NULL DEFAULT '{}'::jsonb,
  -- queued | delivered | running | success | failed | expired | cancelled  (Kap. 103)
  status        TEXT NOT NULL DEFAULT 'queued',
  created_by    TEXT NOT NULL DEFAULT '',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at    TIMESTAMPTZ NOT NULL,             -- Kap. 128: Pflicht, je Typ verschieden
  delivered_at  TIMESTAMPTZ,
  finished_at   TIMESTAMPTZ,
  exit_code     INTEGER,
  output        TEXT NOT NULL DEFAULT '',         -- max 16 KB (Kap. 130), Server schneidet ab
  result_id     TEXT NOT NULL DEFAULT ''          -- vom Agent; gleiche ID erneut = keine Änderung (Kap. 127)
);
-- Der Poll-Pfad: "was liegt für diesen Agenten an" — nur offene Befehle im Index.
CREATE INDEX IF NOT EXISTS idx_commands_poll
  ON rmm_commands (agent_id, created_at) WHERE status IN ('queued', 'delivered');
CREATE INDEX IF NOT EXISTS idx_commands_customer ON rmm_commands (customer_id, created_at DESC);

-- Kompatibilitätsmatrix (Kap. 153): genau eine Zeile, vom Betreiber gepflegt.
CREATE TABLE IF NOT EXISTS rmm_agent_versions (
  id                  INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  current_version     TEXT NOT NULL DEFAULT '',
  recommended_version TEXT NOT NULL DEFAULT '',
  minimum_version     TEXT NOT NULL DEFAULT '1.0.0',
  updated_by          TEXT NOT NULL DEFAULT '',
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO rmm_agent_versions (id) VALUES (1) ON CONFLICT DO NOTHING;
