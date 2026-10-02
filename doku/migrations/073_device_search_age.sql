-- 073_device_search_age.sql — Anschaffungsdatum am Gerät (Hardwarealter) und Indizes für die
-- vertiefte Gerätesuche (Paket rl-suche-bericht, 2026-10-02).
--
-- 1. general_devices.anschaffungsdatum: Form wie warranty_until (Migration 032) — TEXT, leer =
--    unbekannt, ISO-Datum JJJJ-MM-TT. Der generische Datensatz-Pfad (registerRecordType, dateFields)
--    prüft und speichert es als ISO; bestehende Geräte bleiben mit '' und verhalten sich wie bisher.
--    Das Alter wird nie geschätzt: ohne Eintrag kein Alter, auch nicht aus dem BIOS-Datum.
--
-- 2. Suche: ein Begriff trifft jetzt auch die MAC-Adresse (egal ob aa:bb, AA-BB oder aabb), die
--    Seriennummer, den Hostnamen des Agenten, den zuletzt angemeldeten Benutzer und die Tags.
--    - Der MAC-Ausdruck unten ist derselbe wie in lib/device-search.js (macNorm): Trenner fallen weg,
--      das Komma zwischen mehreren Adressen bleibt. Der Index trägt Vergleiche und Präfixsuche;
--      eine Teilzeichenketten-Suche (LIKE '%…%') liest je Kunde die Geräte (einige Tausend Zeilen) —
--      dafür gibt es bewusst keine Erweiterung pg_trgm (braucht Rechte, die die App-Rolle nicht hat).
--    - tag_assignments: die Suche fragt „Tags dieses Geräts" (entity_type, entity_id) — dafür gibt es
--      schon idx_tag_assignments_entity (Migration 001). Neu ist die Gegenrichtung „Geräte mit diesem
--      Tag" (tag_id, entity_type), die der Tag-Filter und die Tag-Suche über Namen brauchen.
--    - rmm_agents.hostname: partieller Index für die Hostnamen-Suche je Gerät.
--
-- Additiv und idempotent (IF NOT EXISTS), keine bestehende Zeile wird angefasst.
ALTER TABLE general_devices ADD COLUMN IF NOT EXISTS anschaffungsdatum TEXT NOT NULL DEFAULT '';

-- Für „älter als 5 Jahre" und die Berichte günstig; bei leerem Feld (der Regelfall) kostet es nichts.
CREATE INDEX IF NOT EXISTS idx_general_devices_anschaffung ON general_devices (customer_id, anschaffungsdatum) WHERE anschaffungsdatum <> '';

CREATE INDEX IF NOT EXISTS idx_gd_mac_norm ON general_devices (customer_id, (regexp_replace(lower(mac_adresse), '[^0-9a-f,]', '', 'g'))) WHERE mac_adresse <> '';

CREATE INDEX IF NOT EXISTS idx_tag_assignments_tag ON tag_assignments (tag_id, entity_type, entity_id);

CREATE INDEX IF NOT EXISTS idx_rmm_agents_gd_hostname ON rmm_agents (general_device_id, lower(hostname)) WHERE general_device_id IS NOT NULL;
