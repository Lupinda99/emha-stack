-- 046_rmm_patch_wartung.sql — Wartung × Sicherheit × Vorfall und Patch-Engine robust
-- (Re-Audit R1-doku-rmm, Pakete S1/S2, Befunde N1, N2, N7). Rein additiv, mehrfach ausführbar.
--
-- rmm_checks.ignore_maintenance: Kategorie „immer melden". Ein solcher Check öffnet seinen Alarm
--   auch im Wartungsfenster, und die Benachrichtigung schweigt dafür nicht (N1). Vorgabe aus;
--   gesetzt für die Checks aus den Vorlagen „Sicherheit" (sec-*) und „Backup-Überwachung" (bak-*)
--   sowie Defender/Firewall aus den Grundschutz-Vorlagen. Wer das nicht will, schaltet es am Check ab.
-- rmm_alerts.kind 'help': „Hilfe angefordert" bekommt eine eigene Art (bisher ''), damit die
--   Benachrichtigung sie im Wartungsfenster erkennt (N2). Altbestand hier nachgezogen.
-- rmm_device_patches 'installing' ohne laufenden Befehl (N7): ein PATCH_INSTALL, der abgelaufen
--   oder storniert ist, ließ das Update für immer auf „wird installiert" stehen — der Tick nahm es
--   nie wieder. Der Altbestand geht zurück auf „ausstehend" (Versuch zählt nicht), mit Grund. Ab
--   jetzt erledigt das patch-engine.releaseStuckInstalls() in jedem Patch-Takt.

ALTER TABLE rmm_checks ADD COLUMN IF NOT EXISTS ignore_maintenance BOOLEAN NOT NULL DEFAULT false;

UPDATE rmm_checks SET ignore_maintenance = true
 WHERE NOT ignore_maintenance
   AND (template_key LIKE 'sec-%' OR template_key LIKE 'bak-%'
        OR template_key IN ('srv-defender', 'srv-firewall', 'ws-defender', 'ws-firewall'));

UPDATE rmm_alerts SET kind = 'help'
 WHERE kind = '' AND check_id IS NULL AND title LIKE 'Hilfe angefordert%';

UPDATE rmm_device_patches p
   SET status = 'detected', attempts = GREATEST(p.attempts - 1, 0),
       last_result = 'Installation ohne Ergebnis beendet (Befehl abgelaufen oder abgebrochen) — neuer Versuch im nächsten Wartungsfenster'
 WHERE p.status = 'installing'
   AND NOT EXISTS (SELECT 1 FROM rmm_commands c
                    WHERE c.agent_id = p.agent_id AND c.type = 'PATCH_INSTALL'
                      AND c.status IN ('queued', 'delivered', 'running'));
