# Bestandsaufnahme Dokumentation & Produktreife (2026-09-21)

Grundlage: lokaler Klon `C:\Users\User\emha-stack`, Branch `feat/verkaufsreife` (HEAD `0278bb1`).
Reine Lesebestandsaufnahme, keine Änderungen am Repo. Gelesen: `docs/betrieb/README.md`,
`installation.md`, `produkt-vs-emha.md`, Kopf von `current-state.md`, Whitelabel-Spec 2026-09-18,
`dashboard/index.html`; dazu Skript-gestützte Auswertung aller App-Verzeichnisse (Markup, `app.js`,
`server.js`, Dockerfiles, `seed-demo.js`), `install.sh`/`update.sh`/`scripts/install/lib.sh`,
`.env.example`, `docker-compose.yml`, Authentik-Blueprints und ein repo-weiter Marken-Grep
(ohne `node_modules`, `agent/`, `sites/`).

Wo unten „Zahl“ steht (z. B. `role=`-Treffer), ist das ein Grep-Zählwert über `public/*.html` und
`public/app.js`, kein Browser-Test. Live-Prüfungen (Login, Tastaturlauf, Druckansicht) standen in
diesem Auftrag nicht an.

## 0. Gesamturteil in fünf Sätzen

1. Die technische Whitelabel-Stufe (Domain, Marke, Demo-Daten, Installer, Blueprints) ist gebaut
   und im Code sauber; der repo-weite Marken-Grep findet in Seeds 0 Treffer und in Markup nur den
   von `links.js` ersetzten Fallback.
2. Der Installer ist geschrieben und mit 95 Funktionstests abgedeckt, aber **noch nie auf einem
   frischen Server durchgelaufen** — das ist das größte Einzelrisiko.
3. Es gibt genau eine kundentaugliche Doku (`docs/betrieb/installation.md`, plus `backup.md`,
   `rechte.md`). **Keine App hat eine README oder Nutzerdoku**, es gibt kein Root-README, keine
   Feature-Liste, keinen Changelog, keine Versions-Tags.
4. Der Collector (`agent/` + `doku`-Downloadpfade) ist die eine Stelle, an der der Endkunde des
   Resellers „EMHA“ liest — auf seinem eigenen Windows-Rechner.
5. Von 14 Modulen sind 5 verkaufsreif, 6 fast, 3 halbfertig (go, sites/sites-admin, dashboard als
   Produkt-Einstieg).

## 1. Modulinventar aus Kundensicht

Legende Datenhaltung: PG = eigene Postgres-DB, SQ = SQLite im Volume, F = Dateien im Volume,
– = zustandslos. Fremddienst-Verhalten laut `docs/plans/2026-09-18-optionale-dienste-befund.md`
und Code.

