-- 013_agent_reenrollment.sql — Wiederanmeldung einer bereits registrierten Identität (Befund 4)
--
-- Bisher galt: meldet sich dieselbe Hardware-Identität desselben Kunden erneut an, bekommt der
-- bestehende Agent einfach ein neues credential_hash, status = 'active' und revoked_at = NULL.
-- Nachgewiesen werden musste dafür nichts. Wer einen Enrollment-Token hatte und eine MachineGuid
-- kannte (die die Agentenliste jedem Angemeldeten auslieferte, siehe Befund 5), übernahm damit
-- einen produktiven Agenten: der echte Agent verlor still seinen Zugang, und eine ausgesprochene
-- Sperre hob sich von selbst wieder auf.
--
-- Neu: eine Wiederanmeldung auf eine LEBENDE Identität tauscht das Credential nicht mehr, sondern
-- legt sich hier als "wartet auf Freigabe" ab. Ein Mensch entscheidet; erst mit seiner Freigabe
-- wandert das neue Credential auf den Agenten. Ein echter Neuinstall auf demselben Rechner wird
-- damit nicht blockiert, sondern nur einmal bestätigt.
--
-- Warum eine eigene Tabelle und kein weiterer Status in rmm_agents: dort sind
-- (customer_id, machine_guid) und (customer_id, smbios_uuid) je partiell EINDEUTIG — also genau
-- die Identität, um die sich der ganze Fall dreht. Eine zweite Zeile dafür kann es nicht geben.

CREATE TABLE IF NOT EXISTS rmm_agent_reenrollments (
  id              SERIAL PRIMARY KEY,
  agent_id        INTEGER NOT NULL REFERENCES rmm_agents(id) ON DELETE CASCADE,
  customer_id     INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  location_id     INTEGER REFERENCES locations(id) ON DELETE SET NULL,
  profile_id      INTEGER REFERENCES rmm_enrollment_profiles(id) ON DELETE SET NULL,

  hostname        TEXT NOT NULL DEFAULT '',
  machine_guid    TEXT NOT NULL DEFAULT '',
  smbios_uuid     TEXT NOT NULL DEFAULT '',
  serial          TEXT NOT NULL DEFAULT '',
  agent_version   TEXT NOT NULL DEFAULT '',
  os              TEXT NOT NULL DEFAULT '',
  device_type     TEXT NOT NULL DEFAULT '',
  ip_address      TEXT NOT NULL DEFAULT '',
  mac_address     TEXT NOT NULL DEFAULT '',

  -- Wie überall in diesem Teil: gespeichert wird ausschließlich der Hash. Das Credential selbst
  -- steht genau einmal im Klartext, in der Antwort auf die Anmeldung. Der anfragende Rechner hält
  -- es damit bereits — wirkungslos, bis ein Mensch freigibt (agentFromToken kennt diese Tabelle
  -- nicht). So muss nach der Freigabe niemand mehr an den Rechner.
  credential_hash TEXT NOT NULL UNIQUE,

  -- pending | approved | rejected
  status          TEXT NOT NULL DEFAULT 'pending',
  source_ip       TEXT NOT NULL DEFAULT '',
  requested_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_at      TIMESTAMPTZ,
  decided_by      TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_reenroll_customer ON rmm_agent_reenrollments (customer_id, status);

-- Höchstens eine offene Anfrage je Agent: ein Collector, der es alle paar Minuten erneut versucht,
-- soll keine Liste erzeugen, sondern seine eine Anfrage auffrischen (ON CONFLICT ... DO UPDATE).
CREATE UNIQUE INDEX IF NOT EXISTS idx_reenroll_open
  ON rmm_agent_reenrollments (agent_id) WHERE status = 'pending';
