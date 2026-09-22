-- 018_agent_credentials.sql — Credential-Rotation mit Überlappung
-- (Sicherheitsbericht 2026-09-22, Abschnitt 1.4 / AP-6; Masterplan Kap. 141)
--
-- Migration 003 hat rmm_agent_credentials bewusst NICHT angelegt und den Grund notiert: solange es
-- genau ein gültiges Credential je Agent gibt, wäre die zweite Tabelle eine leere Indirektion —
-- „sobald Credential-Rotation mit Überlappung dazukommt, wird sie ausgelagert, dann in einer
-- eigenen Migration". Das ist diese Migration.
--
-- Warum Überlappung: ein Tausch ohne zweites gültiges Credential ist ein Ausfallrisiko. Der Server
-- schickt das neue Credential in der Heartbeat-Antwort; geht diese Antwort verloren (Netz weg,
-- Dienst stirbt in genau dieser Sekunde, Ergebnis eines laufenden Befehls unterwegs), dann arbeitet
-- der Agent mit dem alten weiter. Das alte gilt deshalb noch 48 Stunden. Fehlgeschlagene Rotation
-- heißt: nichts verloren, beim nächsten Heartbeat noch einmal.
--
-- rmm_agents.credential_hash bleibt bestehen und trägt weiterhin das AKTUELLE Credential:
--   * die Spalte ist UNIQUE und wird von server.js (Freigabe einer Wiederanmeldung) geschrieben,
--   * agent-api.js fällt auf sie zurück, wenn zu einem Token keine Zeile hier existiert.
-- Damit funktioniert jeder heutige Pfad unverändert weiter, auch der, den diese Runde nicht anfasst.

CREATE TABLE IF NOT EXISTS rmm_agent_credentials (
  id              SERIAL PRIMARY KEY,
  agent_id        INTEGER NOT NULL REFERENCES rmm_agents(id) ON DELETE CASCADE,
  -- Wie überall im RMM: nur der Hash. Das Credential selbst existiert genau einmal im Klartext,
  -- in der Antwort, die es ausliefert.
  credential_hash TEXT NOT NULL UNIQUE,
  valid_from      TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- NULL = gilt bis auf Weiteres (genau eine solche Zeile je Agent). Ein Wert in der Zukunft =
  -- Überlappungsfenster nach einer Rotation. Ein Wert in der Vergangenheit = erledigt.
  valid_until     TIMESTAMPTZ,
  replaced_by     INTEGER REFERENCES rmm_agent_credentials(id) ON DELETE SET NULL,
  -- enroll | reenroll | rotate | backfill — woher diese Zeile stammt, für die Nachschau nach einem
  -- Vorfall („seit wann hat dieses Gerät welches Credential und warum").
  reason          TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_agent_credentials_agent ON rmm_agent_credentials (agent_id);
-- Der Anmeldepfad: ein Hash, eine Zeile. Teilindex auf die noch gültigen, weil abgelaufene Zeilen
-- über die Jahre die Mehrheit stellen und nie gesucht werden.
CREATE INDEX IF NOT EXISTS idx_agent_credentials_live
  ON rmm_agent_credentials (credential_hash) WHERE valid_until IS NULL;
-- Höchstens ein unbefristet gültiges Credential je Agent. Ohne diese Zusicherung könnte eine
-- fehlgeschlagene Rotation zwei „aktuelle" Zeilen hinterlassen und die Rotation liefe danach
-- gegen die falsche.
CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_credentials_current
  ON rmm_agent_credentials (agent_id) WHERE valid_until IS NULL;

-- Bestand übernehmen: jedes heute gültige Credential bekommt seine Zeile, mit dem
-- Registrierungszeitpunkt als valid_from — sonst sähe jedes Credential am Tag der Migration wie
-- frisch vergeben aus und die Rotation setzte 30 Tage zu spät ein.
-- Gesperrte Agenten kommen mit: agentFromToken lässt sie ohnehin über den Status nicht durch, und
-- eine Lücke in der Tabelle wäre schwerer zu erklären als eine wirkungslose Zeile.
INSERT INTO rmm_agent_credentials (agent_id, credential_hash, valid_from, reason)
SELECT id, credential_hash, COALESCE(enrolled_at, now()), 'backfill'
  FROM rmm_agents
 WHERE credential_hash <> ''
ON CONFLICT (credential_hash) DO NOTHING;