| App | Zweck (ein Satz) | Zielnutzer | Daten | Fremddienste → ohne Schlüssel | Seed | Hilfe / Leerzustände (Grep) |
|---|---|---|---|---|---|---|
| **know** | Probleme und Lösungen erfassen, KI strukturiert Titel/Kategorie/Tags, durchsuchbar, Freigabe-Links, PDF/CSV | Techniker | PG `know` + `know_uploads` | Anthropic → 503 „Funktion nicht konfiguriert“, CSV-Import ohne KI weiter nutzbar; **die Erfassung ist auf KI-Strukturierung ausgelegt** („die KI strukturiert es automatisch“) — ohne Key ist der Kernnutzen weg | ja | Intro-Satz, 1 Hinweis; Leerzustand „Keine Einträge gefunden.“ ohne CTA |
| **doku** | Kundendokumentation (Standorte, Racks, Geräte, Patch-Verbindungen, verschlüsselte Zugangsdaten) plus RMM-Agentverwaltung | Techniker | PG `doku` (13 Migrationen) + `doku_uploads` + Bind `agent/dist` | Anthropic (Aktions-Assistent) → 503 mit Meldung; alles andere läuft | ja (928 Zeilen, 3 Kunden) | 16 Leerzustände, 2 davon mit CTA („Noch keine Kunden angelegt“), Skeletons, Papierkorb; kein „Was ist das?“-Einstieg, 349 KB UI ohne Handbuch |
| **convert** | Bilder, Dokumente, PDF, Audio serverseitig umwandeln (LibreOffice, Ghostscript, Tesseract, sharp) | Techniker, Vertrieb | – (zustandslos) | keine; lokale Binaries im Image (RAM-schwer) | nicht sinnvoll | Einstieg „Was willst du umwandeln?“ + Werkzeugsuche; keine Hilfe je Werkzeug; Fehler generisch („Serverfehler bei der Umwandlung.“) |
| **lookup** | Netzwerk-Diagnose: DNS, Ports, TLS, E-Mail-Sicherheit, Whois, Blacklist, Gesamt-Check, Watchlist, PDF-Report | Techniker | F `lookup_data` (Verlauf, Watchlist) | keine (Abfragen nach außen sind der Zweck); geoip lokal | ja | Leerzustände vorbildlich mit Handlungsaufforderung; keine Erklärung der Check-Typen |
| **speak** | Ansagen-Studio für Telefonanlagen (Vorlagen, Presets, Feiertage, Kunden-Bibliothek) | Techniker, Vertrieb | SQ + F `speak_library` | ElevenLabs / Azure → 400 Klartext, **Piper lokal als Fallback** (2 deutsche Stimmen) | ja (rendert echt mit Piper) | Intro + „Tipps für sprechfertigen Text“; **0 Leerzustände** (leere Bibliothek/Kundenliste ohne Text) |
| **pass** | Passwort-/Passphrasen-Generator im Browser plus Einmal-Geheimnis-Link | Techniker; Empfänger = Endkunde | SQ `pass_data` (nur Einmal-Links) | keine | bewusst kein Seed | 1 Hilfe, Leerzustand „Noch keine Einträge.“ ohne CTA; Druck-CSS vorhanden |
| **share** | Dateien mit ablaufenden Links (Passwort, ZIP, Papierkorb) an Kunden freigeben | Techniker; Empfänger = Endkunde | F `share_files` | `SHARE_SMTP_*` → Benachrichtigung stiller No-op; **die Variablen fehlen in `.env.example`, `ENV_OPTIONAL` und in `installation.md`** — ein Reseller kann die Funktion nicht einmal finden | ja | Leerzustände ohne CTA; öffentliche Seiten gebrandet (BRAND_NAME 14×) |
| **go** | Kurzlinks, QR, Klick-/UTM-/Conversion-Tracking, Kampagnen, Pixel, Mailings | Vertrieb/Marketing | PG `go` + `go_uploads` | keine (geoip lokal); **Mailing-Versand nicht gebaut** (`routes/mailings.js`: Spalten „stay inert“, UI hat kein „Senden“) | ja | 6 Leerzustände ohne CTA; keine Hilfe; kein h1/h2 im Markup |
| **profile** | Eigene Kontaktdaten (Adresse, Telefon) pflegen, vCard-QR | alle Nutzer | PG `profile` | keine | nicht sinnvoll | Intro vorhanden; keine Dashboard-Kachel (nur Kontomenü); **0 Tests** |
| **status** | Live-Status aller Dienste, Kunden-/Domain-Monitoring (Blacklist, Ablauf, E-Mail-Sicherheit, DNS-Änderung, SMTP), Alarme, öffentliche Statusseite | Techniker; Endkunde auf `/p/*` | SQ `status_data` + Host-Bind `/opt/status-disk-marker` | `STATUS_SMTP_*` → E-Mail-Kanal wird ausgeblendet, 400 bei Anlage; **Port 25 ist bei vielen Hostern gesperrt** (Falle nicht dokumentiert) | ja (erreichbare Ziele) | 4 Leerzustände, einer mit Erklärung („ohne Regel wird kein Kanal benachrichtigt“); 9 Tabs ohne Hilfe; kein Export |
| **labels** | Druckfertige QR-/Barcode-Labels (Asset, Kabel, Patchfeld, WLAN, vCard), CSV-Stapel, Vorlagen, Kalibrierung | Techniker | F `labels_data` (nur Vorlagen) | keine | ja (nur Vorlagen) | Intro; **0 Leerzustände**; a11y schwach (role 2, kein tablist) |
| **sites / sites-admin** | Statisches Hosting von Kunden-Websites unter `*.sites.<domain>` (Wildcard + On-Demand-TLS) mit SSO-Verwaltungs-UI | Techniker, Vertrieb | Host-Verzeichnis `/opt/client-sites` (rw-Bind), **nicht im Backup-Scope-Volume-Katalog** (nur Volumes gelistet) | keine | nicht sinnvoll | Leerzustand mit CTA; Intro „Kunde anlegen → Link kopieren → Website-Dateien folgen separat“ — **wie die Dateien hinkommen, ist nirgends kundentauglich beschrieben** (`scripts/create-client-site.sh` ist emha-intern, hart auf `sites.emha.app`); 2 Tests |
| **dashboard** | Kachelübersicht (11 Kacheln, Suche, zuletzt verwendet), Kontomenü | alle Nutzer | – (Caddy-Templates) | keine | – | Fußzeile „11 Module aktiv“ hart codiert; Kacheln werden nicht nach Gruppenrechten gefiltert (Nutzer ohne `tool-x` sieht die Kachel, bekommt dann Authentik-Ablehnung); kein Hilfe-Link |
| **authbrand** | Gestaltete Authentik-Anmeldeseite | alle Nutzer | – | keine | – | Fallback-Text „emha“/„.app“ im Markup, von `links.js` ersetzt |

