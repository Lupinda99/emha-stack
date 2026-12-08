-- Fernsteuerung im Kundenkreis, Nachprüfung zu Review kke-fern3 (Befund 5): das Trennen beim Entfernen des
-- Technikerbenutzers eines beschränkten Kontos je Gerät verfolgen (lib/mesh-users.js retryTechResets).
-- Angefordert ist es erst, wenn ein REMOTE_RESET-Befehl existiert (command_id, attempts); bestätigt, wenn er
-- „success“ oder „warning“ meldet (confirmed_at). Sonst höchstens 3 Befehle, frühestens stündlich, danach
-- gave_up_at und ein Eintrag „Sitzung nicht trennbar“ im Verlauf. Neue Tabelle, nichts Bestehendes geändert.
CREATE TABLE IF NOT EXISTS rmm_mesh_user_resets (
  mesh_user    TEXT NOT NULL,
  agent_id     INTEGER NOT NULL,
  attempts     INTEGER NOT NULL DEFAULT 0,
  last_at      TIMESTAMPTZ,
  command_id   BIGINT,
  confirmed_at TIMESTAMPTZ,
  gave_up_at   TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (mesh_user, agent_id)
);
CREATE INDEX IF NOT EXISTS idx_mesh_user_resets_open ON rmm_mesh_user_resets (mesh_user)
  WHERE confirmed_at IS NULL AND gave_up_at IS NULL;
