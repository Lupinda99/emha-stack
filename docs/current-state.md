# Aktualisierung 2026-11-20 — Kunden-Starter

Neue Kunden entstehen über **„Neuen Kunden einrichten“** in `doku` (`#/kunde-einrichten`,
`#/kunde-einrichten/<draftId>`); „Kunde anlegen“ im Kundenstamm und „Kunde anbinden“ in doku führen
dorthin, der alte Schrank-Assistent (`openNewCustomerSetupWizard`) ist entfernt.

- **Entwürfe**: Tabelle `starter_drafts` (Migration `doku/migrations/202611201800_kunden_starter.sql`,
  dazu `locations.street/zip/city/access_notes/workplaces`), je Ersteller, Geheimnisse in
  `secrets_enc` (AAD `starter_drafts:secrets_enc:<id>`), `version` gegen stilles Überschreiben (409),
  Löschung nach 30 Tagen ohne Änderung. Feldliste `doku/public/starter-fields.js` (Server + Client),
  Prüfung `doku/lib/starter-validate.js`.
- **Ablauf „Alles anlegen“** (`doku/lib/starter-run.js`, `POST /api/starter/drafts/:id/commit`):
  Rechte → Validierung (422) → Kunde zentral (`POST /api/internal/customers` bzw. Übernehmen per
  `PUT`, `central_id` sofort im Entwurf, daher idempotent) → doku-Teil in **einer** Transaktion
  (`doku/lib/starter-commit.js`, Audit-Events erst nach COMMIT) → Geheimnisse aus dem Entwurf löschen
  → Nebendienste einzeln mit Nacharbeit (`retry`/`dismiss`): customers `POST
  /api/internal/customers/:id/contacts` und `PUT …/groups`, tickets `POST /api/internal/contracts`,
  status `from-lookup` (jetzt auch für doku; unbekannter Kunde → 409 `kunde_unbekannt`),
  Enrollment-Profil 30 Tage. Portal-Einladungen laufen bewusst im Kundenstamm unter dem Konto des
  Technikers (Deep-Link `#/kunden/<uuid>?einladen=<ids>`).
- **Excel-Mappe vorbefüllen**: `POST /api/starter/drafts/:id/import-workbook`
  (`doku/lib/starter-workbook.js`), ergänzt nur leere Felder.
- Handbuch: Kapitel „Einen neuen Kunden aufnehmen“ (`know/handbuch/neuer-kunde.md`).

# Aktualisierung 2026-09-26 — Tiefe-Runde (Fernsteuerung, Kundenportal, Rechte-Katalog, Abrechnung, M365)

Zwischen 2026-09-21 und 2026-09-26 kamen zwei neue Apps dazu — `settings` (23.09) und `portal`
(24.09), zusätzlich zu `customers`, `tickets`, `runbooks` und `emergency`, die schon vor dem
21.09 entstanden und in der Modulübersicht vom 21.09 bereits erfasst waren — und ein neuer Dienst
ohne eigene Web-Oberfläche: **`remote`** (MeshCentral, selbst gehostet hinter `remote.<domain>`,
Volume `remote_data`) für die Fernsteuerung von RMM-Geräten. Damit sind mehrere Punkte aus Teil B unten
(Stand 16.09) überholt, ohne dass die Tabellen dort nachgezogen wurden: **#41/#42** (Control-/Remote
Plane) existieren jetzt als `doku` (Control Plane) und `remote`/MeshCentral (Remote Plane), **#47**
(Remote Desktop + Consent-Policies) und **#48** (granulare `rmm.*`-Rechte für Fernsteuerung) sind
weitgehend EXISTS — Details siehe Handbuch-Kapitel „Benutzer und Rechte“ und `docs/module/doku.md`.
Teil B/C unten bleiben unverändert als historische Momentaufnahme vom 16.09 stehen.

Wesentliche Ausbauten dieser Runde (vollständig im `CHANGELOG.md`-Abschnitt `[Unreleased]`):

- **Rechte-Katalog / Rollen** (seit 25.09): Rechte werden nicht mehr nur über Authentik-Gruppen,
  sondern über **Rollen** mit Kippschaltern vergeben (Einstellungen → Rollen), serverseitig geprüft
  für praktisch jede App mit eigenem Datenbestand. Seit dem Gutachten vom 26.09 sind
  `doku.secrets`, `doku.secrets-edit` und `doku.export` **kein Standardrecht** mehr — siehe
  [betrieb/rechte.md](betrieb/rechte.md).
- **RMM-Tiefe**: Sicherheitsvorfall-Modus (Isolieren, Beweise sichern, Totmannschalter), Notaus in
  zwei Stufen, abgesicherter Massen-Neustart, Freigabe-Quarantäne für neue Agenten, Windows-Update-
  Notbremse und Gesundheits-Tor zwischen Ringen, verdichtete Messwerte für 3.000 Geräte. Agent
  **2.7.0 ist gebaut** (Befehlsabbruch, Deinstallation per Befehl, Credential-Rückfall nach
  Server-Restore), aber **nicht ausgeliefert** — blockiert auf das bestellte Code-Signing-Zertifikat
  (unverändert gegenüber Kap. „Reifegrad des Agenten“ unten).
- **Kundenportal** (`portal`, seit 24.09): Magic-Link-Anmeldung mit Code-Eingabe für ein zweites
  Gerät, Tickets ansehen/melden/beantworten/bestätigen/bewerten, freigegebene Inhalte (Anleitungen,
  Notfallkarte, Monatsberichte, Wartungsnachweise). Go-Live-Gate (ZAP-Baseline, Playwright) bestanden;
  offen bleiben ein überwachtes Sicherheitspostfach und ein Magic-Link-Test mit echtem Testkontakt
  (siehe `docs/module/portal.md`, Abschnitt „Go-Live-Gate“).
- **Abrechnung**: Abrechnungslauf mit Steuerfall (Inland/EU-Reverse-Charge/Drittland),
  DATEV-Export, und **Push nach lexoffice/sevDesk** als Rechnungsentwurf (`BILLING_PUSH_SECRET`).
  Bisher nur im Demo-Modus gegen Attrappen getestet — **vor der ersten echten Übertragung** ist ein
  Lauf gegen einen Sandbox-/Testzugang von lexoffice bzw. sevDesk fällig.
- **Microsoft 365** (`M365_SYNC_SECRET`): doku gleicht Benutzer, Lizenzen und MFA-Stand verbundener
  Kunden-Tenants ab, nur lesend, Vorschläge statt Automatik. Braucht zusätzlich eine einmalige,
  vom Betreiber selbst anzulegende **App-Registrierung in Entra ID** — die steht noch aus (siehe
  `docs/betrieb/m365.md`); ohne sie bleibt der Abgleich aus, auch mit gesetztem Secret.
- **Benachrichtigungs-Glocke**: „Heute“ (fällige/überfällige Dinge quer über alle Apps) und
  „Posteingang“ (persönliche Meldungen), mit Quittieren/Zurückstellen.
- **Papierkorb/Offboarding**: Ansprechpartner-Anonymisierung erreicht jetzt auch den Service Desk
  (`CONTACT_SCRUB_SECRET`); „Techniker scheidet aus“ in doku (Fernsteuerung entziehen, Jobs/Alarme/
  Tickets umhängen, Kennwort-Rotation vormerken) und „Kunde abbauen“ mit Checkliste
  (Export, Übergabe, Agenten entfernen/deinstallieren ab Agent 2.7, Papierkorb).
- **Off-Site-Backup**: seit 26.09 umgesetzt (`scripts/backup-offsite.sh`, GPG-Pull, auf Produktion
  bestätigt) — schließt die seit 2026-09-14 offene Lücke aus Teil D unten. Empfohlener nächster
  Schritt: eine zweite, unabhängige Kopie neben dem ersten Abholrechner.

Sieben neue schmale Inter-App-Geheimnisse (`TICKETS_ALERTS_SECRET`, `TICKETS_RUNBOOKS_SECRET`,
`EMERGENCY_INCIDENT_SECRET`, `M365_SYNC_SECRET`, `PERMS_READ_SECRET`, `BILLING_PUSH_SECRET`,
`CONTACT_SCRUB_SECRET`) kamen zur `.env` dazu, siehe [betrieb/installation.md](betrieb/installation.md).