Querbefunde:
- **Seeds:** 8 Apps mit `seed-demo.js`, alle mit `--dry-run`/`--help`, in die Images kopiert,
  `scripts/demo/seed-all.sh` idempotent; drei fiktive Kunden; 0 Markentreffer in Seed-Dateien.
- **Fehlermeldungen:** serverseitig durchgängig deutsch (Grep über alle `error:`-Strings: 0 englische
  Treffer in 11 Apps); UI-Fehler ebenfalls deutsch.
- **Export:** know (CSV, PDF je Eintrag), doku (ZIP export-all je Kunde, PDF, Druck-CSS +
  `window.print`), lookup (PDF-Report), labels (PDF, CSV-Parse, Kalibrierungs-PDF), go (hits.csv,
  Mailing-ZIP), speak (ZIP je Kunde), share (ZIP). **Kein Export:** status, pass, profile,
  sites-admin. **Druckansicht** nur doku und pass (CSS), profile (`window.print`).
- **Tastaturbedienung:** `tablist.js` in 8 Apps; Dialog-Fokusfallen + Escape in know, doku, pass;
  **schwach in go (keydown 0, `.focus()` 0, aria 8), labels (role 2), profile (role 1),
  sites-admin (role 3)**.
- **Assistant-Widget** in allen Apps außer know (bewusst) und authbrand.

## 2. Dokumentationslücken

### 2.1 Was existiert

| Datei | Zielgruppe | Zustand |
|---|---|---|
| `docs/betrieb/installation.md` | Reseller-Admin | gut: Anforderungen, DNS, Install, erster Login, Gruppen, Branding, Fremddienste, Backup, Update, Logs, Zertifikat-Fehlersuche, Datenschutz |
| `docs/betrieb/backup.md` | Reseller-Admin | gut, produktneutral, inkl. „kompletter Server“ |
| `docs/betrieb/rechte.md` | Reseller-Admin | gut, Titel noch „Rechte in doku.emha.app“ |
| `docs/betrieb/README.md` | emha-intern | nennt IONOS-VPS, `status.emha.app`, `ci.sh`, Pre-Push-Hook — als Handbuch für Reseller nicht verwendbar, obwohl es „Betriebshandbuch“ heißt |
| `docs/betrieb/produkt-vs-emha.md` | intern | sauber, erklärt die Trennung |
| `shared/branding/README.md` | Reseller-Admin | gut, kurz |
| `agent/README.md` | Techniker | nennt `doku.emha.app`, Bau-Anleitung, kein Endkunden-Rollout-Text |
| `docs/agent-api.md` + OpenAPI | intern/Integrator | emha-lastig |
| `shared/design.html` | Entwickler | Designvorlage, kein Handbuch |
| übrige `docs/` (Specs, Pläne, Audit, current-state) | intern | Historie |

**Es fehlen komplett:** Root-`README.md`, `README.md` je App, Nutzerdoku, Feature-/Modulliste für
Vertrieb, `CHANGELOG.md`/Versions-Tags (`update.sh <ref>` verweist auf Tags wie `v2026.10`, die es
nicht gibt), Lizenz-/Nutzungsbedingungen, FAQ.

### 2.2 (a) Reseller-Admin — was `installation.md` nicht abdeckt

- **Authentik-E-Mail:** weder `.env.example` noch Compose noch Blueprints kennen
  `AUTHENTIK_EMAIL__*`; kein Recovery-Flow im Blueprint. Folge: „Passwort vergessen“ und
  Einladungs-Mails gibt es nicht; jeder Reset läuft über den Admin. Nirgends dokumentiert.
- MFA zurücksetzen (Nutzer hat Handy verloren), Nutzer deaktivieren/löschen (Offboarding),
  Gruppen später ändern.
- Off-Site-Backup: nur Empfehlung, kein Rezept (z. B. `rclone`-Cron + Restore-Probe).
- Host-Härtung (Firewall, SSH-Key-only, unattended-upgrades), Plattenplatz/Log-Rotation,
  Docker-Log-Limits.
- Authentik-Major-Upgrade (`update.sh` zieht die Image-Version mit; was ist bei Breaking Changes?).
- Domain später ändern, interne CA / kein öffentliches DNS (laut Doku „nicht unterstützt“ — es
  fehlt der Ausweg).
