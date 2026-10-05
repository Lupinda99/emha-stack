-- 078_automatik_haertung.sql — Restposten der Automatik (Paket rp-automatik, Review Welle rl-1).
--
-- 1. Idempotenz der Befehls-Aktionen (Review rl-w1, Befund 4): rmm_commands.automation_step trägt den
--    Schlüssel des Schritts (rmm_automation_rules.actions[].key), zusammen mit automation_run_id
--    eindeutig. Stirbt der Prozess zwischen dem Einreihen des Befehls und dem Speichern des Schritts,
--    findet die Engine den Befehl wieder (lib/automation-engine.js, Schritt „sending“), statt einen
--    zweiten anzulegen — und der Index verhindert ihn ohnehin.
-- 2. Bedenkzeit für Automatik-Regeln mit Geräte-Aktionen (Risiko aus Paket rl-automation): neue Art
--    'automation_rule' in rmm_holds und rmm_automation_rules.hold_id wie rmm_checks.hold_id (051) — bis
--    zum Ablauf läuft die Regel nicht, ein Abbruch schaltet sie aus (lib/rmm-hold.js).
--
-- Rein additiv, mehrfach ausführbar. Die neue Spalte am Befehl hat keine Vorgabe (kein Umschreiben
-- der großen Tabelle), der Index ist partiell (nur Befehle einer Automatik).

ALTER TABLE rmm_commands ADD COLUMN IF NOT EXISTS automation_step TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_commands_automation_step ON rmm_commands (automation_run_id, automation_step)
  WHERE automation_run_id IS NOT NULL AND automation_step IS NOT NULL;

ALTER TABLE rmm_automation_rules ADD COLUMN IF NOT EXISTS hold_id INTEGER REFERENCES rmm_holds(id) ON DELETE SET NULL;

-- CHECK der Antragsarten um 'automation_rule' erweitern. Der Name stammt aus CREATE TABLE (051); zur
-- Sicherheit jede CHECK-Bedingung auf kind entfernen, die die Arten aufzählt, dann neu anlegen.
DO $$
DECLARE
  c record;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint
     WHERE conrelid = 'rmm_holds'::regclass AND contype = 'c'
       AND pg_get_constraintdef(oid) LIKE '%kind%' AND pg_get_constraintdef(oid) LIKE '%command_batch%'
  LOOP
    EXECUTE format('ALTER TABLE rmm_holds DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;
ALTER TABLE rmm_holds DROP CONSTRAINT IF EXISTS rmm_holds_kind_check;
ALTER TABLE rmm_holds
  ADD CONSTRAINT rmm_holds_kind_check CHECK (kind IN ('command', 'command_batch', 'job_run', 'job', 'check', 'agent_revoke', 'agent_retire',
                                                     'profile_revoke', 'reboot_request', 'setting_off', 'automation_rule'));
