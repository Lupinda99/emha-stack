-- 054_rmm_av.sql — Virenschutz-Überwachung, herstellerunabhängig (Welle 4, 2026-09-30; av.js,
-- av-engine.js, lib/av-parse.js). Rein additiv. Kein neuer Agent: der Server reiht das
-- Bibliotheksskript av-monitor (nur lesend, ohne Parameter) als RUN_SCRIPT ein und wertet die
-- JSON-Zeilen aus — Windows-Sicherheitscenter, Microsoft Defender, bekannte Drittprodukte.
--
-- rmm_av_agents: je Agent der Abfragestand und der zuletzt gemeldete Schutz.
--   products    zusammengeführte Produktliste (av.mergeProducts): Schlüssel, Name, Quelle, aktiv,
--               Echtzeitschutz, Signaturen aktuell, Version, Dienst.
--   defender    Defender-Details (Modus, Echtzeitschutz, Manipulationsschutz, Versionen, Fehler).
--   firewall    Firewall-Profile und -Produkte (nur Anzeige).
--   sig_updated_at / last_scan_at  Defender-Signaturen und letzter Scan als Zeitpunkt — das Alter
--               wächst so von selbst, und die Demo lässt sich verschieben, ohne zu veralten.
--   last_command_id  nur das Ergebnis dieses eigenen Befehls wird ausgewertet (ein von Hand
--               gestartetes av-monitor liefert nur Rohdaten fürs Auge).
--   alert_state welcher Zustandsalarm zuletzt geöffnet wurde ('' | none | rtp_off | outdated) —
--               ein von Hand aufgelöster Alarm öffnet so erst beim nächsten Zustandswechsel wieder.
--   monitoring  Richtlinie avMonitor für dieses Gerät an (setzt der Takt); zusammen mit frischen
--               Ergebnissen schweigt dort die ältere Check-Art „Defender deaktiviert" (rmm-monitor.js).
-- rmm_av_threats: Defender-Erkennungen (30 Tage in der Oberfläche, Aufbewahrung 45 Tage). Eindeutig
--   je Agent und DetectionID — dieselbe Erkennung kommt bei jeder Abfrage wieder und wird nur
--   aktualisiert (erkannt → Quarantäne). alerted: schon in einem Alarm gemeldet (kein zweiter).
CREATE TABLE IF NOT EXISTS rmm_av_agents (
  agent_id          INTEGER PRIMARY KEY REFERENCES rmm_agents(id) ON DELETE CASCADE,
  last_command_id   UUID,
  last_requested_at TIMESTAMPTZ,
  next_due_at       TIMESTAMPTZ,
  last_result_at    TIMESTAMPTZ,
  last_error        TEXT NOT NULL DEFAULT '',
  os_server         BOOLEAN,
  sc_state          TEXT NOT NULL DEFAULT '',
  products          JSONB NOT NULL DEFAULT '[]'::jsonb,
  defender          JSONB NOT NULL DEFAULT '{}'::jsonb,
  firewall          JSONB NOT NULL DEFAULT '{}'::jsonb,
  sig_updated_at    TIMESTAMPTZ,
  last_scan_at      TIMESTAMPTZ,
  last_scan_type    TEXT NOT NULL DEFAULT '',
  alert_state       TEXT NOT NULL DEFAULT '' CHECK (alert_state IN ('', 'none', 'rtp_off', 'outdated')),
  monitoring        BOOLEAN NOT NULL DEFAULT true
);

CREATE TABLE IF NOT EXISTS rmm_av_threats (
  id             SERIAL PRIMARY KEY,
  agent_id       INTEGER NOT NULL REFERENCES rmm_agents(id) ON DELETE CASCADE,
  detection_key  TEXT NOT NULL,
  threat_id      BIGINT,
  name           TEXT NOT NULL DEFAULT '',
  severity       TEXT NOT NULL DEFAULT '',
  path           TEXT NOT NULL DEFAULT '',
  status         TEXT NOT NULL DEFAULT 'unknown'
                 CHECK (status IN ('active', 'failed', 'unknown', 'allowed', 'quarantined', 'blocked', 'removed')),
  detected_at    TIMESTAMPTZ NOT NULL,
  remediated_at  TIMESTAMPTZ,
  first_seen_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  alerted        BOOLEAN NOT NULL DEFAULT false,
  UNIQUE (agent_id, detection_key)
);
CREATE INDEX IF NOT EXISTS idx_av_threats_agent ON rmm_av_threats (agent_id, detected_at DESC);
CREATE INDEX IF NOT EXISTS idx_av_threats_detected ON rmm_av_threats (detected_at);
