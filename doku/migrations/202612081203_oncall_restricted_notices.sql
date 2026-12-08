-- Kundenkreis-Entscheidungen A3: Bereitschaftspläne nehmen keine beschränkten Konten auf. Steht ein Konto, das
-- später beschränkt wurde, noch in einem Plan, geht eine Meldung an die Unbeschränkten — je Plan und Konto höchstens
-- einmal am (Berliner) Tag. Diese Tabelle merkt den Tag der letzten Meldung (lib/oncall-scope.js noticeRestricted).
-- Rein additiv: neue Tabelle, alter Code läuft unverändert weiter.
CREATE TABLE IF NOT EXISTS rmm_oncall_restricted_notices (
  plan_id     INTEGER NOT NULL REFERENCES rmm_oncall_plans(id) ON DELETE CASCADE,
  account     TEXT NOT NULL,
  notified_on DATE NOT NULL,
  PRIMARY KEY (plan_id, account)
);
