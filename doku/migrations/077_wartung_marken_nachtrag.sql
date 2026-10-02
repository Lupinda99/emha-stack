-- 077_wartung_marken_nachtrag.sql — Nachtrag zu 066 (Nachbesserung Welle G, Review-Rest).
--
-- Migration 066 gab jedem beim Einspielen schon laufenden Fenster rückwirkend die Beginn-Marke
-- (started_event_at = starts_at), OHNE dass je ein maintenance.started entstand. Sein Ende meldete der Minutentakt
-- später trotzdem als maintenance.ended — ein Ende ohne Beginn bei Zeitleiste und Webhooks. Hier wird für diese
-- Fenster auch die Ende-Marke gesetzt: wo kein Beginn gemeldet wurde, folgt kein Ende.
--
-- Erkennbar sind sie an started_event_at = starts_at: die Rückwirkung von 066 setzt genau das, der Takt dagegen die
-- Zeit seines Laufs. Betroffen sind nur Einzelfenster (recurrence IS NULL), die noch laufen (ended_at IS NULL, Ende
-- liegt vor uns) und deren Ende noch nicht gemeldet ist. Bereits gemeldete Enden bleiben unberührt.
--
-- Rein additiv und mehrfach ausführbar (die zweite Ausführung findet keine Zeile mehr).

UPDATE rmm_maintenance
   SET ended_event_at = ends_at
 WHERE recurrence IS NULL
   AND started_event_at = starts_at
   AND ended_event_at IS NULL
   AND ended_at IS NULL
   AND ends_at > now();