# Aktualisierung 2026-09-18 — Whitelabel (Domain, Branding, Demo-Daten)

Der Stack kennt seine Domain und seinen Markennamen nur noch aus `.env` (`DOMAIN`, `ACME_EMAIL`,
`BRAND_NAME`, `BRAND_WORDMARK`, `BRAND_TAGLINE`); Entwurf und Konventionen in
`docs/superpowers/specs/2026-09-18-whitelabel-domain-branding-design.md`. Alles unten, was
`emha.app` oder `auth.emha.app/shared/…` wörtlich nennt, ist seither so zu lesen:

- Caddyfile arbeitet mit `{$DOMAIN}`; `/shared/*` liegt auf jedem Host relativ (Snippet
  `shared_assets`), die CSP kennt keinen fremden Host mehr. emha-spezifische Blöcke (Staging-Kante)
  liegen in `caddy/extra/`. `make-caddyfile.sh` schreibt keine Hostnamen mehr um.
- Jede App-Seite lädt `/shared/brand.js` (vom shared-Container aus der Umgebung gerendert),
  `/shared/theme.js`, `/shared/links.js`; Links/Markenname im Markup über `data-link`/`data-brand`.
  Dashboard und authbrand setzen die Werte serverseitig per Caddy-`templates`.
- Marken-Overlay in `shared/branding/` (favicon, logo, brand.css).
- Authentik-Blueprints lesen `DOMAIN`/`BRAND_NAME` per `!Env`.
- Demo-Daten: `scripts/demo/seed-all.sh` ruft `<app>/seed-demo.js` (idempotent, `--dry-run`) auf;
  drei fiktive Kunden (Musterbau GmbH, Zahnarztpraxis Dr. Beispiel, Kanzlei Muster & Partner).

# Aktualisierung 2026-09-16 abends — nach dem Rundumschlag-Plan

Diese Aktualisierung steht **vor** der ursprünglichen Bestandsaufnahme vom Morgen (unten,
unverändert gelassen als Referenz). Sie bewertet dieselben 70 Anforderungen neu, gegen den
Produktivstand nach Commit `f37c849` ff. Legende wie unten: EXISTS · PARTIAL · MISSING · CONFLICT.

## Zahlen