- **Auslieferungsweg:** `git clone <repo-url>` und `update.sh` gegen `origin` setzen voraus, dass
  der Reseller Zugang zu einem Git-Remote hat; das private `Lupinda99/emha-stack` ist es nicht.
  Weder Registry noch Tarball noch Spiegel-Repo sind entschieden (Memory: „kein
  Installer/keine Registry (nächste Stufe)“).
- `sites`: DNS-Zweitwildcard steht drin, aber nicht, wie Website-Dateien nach `/opt/client-sites`
  kommen und ob dieses Verzeichnis gesichert wird.
- `status`: Host-Pfad `/opt/status-disk-marker` und Port-25-Sperre je Hoster.
- `share`: `SHARE_SMTP_*` fehlt überall.

Vorschlag Struktur `docs/betrieb/` (Reseller-Sicht):
```
docs/betrieb/README.md            → umbenennen in emha-betrieb.md (intern)
docs/betrieb/installation.md      (bleibt)
docs/betrieb/benutzer.md          Benutzer anlegen, Gruppen, MFA-Reset, Offboarding, Passwort-Reset ohne E-Mail
docs/betrieb/e-mail.md            Authentik-SMTP, STATUS_SMTP_*, SHARE_SMTP_*, Port-25-Hinweis
docs/betrieb/backup.md            (bleibt) + Abschnitt Off-Site-Rezept
docs/betrieb/update.md            update.sh, Versions-Tags, Changelog lesen, Rollback
docs/betrieb/haerten.md           Firewall, SSH, Docker-Logs, Plattenplatz
docs/betrieb/sites.md             Zweitwildcard, Dateien hochladen, Backup
docs/betrieb/fehlersuche.md       Zertifikat, Container unhealthy, Blueprint error, Agent meldet sich nicht
```

### 2.3 (b) Endanwender im Systemhaus — nichts vorhanden

Vorschlag `docs/nutzer/<app>.md`, je 1–2 Seiten, gleiches Raster: *Was ist das* (3 Sätze),
*Erste Schritte* (nummeriert, 5 Schritte), *Typische Aufgaben*, *Was es nicht kann*,
*Tastenkürzel*. Plus In-App-Link „?“ in jeder Kopfzeile auf die passende Seite (statisch über den
`shared`-Container ausliefern, z. B. `/shared/hilfe/<app>.html`, dann ohne Fremdhost und CSP-konform).
Priorität nach Umfang und Erklärungsbedarf: doku, status, go, know, lookup, speak, labels, share,
convert, pass, profile, sites.

### 2.4 (c) Vertrieb — nichts vorhanden

Vorschlag `docs/produkt/`:
```
docs/produkt/modulübersicht.md    14 Module, je Zweck, Zielnutzer, Datenhaltung, Fremddienst ja/nein (Tabelle aus Abschnitt 1)
docs/produkt/feature-liste.md     je App 5–10 Stichpunkte, Export/Druck/Öffentliche Seiten
docs/produkt/voraussetzungen.md   Server, DNS, Ports, optionale Schlüssel, was Daten nach außen sendet
docs/produkt/datenschutz.md       Speicherorte, Verschlüsselung (doku), Fremddienste, Backup — AVV-Grundlage
docs/produkt/demo.md              --demo, die drei fiktiven Kunden, was man vorführen kann
```

## 3. Whitelabel-Reste (Marken-Grep ohne node_modules, agent/, sites/)

Zählung: 36 „sichtbar“-Kandidaten, 0 in Seeds, 97 Kommentare, 33 in Tests, 272 in `docs/`,
9 Konfiguration, 27 sonstige Code-Stellen. Nach Sichtung:

### 3.1 Sichtbar für Reseller oder dessen Endkunden

