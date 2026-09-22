# Auftrag: Security/RMM Reviewer (Analysephase)

Rahmen: `docs/superpowers/plans/2026-09-22-ops-console-agent-rahmen.md` (zuerst lesen).
Bericht: `docs/plans/2026-09-22-agent-sicherheit.md`. Nur lesen; einzige geschriebene Datei ist
der Bericht. Deutsch, mit Dateipfaden/Zeilen. Keine Änderung an Code oder Daten.

## Prüfumfang

Lies vollständig: `agent/` (C#-Quellen: `AgentService.cs`, `CommandRunner.cs`, `ServiceInstaller.cs`,
Enrollment/Credential-Code, `build.sh`, MSI-Definition), `doku/agent-api.js`, `doku/command-state.js`,
`doku/permissions.js`, `doku/feature-flags.js`, `doku/checks.js`, `doku/rmm-routes.js`,
`doku/rmm-monitor.js`, Migrationen 003/005/009/010/011/013, `docs/agent-api.openapi.yaml`,
`docs/current-state.md` (RMM-Teil), `docs/plans/2026-09-21-bestandsaufnahme-sicherheit.md`,
`docs/sicherheit-audit-2026-09-16.md`.

## Fragen

Für JEDEN Punkt der Nutzerliste: Ist-Stand (mit Beleg), Lücke, konkrete Maßnahme (Datei/Skizze),
Aufwand (S/M/L), und ob sie in dieser Runde ohne fehlende externe Voraussetzung umsetzbar ist:

Code-Signing MSI/EXE · signierte Agent-Updates · abgesicherter Updatekanal · Zertifikats-/
Schlüsselrotation · eindeutige Geräteidentität · Enrollment-Tokens kurz gültig · Token einmalig ·
keine Langzeit-Secrets im Installer · Widerruf kompromittierter Agenten · Agent-Selbstschutz ·
sichere Befehlswarteschlange · Replay-Schutz · Zeitlimits für Befehle · Rollen/Rechte · Vier-Augen-
Freigabe kritischer Aktionen · vollständiges Auditlog · Ausgabe-/Fehlerprotokoll · Quarantäne/
Notabschaltung · sichere Deinstallation · definierte Offline-Aufträge · Rollback bei Updates.

Zusätzlich:
- Was genau fehlt extern (Zertifikat: Typ, EV/OV, HSM/Token, Signtool-Pipeline, Timestamp-Server)?
  Exakte Liste „benötigt", damit der Nutzer bestellen/bereitstellen kann. Welche Teile (z. B.
  Update-Manifest mit Ed25519-Signatur durch den Server, Hash-Pinning) lassen sich JETZT sicher
  bauen, ohne unsichere Zwischenlösung? Klare Trennung: „jetzt sicher machbar" vs. „wartet auf
  Zertifikat" vs. „nicht sinnvoll".
- Prüfe die neue Console-API-Hypothese aus dem Rahmen auf Sicherheitsfolgen: Gruppen-Header als
  Rechtequelle, Fan-out mit gemeinsamem Secret, Suchergebnisse mit Zugangsdaten-Bezug (doku darf
  in `/api/internal/search` NIE Geheimnisse liefern, nur Namen/IDs), Command Palette-Aktionen
  (nur Navigation + serverseitig geprüfte Aktionen), Kundenkontext-Cookie (kein Secret, aber
  Manipulation → nur UI-Wirkung?), Events ohne Secrets, Timeline-Berechtigungen.
- Aktionshierarchie (Nutzerauftrag Abschnitt 20): welche kritischen Aktionen gibt es je Modul
  (Kunde deaktivieren/zusammenführen, Gerät sperren/Quarantäne, Agent-Befehle, Runbook abbrechen/
  löschen, Ticket/Zeit löschen, Zugänge ändern, Importe/Massenaktionen) und wie sind sie heute
  abgesichert (Bestätigung, Audit, Undo)? Tabelle mit Lücken.
- Das Ergebnis muss ausdrücklich sagen, ob der Agent „produktionsreif" genannt werden darf (Nein,
  solange Signierung fehlt — begründen) und welche Formulierung in Doku/UI stehen soll.

## Umsetzungsvorschlag

Abschnitt „Umsetzbar in dieser Runde" als Arbeitspaket-Liste mit Dateihoheit (nur doku/agent-api.js,
doku/command-state.js, neue Migration 017/018, agent/-Quellen, docs/betrieb/agent-sicherheit.md)
und Testplan. Danach Abschnitt „Nach Zertifikat" und „Bewusst nicht".
