-- 005_agent_basics.sql — was ein Agent bei der Registrierung über sich mitteilt
--
-- Bisher meldete ein Agent nur Hostname und Identität. Das reicht, um ihn wiederzuerkennen, aber
-- nicht, um daraus ein brauchbares Gerät in der Dokumentation anzulegen — das hätte einen Namen
-- und sonst nichts.
--
-- Der Collector ermittelt Betriebssystem, Geräteart, IP und MAC ohnehin, bevor er sich meldet
-- (SystemCollector und NetworkCollector laufen vor dem Enrollment). Diese vier Angaben kosten im
-- Registrierungspaket praktisch nichts und machen aus "Gerät anlegen" einen sinnvollen Vorgang
-- statt einer leeren Hülle.
--
-- Bewusst NICHT mehr: alles Weitere gehört ins Inventar, das durch die Prüfstrecke läuft. Hier
-- steht nur, was nötig ist, damit ein Mensch entscheiden kann, ob dieses Gerät angelegt werden
-- soll — und was danach als Grundstock drinsteht.

ALTER TABLE rmm_agents ADD COLUMN IF NOT EXISTS os          TEXT NOT NULL DEFAULT '';
ALTER TABLE rmm_agents ADD COLUMN IF NOT EXISTS device_type TEXT NOT NULL DEFAULT '';
ALTER TABLE rmm_agents ADD COLUMN IF NOT EXISTS ip_address  TEXT NOT NULL DEFAULT '';
ALTER TABLE rmm_agents ADD COLUMN IF NOT EXISTS mac_address TEXT NOT NULL DEFAULT '';