| Stelle | Wer sieht es | Bewertung |
|---|---|---|
| `doku/server.js:2646-3782` — `EmhaCollector.msi/.exe`, ZIP `EMHA-Collector-<Kunde>.msi`, README-Text „EMHA Collector“, `Installieren.ps1` mit `%ProgramData%\EMHA\Collector`, `%ProgramFiles%\EMHA`; `doku/public/app.js:7221` zeigt `msiexec /i EmhaCollector.msi` | **Endkunde des Resellers** (installiert das MSI, sieht Dienst/Pfade auf seinem PC) | **kritisch**; laut `collector-whitelabel-umfang.md` Variante 1 (nur sichtbares Branding, Token-Präfix `emha_` bleibt) empfohlen |
| `doku/agent-api.js:29` `TOKEN_PREFIX = "emha_"`, `MSI_TOKEN_PLACEHOLDER` | Techniker (Token-Strings) | Protokollkonstante, Umstellung bricht enrollte Agenten — bewusst lassen, dokumentieren |
| `authentik/blueprints/auth-hardening.yaml:32` Policy `emha-brute-force-block`; `emha-branding.yaml` Name `emha-branding` | Reseller-Admin in der Authentik-Verwaltung | leicht; Umbenennung erzeugt auf Bestandsinstallationen Doppel-Objekte (Blueprint-Identifier) — nur mit Migrationsnotiz |
| `docker-compose.yml:16-17` Defaults `BRAND_NAME=emha.app`, `BRAND_WORDMARK=emha` | jeder, dessen `.env` die Werte leer lässt | leicht; Installer fragt ab, Default sollte trotzdem `${DOMAIN}` sein |
| Kopfzeilen aller Apps + `authbrand/index.html:115` + `shared/design.html:69`: `<span data-brand="wordmark">emha</span>…".app"` | ohne JS bzw. für einen Frame vor `DOMContentLoaded` | leicht (FOUC); Platzhalter leer lassen oder per CSS bis `links.js` verbergen |
| `shared/branding/brand.css:3` „das mitgelieferte Design (emha)“ | Reseller-Admin beim Anpassen | harmlos, aber Kundendatei |
| `dashboard/app.js:7` `emha_dashboard_recent`, `shared/theme.js:28` Cookie `emha_theme` | DevTools | harmlos, technische Kennungen |
| `docs/betrieb/README.md`, `rechte.md`-Titel, `agent/README.md`, `docs/agent-api.md` | Reseller, wenn er die Doku bekommt | mittel: die Betriebsdoku ist als Ganzes emha-Handbuch |

### 3.2 Harmlos (repo-intern)

- 97 Kommentare (`// know.emha.app's dialog …`, Caddyfile-Erklärungen) — laut Spec erlaubt.
- 33 Testdaten (`itest@emha.app`, `https://go.emha.app`) — laut Spec erlaubt; `go/test/unit/seed-demo.test.js:71` prüft sogar aktiv, dass Seeds markenfrei sind.
- `caddy/extra/emha-staging-edge.Caddyfile`, `docker-compose.staging.yml`, `scripts/staging/*`, `scripts/promote.sh` — vom Installer entfernt bzw. wirkungslos, in `produkt-vs-emha.md` erklärt.
- `know/server.js` System-Prompts sprechen neutral von „IT-Dienstleister/Systemhaus“.
- CSS-Kopfkommentare „Siehe https://auth.emha.app/shared/design.html“ in 11 `styles.css`.

## 4. Produktreife je App

Kriterien: (E) sichtbarer „Was ist das?“-Einstieg, (F) deutsche verständliche Fehler, (L)
Leerzustände mit Handlungsaufforderung, (X) Export, (D) Druck, (K) Tastatur (`role=`/`aria-`,
tablist, Escape/Fokus).

