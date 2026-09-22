-- 017_agent_killswitch.sql — Notaus für die Befehlsauslieferung
-- (Sicherheitsbericht 2026-09-22, Abschnitt 1.18 / AP-2)
--
-- Bis hierher gab es Quarantäne nur JE AGENT (POST /api/agents/:id/quarantine). Beim Verdacht
-- „unser doku ist kompromittiert" hätte jemand 3000 Agenten einzeln sperren müssen — in genau der
-- Lage, in der niemand Zeit dafür hat.
--
-- Diese Migration legt keine neue Tabelle an. Die Ebenen, die ein Notaus braucht
-- (global | customer | location | device), hat rmm_feature_flags seit Migration 010 bereits; es
-- fehlte nur ein Flag, das im AUSLIEFERPFAD ausgewertet wird statt beim Anlegen eines Befehls.
-- Das tut jetzt agent-api.js (GET /api/agent/v1/commands und der Heartbeat).
--
-- Wirkung im Betrieb:
--   UPDATE rmm_feature_flags SET enabled = false WHERE flag = 'agent_commands' AND scope = 'global';
--     → kein Agent bekommt mehr einen Befehl; alle melden weiter (Messwerte, Inventar, Heartbeat)
--       und zeigen „Quarantäne" im Taskleistensymbol.
--   INSERT … (flag,'customer',<id>,false) → nur die Agenten dieses Kunden.
-- Das Umlegen läuft über PUT /api/rmm/flags (Recht rmm.flags.edit) und wird dort auditiert.
--
-- Standard AN: die Zeile hier setzt enabled = true. feature-flags.js führt für dieses eine Flag
-- zusätzlich defaultEnabled = true, damit eine fehlende Zeile die Flotte nicht anhält — ein
-- Notaus darf nicht durch Vergessen ausgelöst werden, nur durch eine ausdrückliche Entscheidung.
INSERT INTO rmm_feature_flags (flag, scope, enabled, updated_by)
VALUES ('agent_commands', 'global', true, 'migration 017')
ON CONFLICT DO NOTHING;
