-- 027_remote_desktop.sql — Fernsteuerung über MeshCentral (Masterplan Kap. 26, 74–78, 137)
--
-- mesh_node_id: die Kennung des MeshCentral-Agenten auf diesem Gerät (vom EMHA-Agenten nach der
--   Installation gemeldet). Ohne sie gibt es keine Sitzung.
-- mesh_group: in welche Gerätegruppe er installiert wurde (consent | unattended) — entscheidet, ob
--   der Benutzer zustimmen muss (Kap. 77).
-- rmm_remote_sessions: wer wann auf welches Gerät geschaltet hat (Kap. 78, Session Audit). Was in
--   der Sitzung geschah, zeichnet MeshCentral selbst auf (localSessionRecording).

ALTER TABLE rmm_agents ADD COLUMN IF NOT EXISTS mesh_node_id TEXT NOT NULL DEFAULT '';
ALTER TABLE rmm_agents ADD COLUMN IF NOT EXISTS mesh_group TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS rmm_remote_sessions (
  id           BIGSERIAL PRIMARY KEY,
  agent_id     INTEGER NOT NULL REFERENCES rmm_agents(id) ON DELETE CASCADE,
  customer_id  INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  opened_by    TEXT NOT NULL,
  mode         TEXT NOT NULL DEFAULT 'desktop',   -- desktop | terminal | files
  consent      TEXT NOT NULL DEFAULT '',
  opened_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_remote_sessions_agent ON rmm_remote_sessions (agent_id, opened_at DESC);