| App | Urteil | E | F | L | X | D | K | Wichtigste Lücken (max. 3) |
|---|---|---|---|---|---|---|---|---|
| know | **fast** | ja | ja | teils | CSV, PDF | – | gut | 1) ohne `ANTHROPIC_API_KEY` ist die Kernfunktion weg — Vertrieb muss das wissen, UI sollte manuelles Erfassen sichtbar anbieten; 2) Leerzustand ohne CTA; 3) keine Druckansicht |
| doku | **fast** | nein | ja | gut | ZIP, PDF | ja | gut | 1) Collector-Branding (Endkunde sieht EMHA); 2) kein Einstieg/Onboarding für die größte App (349 KB UI, 108 Routen) und keine Nutzerdoku; 3) Agent-Rollout-Text (`Installieren.ps1`, README im ZIP) nennt Marke und Pfade fest |
| convert | **verkaufsreif** | ja | ja | n/a | Ergebnis = Download | – | gut | 1) keine Hilfe je Werkzeug (Grenzen, Größen); 2) Fehler „Serverfehler bei der Umwandlung“ ohne Ursache; 3) RAM-Bedarf nur in installation.md |
| lookup | **verkaufsreif** | ja | ja | vorbildlich | PDF | – | gut | 1) Check-Typen unerklärt; 2) Port-25/Hoster-Falle undokumentiert; 3) Verlauf ohne Export |
| speak | **fast** | ja | ja | **fehlen** | ZIP | – | gut | 1) keine Leerzustände (leere Bibliothek/Kunden); 2) Stimmqualität ohne Cloud-Key nicht vorab erklärt; 3) keine Nutzerdoku für PBX-Presets |
| pass | **verkaufsreif** | ja (Generator) | ja | teils | – | CSS | gut | 1) Leerzustand ohne CTA; 2) Einmal-Link-Empfängerseite nicht dokumentiert (Endkunden-Sicht) |
| share | **verkaufsreif** | teils | ja | teils | ZIP | – | gut | 1) `SHARE_SMTP_*` nirgends konfigurierbar/dokumentiert; 2) Leerzustand ohne CTA; 3) kein Einstiegstext |
| go | **halbfertig** | nein | ja | ohne CTA | CSV, ZIP | – | **schwach** | 1) Mailings sichtbar, aber Versand nicht gebaut; 2) Tastatur (keydown 0, Fokus 0, aria 8); 3) Vertriebsnutzer ohne Doku zu UTM/Conversion/Pixel |
| profile | **verkaufsreif** | ja | ja | n/a | vCard | `window.print` | minimal | 1) 0 Tests; 2) nur über Kontomenü erreichbar (bewusst, aber unerklärt) |
| status | **fast** | Titel | ja | gut | **kein** | – | gut | 1) 9 Tabs ohne Hilfe, Domain-Monitoring erklärungsbedürftig; 2) kein Export/Report; 3) Host-Bind `/opt/status-disk-marker` und Port-25-Sperre |
| labels | **fast** | ja | ja | **fehlen** | PDF, CSV | (Ziel ist PDF) | **schwach** | 1) keine Leerzustände; 2) role 2/kein tablist; 3) Vorlagen ohne Erklärung |
| sites / sites-admin | **halbfertig** | ja | ja | ja | – | – | minimal | 1) Datei-Weg emha-intern (`create-client-site.sh` hart `sites.emha.app`, `/opt/client-sites`); 2) Zweitwildcard-DNS, Backup von `/opt/client-sites` unklar; 3) 2 Tests, kein Upload in der UI |
| dashboard | **fast** | Tagline | – | – | – | – | ok | 1) Kacheln nicht nach Gruppen gefiltert; 2) „11 Module aktiv“ hart; 3) kein Hilfe-Einstieg |
| authbrand | **verkaufsreif** | – | – | – | – | – | – | 1) Fallback „emha/.app“ ohne JS |

## 5. Onboarding eines Reseller-Kunden laut `install.sh` / `installation.md`

### 5.1 Ablauf (10 Schritte, `install.sh` als Hülle, Logik in `scripts/install/lib.sh`)

1. **Preflight** — root, Ubuntu/Debian, Docker ≥ 24 + Compose v2, git/openssl/curl, Ports 80/443 frei; weich: RAM/Platte (Warnung < 6 GB / 40 GB), DNS (`<domain>`, `auth.<domain>`, Wildcard-Test müssen auf eigene IP zeigen). `--check` endet hier. Weiche Warnungen brechen ohne `--yes` ab.
2. **`.env` erzeugen** aus `.env.example`, Secrets per `openssl rand`, Admin-Passwort 24 Zeichen alnum, chmod 600, Pflichtwerte geprüft; zweiter Lauf überschreibt nichts.
3. **emha-Spezifisches entfernen** — `caddy/extra/*.Caddyfile` (außer `--keep-extra`).
4. **Host vorbereiten** — Docker-Netze `web`, `internal`, `staging-link` (muss existieren, bleibt leer), Host-Verzeichnisse (`/opt/backups`, `agent/dist`).
5. **Bauen** (10–20 min), Postgres starten (warten bis 180 s), Rollen/DBs/Extensions für `doku know go profile`, alle Dienste starten.
6. **Authentik** — server und worker je bis 300 s auf `healthy`; Blueprints in fester Reihenfolge (`dashboard-forward-auth`, `access-control`, `emha-branding`, `auth-hardening`) je bis 600 s; Erfolg = CLI ohne Fehler und kein `error` in der DB.
7. **Admin prüfen** — `akadmin` muss aus `AUTHENTIK_BOOTSTRAP_*` entstanden sein (wirkt nur bei leerer DB).
8. **Backup-Cron** 03:15 + monatlicher Restore-Test.
9. **Demo-Daten** (`--demo` → `seed-all.sh`, Fehler nur Warnung).
10. **Gesundheitsprüfung** (Container healthy, `https://<domain>/` 200/301/302, `brand.js` trägt Domain) + Zusammenfassung mit Admin-Passwort (einmalig) und „Nächste Schritte“.

Danach laut `installation.md`: erster Login mit MFA-Zwang (TOTP), Passwort ändern, Benutzer/Gruppen
in Authentik, Branding in `.env` + `shared/branding/`, optionale Schlüssel, Off-Site-Backup.

### 5.2 Annahmen

