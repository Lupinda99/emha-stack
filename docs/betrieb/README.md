# Betriebshandbuch emha.app

Stand 2026-12-04. Alles läuft als Docker-Compose-Stack unter `/opt/stack` auf einem einzelnen Server.

**Etwas ist ausgefallen und der Betreiber ist nicht erreichbar? Dann zuerst [notfall.md](notfall.md).**

| Thema | Datei | Kurz |
|---|---|---|
| **Notfall** | [notfall.md](notfall.md) | für Dritte: Notfallmappe, vier Lagen (App klemmt, alles steht, Server weg, Einbruch), Neuaufbau mit `scripts/restore.sh`, Verbote, jährliche Probe |
| Kundeninstallation | [installation.md](installation.md) | `install.sh`/`update.sh`, Anforderungen, DNS, Dienste, Benutzer & Gruppen, Fremddienste |
| Git-Remote | [git-remote.md](git-remote.md) | privates GitHub-Repo, Deploy-Key auf dem VPS, Host-Alias, Pre-Push-Hook = volle CI, nie force-push |
| Modul-Handbücher | [../module/README.md](../module/README.md) | Index; ein Handbuch je Modul (alle 17) |
| Produktübersicht | [../produkt/modul-uebersicht.md](../produkt/modul-uebersicht.md) | für Vertrieb/Entscheider: je Modul Funktionen, öffentliche Teile, Fremddienste, Grenzen; Betrieb in Kürze |
| Changelog | [../../CHANGELOG.md](../../CHANGELOG.md) | Keep-a-Changelog, Versions-Tags ab `v2026.09` |
| Versionen & Auslieferung | [releases.md](releases.md) | Tag-Schema, `scripts/release.sh`, Übernahme per `update.sh <tag>` |
| Produkt vs. emha-intern | [produkt-vs-emha.md](produkt-vs-emha.md) | was ins Produkt gehört, was nur emha's eigene Infrastruktur ist |
| Dev-Server / Staging | [staging.md](staging.md) | emha01: 1:1-Klon von Prod, CI im Pre-Push-Hook, Push-Weg Windows → emha01 → GitHub → promote.sh |
| **Browser-Netz** | [browser-netz.md](browser-netz.md) | Playwright-Suite `scripts/e2e`: 16 Kernabläufe (Anmeldung, App-Seiten, Anlegen/Löschen beim Testkunden, Rechte) nach jedem `promote.sh`; meldet nur, Einrichtung, Zugangsdatei, was ROT heißt |
| **Geheimnisse & Rotation** | [secrets.md](secrets.md) | Secret-Manifest (jedes Geheimnis mit Zweck, Diensten, Rotationsweg, Intervall), Rotationsprotokoll + Einstellungen → System, `rotate-secret.sh`, `rotate-meshcentral-admin.sh`, Log-Wächter |
| Schlüsselrotation (settings) | [schluesselrotation.md](schluesselrotation.md) | `SETTINGS_ENCRYPTION_KEY` tauschen ohne Neueingabe: alter Schlüssel nach `_RETIRED`, Neustart, Selbsttest/Umschlüsselung im Log |
| Dienst-zu-Dienst-Auth | [service-auth.md](service-auth.md) | Ed25519-Tokens je App (`SERVICE_KEY_<APP>`, `SERVICE_PUBKEYS`), `scripts/secrets/add-service-keys.sh`, strikt als Standard, Rotation |
| **Ressourcen** | [ressourcen.md](ressourcen.md) | `mem_limit`/`pids_limit`/`cap_drop`/`no-new-privileges` je Dienst, Messwerte und Begründung, Prüfung nach dem Ausrollen |
| **Netz-Segmentierung** | [netze.md](netze.md) | Docker-Netze `edge`/`db`/`auth-db`/`auth`/`remote`, wer welchen Dienst erreicht, Kanten-Tabelle (`scripts/netze/netzplan.json`), Wächter, Runbook Umstellung/Prüfung/Rückweg |
| Microsoft 365 anbinden | [m365.md](m365.md) | App-Registrierung (mandantenfähig), Berechtigungen, Zustimmung je Kunde, Demo-Modus, Fehlerbilder, GDAP als Option |
| Zentrales Protokoll | [protokoll.md](protokoll.md) | Kopie aller App-Protokolle mit Hash-Kette, „Kette prüfen", Tagesanker, Aufbewahrung, `PORTAL_AUDIT_SECRET` |
| **Aufbewahrung & Löschen** | [aufbewahrung.md](aufbewahrung.md) | Fristen je Datenart (Protokoll 730 Tage, Exporte 24 h/90 Tage, Papierkörbe), Schwärzen im zentralen Protokoll beim endgültigen Löschen, Prüfbefehle |
| **Schema-Migrationen** | [migrationen.md](migrationen.md) | ein Runner für alle Apps (`@emha/stack-core/migrate`), Dateien `YYYYMMDDHHMM_name.sql\|js`, `stack_migrations` mit Prüfsumme, alte Mechanismen eingefroren, CI-Prüfungen, Probe auf Wegwerf-Kopie |
| Backup & Restore | [backup.md](backup.md) | täglich 03:15, 14 Tage lokal, monatlicher Restore-Test, verschlüsselte Off-Site-Abholung, Neuaufbau mit `scripts/restore.sh` |
| **Wiederanlauf nach Ausfall** | [wiederanlauf.md](wiederanlauf.md) | Schonfrist, „Agent-Eingang gestört", „Standort offline", Uhrzeit-Abweichung; nach Restore ausgesperrte Agenten über MeshCentral neu registrieren |
| **Kundenkreis** | [kundenkreis.md](kundenkreis.md) | Schalter `SCOPE_ENFORCE` off/log/on, Reihenfolge beim Ausrollen, Wirkzeit eines Entzugs (60 s, Gruppen 120 s), Verhalten bei Ausfall von settings/Kundenstamm, Notbremse |
| Rechte | [rechte.md](rechte.md) | Gruppen `admins`, `doku-readonly`, `doku-no-secrets`, `rmm-operator`, `rmm-admin`; Matrix in `doku/permissions.js` |
| Agent-API | [../agent-api.md](../agent-api.md), [../agent-api.openapi.yaml](../agent-api.openapi.yaml) | Vertrag, Sicherheitsgrenze, Änderungslog |
| **Agent-Sicherheit** | [agent-sicherheit.md](agent-sicherheit.md) | Reifegrad („Pilotbetrieb"), Bedrohungsmodell, **Notaus-Anleitung**, Widerruf/Massenwiderruf, Verhalten ohne Netz, Signierungsstand, Bestellliste Zertifikat/HSM |
| Collector/Agent | [../funktionsweise.txt](../funktionsweise.txt), `agent/README.md` | Betriebsarten, Dienst, Befehle |
| Masterplan-Abweichungen | [../masterplan-aenderungen.md](../masterplan-aenderungen.md) | was anders gebaut wurde und warum |
| Ist-Stand | [../current-state.md](../current-state.md) | 70 Anforderungen bewertet |
| Plan | [../plans/2026-09-16-masterplan-rundumschlag.md](../plans/2026-09-16-masterplan-rundumschlag.md) | Tasks, Reihenfolge, offene Entscheidungen |

## Tägliche Handgriffe

```bash
cd /opt/stack
./scripts/ci.sh                       # 588 Tests (11 Apps), Builds, Caddyfile, Migrationen, Backup-Umfang — läuft auch als pre-push-Hook
docker compose build doku && docker compose up -d doku && docker compose logs --tail 20 doku
docker compose restart caddy          # nach Änderungen am Caddyfile (Bind-Mount)
cd agent && ./build.sh                # EmhaCollector.exe + .msi nach agent/dist (doku liefert sie aus)
```

## Datenbank

- Migrationen: `doku/migrations/NNN_*.sql`, laufen beim Containerstart, unveränderlich (Prüfsumme in `schema_migrations`). Neue Änderung = neue Datei mit der nächsten Nummer. Vorher auf einer Wegwerf-Kopie proben:
  ```bash
  docker compose exec -T postgresql psql -U authentik -d postgres -c "CREATE DATABASE doku_migtest TEMPLATE doku"
  docker compose exec -T postgresql psql -U authentik -d doku_migtest -v ON_ERROR_STOP=1 -f - < doku/migrations/NNN_x.sql
  docker compose exec -T postgresql psql -U authentik -d postgres -c "DROP DATABASE doku_migtest"
  ```
- `audit_log` ist für die App-Rolle append-only. Aufräumen nur bewusst als Superuser.
- Backup: täglich 03:15 (`scripts/backup.sh`, 14 Tage lokal), monatlicher Restore-Test am 1. um 04:00. Umfang steht in `scripts/backup-scope.sh`, Einzelheiten in [backup.md](backup.md). Eine verschlüsselte Kopie holt täglich ein zweiter Rechner ab.

## Hintergrundjobs

| Dienst | Job | Takt | Was |
|---|---|---|---|
| doku | Checks | 60 s | alle aktiven Checks gegen alle Geräte mit Agent; Alerts öffnen/auflösen |
| doku | Aufräumen | 60 min | Stundenwerte verdichten, Rohwerte 30 d, Befehle 90 d, Eingänge 90 d, Vorschläge 180 d, Alerts 365 d, Papierkorb 30 d |
| jede an den Kundenstamm angebundene App | Kundenstamm-Pull | 60 s | `customers-sync.js` holt Änderungen seit der letzten Version, aktualisiert den lokalen Kunden-Cache und entfernt beim Kundenstamm endgültig gelöschte Kunden samt ihrer Daten (`adapter.purge()`) |
| tickets | E-Mail-Eingang (IMAP) | 60 s | ungelesene Nachrichten abrufen, zu Tickets oder Kommentaren verarbeiten, als gelesen markieren (gelöscht wird nie) |
| tickets | Minutenjob | 60 s | fällige Wartungspläne als Tickets anlegen; Automatisierungsregel „Bei Inaktivität" auf offenen Tickets auswerten |

Die beiden doku-Jobs laufen mit Advisory-Lock — bei mehreren Instanzen arbeitet nur eine.

## Wenn etwas klemmt

- `status.emha.app` — Bereitschaft je Dienst (`/readyz`) und die Befehlswarteschlange von doku.
- Jede API-Anfrage hat eine Kennung: Antwort-Header `X-Request-Id`, Logzeile `{"rid":…}` in `docker compose logs doku`, Verlauf `#/verlauf?request=<id>`.
- Ein Agent meldet sich nicht: `#/kunden/:id/agenten` → Zustand/Version; auf dem Gerät `EmhaCollector.exe --status`, Protokoll `C:\ProgramData\EMHA\Collector\collector.log`.