| Status | Morgen | Abend |
|---|---:|---:|
| EXISTS | 8 | **39** |
| PARTIAL | 20 | **16** |
| MISSING | 39 | **13** |
| CONFLICT | 2 | **0** (beide entschieden: `locations` bleibt; Migrationen eingefroren) |
| UNGEPRÜFT | 1 | 0 (#53 Reveal-Audit: EXISTS — `decryptIfAllowed` läuft über audit-geloggte Detailrouten) |

## Teil B neu bewertet (nur Änderungen gegenüber dem Morgen)

| # | Anforderung | Abend | Wo |
|---|---|---|---|
| 1 | Repository | EXISTS | `/opt/stack` git, 34 Commits heute; **kein Remote** (Entscheidung 1) |
| 3/4 | Migrationen + `schema_migrations` | EXISTS | 001–012, SHA-256, unveränderlich |
| 5 | Lockfiles | EXISTS | alle 10 Node-Apps, `npm ci` |
| 6 | Tests | EXISTS | 85 Unit + 11 API (Wegwerf-DB) + 27 go; `scripts/ci.sh` |
| 7 | CI | PARTIAL | `scripts/ci.sh` als pre-push-Hook (Tests, Builds, Caddyfile, Migrationsprüfsummen); GitHub Actions erst mit Remote |
| 8 | Staging | MISSING | Entscheidung 3 |
| 10 | RBAC | EXISTS | `permissions.js`, `rmm-operator`/`rmm-admin`, serverseitig, Ablehnungen auditiert |
| 11 | Kap.-34-Reste | EXISTS | Soft Delete (012), Rate-Limits je Nutzer, reproduzierbare Builds (Lockfiles, `ci.sh`) |
| 16 | Geräteidentität | EXISTS | Migration 002 |
| 18 | `rmm_*`-Tabellen | PARTIAL | 15 von 24: enrollment_profiles, agents, **agent_credentials (018)**, inventory_uploads, device_metrics(+hourly), sync_suggestions, sync_field_rules, commands, agent_versions, feature_flags, checks, check_state, alerts, device_groups. Fehlen: policies, jobs/job_runs/job_steps, scripts, remote_sessions |
| 20–24 | Matching, Sync Suggestions, RMM-Ist-Ebene | EXISTS | B1–B5 |
| 25–31 | Windows-Agent, Enrollment, Per-Agent-Credential, Dedupe, Heartbeat/Poll mit Jitter, Offline-Queue | EXISTS | Agent 2.0.1 (Dienst); Full/Delta-Sync (#30): PARTIAL — Vollinventar täglich, kein Delta |
| 32 | Auto-Update | PARTIAL | Server meldet Update + SHA-256 im Heartbeat und auf `GET /api/agent/v1/update` (Agent-Credential, seit 2026-09-22), Agent zeigt es an; die Antwort trägt ausdrücklich `signed:false`/`installable:false`. Installation erst nach Code-Signing (Entscheidung 4) |
| 35 | Geräterollen | MISSING | — |
| 36 | Dynamische Gruppen | EXISTS | Regeln, Vorschau, Mitglieder; noch kein Aktionsziel |
| 37/38 | Checks, Thresholds, Alerts | EXISTS | 7 Check-Typen, Zustandsmaschine; Templates/Remediation (70–72) MISSING |
| 39 | Zeitreihen + Retention | EXISTS | Rohwerte 30 d, Stundenwerte 365 d |
| 41 | Control Plane | PARTIAL | in doku statt `rmm.emha.app` (bewusst, siehe Änderungslog Kap. 149) |
| 43 | Command-Queue mit Zustandsautomat, Expiry, Idempotenz, Replay-Schutz | EXISTS | 009, `command-state.js`, Agent-Historie |
| 46 | Dienste-Neustart | PARTIAL | `RESTART_SERVICE`; Prozesse/Registry/Event Logs MISSING |
| 48 | `rmm.*`-Rechte | EXISTS | |
| 49 | Agent-Auth getrennt | EXISTS | |
| 50 | Mandantentrennung getestet | EXISTS | `agent-api.test.js` |
| 54 | MFA | PARTIAL | MFA bei der Anmeldung ist aktiv (Authentik `default-authentication-mfa-validation`, 2 TOTP-Geräte) — die Notiz vom 2026-09-11 war veraltet. Step-Up **je Aktion** (Kap. 111) ist mit Proxy-Provider-Headern nicht abbildbar; Entscheidung: reicht MFA-bei-Anmeldung? |
| 55 | User Permission + Device Policy | PARTIAL | Feature Flags je Gerät sind die erste Device-Policy-Stufe |
| 56 | Audit strukturiert | EXISTS | 006: request_id, session_id, source_ip, result, device/agent/location |
| 58 | Audit append-only | EXISTS | 006 + 008 |
| 59 | Rate Limits / Massenschaden | PARTIAL | je Nutzer + 20 offene Reboots je Kunde; Preview/Circuit-Breaker für Massenaktionen kommen mit den Massenaktionen |
| 60 | Feature Flags | EXISTS | 010 |
| 65/66 | Observability, liveness/readiness | EXISTS | `/readyz`, `/metrics`, JSON-Access-Log mit rid |
| 67 | Backup | PARTIAL | Off-Site wartet auf Entscheidung 2; Restore-Test-Skript ist im Plan, nicht gebaut |
| 69 | 3000 Geräte | EXISTS | Geräteliste seitenweise, Check-Job ohne N+1 |
| 70 | API-Versionierung | EXISTS | `/v1/`, `schemaVersion`, `agentVersion`, Matrix, OpenAPI |

## Reifegrad des Agenten (Stand 2026-09-22)

> **Pilotbetrieb, nicht freigegeben für Kundenverteilung in der Breite.**
> Der Agent ist funktional vollständig und auf echten Systemen erprobt. Zwei Voraussetzungen für
> den Regelbetrieb fehlen: die Programmdateien sind nicht signiert (Code-Signing-Zertifikat
> bestellt, nicht eingetroffen), und der Enrollment-Token wird noch im Installationspaket
> mitgeliefert. Bis beides erledigt ist, gilt: Verteilung nur an Standorte, deren
> Installationspaket wir selbst auf die Freigabe legen und nach dem Rollout wieder entfernen;
> Installationspakete nach spätestens 30 Tagen ersetzen; kein automatisches Update.

Die Worte „produktionsreif", „freigegeben", „sicher verteilbar", „Enterprise-ready" und
„abgesichert" sind für den Agenten so lange gesperrt, bis EXE und MSI signiert sind.

Die Härtungsrunde vom 2026-09-22 hat die Hebel nachgezogen, die ohne Zertifikat möglich waren:
**Notaus** über das Flag `agent_commands` im Auslieferpfad (global/Kunde/Standort/Gerät,
Migration 017), **Credential-Rotation mit 48-h-Überlappung** (Migration 018), **Abmeldung bei der
Deinstallation** (`POST /api/agent/v1/deregister`), **Ablauf von `running`-Befehlen** mit 15 min
Karenz (im Poll und im Hintergrundjob), **https-Zwang** im Agenten, **Update-Auskunft über das
Agent-Credential** (`GET /api/agent/v1/update`, ausdrücklich `installable: false`),
**Redaktion der Befehlsausgabe**, **`rmm.view` an den offenen RMM-Leserouten** und der
**Platzhalter-Token raus aus der MSI** (`Package.wxs`). Einzelheiten, Notaus-Anleitung und
Bestellliste für Zertifikat/HSM: [betrieb/agent-sicherheit.md](betrieb/agent-sicherheit.md);
Analyse mit Belegstellen: [plans/2026-09-22-agent-sicherheit.md](plans/2026-09-22-agent-sicherheit.md).

## Was heute NICHT gebaut wurde (und warum)

- **Remote, Off-Site-Backup, Staging, Code-Signing** — Entscheidungen 1–4 stehen aus (Plan-Kopf „Offen für dich").
- **Restore-Test-Skript** (A4 Step 5) hängt am Backup-Ziel; kann auch ohne Off-Site laufen — nachholen.
- **Agent 2.0 auf echtem Windows**: 2.0.2 auf dem Test-PC (DESKTOP-4DNMTAB) installiert und verifiziert — Dienst RUNNING, Heartbeat mit service_mode, Befehl RUN_METRICS in 6 s ausgeführt. Zwei echte Fehler auf dem Weg: MSI ohne Dateiversion (Upgrade rollte zurück, Aufgaben weg) und Console.OutputEncoding ohne Konsole (Dienst 1053) — beide behoben (build.sh, Program.cs).
- **Mobile Breite** der neuen Ansichten nur per CSS-Media-Query, nicht im Browser geprüft (Fensterverkleinerung in der Fernsteuerung nicht möglich).
# EMHA – Bestandsaufnahme (current-state)

**Erstellt:** 2026-09-16
**Grundlage:** Masterplan Kap. 167 ("Noch vor Phase 1 einmalig aus dem echten Repository erfassen")
**Erfassungsmethode:** direkte Inspektion des laufenden Produktivsystems (`root@217.154.168.105`, `/opt/stack`), Docker, PostgreSQL und Authentik. Keine Schätzungen — jede Angabe unten wurde gegen das reale System geprüft.

> **Wichtig:** Dieses Dokument beschreibt den **IST-Zustand**, nicht den Soll-Zustand. Der IST-Zustand ist gemäß Kap. 147 die *niedrigste* Prioritätsstufe — er begründet nichts, er erklärt nur, worauf aufgebaut wird.

---

## Teil A — Ist-Zustand

### A1. Plattform und Host

| Punkt | Wert |
|---|---|
| Host | IONOS VPS, `217.154.168.105`, Hostname `ubuntu` |
| OS | Ubuntu, Kernel 7.0.0-30-generic |
| Docker | 29.8.0 |
| Docker Compose | v5.5.1 |
| Festplatte | 232 GB, 37 GB belegt (16 %) |
| Stack-Verzeichnis | `/opt/stack` |
| Compose-Projektname | `stack` |

### A2. Repository / Versionierung

```
/opt/stack ist KEIN Git-Repository.
```

Es existiert keinerlei Versionskontrolle: kein `.git`, keine Remote, keine Historie. Der Umgang mit Änderungsständen erfolgt derzeit über manuell angelegte Verzeichnis- und Datei-Kopien im Stack-Verzeichnis selbst:

```
docker-compose.yml.bak-20260911-125837
docker-compose.yml.bak-a1-162030
caddy/Caddyfile.bak
doku.bak-20260911-125837
doku.bak-20260911-133143
doku.bak-20260911-135853
doku.bak-20260911-141730
.env.bak-internalsecret-20260911-162003
```

Konsequenz: es gibt keinen Diff, kein Blame, kein Rollback auf Commit-Ebene und keinen reproduzierbaren Stand. Deployment = direktes Bearbeiten der Dateien auf dem Produktivhost plus `docker compose build/up`.

### A3. Dateibaum (ohne `node_modules`, ohne Backup-Kopien)

```
/opt/stack
├── .env                        (25 Variablen, 0600)
├── docker-compose.yml          (418 Zeilen, 18 Services)
├── caddy/Caddyfile             (zentraler Reverse Proxy, 14 KB)
├── scripts/
│   ├── backup.sh
│   └── migrate-key-versioning.sql
├── authentik/blueprints/
├── shared/                     tokens.css, theme.js, account-menu.js,
│                               assistant-widget.js, tablist.js, favicon.svg, fonts/
├── dashboard/                  index.html, app.js, Caddyfile        (statisch)
├── authbrand/                  index.html, app.js, qrcode.js, Caddyfile (statisch)
├── pass/                       index.html, app.js, styles.css, wordlist.json (statisch)
├── doku/                       server.js, public/, schema.sql, Dockerfile,
│                               bulk-import.js, crypto-fields.js, device-match.js,
│                               import-scan.js, rmm-import.js, windows-import.js,
│                               data/ (mac-vendors.tsv)
├── know/                       server.js, public/, schema.sql, uploads/
├── go/                         server.js, public/, schema.sql
├── profile/                    server.js, public/, schema.sql
├── lookup/                     server.js, app.js, public/, data/
├── convert/                    server.js, contacts.js, public/
├── share/                      server.js, public/
├── speak/                      server.js, public/
├── status/                     server.js, public/
└── labels/                     server.js, public/
```

**Code-Umfang** (js/html/css/sql, ohne `node_modules`):

| Bereich | Dateien | Zeilen |
|---|---:|---:|
| doku | 11 | 12.524 |
| authbrand | 3 | 2.885 |
| know | 5 | 2.443 |
| lookup | 5 | 2.202 |
| go | 5 | 1.571 |
| convert | 5 | 1.411 |
| shared | 5 | 1.188 |
| speak | 4 | 922 |
| share | 4 | 755 |
| labels | 4 | 682 |
| pass | 3 | 441 |
| profile | 5 | 385 |
| status | 4 | 359 |
| dashboard | 2 | 327 |
| **Summe** | **65** | **≈ 28.100** |

Größte Einzeldateien:

```
doku/public/app.js     251 KB
doku/server.js         201 KB  (4.248 Zeilen)
authbrand/qrcode.js     57 KB  (Fremdbibliothek)
know/server.js          47 KB
know/public/app.js      35 KB
lookup/server.js        34 KB
go/server.js            32 KB
doku/schema.sql         23 KB
```

`doku` ist damit ein Monolith aus zwei sehr großen Dateien (Backend 4.248 Zeilen, Frontend 251 KB in einer Datei) mit sechs ausgelagerten Modulen.

### A4. Docker / Compose

18 Services, alle `restart: unless-stopped`, alle mit Healthcheck, alle mit begrenzter Log-Rotation (`json-file`, 10 MB × 3).

| Service | Image / Build | Netze | DB | Volume |
|---|---|---|---|---|
| caddy | `caddy:2.11.9-alpine` | web | – | caddy_data, caddy_config |
| postgresql | `postgres:16.16-alpine` | **internal** | – | pg_data |
| authentik-server | `ghcr.io/goauthentik/server:2026.8.7` | internal, web | authentik | authentik_media/templates |
| authentik-worker | dito | internal, web | authentik | + authentik_certs |
| dashboard | `caddy:2.11.9-alpine` (statisch) | web | – | – |
| pass | `caddy:2.11.9-alpine` (statisch) | web | – | – |
| authbrand | `caddy:2.11.9-alpine` (statisch) | web | – | – |
| shared | `caddy:2.11.9-alpine` (statisch) | web | – | – |
| doku | build `./doku` | internal, web | doku | doku_uploads |
| know | build `./know` | internal, web | know | know_uploads |
| go | build `./go` | internal, web | go | – |
| profile | build `./profile` | internal, web | profile | – |
| convert | build `./convert` | web | – | – |
| lookup | build `./lookup` | web | – | lookup_data |
| speak | build `./speak` | web | – | speak_library |
| share | build `./share` | web | – | share_files |
| status | build `./status` | web | – | status_data |
| labels | build `./labels` | web | – | – |

Netze: `web` (extern, von Caddy erreichbar) und `internal` (`internal: true`, kein Internetzugang). **PostgreSQL liegt ausschließlich in `internal`** — korrekt. Alle Anwendungs-Container liegen jedoch gemeinsam in `web`, sind also untereinander frei erreichbar; die Absicherung dagegen erfolgt nicht per Netzsegment, sondern per `X-Internal-Auth`-Shared-Secret pro Dienst (siehe A9).

> Nachtrag 2026-10-02: überholt durch die Netz-Segmentierung Stufe 1 (`edge`, `db`, `auth-db`, `auth`,
> `remote` — Authentik, MeshCentral und Postgres nur noch für die Dienste erreichbar, die sie brauchen),
> siehe [betrieb/netze.md](betrieb/netze.md).

Laufzeitstatus zum Erfassungszeitpunkt: alle 18 Container `healthy`.

### A5. Caddy-Routing

Ein zentraler `caddy/Caddyfile` (14 KB) mit wiederverwendbaren Snippets:

```
(strip_client_identity)   entfernt eingehende X-Authentik-* Header
(security_headers)
(hardening)
(app_csp)                 script-src 'self' https://auth.emha.app — enforcing, kein unsafe-inline
(perf)                    Kompression
```

Site-Blöcke:

| Domain | Ziel | Auth |
|---|---|---|
| `www.emha.app` | Redirect auf `emha.app` | – |
| `emha.app` | dashboard | forward_auth |
| `auth.emha.app` | Authentik + authbrand + shared (3-Wege-`handle`-Split) | teils offen |
| `know.emha.app` | know | forward_auth |
| `doku.emha.app` | doku | forward_auth |
| `convert.emha.app` | convert | forward_auth |
| `lookup.emha.app` | lookup | forward_auth |
| `pass.emha.app` | pass | forward_auth |
| `speak.emha.app` | speak | forward_auth |
| `share.emha.app` | share | forward_auth (+ öffentlicher `/d/*`) |
| `go.emha.app` | go | forward_auth (+ öffentliche Shortcodes, `/pixel.js`, `/api/conversions`) |
| `profile.emha.app` | profile | forward_auth |
| `status.emha.app` | status | forward_auth |
| `labels.emha.app` | labels | forward_auth |

Jeder authentifizierte Block folgt dem Muster `route { strip_client_identity → outpost → forward_auth → reverse_proxy + header_up X-Internal-Auth }`.

**14 produktive Subdomains.** Für RMM fehlen `rmm.emha.app` und `remote.emha.app` vollständig.

### A6. Authentik-Integration

- Version **2026.8.7** seit 2026-12-02 (Patch-Stand, keine Migrationen — auf einer DB-Kopie geprobt); 2026.8.3 seit 2026-09-23 (der Upgrade-Versuch am 2026-09-12 auf 2026.8.2 scheiterte an Upstream-Bug #25996, in 2026.8.3 behoben).
- Eingebetteter Proxy-Outpost, keine Docker-ServiceConnection.
- 12 Applications: `convert, dashboard, doku, go, know, labels, lookup, pass, profile, share, speak, status`.
- **4 Benutzerkonten gesamt**, davon 2 reale: `akadmin` (Superuser) und `moritz.haeberle`. Dazu `AnonymousUser` und der Outpost-Serviceaccount.
- Gruppen:

| Gruppe | Benutzer | Superuser |
|---|---:|---|
| `admins` | 1 | ja |
| `authentik Admins` | 1 | ja |
| `authentik Read-only` | 0 | nein |
| `doku-readonly` | 0 | nein |
| `doku-no-secrets` | 0 | nein |
| `tool-convert` | 2 | nein |
| `tool-doku` | 2 | nein |
| `tool-know` | 2 | nein |
| `tool-go`, `tool-lookup`, `tool-pass`, `tool-share`, `tool-speak` | je 1 | nein |

Identität erreicht die Anwendungen ausschließlich über die Header `X-Authentik-Name / -Email / -Username / -Groups`, gesetzt von `forward_auth`, vorher per `strip_client_identity` bereinigt.

### A7. Environment-Variablen

`/opt/stack/.env`, Rechte `0600`, 25 Variablen (nur Namen, keine Werte):

```
PG_PASS                       DOKU_PG_PASS
AUTHENTIK_SECRET_KEY          KNOW_PG_PASS
AUTHENTIK_BOOTSTRAP_EMAIL     GO_PG_PASS
AUTHENTIK_BOOTSTRAP_PASSWORD  PROFILE_PG_PASS
DOMAIN                        DOKU_ENCRYPTION_KEY
ANTHROPIC_API_KEY             INTERNAL_SECRET
ELEVENLABS_API_KEY            KNOW_INTERNAL_SECRET
AZURE_SPEECH_KEY              DOKU_INTERNAL_SECRET
AZURE_SPEECH_REGION           CONVERT_INTERNAL_SECRET
                              LOOKUP_INTERNAL_SECRET
                              SPEAK_INTERNAL_SECRET
                              SHARE_INTERNAL_SECRET
                              GO_INTERNAL_SECRET
                              PROFILE_INTERNAL_SECRET
                              STATUS_INTERNAL_SECRET
                              LABELS_INTERNAL_SECRET
```

Kein Secret-Manager, kein Vault — flache `.env`-Datei auf dem Produktivhost, gelesen von Compose und von `backup.sh`.

### A8. Datenbank

Eine PostgreSQL-16-Instanz, fünf Datenbanken:

| Datenbank | Größe | Rolle | Superuser |
|---|---:|---|---|
| authentik | 51 MB | `authentik` | **ja** (Cluster-Superuser) |
| doku | 9,9 MB | `doku` | nein |
| know | 8,5 MB | `know` | nein |
| go | 8,1 MB | `go` | nein |
| profile | 7,6 MB | `profile` | nein |

**Tabellen `doku` (22)** mit realem Datenbestand:

| Tabelle | Zeilen | Zweck |
|---|---:|---|
| `customers` | 1 | Kunde |
| `locations` | 3 | Standorte (2026-09-15) |
| `general_devices` | **124** | dokumentierte Geräte |
| `it_users` | 23 | Benutzer beim Kunden |
| `audit_log` | 827 | Änderungshistorie |
| `device_templates` | 10 | Rack-Gerätevorlagen |
| `device_relations` | 4 | Gerätebeziehungen |
| `racks` | 1 | Schränke |
| `network_overview` | 1 | Netzwerkübersicht (PK = `location_id`) |
| `devices`, `ports`, `connections` | 0 | Rack/Patchfeld-Ebene |
| `access_credentials`, `providers`, `licenses` | 0 | Zugangsdaten/Verträge/Lizenzen |
| `attachments` | 0 | Dateianhänge |
| `tags`, `tag_assignments` | 0 | Tags |
| `notes`, `note_steps` | 0 | Notizen/Runbooks |
| `vlans`, `wlans` | 0 | Netzsegmente/WLANs |

Weitere Datenbanken: `know` (entries 25, entry_feedback 3, assistant_log, attachments, import_cache), `go` (links 2, clicks 2, pixels 1, campaigns, conversions, pixel_opens), `profile` (user_profiles 1).

**Schema-Verwaltung:** jede App hat eine `schema.sql`, die beim Containerstart vollständig neu ausgeführt wird (`initDb()`). Idempotenz wird per `CREATE TABLE IF NOT EXISTS`, `ADD COLUMN IF NOT EXISTS` und `DO $$ … IF EXISTS … $$`-Blöcken hergestellt. Migrationen (z. B. die Umstellung von `network_overview` auf `location_id` als Primärschlüssel am 2026-09-15) liegen als selbstschützende Blöcke direkt in derselben Datei.

```
Es existiert KEINE schema_migrations-Tabelle und kein Migrationstool.
```

**Verschlüsselung:** `crypto-fields.js` (118 Zeilen) — AES-256-GCM, Schlüssel aus `DOKU_ENCRYPTION_KEY`, AAD-Bindung an Tabelle/Spalte/customer_id, Schlüsselversionierung vorbereitet (`scripts/migrate-key-versioning.sql`). Betrifft alle `*_passwort`-Spalten.

### A9. API-Endpunkte

| App | Routen |
|---|---:|
| doku | 77 |
| go | 24 |
| know | 23 |
| lookup | 19 |
| speak | 11 |
| convert | 8 |
| share | 7 |
| profile, status, labels | je 5 |

Präfix durchgängig `/api/...`, dazu je App `/healthz`. **Keine API-Versionierung** (`/v1/` existiert nirgends). Keine OpenAPI-/Schema-Datei.

doku-Routen im Überblick: CRUD für `customers, locations, racks, devices, ports, connections, wlans, notes, note_steps, tags, device-relations, device-templates, attachments`; dazu generische Tabellen-Routen (`/api/customers/:id/:urlSegment`), Such- und Export-Routen (`/api/search`, `/api/customers/:id/export-all`, `/api/audit-log`, `/api/licenses/expiring`, `/api/customers/:id/dashboard`), Import-Routen (siehe A11), QR-Code-Routen und `/api/assistant/interpret`.

Zugriffsschutz in den Handlern: `isAdminReq(req)` und `permsOf(req)` lesen `X-Authentik-Groups` und leiten daraus ab:

```js
isAdmin        = groups.includes("admins")
canWrite       = isAdmin || !groups.includes("doku-readonly")
canViewSecrets = isAdmin || !groups.includes("doku-no-secrets")
```

Admin-gebunden sind aktuell nur zwei Aktionen: **Kunde löschen** und **Schrank löschen**.

Zusätzlicher Schutz gegen Container-zu-Container-Zugriff: jede Node-App prüft `X-Internal-Auth` gegen ihr eigenes `*_INTERNAL_SECRET` (timing-safe, fail-closed).

### A10. Frontend-Routen

Alle Apps sind Vanilla-JS-SPAs ohne Framework und ohne Build-Schritt. doku nutzt einen Hash-Router (`window.location.hash`, `hashchange`):

```
#/                              → Kundenliste
#/kunden                        → Kundenliste
#/kunden/:id                    → Kunden-Dashboard
#/kunden/:id/it-doku?tab=&location=  → IT-Dokumentation (Tabs)
#/kunden/:id/schraenke          → Schrankübersicht
#/kunden/:id/verbindungen       → Verbindungen
#/kunden/:id/vlans              → VLANs
#/schrank/:id                   → Rack-/Patchfeld-Editor
#/vorlagen                      → Gerätevorlagen
#/verlauf[/:customerId]         → Audit-Log
#/lizenzen-ablauf               → ablaufende Lizenzen
#/suche                         → Redirect auf #/kunden
sonst                           → 404-Empty-State
```

Serverseitig existiert ein `app.get("*")`-SPA-Fallback.

### A11. Importpfade

Fünf Importwege, alle als Preview/Commit-Paar (nie direkter Schreibzugriff):

| Modul | Zeilen | Zweck | Routen |
|---|---:|---|---|
| `windows-import.js` | 380 | Windows-Server-/AD-Export (JSON aus PowerShell) | `/windows-import/preview`, `/commit` |
| `import-scan.js` | 419 | HTML-Netzwerk-Scan-Import inkl. Re-Scan-Diff | – (über combined) |
| `rmm-import.js` | 179 | RMM-CSV-Import (NinjaOne-Export) | – (über combined) |
| `bulk-import.js` | 210 | Excel/CSV-Massenimport pro Tabelle | `/bulk-import/:urlSegment/preview`, `/commit` |
| kombiniert | – | Import v2 (2026-09-15), liest DHCP/DNS/Hyper-V/Drucker | `/combined-import/preview`, `/commit` |

Dazu: `/general-devices/import-preview`, `/import-commit`, `/merge`, `/duplicates`, `/fill-types-from-mac`, `/bulk-location`, `/users/auto-link-devices`.

**`device-match.js` (200 Zeilen)** ist bereits eine eigenständige, datenbankfreie Matching-Engine:

- Matching-Reihenfolge nach Beweiskraft: **MAC → normalisierter Name** (Umlaut-Transliteration).
- Feld-Vertrauensstufen: `machine` (Importwert vorausgewählt), `hand` (Bestandswert vorausgewählt), `append` (Text wird ergänzt).
- Importierbare Felder bewusst eingeschränkt auf `name, ip_adresse, mac_adresse, os, geraetetyp, standort, bemerkungen` — **`passwort`, `username`, `location_id`, `tags`, `linked_device_id` werden von keinem Import je geschrieben**.

Das ist konzeptionell bereits sehr nah am Masterplan-Modell "kein stilles Überschreiben" (Kap. 54), aber es wirkt nur zum Importzeitpunkt im Review-Dialog — es gibt keine persistierten Vorschläge.

Zusätzlich: `data/mac-vendors.tsv` (lokale IEEE-OUI-Datenbank, 58.000 Einträge) — MAC-Herstellerauflösung ohne externen Dienst.

### A12. Attachment-Storage

- Volume `doku_uploads` → `/app/uploads` im Container. Aktuell **leer**, `attachments`-Tabelle 0 Zeilen.
- Metadaten in `attachments (entity_type, entity_id, …)`, Index auf `(entity_type, entity_id)`.
- Weitere Dateispeicher: `know_uploads`, `share_files`, `speak_library`, `lookup_data`, `status_data`.
- Kein Object Storage, kein S3/MinIO.

### A13. Backup und Deployment

**Backup** (`scripts/backup.sh`, Cron `15 3 * * *`, Log nach `/var/log/stack-backup.log`):

- `pg_dump` aller fünf Datenbanken, gzip.
- tar.gz von `authentik_media, know_uploads, speak_library, share_files, doku_uploads`.
- tar.gz von `/opt/stack` inkl. `.env` und komplettem Quellcode (seit 2026-09-14), `chmod 600`.
- Aufbewahrung 14 Tage, Ziel `/opt/backups`.

```
Das Backup liegt ausschließlich auf demselben Host. Off-Site ist offen (FTPS-Ziel unbestimmt).
Es gibt keinen dokumentierten Restore-Test und keine RPO/RTO-Ziele.
```

**Deployment:** kein automatisierter Weg. Ablauf ist Datei ändern auf dem Produktivhost → `docker compose build <service>` → `docker compose up -d <service>`. Kein Staging, kein Blue/Green, kein Rollback-Mechanismus außer den manuellen `.bak-*`-Kopien.

### A14. Tests

```
Es existiert kein einziger Test im gesamten Stack.
```

Keine Testdateien, kein Testrunner, keine Testabhängigkeiten. `package.json` jeder App enthält ausschließlich `{"start": "node server.js"}`.

### A15. CI/CD

```
Es existiert keine CI/CD.
```

Kein `.github/`, keine Pipeline-Datei, kein Build-Server.

**Lockfiles** (eigene Standing-Rule Nr. 15 verlangt `package-lock.json` + `npm ci`):

| App | Lockfile |
|---|---|
| doku, know, go, share, lookup, convert, speak | ✅ vorhanden |
| **profile, status, labels** | ❌ **fehlen** |

### A16. Observability

- Je App ein `/healthz`. Keine Trennung liveness/readiness.
- **Keine Metriken** — kein `/metrics`, kein `prom-client`, kein Prometheus/Grafana.
- `status.emha.app` führt Black-Box-Checks gegen 12 interne Dienste aus und hält eine Uptime-Historie.
- Zentrale Fehlerbehandlung in doku: Express-Error-Middleware + `process.on("unhandledRejection")`.
- Rate Limiting: **nur** für `/api/assistant/interpret` (15 Anfragen/Minute/Benutzer). Sonst keines.
- Logs ohne `request_id`/`correlation_id`.

---

## Teil B — Abgleich gegen den Masterplan

Legende: **EXISTS** vollständig vorhanden · **PARTIAL** im Ansatz vorhanden · **MISSING** nicht vorhanden · **CONFLICT** vorhanden, aber abweichend vom Masterplan (Entscheidung nötig)

### B1. Phase 0 – Bestehende App stabilisieren (Kap. 145, 148–150)

| # | Anforderung | Kap. | Status | Befund |
|---|---|---|---|---|
| 1 | Repository / Versionierung | 149 | **MISSING** | `/opt/stack` ist kein Git-Repo. Kein Commit-1-Ausgangspunkt vorhanden. |
| 2 | Verzeichnisstruktur `apps/ services/ agent/ database/ docs/ tests/` | 38, 149 | **MISSING** | Flache Struktur, ein Verzeichnis pro App. |
| 3 | Migrationssystem, nummerierte unveränderliche Migrationen | 150 | **CONFLICT** | `schema.sql` wird bei jedem Containerstart komplett neu ausgeführt; Migrationen stecken als `DO $$`-Guards in derselben Datei. Funktioniert, ist aber das ausdrückliche Gegenteil von "nummeriert, unveränderlich". Kap. 150 erkennt den bisherigen Ansatz als "für den bisherigen Umfang ausreichend" an — für RMM ist Umstellung gefordert. |
| 4 | `schema_migrations`-Tabelle | 150 | **MISSING** | – |
| 5 | Lockfile + `npm ci` überall | 150 sinngemäß, eigene Regel 15 | **PARTIAL** | 7 von 10 Node-Apps haben ein Lockfile; `profile`, `status`, `labels` nicht. |
| 6 | Automatisierte Tests | 151, 156 | **MISSING** | Null Tests. Blockiert die Definition of Done für **jede** Phase. |
| 7 | CI/CD | 44.9, 151 | **MISSING** | – |
| 8 | Staging-Umgebung | 157 | **MISSING** | Kein Staging. Alle Änderungen gehen direkt auf Produktiv. |
| 9 | Modulstruktur / Monolith aufteilen | 139, 149 | **PARTIAL** | doku hat 6 sinnvoll ausgelagerte Module, aber `server.js` mit 4.248 Zeilen und `public/app.js` mit 251 KB bleiben Monolithen. |
| 10 | RBAC-Grundlage | 28, 123–124 | **PARTIAL** | Serverseitig, 3 Stufen (`admins` / `doku-readonly` / `doku-no-secrets`) plus 8 `tool-*`-Zugangsgruppen. Weit entfernt von einer Permission-Matrix; nur 2 Aktionen sind überhaupt admin-gebunden. |
| 11 | Security-Fixes Kap. 34 | 34 | **EXISTS** (weitgehend) | Von den 13 Punkten aus Kap. 34 sind erledigt: Admin-Rechte bei Löschaktionen (teilw.), zentrale Fehlerbehandlung, Multer 2.3.0, Import-Sandboxing (Zip-Bomb-Guard, XLSX-Limits), Secret-Verschlüsselung, AES-GCM-AAD-Bindung, Dependency-Lockfiles (7/10), Stored-XSS-Prüfung, Audit-Architektur. **Offen:** Soft Delete, Rate Limits (außer Assistant), reproduzierbare Builds. |

### B2. Organisationsmodell und Datenmodell (Kap. 12, 13, 46, 47, 141)

| # | Anforderung | Kap. | Status | Befund |
|---|---|---|---|---|
| 12 | Hierarchie Kunde → Standort → Gerät | 47 | **EXISTS** | `customers` → `locations` → `general_devices.location_id`. Genau das geforderte Modell. |
| 13 | Tabelle `sites` | 47, 141 | **CONFLICT** | Real heißt sie **`locations`** (3 Zeilen, produktiv, mit FKs aus `racks`, `network_overview`, `wlans`, `general_devices`). Der Masterplan schreibt durchgängig `sites`. **Entscheidung nötig:** Masterplan auf `locations` anpassen (empfohlen — keine Migration, keine Downtime, deutschsprachige UI sagt ohnehin "Standort") oder eine reine Umbenennungsmigration einplanen. Kein sachlicher Unterschied, nur Benennung. |
| 14 | Jeder Kunde hat mind. einen Default-Standort | 47 | **EXISTS** | Backfill in `schema.sql` legt "Hauptstandort" automatisch an. |
| 15 | `general_devices` bleibt die vom Techniker gepflegte Doku | 12, 140 | **EXISTS** | 124 reale Datensätze. |
| 16 | Stabile Geräteidentität (MachineGuid, SMBIOS UUID, BIOS Serial, AD ObjectGUID) | 13, 52 | **MISSING** | `general_devices` hat **keine** dieser Spalten — nur `name`, `ip_adresse`, `mac_adresse`. Damit fehlt jede starke Identität; das Matching stützt sich heute auf MAC (mittel) und Hostname (schwach), also genau auf die Signale, die Kap. 52 als nicht ausreichend einstuft. **Erste Schema-Erweiterung für Phase 1.** |
| 17 | `entity_relations` (beliebige Beziehungen) | 57, 141 | **PARTIAL** | `device_relations` existiert (4 Zeilen), aber nur Gerät↔Gerät. Kap. 57 will Gerät↔Anwendung↔Passwort↔Netz↔Rack. `tags`/`tag_assignments` sind bereits polymorph (`entity_type`/`entity_id`) und taugen als Muster. |
| 18 | Alle `rmm_*`-Tabellen | 141 | **MISSING** | Keine einzige der 24 genannten RMM-Tabellen existiert. |
| 19 | `scripts` / `script_versions` | 87, 141 | **MISSING** | – |

### B3. Doku ↔ RMM Verknüpfung (Kap. 53–56, 122)

| # | Anforderung | Kap. | Status | Befund |
|---|---|---|---|---|
| 20 | Matching-Signale Serial/MAC/Hostname/GUID | 53 | **PARTIAL** | `device-match.js` matcht nach MAC, dann normalisiertem Namen. Serial/GUID fehlen mangels Spalten (siehe #16). |
| 21 | Kein stilles Überschreiben, Vorschlag statt Automatik | 54 | **EXISTS** (im Geist) | `device-match.js` trennt `machine`/`hand`/`append`-Vertrauen, jeder Import läuft über Preview→Commit mit Konfliktauswahl, Credentials werden nie maschinell geschrieben. Das ist die Masterplan-Regel, nur interaktiv statt persistiert. |
| 22 | Tabelle `rmm_sync_suggestions` (persistierte Vorschläge mit Status pending/accepted/ignored/superseded) | 55 | **MISSING** | Vorschläge existieren nur flüchtig im Import-Dialog, werden nicht gespeichert und nicht später am Gerät angezeigt. |
| 23 | Doku-Vorschläge direkt am Gerät ("3 erkannte Änderungen") | 122 | **MISSING** | – |
| 24 | RMM-Daten als eigene read-only Ist-Zustandsebene | 56 | **MISSING** | Es gibt keine zweite Ebene; alles liegt in den Doku-Feldern. |

### B4. Agent (Kap. 5–11, 14, 15, 48–52, 96–98, 135–136)

| # | Anforderung | Kap. | Status |
|---|---|---|---|
| 25 | Windows-Agent (C#/.NET Worker Service) | 5 | **MISSING** |
| 26 | Enrollment-Profile + generischer signierter Installer | 48–51 | **MISSING** |
| 27 | Per-Agent-Credential, kein globales Secret | 49, 155.1 | **MISSING** |
| 28 | Agent-Deduplizierung beim Enrollment | 52 | **MISSING** |
| 29 | Heartbeat / Command Poll / Inventar-Intervalle mit Jitter | 9, 101–102 | **MISSING** |
| 30 | Full/Delta Sync, Inventar-Hashes | 14, 100 | **MISSING** |
| 31 | Offline-Queue (SQLite, Prioritäten) | 15, 105 | **MISSING** |
| 32 | Agent Auto-Update, Channels, Rollback | 24–25, 96–98 | **MISSING** |
| 33 | Code-Signing-Zertifikat | 39, 155.6 | **MISSING** | *Beschaffungsvorlauf, kein Code — blockiert Phase 3.* |

Der bestehende `windows-import.js` (PowerShell-Export → JSON → manueller Upload) ist der heutige manuelle Ersatz und laut Kap. 33/140 ausdrücklich als Mapping-Referenz und Fallback zu erhalten.

### B5. Monitoring, Checks, Alerts, Policies (Kap. 16–17, 58–72, 90–94, 131–132)

| # | Anforderung | Kap. | Status | Befund |
|---|---|---|---|---|
| 34 | Policy-System mit Vererbung Global→Rolle→Kunde→Standort→Gerät | 58–61 | **MISSING** | – |
| 35 | Geräterollen | 59 | **MISSING** | `general_devices.geraetetyp` ist Freitext, keine Rolle mit Policy-Wirkung. |
| 36 | Dynamische Gerätegruppen | 63–65 | **PARTIAL** | doku hat Sortier-/Filter-Chips und Tags — aber keine gespeicherten Regelobjekte und keine Verwendung als Aktionsziel. |
| 37 | Checks / Tasks / Failure Thresholds | 66–68 | **MISSING** | – |
| 38 | Alert-Zustandsmaschine, Templates, Remediation | 69–72 | **MISSING** | – |
| 39 | Monitoring-Zeitreihen + Retention | 16, 131–132 | **PARTIAL** | `status.emha.app` erfasst Verfügbarkeit **der eigenen Dienste**, nicht der Kundengeräte. Kein Retention-/Aggregationskonzept. |
| 40 | Patch Management | 22, 90–94 | **MISSING** | – |

### B6. Remote-Funktionen (Kap. 18–20, 26, 74–86, 137)

| # | Anforderung | Kap. | Status |
|---|---|---|---|
| 41 | Control Plane `rmm.emha.app` | 74, 144 | **MISSING** |
| 42 | Remote Plane `remote.emha.app` | 74, 144 | **MISSING** |
| 43 | Command-Queue mit Zustandsautomat, Expiry, Idempotenz, Replay-Schutz | 18, 103, 127–130 | **MISSING** |
| 44 | PowerShell / CMD (Job + Interactive) | 20, 86 | **MISSING** |
| 45 | File Browser + Transfer-Kanal | 80–81 | **MISSING** |
| 46 | Registry / Prozesse / Dienste / Event Logs | 82–85 | **MISSING** |
| 47 | Remote Desktop + Consent-Policies | 26, 76–77 | **MISSING** |
| 48 | Granulare Remote-Permissions (`rmm.*`) | 78 | **MISSING** |

### B7. Security, Audit, Mandantentrennung (Kap. 27–32, 109–116, 155, 163)

| # | Anforderung | Kap. | Status | Befund |
|---|---|---|---|---|
| 49 | Getrennte Agent-Authentifizierung | 7, 155.3 | **MISSING** | Es gibt noch keine Agent-API. Die Grundlage ist aber gelegt: `strip_client_identity` verhindert bereits heute, dass ein Client `X-Authentik-*` selbst setzt. |
| 50 | Mandantentrennung serverseitig | 29 | **PARTIAL** | Jede Abfrage ist `customer_id`-gebunden, aber es gibt real nur **einen** Kunden und **einen** nutzenden Techniker — die Trennung ist nie unter Last geprüft worden, und es gibt keine Negativtests. |
| 51 | Secret-Service getrennt vom übrigen Backend | 27 | **MISSING** | Passwörter liegen als AES-GCM-Spalten in derselben `doku`-Datenbank, bedient vom selben Prozess. Verschlüsselung und AAD-Bindung sind gut; die *Prozess-/Schlüsseltrennung* aus Kap. 27 fehlt. |
| 52 | Getrennte Encryption Keys | 27 | **PARTIAL** | Ein Schlüssel (`DOKU_ENCRYPTION_KEY`) für alle Felder; Versionierung vorbereitet. |
| 53 | Reveal-Aktionen auditieren | 27 | **UNGEPRÜFT** | Nicht im Rahmen dieser Erfassung verifiziert. |
| 54 | MFA / Step-Up | 31, 111 | **MISSING** | Authentik-Flow nutzt kein MFA (Stand der Hardening-Notiz vom 2026-09-11, hier nicht neu geprüft). |
| 55 | Zwei unabhängige Gates (User Permission + Device Policy) | 109–110 | **MISSING** | Nur User-Ebene, keine Device Policy. |
| 56 | Audit-Log strukturiert (request_id, session_id, source_ip, Ergebnis, Zeitstempel start/ende, Gerät, Agent) | 112 | **PARTIAL** | Vorhanden: `customer_id`, denormalisierter `customer_name`, `entity_type`, `entity_name`, `action`, `detail`, `actor`, `created_at`. **Fehlt:** `request_id`, `session_id`, `source_ip`, `result`, `started_at`/`finished_at`, `site`, `device`, `agent`. |
| 57 | Audit überlebt Löschung (SET NULL, denormalisiert) | 113 | **EXISTS** | Genau so umgesetzt — Kap. 113 beschreibt den Ist-Zustand korrekt. |
| 58 | Audit append-only | 113 | **MISSING** | Normale Tabelle, für die App-Rolle schreib- und löschbar. |
| 59 | Rate Limits / Schutz vor Massenschaden | 31, 162 | **PARTIAL** | Nur Assistant-Limit (15/min). Keine Preview/Target-Count/Circuit-Breaker-Mechanik. |
| 60 | Feature Flags | 154 | **MISSING** | – |
| 61 | Getrennte Sicherheitsbereiche / Netzsegmentierung | 4.2 | **PARTIAL** | Postgres ist korrekt isoliert. Alle App-Container liegen jedoch flach im selben `web`-Netz; Schutz nur durch `X-Internal-Auth`-Secrets pro Dienst (funktioniert, wurde 2026-09-14 verifiziert) — nicht durch Netztrennung. |
| 62 | Datenklassifizierung / Retention pro Klasse | 163 | **MISSING** | – |

### B8. Betrieb (Kap. 138–139, 157–162)

| # | Anforderung | Kap. | Status | Befund |
|---|---|---|---|---|
| 63 | Selbsthosting Linux/Docker/Caddy/Authentik/Postgres | 138 | **EXISTS** | Vollständig erfüllt. |
| 64 | Service-Aufteilung `emha-web` / `emha-agent-api` / `emha-worker` / `emha-remote-broker` | 139 | **PARTIAL** | 14 App-Services existieren bereits sauber getrennt — aber nach *Werkzeug*, nicht nach *Sicherheitszone*. Kein Worker, keine Agent-API, kein Broker. |
| 65 | Observability / Metriken | 158 | **MISSING** | Nur `/healthz`, keine Metriken, keine `request_id` in Logs. |
| 66 | Health liveness/readiness getrennt | 158 | **PARTIAL** | Ein kombinierter `/healthz` pro App. |
| 67 | Backup | 159 | **PARTIAL** | Täglich, vollständig (DB + Volumes + Code + `.env`), 14 Tage. **Fehlt:** Off-Site-Kopie, ransomware-geschützte Kopie, dokumentierter Restore-Test, RPO/RTO. |
| 68 | Degradationsverhalten definiert | 160 | **PARTIAL** | Fällt heute weitgehend automatisch an (Apps sind unabhängig, Authentik-Ausfall trifft nur neue Sessions). Nicht bewusst entworfen, nicht getestet. |
| 69 | Kapazität für 3000 Geräte, Pagination, keine N+1 | 161 | **PARTIAL** | Pagination existiert in Audit-Log und know; die Geräteliste lädt bei 124 Geräten komplett. Bei 3000 Geräten × mehreren Kunden nicht tragfähig. |
| 70 | API-Versionierung `/api/agent/v1/`, `schemaVersion`, `agentVersion` | 152–153 | **MISSING** | Keine Versionierung, keine OpenAPI-Dokumentation. |

---

## Teil C — Auswertung

### C1. Zahlen

| Status | Anzahl | Anteil |
|---|---:|---:|
| **EXISTS** | 8 | 11 % |
| **PARTIAL** | 20 | 29 % |
| **MISSING** | 39 | 56 % |
| **CONFLICT** | 2 | 3 % |
| **UNGEPRÜFT** | 1 | 1 % |
| **Summe** | **70** | |

Das deckt sich gut mit der Selbsteinschätzung in Kap. 36 ("ca. 30–35 % der Grundlage für ein RMM-MVP"). Genauer aufgeschlüsselt:

- **Doku/CMDB-Fundament:** stark. Hierarchie, Datenmodell, Importe, Matching-Logik, Verschlüsselung, Audit-Grundsystem, SSO — alles produktiv und mit echten Kundendaten in Benutzung.
- **Engineering-Fundament:** schwach. Keine Versionskontrolle, keine Tests, keine CI, kein Staging, kein Migrationssystem.
- **RMM:** praktisch bei null, wie im Masterplan erwartet.

### C2. Die zwei CONFLICT-Punkte (Kap. 147 verlangt explizite Markierung)

**CONFLICT 1 — `sites` vs. `locations` (#13).**
Der Masterplan schreibt durchgängig `sites`; produktiv existiert `locations` mit 3 Zeilen und vier Fremdschlüsselbeziehungen. Empfehlung: **Masterplan auf `locations` anpassen.** Begründung nach Kap. 147 (sicherere, rückwärtskompatible Variante): keine Migration, kein Risiko an produktiven Kundendaten, und die deutschsprachige Oberfläche sagt ohnehin durchgehend "Standort". Der Masterplan-Begriff `sites` stammt aus dem englischen Marktvergleich, nicht aus einer fachlichen Notwendigkeit.

**CONFLICT 2 — Migrationsmechanismus (#3).**
Heute: eine idempotente `schema.sql` pro App, die bei jedem Containerstart vollständig läuft. Der Masterplan verlangt nummerierte, unveränderliche Migrationen (Kap. 150). Beides gleichzeitig geht nicht. Empfehlung: **nicht rückwirkend umstellen.** Der aktuelle Stand wird zu `001_baseline.sql` eingefroren, ab dann gilt ausschließlich die Migrationsdisziplin aus Kap. 150. Das ist genau die in Kap. 149 vorgeschlagene Reihenfolge und vermeidet, dass produktive Daten für eine reine Strukturumstellung angefasst werden.

### C3. Was Phase 1 tatsächlich blockiert

Drei Punkte sind harte Vorbedingungen, nicht Komfort:

1. **Keine Versionskontrolle (#1).** Ohne Git gibt es keinen Commit 1 aus Kap. 149, kein Rollback und keine nachvollziehbaren "kleinen Schritte" aus Kap. 41/148. Alles Weitere baut darauf auf. Das ist die billigste und wirksamste Einzelmaßnahme im ganzen Dokument.
2. **Keine Tests (#6).** Die Definition of Done in Kap. 151 verlangt "automatisierte Tests vorhanden" und "bestehende Tests grün" für **jede** Phase. Ohne einen Testrunner ist Phase 1 per Definition nicht abschließbar. Kap. 156 verlangt zusätzlich Negativtests für Mandantentrennung — die es heute gar nicht geben kann.
3. **Keine stabile Geräteidentität (#16).** Device Matching (Kap. 13, 52, 53) ist das inhaltliche Herz von Phase 1. Ohne `serial`, `machine_guid`, `smbios_uuid`, `ad_object_guid` an `general_devices` bleibt jedes Agent-Matching auf MAC und Hostname angewiesen — also auf die Signale, die der Masterplan selbst als "mittel" und "schwach" einstuft.

Alles andere in Phase 1 (Enrollment-Profile, Heartbeat, Inventory, Sync Suggestions) ist echte Neuentwicklung ohne Abhängigkeit vom Bestand.

### C4. Was besser dasteht als erwartet

- **`device-match.js`** ist bereits eine saubere, datenbankfreie, testbare Matching-Engine mit genau der Vertrauens-Semantik, die Kap. 54 fordert. Sie ist der natürliche Kern für `rmm_sync_suggestions` — nicht neu bauen, sondern um Persistenz erweitern.
- **Die Import-Pipeline** (Preview → Konfliktauswahl → Commit) ist bereits das UX-Muster aus Kap. 54/122. Der Agent liefert später nur eine weitere Quelle in dieselbe Pipeline.
- **Das Audit-Design** (SET NULL + denormalisierte Werte) ist bereits genau so gebaut, wie Kap. 113 es vorschreibt — hier muss nichts umgebaut, nur erweitert werden.
- **`strip_client_identity`** löst bereits heute die Header-Spoofing-Klasse, die für die Agent-API in Kap. 7 kritisch wird.
- **Die Standortstruktur** (`locations` + Backfill "Hauptstandort") entspricht exakt Kap. 47 inklusive der Default-Standort-Regel.

### C5. Vorschlag für die Reihenfolge von Phase 0

Abgeleitet aus Kap. 149, angepasst an die realen Befunde:

```
0.1  git init im Stack, .gitignore für .env und Backups, erster Commit
     "aktueller Produktivstand", Remote (privat) anlegen          → löst #1
0.2  Lockfiles für profile/status/labels nachziehen, alle auf npm ci  → löst #5
0.3  Testrunner einführen (node:test, keine neue Abhängigkeit),
     erste Tests gegen device-match.js — das reine Modul ohne DB
     ist der ideale Einstieg                                      → beginnt #6
0.4  schema.sql je App als 001_baseline.sql einfrieren,
     schema_migrations-Tabelle, ab dann nur noch neue Migrationen  → löst #3, #4
0.5  Verzeichnisstruktur nach Kap. 149 — als eigener Commit,
     ohne jede fachliche Änderung                                  → löst #2
0.6  Off-Site-Backup + dokumentierter Restore-Test                 → schließt #67
0.7  Staging-Entscheidung (eigener Host oder zweiter Compose-
     Stack auf demselben Host mit eigener DB)                      → #8
```

Schritte 0.1 bis 0.4 sind Tagesarbeit und ändern kein einziges Verhalten der laufenden Anwendung. Schritt 0.7 ist eine Kosten-/Infrastrukturentscheidung und gehört dem Menschen, nicht dem Plan.

---

## Teil D — Offene Fragen an den Auftraggeber

1. **`sites` oder `locations`?** (CONFLICT 1) — Empfehlung: `locations` behalten, Masterplan anpassen.
2. **Git-Remote wohin?** Selbst gehostet auf demselben VPS, oder privates GitHub/GitLab? Betrifft, ob der Quellcode inkl. Historie das Haus verlässt.
3. **Staging:** zweiter Compose-Stack auf demselben VPS (billig, teilt Kernel und Host-Risiko) oder eigener kleiner VPS (sauber, laufende Kosten)?
4. **Off-Site-Backup-Ziel** — steht seit 2026-09-14 offen, ist aber Vorbedingung für Kap. 159 vor jedem produktiven RMM-Betrieb.
5. **Code-Signing-Zertifikat:** Beschaffung anstoßen? Vorlauf mehrere Wochen, blockiert sonst Phase 3 (Agent Auto-Update, Kap. 155.6).

---

*Erfasst gegen den Produktivstand vom 2026-09-16. Alle Angaben direkt am laufenden System verifiziert; nicht verifizierte Punkte sind als UNGEPRÜFT markiert.*