- Öffentliches DNS mit Wildcard und Port 80 von außen (HTTP-01); kein Intranet-Betrieb, keine DNS-01, keine eigene CA.
- Für `sites` ein zweiter Wildcard `*.sites.<domain>` — die Kachel erscheint trotzdem immer.
- Internetzugang beim Build (npm, apt, Piper-Modelle von Hugging Face/GitHub); Bauzeit 10–20 min.
- 8 GB RAM / 80 GB empfohlen; Installer warnt erst unter 6 GB / 40 GB.
- Authentik: Default-Flows und `initial-setup`-Flow müssen vor den eigenen Blueprints existieren; `!Find`-Fallen (Flow-pk, Outpost-Liste vollständig).
- Reseller besitzt eine TOTP-App, hat Zugang zum Git-Remote (für `git clone` und `update.sh`), betreibt genau einen Stack (kein Staging).
- Alle Apps werden immer installiert; es gibt keine Modulauswahl (RAM-schwere `convert`/`speak` laufen mit).

### 5.3 Ungetestet

- **Der komplette Probelauf auf einem frischen Server** (Spec: „Probelauf auf Wegwerf-VPS folgt separat“; Memory: steht aus, eigener VPS hat nur 2 GB frei). Getestet sind nur die reinen Funktionen (`scripts/install/test.sh`, 95 Prüfungen mit PATH-Shims) und die Blueprint-Anwendung auf Staging.
- Interaktiver Modus (Abfragen ohne Optionen), zweiter Lauf auf realer Instanz, `--demo` auf leerer Instanz.
- `update.sh` beim Kunden (bei emha läuft nur `promote.sh` mit derselben Funktion) inkl. Fast-Forward-Verweigerung, Blueprint-Neuanwendung und Rollback.
- Debian statt Ubuntu, IPv6-only, Server hinter NAT/Proxy, belegter Port 80 durch fremden Webserver.
- Restore auf fremdem Server (`backup.md` beschreibt es; getestet nur bei emha).
- Verhalten, wenn `access-control.yaml` auf einer Instanz ohne alle Applications läuft (`!Find` → null, auf Staging bereits als `error` gesehen).

## 6. Priorisierte Aufgabenliste „Was fehlt für Verkaufsreife“

Aufwand S (< ½ Tag), M (1–2 Tage), L (> 2 Tage). Art: Doku / Code / Prozess.

