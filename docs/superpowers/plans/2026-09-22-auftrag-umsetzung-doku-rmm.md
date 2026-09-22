# Auftrag Umsetzung: RMM/Agent-Härtung (`doku/agent-api.js`, `command-state.js`, `feature-flags.js`, `rmm-*.js`, `agent/`)

Lies zuerst: Rahmen, `docs/plans/2026-09-22-agent-sicherheit.md` **vollständig** (dein Bauplan),
Vertrag Abschnitt 1.1 (Reifegrad-Formulierung, Migrationsnummern 017/018),
`docs/agent-api.openapi.yaml`, `docs/current-state.md` (RMM). Bericht:
`docs/plans/2026-09-22-umsetzung-doku-rmm.md`.

Dateihoheit: `doku/agent-api.js`, `doku/command-state.js`, `doku/feature-flags.js`,
`doku/rmm-routes.js`, `doku/rmm-monitor.js`, `doku/checks.js`, `doku/agent-api.test.js`,
`doku/command-state.test.js`, `doku/feature-flags.test.js`, `doku/migrations/017_agent_killswitch.sql`,
`doku/migrations/018_agent_credentials.sql`, `agent/**`, `docs/betrieb/agent-sicherheit.md`,
`docs/agent-api.openapi.yaml`, `docs/betrieb/README.md` (nur Querverweis). **Nicht**: `doku/server.js`,
`doku/public/*` (macht der Doku-Console-Agent; Wünsche in den Bericht), `doku/Dockerfile` (neue
Top-Level-Dateien als Wunsch), Kopien-Dateien.

Tests lokal: Unit-Tests ohne DB (`<node22> --test agent-api.test.js command-state.test.js
feature-flags.test.js` — prüfen, welche DB brauchen: die DB-Tests laufen in der CI auf dem VPS).
Migrationen 017/018 probt der Orchestrator auf `doku_migtest`; liefere Vorher/Nachher-Abfragen.
Agent-Build (`agent/build.sh`, wixl im Container) und Test-PC-Installation kann hier nicht laufen —
C#-Änderungen sorgfältig, kompilierbar halten (dotnet lokal vorhanden? `dotnet --version` prüfen;
wenn ja `dotnet build` ausführen, sonst vermerken).

## Arbeitspakete (Reihenfolge aus dem Bericht: AP-2 → AP-4 → AP-5 → AP-9 → AP-3 → AP-8 → AP-10 → AP-1 → AP-6)

- **AP-2 Notaus**: Flag `agent_commands` (global/Kunde/Standort/Gerät, Standard an), Auswertung im
  Auslieferpfad (`GET /commands` → `[]` und Heartbeat `quarantined:true`), Migration 017, Tests.
- **AP-4 Zeitgrenzen**: `running` läuft ab (15 min Karenz) im Poll und im Hintergrundjob
  (`rmm-monitor.js`); Reboot-Bremse wird frei; Agent führt mit `CancellationTokenSource` aus
  `expiresAt` aus. Tests.
- **AP-5 Deregister**: `POST /api/agent/v1/deregister` (disabled, offene Befehle cancelled, Audit);
  `Modes.cs` Uninstall ruft sie vor `RemoveDataDir` mit 5 s Timeout. Tests.
- **AP-9 Rechte**: `requirePermission(req,res,"rmm.view")` an `rmm-routes.js:29,39,75,136,207`
  (server.js-Stellen macht der andere Agent). Test.
- **AP-3 Transport**: `Config.cs`/`Program.cs` https-Zwang (Ausnahme localhost); Route `GET
  /api/agent/v1/update` mit Agent-Credential → `{version, sha256, size, url}`; kein automatisches
  Installieren (wartet auf Signatur). Tests.
- **AP-8 Token-Hygiene**: Ablaufwarnung für unbefristete Profile als Hinweis in `docs` + Wunsch an
  Console (Attention-Item liefert der Doku-Console-Agent); Massenwiderruf-Logik als Funktion in
  `command-state.js`/`agent-api.js` bereitstellen (`revokeAgentsByProfile(profileId, {dryRun})`),
  Route macht server.js-Agent.
- **AP-10 Redaktion + Betriebsdokument**: `redactOutput(text)` (Passwort-/Token-Muster,
  Connection-Strings) in `command-state.js`, Aufruf in `agent-api.js` Ergebnispfad;
  `docs/betrieb/agent-sicherheit.md` nach Gliederung im Bericht (Bedrohungsmodell, gestohlenes
  Credential/Token, Notaus-Anleitung, Widerruf, Offline-Verhalten, Signierungsstand mit der
  Formulierung „Pilotbetrieb, nicht freigegeben für Kundenverteilung in der Breite", Bestellliste
  Zertifikat/HSM/Zeitstempel). `docs/current-state.md` RMM-Abschnitt: Reifegrad-Absatz ergänzen.
- **AP-1 Token raus aus der MSI** (Agent-Seite): `Config.cs` `ClearEnrollmentToken` auch bei
  endgültiger Ablehnung; `Package.wxs` ohne Platzhalter-Vorgabe, Token als MSI-Property zur
  Installationszeit (`msiexec … ENROLLMENT_TOKEN=…`), `Installieren.ps1` im ZIP-Paket entsprechend;
  `buildTokenizedMsi` in server.js bleibt vorerst (Eigentümerentscheidung) — Wunsch im Bericht.
  Bericht: exakte Anleitung für den Test auf dem Test-PC.
- **AP-6 Credential-Rotation**: Migration 018 (`rmm_agent_credentials`, Überlappung 48 h),
  `agentFromToken` gegen neue Tabelle mit Rückfall, Heartbeat liefert `rotate`, Agent speichert neues
  Credential (DPAPI). Tests inkl. „Rotation während laufendem Befehl verliert kein Ergebnis".
- OpenAPI-Datei um neue Routen ergänzen (`update`, `deregister`, Heartbeat-Felder).

Am Ende: Liste der getesteten Punkte (welche Tests liefen, welche nicht laufen konnten), offene
Eigentümerentscheidungen (Zertifikat/HSM, `rmm.view`, Kundendimension, Vier-Augen, AP-1-Ablauf).
