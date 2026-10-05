# Installation beim Kunden

Stand 2026-09-26. Zielgruppe: der IT-Admin, der den Stack auf dem eigenen (oder gehosteten)
Server des Kunden aufsetzt. Kein Marketing, nur was zum Betrieb nötig ist.

## Was der Stack ist

`emha-stack` ist ein selbst gehosteter Werkzeug-Stack für IT-Dienstleister: ein Docker-Compose-Paket
aus rund 20 Containern (Caddy als Reverse Proxy mit automatischem TLS, Postgres, Authentik als
Single-Sign-On für alle Apps und eine Reihe von Node/Express-Apps), das nach der Installation unter
einer eigenen Domain und mit eigenem Namen/Logo läuft. Alle Daten bleiben auf diesem einen Server;
Internet-Zugriff braucht der Stack nur für TLS-Zertifikate (Let's Encrypt) und für die unten
genannten, rein optionalen Fremddienste.

## Dienste und Hostnamen

Jede App liegt unter `<app>.<domain>`, das Dashboard selbst unter `<domain>`, SSO unter
`auth.<domain>`. Beispiel bei `DOMAIN=kunde.de`: `know.kunde.de`, `doku.kunde.de`, …

| App | Host | Zweck |
|---|---|---|
| Dashboard | `<domain>` | Kachelübersicht, Login-Einstieg, Kontomenü |
| know | `know.<domain>` | Probleme & Lösungen erfassen, KI-strukturiert durchsuchbar |
| doku | `doku.<domain>` | Kunden-Schränke, Hardware & Patch-Verbindungen dokumentieren; RMM-Agent-Verwaltung |
| convert | `convert.<domain>` | Bilder, Dokumente & Audio auf dem Server in andere Formate umwandeln |
| lookup | `lookup.<domain>` | DNS-Abfragen, Port-Checks & SSL-Zertifikatsprüfung |
| speak | `speak.<domain>` | Text-zu-Sprache-Ansagen für Telefonanlagen |
| pass | `pass.<domain>` | Passwörter & Passphrasen erzeugen, läuft komplett im Browser |
| share | `share.<domain>` | Dateien mit ablaufenden Links an Kunden freigeben |
| go | `go.<domain>` | Kurzlinks mit Klick-, UTM- & Conversion-Tracking, QR-Codes |
| status | `status.<domain>` | Live-Status aller internen Dienste auf einen Blick |
| labels | `labels.<domain>` | Druckbare QR-/Asset-Labels erstellen, einzeln oder per CSV |
| profile | `profile.<domain>` | Kontaktdaten pflegen, die Authentik selbst nicht speichert (Adresse, Telefon) |
| sites | `sites.<domain>` | Kunden-Websites anlegen und verwalten; die Websites selbst laufen unter `*.sites.<domain>` |
| customers | `customers.<domain>` | Zentraler Kundenstamm: Kunden, Ansprechpartner, Tags, Cockpit mit Zahlen aus allen Modulen; alle anderen Module beziehen ihre Kunden von hier ([docs/module/customers.md](../module/customers.md)) |
| tickets | `tickets.<domain>` | Service Desk: Tickets mit SLA, Zeiterfassung, Wartungsverträge, Leistungsnachweis; Kunden-Meldeformular ohne Login unter `/f/<token>` ([docs/module/tickets.md](../module/tickets.md)) |
| runbooks | `runbooks.<domain>` | Abläufe als Checkliste (Onboarding, Offboarding, Wartung) mit Vorlagen, Durchläufen und Nachweis ([docs/module/runbooks.md](../module/runbooks.md)) |
| emergency | `emergency.<domain>` | IT-Notfallhandbuch und Notfallkarte je Kunde, druckfertig ([docs/module/emergency.md](../module/emergency.md)) |
| settings | `settings.<domain>` | Einstellungen: eigene Benachrichtigungen (alle); für Administratoren Unternehmensdaten, zentraler E-Mail-Konnektor (SMTP/IMAP oder Microsoft 365), Benutzer & Rechte über die Authentik-API, Protokoll |
| portal | `portal.<domain>` | Kundenportal: Ansprechpartner der betreuten Firmen sehen ihre Tickets, angemeldet per Magic-Link statt Authentik ([docs/module/portal.md](../module/portal.md)) |

Jede App außer `portal` steht hinter Authentik-SSO (Forward-Auth über Caddy); Anmeldung und
Benutzerverwaltung laufen ausschließlich über `auth.<domain>`. `portal` ist bewusst die einzige
Ausnahme: seine Nutzer sind Kunden, keine Authentik-Konten — siehe
[docs/module/portal.md](../module/portal.md).

## Anforderungen

- **Betriebssystem:** Ubuntu 24.04 LTS, Zugriff als `root` (oder sudo).
- **Hardware (empfohlen):** 4 vCPU, 8 GB RAM, 80 GB Plattenplatz. Begründung: rund 20 Container
  laufen gleichzeitig, darunter zwei mit deutlich größerem Speicherbedarf — `convert` bringt
  LibreOffice, Ghostscript, Tesseract-OCR und Poppler mit (Dokumentkonvertierung), `speak` lädt beim
  Bau zwei Piper-Sprachmodelle herunter und hält ihre ONNX-Dateien im Image. Der Installer selbst
  bricht erst unterhalb von 6 GB RAM / 40 GB freiem Platz mit einer Warnung auf (kein harter
  Abbruch) — das reicht für einen Testlauf, für produktiven Betrieb mit allen Apps ist die obige
  Empfehlung der reale Zielwert.
- **Software:** Docker Engine ≥ 24 mit Compose v2 (`docker compose`, nicht das alte `docker-compose`),
  `git`, `openssl`, `curl`.
- **Ports:** 80 und 443 offen und von außen erreichbar (Let's Encrypt HTTP-01-Challenge läuft
  darüber; ohne Port 80 von außen bekommt kein Host ein Zertifikat).
- **DNS:** ein A-Record für `<domain>` selbst und ein Wildcard-A-Record `*.<domain>`, beide auf die
  IP dieses Servers. Das deckt Dashboard, `auth.<domain>` und alle `<app>.<domain>`-Hosts ab, weil
  Caddy die Zertifikate automatisch per HTTP-01 holt, sobald ein Host angefragt wird — dafür muss er
  öffentlich auflösbar sein. **Interne Netze ohne öffentliches DNS werden von diesem Installer noch
  nicht unterstützt** — ohne öffentliche Auflösung bekommt Caddy keine Zertifikate und nichts ist
  erreichbar.
  - Zusatz für die `sites`-App: Kunden-Websites laufen unter `*.sites.<domain>` — das ist eine
    zweite Wildcard-Ebene, die der einfache `*.<domain>`-Eintrag **nicht** automatisch mit abdeckt.
    Wer die `sites`-App nutzen will, braucht zusätzlich einen eigenen Wildcard-Eintrag
    `*.sites.<domain>` auf dieselbe IP.

## Installation

1. Repository nach `/opt/stack` klonen:
   ```bash
   git clone <repo-url> /opt/stack
   cd /opt/stack
   ```
2. Voraussetzungen prüfen, ohne etwas zu verändern:
   ```bash
   ./install.sh --check
   ```
   Prüft root, Betriebssystem, Docker/Compose-Version, freie Ports 80/443, RAM/Platte und ob
   `<domain>`, `auth.<domain>` sowie ein Wildcard-Test tatsächlich auf diesen Server auflösen.
   Zeigt ein Name auf eine Adresse, die nicht zu diesem Server gehört (hinter NAT/Portfreigabe, bei
   Dyn-DNS oder wenn `api.ipify.org` nicht antwortet, ist das normal), startet der Installer für ein
   paar Sekunden einen Test-Listener auf Port 80 (`python3 -m http.server`, Zufallstoken unter
   `/.well-known/emha-probe/<token>`) und ruft den Token über den öffentlichen Namen ab. Ein Treffer
   belegt DNS und Portfreigabe zugleich und gilt als bestanden. Die Probe wird übersprungen, wenn Port
   80 belegt ist (läuft schon Caddy) oder `python3` fehlt; ein Fehlschlag bleibt eine Warnung (weich,
   mit `--yes` überstimmbar), denn mancher Router kann von innen kein NAT-Loopback — dann von außen
   prüfen. Der Listener wird in jedem Fall wieder beendet.
3. Installation starten — entweder interaktiv (fragt Domain, Markenname, ACME-Mail-Adresse und
   Admin-E-Mail ab) …
   ```bash
   ./install.sh
   ```
   … oder mit allen Angaben auf der Kommandozeile, z. B.:
   ```bash
   ./install.sh --domain kunde.de --acme-email it@kunde.de \
     --brand-name "Kunde Tools" --brand-wordmark kunde \
     --admin-email admin@kunde.de --yes
   ```
   Nützliche zusätzliche Optionen: `--admin-password …` (statt eines automatisch erzeugten
   Passworts), `--demo` (fiktive Beispieldaten einspielen, siehe unten), `--keep-extra` (die
   emha-eigenen Caddy-Zusatzblöcke unter `caddy/extra/` **nicht** löschen — nur relevant für
   emha selbst, ein Kunde lässt das weg).

   **Was währenddessen passiert:** `.env` wird aus `.env.example` mit allen nötigen Secrets erzeugt
   (`openssl rand -hex 32`, Datei danach `chmod 600`), die Datenverzeichnisse unter `/opt/` werden
   angelegt (die Docker-Netze `edge`, `db`, `auth`, `auth-db`, `remote` legt compose beim Start
   selbst an, siehe [netze.md](netze.md)), alle Images werden gebaut, Postgres startet zuerst und
   bekommt die App-Rollen/Datenbanken, danach starten alle Dienste. Zuletzt wendet der Installer die
   Authentik-Blueprints an (Zugriffskontrolle, Branding, Härtung) und legt den ersten
   Administrator-Account an. Ein zweiter Lauf von `install.sh` ist ungefährlich: vorhandene `.env`,
   Rollen und Cron-Einträge werden erkannt und übersprungen, kein Secret wird überschrieben.
4. **Dauer:** der Build allein braucht wegen `convert` (LibreOffice u. a.) und `speak`
   (Piper-Sprachmodelle) rund 10–15 Minuten, je nach Server und Internetanbindung. Der komplette
   Lauf inklusive Datenbank- und Authentik-Setup dauert insgesamt meist unter 20 Minuten.
5. Am Ende zeigt der Installer eine Zusammenfassung: alle erreichbaren URLs, den Admin-Login
   (E-Mail + Passwort, nur dieses eine Mal angezeigt, nie geloggt), und die nächsten Schritte
   (Benutzer anlegen, Gruppen vergeben, optionale API-Schlüssel eintragen, Off-Site-Backup
   einrichten).

### Erster Login

Mit dem in der Zusammenfassung angezeigten Konto (Standard-Benutzername `akadmin`) unter
`https://auth.<domain>/if/flow/initial-setup/` bzw. direkt über eine beliebige App anmelden.
Authentik verlangt bei diesem ersten Login die Einrichtung eines zweiten Faktors (TOTP,
Authenticator-App) — ohne MFA-Einrichtung kommt man nicht weiter. Danach das automatisch erzeugte
Passwort durch ein eigenes ersetzen (`https://auth.<domain>/if/flow/default-password-change/`,
auch über „Passwort ändern“ im Kontomenü jeder App erreichbar).

## Erste Schritte

### Benutzer und Gruppen

Benutzer werden im Authentik-Admin-Interface angelegt (`https://auth.<domain>/if/admin/`, Link auch
im Kontomenü als „Admin-Panel“, nur für Superuser sichtbar). Zwei Arten von Gruppen steuern den
Zugriff:

- **`admins`** — Superuser. Kommt an jede App und jedes Recht heran, ganz ohne weiteren
  Gruppenschritt. Sparsam vergeben.
- **`tool-<app>`** — Zugang zu genau einer App. Aktuell mit eigener Gruppe ausgestattet:
  `tool-know`, `tool-doku`, `tool-convert`, `tool-lookup`, `tool-speak`, `tool-pass`, `tool-share`,
  `tool-sites`, `tool-go`. Die übrigen Apps (`status`, `labels`, `profile`, `customers`, `tickets`,
  `runbooks`, `emergency`, `settings`) stehen jedem angemeldeten Benutzer offen, ohne dass eine Gruppe vergeben werden
  muss (Policy `return True` im Blueprint `access-control.yaml`). Die Gruppen `tool-status`,
  `tool-labels`, `tool-tickets`, `tool-runbooks`, `tool-emergency` sind trotzdem angelegt: wer eine
  dieser Apps einschränken will, ersetzt im Blueprint die Expression der jeweiligen Policy durch die
  Gruppenprüfung (das Muster steht dort als Kommentar) und wendet ihn erneut an. Öffentliche Teile
  wie ein einzelner Freigabe-Link in `share`, die Kunden-Statusseite oder das Ticket-Meldeformular
  bleiben davon ohnehin unberührt, die brauchen gar keinen Login.

Innerhalb von `doku` gibt es zusätzlich feinere Rechte, die über eigene Gruppen laufen (Details in
[rechte.md](rechte.md)):

- **`doku-readonly`** — nimmt jedes Schreibrecht in doku weg, auch alle RMM-Aktionen. Ansehen bleibt
  möglich.
- **`doku-no-secrets`** — nimmt das Recht, hinterlegte Passwörter im Klartext zu sehen.
- **`rmm-operator`** — darf Agenten Geräten zuordnen sowie Inventar/Messwerte abrufen und Dienste
  neu starten lassen.
- **`rmm-admin`** — zusätzlich Geräte neu starten, sperren, in Quarantäne setzen, Enrollment-Token
  verwalten, Versionsmatrix/Feature-Flags/Checks/Alerts pflegen.

Diese vier Gruppen existieren nicht automatisch — sie werden bei Bedarf im Authentik-Admin-Interface
angelegt und den passenden Benutzern zugewiesen; ohne sie gilt einfach das Basisrecht `doku.write`
und `doku.secrets` für jeden angemeldeten Nutzer.

### Fernwartung (MeshCentral) freischalten

Der Installer legt den Dienst `remote` an, aber noch nicht den gemeinsamen Schlüssel zwischen `doku`
und MeshCentral und die beiden Gerätegruppen. Das macht einmalig nach der Installation
`scripts/remote-setup.sh` (als root im Stack-Verzeichnis): es erzeugt `REMOTE_LOGIN_KEY`, legt die
Gruppen „ohne Rückfrage" und „mit Zustimmung" an und trägt `REMOTE_MESH_UNATTENDED` /
`REMOTE_MESH_CONSENT` in `.env` ein. Ohne diesen Schritt meldet doku „Der Steuerkanal zu MeshCentral
ist nicht eingerichtet". Festgestellt beim Installations-Probelauf 2026-10-02: die vier Variablen
fehlten in der frisch erzeugten `.env`, weil sie bewusst erst hier entstehen.

### Branding anpassen

Domain und Markenname stehen ausschließlich in `.env` (`DOMAIN`, `BRAND_NAME`, `BRAND_WORDMARK`,
`BRAND_TAGLINE`), Logo/Favicon/Akzentfarbe als Dateien unter `shared/branding/` (`favicon.svg`,
`logo.svg`, `brand.css`), siehe [shared/branding/README.md](../../shared/branding/README.md). Nach
einer Änderung an `.env`:
```bash
docker compose up -d
```
Änderungen an den Dateien unter `shared/branding/` selbst wirken sofort (Bind-Mount), der Browser
cacht sie bis zu 5 Minuten.

### Optionale Fremddienste

Der Stack läuft vollständig ohne die folgenden Schlüssel — die betroffenen Funktionen melden sich
dann in der jeweiligen App als nicht verfügbar, statt den Rest zu blockieren. Werden sie gesetzt,
gehen bei Nutzung der jeweiligen Funktion Daten an den externen Anbieter:

| Schlüssel (`.env`) | Betrifft | Was nach außen geht |
|---|---|---|
| `ANTHROPIC_API_KEY` | know | beim Erfassen eines Eintrags: der eingegebene Text sowie Titel/Tags der letzten 30 Einträge (zur Konsistenz), zur automatischen Strukturierung in Titel/Kategorie/Tags |
| `ANTHROPIC_API_KEY` | doku | nur bei aktiver Nutzung des KI-Assistenten: die Chat-Nachricht und der gerade sichtbare Dokumentationskontext (z. B. Kunde/Rack, Geräte), zur Übersetzung der Anfrage in eine Aktion |
| `ELEVENLABS_API_KEY` | speak | der Text der Ansage, zur Sprachsynthese über die ElevenLabs-Cloud |
| `AZURE_SPEECH_KEY` / `AZURE_SPEECH_REGION` | speak | der Text der Ansage, zur Sprachsynthese über Azure Cognitive Services (alternative Engine zu ElevenLabs) |
| `STATUS_SMTP_*` | status | Alarm-E-Mails bei Dienstausfällen (Betreff/Text mit Dienstname und Zeitpunkt, keine Kundendaten) über den angegebenen SMTP-Server; auf Port 587 wird STARTTLS erzwungen, `STATUS_SMTP_ALLOW_PLAIN=true` schaltet das nur für interne Relays ohne TLS ab |
| `TICKETS_SMTP_*` | tickets | Bestätigung an den Melder eines Tickets (Ticketnummer, Betreff) und Hinweis bei Lösung; ohne diese Variablen versendet tickets nichts |
| `TICKETS_IMAP_*` | tickets | E-Mail-Eingang: das angegebene Postfach wird alle 60 Sekunden abgeholt, ungelesene Mails werden zu Tickets oder (bei `[T-1234]` im Betreff) zu Kommentaren; Mails werden nur als gelesen markiert, nie gelöscht |
| `ANTHROPIC_API_KEY` | tickets | nur bei Nutzung des Assistenten im Ticket: die Chat-Nachricht und Titel/Kunde des Tickets, zur Übersetzung in eine Aktion (Vorschlag, der bestätigt werden muss) |
| `SHARE_SMTP_*` | share | Benachrichtigung an den Freigebenden, wenn eine Datei heruntergeladen oder in einen Upload-Link hochgeladen wurde (Dateiname, Zeitpunkt) |

Ohne `ELEVENLABS_API_KEY`/`AZURE_SPEECH_KEY` fällt `speak` auf Piper zurück — läuft vollständig
lokal auf dem Server, ohne Netzwerkzugriff pro Anfrage, mit zwei mitgelieferten deutschen Stimmen.

### Interne Geheimnisse zwischen den Apps

Zusätzlich zu den App-eigenen `*_INTERNAL_SECRET` (ein Geheimnis je App, prüft nur
`X-Internal-Auth` gegen den eigenen Wert) haben einzelne, eng geschnittene Verbindungen zwischen
zwei Apps ein **eigenes** Geheimnis, statt das breite `*_INTERNAL_SECRET` einer der beiden
mitzubenutzen — eine kompromittierte App soll nie mehr können als genau diesen einen Pfad. Sieben
davon kamen mit der Runde vom 2026-09-25/26 dazu:

| Geheimnis (`.env`) | Zwischen | Wofür | Leer bedeutet |
|---|---|---|---|
| `TICKETS_ALERTS_SECRET` | tickets ↔ status, doku, lookup | Alarm → Ticket (`POST /api/internal/alerts`) | Schalter „Ticket bei Störung/Alarm/Befund“ bleiben wirkungslos |
| `TICKETS_RUNBOOKS_SECRET` | tickets ↔ runbooks | Rückkanal Durchlauf → Ticket (interner Kommentar, optional Status beim Abschluss) | Rückkanal aus |
| `EMERGENCY_INCIDENT_SECRET` | doku ↔ emergency | Vorfall-Modus → Fristen-Uhr und Meldeprotokoll im Notfallhandbuch | Karte „Meldepflichten und Fristen“ zeigt nur einen Hinweis |
| `M365_SYNC_SECRET` | settings ↔ doku | doku holt Benutzer, Lizenzen und MFA-Stand verbundener Microsoft-365-Tenants | Abgleich aus (zusätzlich nötig: eine einmalige App-Registrierung in Entra ID, [m365.md](m365.md) — das Geheimnis allein reicht nicht) |
| `PERMS_READ_SECRET` | settings ↔ pass | pass fragt seine Rechte aus den Rollen ab | pass nutzt die Standardrechte |
| `BILLING_PUSH_SECRET` | tickets ↔ settings | Rechnungsentwurf bei lexoffice/sevDesk anlegen bzw. beim Storno zurücknehmen | „Übertragen …“ ist aus, der Export (PDF/CSV/DATEV) geht weiter |
| `CONTACT_SCRUB_SECRET` | customers ↔ tickets | customers meldet einen DSGVO-anonymisierten Ansprechpartner an tickets weiter | Aufträge warten in customers, bis das Geheimnis gesetzt ist |

Alle sieben erzeugt `install.sh` bei einer **Neuinstallation** automatisch
(`ENV_SECRET_HEX` in `scripts/install/lib.sh`, `openssl rand -hex 32`), genau wie die
App-INTERNAL_SECRETs. Bei einer **bestehenden Installation**, die nur `./update.sh` fährt, kommen
sie nicht von selbst dazu — `update.sh` fasst `.env` bewusst nicht an, das übernimmt ausschließlich
`install.sh`. Zwei Wege, das nachzuziehen:

1. `./install.sh` erneut laufen lassen (siehe oben „Installation“, Schritt 3 — ungefährlich:
   vorhandene Werte, Rollen und Cron-Einträge bleiben unangetastet, nur fehlende
   `.env`-Schlüssel werden ergänzt), oder
2. von Hand je fehlendem Schlüssel `echo "TICKETS_ALERTS_SECRET=$(openssl rand -hex 32)" >> .env`
   (Wert und Name anpassen) und danach nur die betroffenen Dienste neu erstellen, z. B.
   `docker compose up -d tickets status doku lookup`. Ohne diesen Schritt bleibt die jeweilige
   Funktion einfach abgeschaltet (siehe Tabelle), kein Dienst startet deswegen nicht.

### Kundenstamm: ein Geheimnis je aufrufendem Dienst (seit 2026-09-26)

Die interne API des Kundenstamms (`customers`, `/api/internal/*`) war bisher mit einem einzigen,
von zwölf Diensten geteilten `CUSTOMERS_INTERNAL_SECRET` geschützt. Jetzt hat jeder aufrufende
Dienst ein eigenes Geheimnis `CUSTOMERS_SECRET_<APP>` und darf nur die Endpunkte aufrufen, die er
wirklich braucht (Allowlist in `customers/lib/caller-auth.js`, Übersicht in
[docs/module/customers.md](../module/customers.md#interne-api-aufrufer-und-allowlist)):

| `.env` | Dienst (bekommt es als `CUSTOMERS_CALLER_SECRET`) |
|---|---|
| `CUSTOMERS_SECRET_DOKU`, `_EMERGENCY`, `_RUNBOOKS`, `_SPEAK`, `_STATUS`, `_TICKETS` | Kundenstamm-Sync (lesen und schreiben) |
| `CUSTOMERS_SECRET_GO`, `_KNOW`, `_LABELS`, `_LOOKUP`, `_SHARE` | nur Kundenliste (und Logos) lesen |
| `CUSTOMERS_SECRET_SETTINGS` | Tags, Zusatzfelder, Einstellungen, Glocke |

Dazu kommt `CUSTOMERS_UI_SECRET`: das Geheimnis, das Caddy auf die **Oberfläche** von customers
(Kundenstamm-Host und `/api/console/*`) stempelt. Es kennen nur Caddy und customers — bisher war es
dasselbe `CUSTOMERS_INTERNAL_SECRET`, das jede App hat, und ein kompromittierter Dienst hätte sich
mit gefälschten Authentik-Headern als Administrator ausgeben können.

`install.sh` erzeugt sie bei Neuinstallationen. Bestehende Installation nachrüsten:

```bash
scripts/secrets/add-customers-secrets.sh        # hängt nur fehlende Schlüssel an, zeigt keine Werte
docker compose up -d caddy customers doku emergency go know labels lookup runbooks settings share speak status tickets
```

Alle in **einem** Aufruf (Caddy braucht einen neuen Container, kein `reload`). Bis
`CUSTOMERS_UI_SECRET` gesetzt ist, stempelt Caddy den alten Wert (`${CUSTOMERS_UI_SECRET:-${CUSTOMERS_INTERNAL_SECRET}}`)
und customers akzeptiert ihn (Warnung „CUSTOMERS_UI_SECRET fehlt“).

Übergang ohne Ausfall: Solange ein Dienst sein Geheimnis noch nicht hat, akzeptiert customers für
ihn weiter `CUSTOMERS_INTERNAL_SECRET` und schreibt einmalig „… nutzt noch das gemeinsame
CUSTOMERS_INTERNAL_SECRET“ ins Log (`docker compose logs customers | grep CUSTOMERS_SECRET_`).
„Allowlist würde … ablehnen“ im Log heißt: dieser Aufruf wird nach dem Nachrüsten mit 403
abgewiesen — vorher klären. Sind alle zwölf gesetzt, öffnet das gemeinsame Geheimnis
`/api/internal/*` nicht mehr (401). `CUSTOMERS_INTERNAL_SECRET` bleibt trotzdem nötig: Caddy
stempelt es auf die Oberfläche von customers, und die Apps nutzen es untereinander weiter.
Nach dem Setzen customers, Caddy und die Aufrufer immer gemeinsam neu erstellen — ein Aufrufer mit
neuem Geheimnis gegen ein customers mit alter Umgebung bekommt 401.

Vor der **ersten echten** Übertragung über `BILLING_PUSH_SECRET` nach lexoffice oder sevDesk einmal
gegen einen Sandbox-/Testzugang prüfen — bisher nur im Demo-Modus und gegen Attrappen getestet,
nicht gegen die echten Schnittstellen (Details im Handbuch, Kapitel „Zeiten und Abrechnung“).

`STACK_ENV` steht bewusst **nicht** in `.env`: Es ist im `x-branding-env`-Anker in
`docker-compose.yml` fest auf `production` gesetzt (Re-Audit R2, R-S2) und gilt für jede
Installation gleich — damit verweigern die Apps ohne gesetztes Geheimnis grundsätzlich alle Rechte
(fail-closed), statt versehentlich Standardrechte für eine vermeintliche Testumgebung zu vergeben.

## Betrieb

### Backup

Täglich um 03:15 läuft `scripts/backup.sh` (per Cron, vom Installer eingerichtet), Aufbewahrung
14 Tage lokal unter `/opt/backups/`. Ein monatlicher Restore-Test (`scripts/backup-restore-test.sh`)
prüft automatisch, ob jedes Archiv tatsächlich lesbar und die Datenmenge plausibel ist. Details,
was gesichert wird und wie eine vollständige Wiederherstellung abläuft, stehen in
[backup.md](backup.md) — das gilt unverändert für jede Installation, nicht nur für emha selbst.

**Off-Site ist Kundensache:** alle Kopien liegen zunächst auf demselben Server. Ein Totalausfall
dieses Servers bedeutet ohne eigenes Zutun einen Totalverlust aller Daten. Empfehlung: die
`/opt/backups/`-Verzeichnisse regelmäßig auf ein zweites, unabhängiges Ziel kopieren (z. B. ein
Objektspeicher-Bucket mit Versionierung/Unveränderlichkeit, damit auch eine Kompromittierung des
Servers die Kopie nicht mit löschen kann).

Restore-Test von Hand jederzeit möglich:
```bash
cd /opt/stack
./scripts/backup-restore-test.sh
```

### Update

```bash
cd /opt/stack
./update.sh              # aktualisiert auf origin/main
./update.sh <ref>        # oder auf einen bestimmten Stand/Tag
```
Legt vorher ein Backup an, holt den neuen Stand, baut und startet nur die Dienste neu, deren
Verzeichnis sich geändert hat, startet Caddy neu falls sich `caddy/` geändert hat, wendet die
Authentik-Blueprints erneut an falls sich `authentik/` geändert hat, und prüft danach die
Gesundheit aller Container. Bricht ab, wenn im Arbeitsverzeichnis noch nicht committete lokale
Änderungen liegen — die müssen vorher gesichert oder verworfen werden.

### Logs

```bash
docker compose ps                       # Übersicht, Status je Container
docker compose logs --tail 50 <dienst>  # z. B. doku, caddy, authentik-server
docker compose logs -f <dienst>         # live mitlesen
```

### „Zertifikat wird nicht ausgestellt“

Der Reihe nach prüfen:

1. **DNS** — löst `<domain>`, `auth.<domain>` und ein beliebiger anderer `<app>.<domain>`-Host
   tatsächlich auf die IP dieses Servers auf (`dig +short <host>` von außerhalb des Servers, nicht
   vom Server selbst aus)? Bei der `sites`-App zusätzlich `*.sites.<domain>` prüfen.
2. **Port 80** — von außen erreichbar? Let's Encrypt validiert per HTTP-01 über Port 80, nicht 443.
   Eine Firewall, ein vorgeschalteter Loadbalancer oder ein zweiter Webserver auf demselben Port
   blockieren das typischerweise.
3. **Caddy-Logs** — `docker compose logs caddy | grep -i acme` zeigt den genauen Grund (meist DNS
   oder Port, seltener ein Tippfehler in `DOMAIN`/`ACME_EMAIL`).
4. **Rate-Limits** — Let's Encrypt begrenzt Zertifikate pro exakter Domain und pro Woche. Bei
   vielen Fehlversuchen kurz hintereinander (z. B. wiederholtes `docker compose up` mit falscher
   Domain) hilft nur warten; die Zertifikate selbst laufen 90 Tage und werden von Caddy automatisch
   erneuert, sobald die Ausstellung einmal geklappt hat.

## Datenschutz-Hinweise

Der gesamte Stack läuft auf dem Server des Kunden — keine Daten verlassen ihn, mit genau zwei
Ausnahmen: den optionalen Fremddiensten oben (nur wenn ihr Schlüssel gesetzt ist) und den
TLS-Zertifikaten von Let's Encrypt (nur die Domainnamen, keine Inhalte).

`doku` verschlüsselt hinterlegte Zugangsdaten mit `DOKU_ENCRYPTION_KEY` (AES-256-GCM). Dieser
Schlüssel steht ausschließlich in `.env` — **geht er verloren, sind alle verschlüsselten Passwörter
in doku unwiederbringlich verloren, selbst bei einer perfekt wiederhergestellten Datenbank.**
`.env` ist Teil von `stack-config.tar.gz` im täglichen Backup (`scripts/backup.sh`); ein
funktionierendes Backup dieser Datei ist deshalb keine Kür, sondern Voraussetzung dafür, dass die
Zugangsdaten in doku überhaupt wiederherstellbar bleiben.
