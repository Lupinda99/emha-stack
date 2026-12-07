-- Geheime Befehlsparameter (rmm_commands.secret_params, verschlüsselt: Kennwörter für
-- LOCALUSER_*, geheime Skriptparameter, SNMP-Community) sofort leeren, sobald ein Befehl
-- endgültig beendet ist — gleich auf welchem Weg (abgebrochen, abgelaufen, widerrufen, Gerät
-- entfernt, Ergebnis). Eine zentrale Stelle statt einer Kopie in jeder Anweisung; bisher blieben
-- Enroll-Sperre, Agent sperren, Sammel-Außerbetriebnahme, Patch-Bremse, Vorfall-Isolation und
-- Job-Abbruch bis zur Löschfrist (90 Tage) im Bestand (Review W4 Agent-Paket B Nr. 3).
-- Endzustände = commandState.FINAL_STATUSES (secret-params-abbruch.test.js hält beides gleich).
CREATE OR REPLACE FUNCTION rmm_commands_clear_secret() RETURNS trigger AS $$
BEGIN
  IF NEW.status IN ('success', 'failed', 'warning', 'expired', 'cancelled') AND NEW.secret_params <> '' THEN
    NEW.secret_params := '';
  END IF;
  RETURN NEW;
END
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS rmm_commands_clear_secret ON rmm_commands;
CREATE TRIGGER rmm_commands_clear_secret
  BEFORE INSERT OR UPDATE OF status ON rmm_commands
  FOR EACH ROW EXECUTE FUNCTION rmm_commands_clear_secret();

-- Altbestand einmal leeren.
UPDATE rmm_commands SET secret_params = '' WHERE status IN ('success', 'failed', 'warning', 'expired', 'cancelled') AND secret_params <> '';