| # | Aufgabe | Aufwand | Art | Betroffene Dateien |
|---|---|---|---|---|
| 1 | Installer-Probelauf auf Wegwerf-VPS (Ubuntu 24.04, echte Domain, `--demo`, danach `update.sh`, danach Restore aus Backup); Befunde zurück in `lib.sh`/`installation.md` | L | Prozess/Code | `install.sh`, `scripts/install/lib.sh`, `update.sh`, `authentik/blueprints/*`, `docs/betrieb/installation.md` |
| 2 | Auslieferungsweg festlegen: Spiegel-Repo/Tarball/Registry, Versions-Tags (`vJJJJ.MM`), `CHANGELOG.md`; `installation.md` Schritt 1 konkretisieren | M | Prozess/Doku | `docs/betrieb/installation.md`, neu `CHANGELOG.md`, `update.sh` |
| 3 | Collector sichtbares Branding (Variante 1): MSI-/EXE-Anzeigename, ZIP-Name, README-/`Installieren.ps1`-Texte aus `BRAND_NAME`; Token-Präfix und Pfade bleiben, mit Hinweis | L | Code | `doku/server.js:2643-3785`, `doku/public/app.js:7221`, `agent/` (WiX, Program.cs), `docs/agent-api.md`, `agent/README.md` |
| 4 | Nutzerdoku je App (`docs/nutzer/<app>.md`, Raster aus 2.3) + In-App „?“-Link über `/shared/hilfe/` | L | Doku (+S Code) | neu `docs/nutzer/*.md`, `shared/hilfe/*.html`, `shared/Caddyfile`, Kopfzeilen aller `public/index.html` |
| 5 | Vertriebsdoku (`docs/produkt/`: Modulübersicht, Feature-Liste, Voraussetzungen, Datenschutzfakten, Demo-Leitfaden) | M | Doku | neu `docs/produkt/*.md` |
| 6 | Reseller-Admin-Handbuch ergänzen (Benutzer/MFA-Reset/Offboarding, E-Mail, Off-Site-Rezept, Härten, Update/Rollback, Fehlersuche); `docs/betrieb/README.md` in internes `emha-betrieb.md` umbenennen, `rechte.md`-Titel neutral | M | Doku | `docs/betrieb/*` |
| 7 | Authentik-E-Mail + Recovery: `AUTHENTIK_EMAIL__*` in `.env.example`/Compose/`ENV_OPTIONAL`, Recovery-Flow-Blueprint, Installer-Zusammenfassung | M | Code | `.env.example`, `docker-compose.yml`, `scripts/install/lib.sh`, `authentik/blueprints/auth-hardening.yaml`, `install.sh` |
| 8 | `SHARE_SMTP_*` in `.env.example`, `ENV_OPTIONAL`, Installer-Zusammenfassung, `installation.md`-Tabelle | S | Code/Doku | `.env.example`, `scripts/install/lib.sh`, `install.sh`, `docs/betrieb/installation.md`, `share/lib/notify.js` |
| 9 | go: Mailings entweder mit SMTP-Versand fertigstellen (L) oder Tab ausblenden/als „in Vorbereitung“ kennzeichnen (S) | S/L | Code | `go/routes/mailings.js`, `go/public/app.js`, `go/public/index.html` |
| 10 | sites: kundentauglicher Dateiweg (Upload/ZIP in `sites-admin` oder dokumentierter SFTP-Pfad), `create-client-site.sh` auf `DOMAIN`, `/opt/client-sites` in `backup-scope.sh` prüfen/aufnehmen, Kachel nur bei gesetztem Zweit-Wildcard | M | Code/Doku | `sites-admin/server.js`, `scripts/create-client-site.sh`, `scripts/backup-scope.sh`, `docs/betrieb/sites.md` (neu), `dashboard/index.html` |
| 11 | Neutrale Defaults: `BRAND_NAME=${DOMAIN}`, `BRAND_WORDMARK` aus erstem Label; Fallback-Text „emha/.app“ in Kopfzeilen leeren oder bis `links.js` verbergen | S | Code | `docker-compose.yml:16-17`, alle `public/index.html:17`, `authbrand/index.html:115`, `shared/design.html:69`, `shared/links.js` |
| 12 | Authentik-Objektnamen `emha-brute-force-block`, `emha-branding` neutralisieren — nur mit Migrationsnotiz für Bestandsinstallationen (Blueprint-Identifier) | S | Code | `authentik/blueprints/auth-hardening.yaml`, `emha-branding.yaml` (→ `branding.yaml`), `scripts/install/lib.sh:59`, `scripts/install/test.sh:296` |
| 13 | Leerzustände mit Handlungsaufforderung: speak (Bibliothek, Kunden), labels (Vorlagen), go (alle 6), share, know, status-Kunden | M | Code | `speak/public/app.js`, `labels/public/app.js`, `go/public/app.js`, `share/public/app.js`, `know/public/app.js`, `status/public/app.js` |
| 14 | „Was ist das?“-Zeile unter der Kopfzeile für doku, convert (vorhanden), lookup, pass, share, go, status + Link auf Nutzerdoku | S | Code | `*/public/index.html`, `shared/tokens.css` (Komponente `.lede` wiederverwenden) |
| 15 | Tastaturbedienung go/labels/profile/sites-admin (tablist.js, Escape, Fokus nach Aktion, `aria-label` an Icon-Buttons) | M | Code | `go/public/*`, `labels/public/*`, `profile/public/*`, `sites-admin/public/*` |
| 16 | Dashboard: Kacheln nach `X-Authentik-Groups` filtern (Superuser alles), Modulzahl dynamisch, Hilfe-Link | S | Code | `dashboard/index.html`, `dashboard/app.js`, `dashboard/Caddyfile` |
| 17 | Root-`README.md` (Produkt in 10 Zeilen, Verweise auf `docs/betrieb`, `docs/nutzer`, `docs/produkt`) | S | Doku | neu `README.md` |
| 18 | Hoster-Fallen dokumentieren: Port 25 (status-SMTP-Check, lookup-Sonde), `/opt/status-disk-marker`, Let's-Encrypt-Rate-Limits (vorhanden) | S | Doku | `docs/betrieb/installation.md`, `docs/betrieb/fehlersuche.md` |
| 19 | Tests für profile (0) und sites-admin (2) auf CI-Niveau der anderen Apps | S | Code | `profile/test/`, `sites-admin/test/` |
| 20 | know: manuelles Erfassen ohne KI sichtbar anbieten und im Intro erklären („ohne KI-Schlüssel: Titel/Tags selbst setzen“) | S | Code | `know/public/index.html`, `know/public/app.js`, `know/server.js` |

Reihenfolge-Empfehlung: 1 → 2 → 7/8 (Konfiguration vollständig) → 3 (Collector) → 5/6/17 (Doku
für Verkauf und Admin) → 9/10 (halbfertige Module) → 4 (Nutzerdoku) → 11–16, 18–20 (Feinschliff).
