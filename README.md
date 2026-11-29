# emha.app – Open-Source-Werkzeugkasten für IT-Systemhäuser

emha.app ist ein selbst gehosteter Werkzeug-Stack für IT-Dienstleister: Kundenstamm,
IT-Dokumentation, Service Desk, Monitoring, RMM-Agent, Wissensdatenbank, Notfallhandbuch und rund
ein Dutzend weiterer Module in einem Docker-Compose-Paket, alle hinter einer gemeinsamen Anmeldung
(Single-Sign-On mit MFA).

- **Eigene Daten, eigener Server:** läuft vollständig auf eigener Infrastruktur, kein SaaS-Zwang.
- **Whitelabel:** nach der Installation unter eigener Domain, mit eigenem Namen und Logo.
- **Open Source** unter der [GNU AGPL-3.0](LICENSE). Issues und Pull Requests sind willkommen.

Im Einsatz unter [emha.app](https://emha.app).

## Module

| Modul | Was es tut |
|---|---|
| **customers** | Zentraler Kundenstamm: Stammdaten, Ansprechpartner, Tags, Cockpit mit Zahlen aus allen Modulen, Papierkorb, Zusammenführen, CSV-Import/Export — alle anderen Module beziehen ihre Kunden von hier |
| **doku** | IT-Dokumentation je Kunde: Standorte, Geräte, Netze, verschlüsselte Zugangsdaten, Lizenzen, Racks, Kundendokumente, frei definierbare Assets, Verknüpfungen und ein Ablauf-Dashboard; Windows-Agent für Inventar, Metriken, Checks und Alarme |
| **tickets** | Service Desk: Tickets mit SLA, Zeiterfassung, Wartungsverträge mit Stundenkontingent, Leistungsnachweis als CSV/PDF/Rechnungsexport; Board, Massenaktionen, Wartungspläne, Automatisierungsregeln, Tags/Kategorien/Vorlagen/Checklisten/Anhänge, E-Mail-Eingang (IMAP) und -Antworten, Statuslink für den Melder; Meldeformular für Kunden ohne Login |
| **runbooks** | Abläufe als Checkliste (Mitarbeiter-Onboarding/-Offboarding, Neukunden-Aufnahme, Wartung) mit versionierten Vorlagen, Durchläufen und druckbarem Nachweis |
| **emergency** | IT-Notfallhandbuch und einseitige Notfallkarte je Kunde nach BSI-Muster, mit Vollständigkeitsprüfung |
| **status** | Monitoring: HTTP, Ping, Zertifikate, Heartbeats, Blacklists, Domain-Ablauf, SPF/DKIM/DMARC, DNS-Änderungen, SMTP; Alarme, Wartungsfenster, öffentliche Kunden-Statusseiten, Berichte |
| **know** | Wissensdatenbank für Probleme und Lösungen, KI-strukturiert, mit Mandanten, Versionen und Freigabe |
| **lookup** | Netzdiagnose: DNS, Whois, SSL, Ports, MX; Gesamt-Check, SSL-Watchlist, Berichte |
| **share** | Dateien mit Passwort und Ablaufdatum an Kunden freigeben, Upload-Links für Kunden |
| **pass** | Passwörter und Passphrasen erzeugen; Einmal-Links für Geheimnisse, Ende-zu-Ende im Browser verschlüsselt |
| **speak** | Telefonansagen per Text-zu-Sprache (ElevenLabs, Azure oder lokal mit Piper), Presets für Telefonanlagen |
| **convert** | Dateien serverseitig konvertieren: Bilder, Dokumente, HEIC, Audio |
| **go** | Kurzlinks, Kampagnen, QR-Codes, Tracking-Pixel |
| **labels** | Druckbare QR-/Asset-Etiketten, einzeln oder per CSV |
| **sites** | Hosting statischer Kundenwebsites unter `*.sites.<domain>` mit Verwaltungsoberfläche |
| **profile** | Kontaktdaten der eigenen Mitarbeiter pflegen |

Dazu ein Dashboard mit Kachelübersicht, ein KI-Assistent-Widget in allen Modulen (optional, braucht
einen Anthropic-API-Schlüssel) und Authentik als SSO mit erzwungener MFA und Brute-Force-Schutz.

## Installation

Ubuntu 24.04, Docker mit Compose v2, eine Domain mit Wildcard-DNS auf den Server, Ports 80/443
offen. Dann:

```bash
git clone <repo-url> /opt/stack && cd /opt/stack
./install.sh --check
./install.sh --domain kunde.de --acme-email it@kunde.de --brand-name "Kunde Tools" \
  --brand-wordmark kunde --admin-email admin@kunde.de --yes
```

Alles Weitere — Anforderungen, Ablauf, erster Login, Benutzer und Gruppen, optionale Fremddienste,
Backup, Aktualisierung — steht in [docs/betrieb/installation.md](docs/betrieb/installation.md).
Aktualisieren später mit `./update.sh`.

## Dokumentation

| Zielgruppe | Wo |
|---|---|
| Admin, der den Stack betreibt | [docs/betrieb/installation.md](docs/betrieb/installation.md), [docs/betrieb/backup.md](docs/betrieb/backup.md), [docs/betrieb/rechte.md](docs/betrieb/rechte.md) |
| Anwender im Systemhaus | [docs/module/](docs/module/) — ein Handbuch je Modul |
| Vertrieb / Entscheider | [docs/produkt/modul-uebersicht.md](docs/produkt/modul-uebersicht.md) |
| Entwickler | [docs/betrieb/README.md](docs/betrieb/README.md) (Betriebshandbuch der Referenzinstallation), [docs/betrieb/staging.md](docs/betrieb/staging.md), Bauregeln in den Kommentaren der Referenz-App `status/` |
| Sicherheit | [docs/betrieb/agent-sicherheit.md](docs/betrieb/agent-sicherheit.md) |
| Agent-API (RMM) | [docs/agent-api.md](docs/agent-api.md), [docs/agent-api.openapi.yaml](docs/agent-api.openapi.yaml) |

## Aufbau

Jedes Modul ist ein eigener Node/Express-Dienst (Verzeichnis `<modul>/`, eigenes Dockerfile, Tests
unter `test/`, Demo-Daten in `seed-demo.js`) hinter Caddy (`caddy/Caddyfile`), das die Anmeldung per
Authentik-forward_auth prüft. Gemeinsames Designsystem und Branding liegen in `shared/`. Postgres nur
für doku, know, go und profile; die übrigen Module halten ihre Daten in SQLite-Dateien in eigenen
Volumes. Kunden stehen einmal im zentralen Kundenstamm (`customers`); jedes andere Modul hält davon
nur einen lokalen Cache, den es alle 60 Sekunden abgleicht. Was gesichert wird, steht an genau einer
Stelle: `scripts/backup-scope.sh`.

`scripts/ci.sh` führt alle Tests, Builds und Konfigurationsprüfungen aus und läuft als Pre-Push-Hook.

## Lizenz und Weitergabe

emha.app steht unter der **GNU Affero General Public License v3.0** ([LICENSE](LICENSE)). Nutzen,
verändern und weitergeben ist erlaubt; wer eine veränderte Fassung anderen als Netzdienst anbietet,
muss deren Quelltext unter derselben Lizenz zugänglich machen.
