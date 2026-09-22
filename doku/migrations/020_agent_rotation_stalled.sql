-- 020_agent_rotation_stalled.sql — sichtbarer Zustand „Agent kann sein Credential nicht speichern"
-- (Review 2, Befund D5)
--
-- Die nachgereichte Rotation (Runde 1, Befund A2) rettet den Regelfall: geht die Heartbeat-Antwort
-- mit dem neuen Credential verloren, wird erneut rotiert und die Frist des vorgelegten beginnt von
-- vorn. Für den Dauerfehler — Platte voll, credential.bin gesperrt, DPAPI kaputt — hatte dieser
-- Zyklus aber keinen Ausstieg. Folgen, alle drei unbeaufsichtigt: das Höchstalter von 30 Tagen galt
-- faktisch nicht mehr (die Frist wurde alle zehn Minuten erneuert), und je Agent entstanden 144
-- Credential- und 144 Audit-Zeilen pro Tag, für immer.
--
-- Ab jetzt wird höchstens fünfmal in 24 Stunden nachgereicht. Danach hört der Server auf zu
-- rotieren UND hört auf, die Frist zu verlängern: das vorgelegte Credential läuft in seinem
-- bestehenden Fenster (bis zu 48 h) aus, der Agent fällt sichtbar aus statt unsichtbar
-- weiterzulaufen. Dieser Zeitstempel ist die Vorwarnung dafür — gesetzt, sobald die Grenze
-- erreicht ist, geleert, sobald sich der Agent wieder mit dem aktuellen Credential meldet.
--
-- Bewusst eine Spalte und kein rmm_alerts-Eintrag: Alerts hängen an einem Check und einem
-- general_device_id, ein Agent ohne zugeordnetes Gerät hätte also keinen. Die Oberfläche und die
-- Attention Queue lesen die Spalte direkt (siehe docs/betrieb/agent-sicherheit.md).
ALTER TABLE rmm_agents ADD COLUMN IF NOT EXISTS credential_rotation_stalled_at TIMESTAMPTZ;

-- Teilindex: gesucht wird immer nur „welche Agenten hängen gerade", nie der Normalfall.
CREATE INDEX IF NOT EXISTS idx_agents_rotation_stalled
  ON rmm_agents (credential_rotation_stalled_at) WHERE credential_rotation_stalled_at IS NOT NULL;
