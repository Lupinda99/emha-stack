# Installer und Kunden-Installation (2026-09-18, Stufe 2 nach dem Whitelabel-Umbau)

Ziel: eine frische Ubuntu-24.04-Maschine mit Docker wird mit einem Befehl zu einer lauffähigen
Instanz des Stacks unter eigener Domain und Marke. Danach hält `update.sh` sie aktuell. Der
Probelauf auf einem Wegwerf-VPS folgt separat; hier wird das Werkzeug gebaut und soweit möglich
ohne fremden Server geprüft (Syntax, ShellCheck, Unit-Tests der reinen Funktionen, Blueprint-Anwendung
auf Staging).

Voraussetzung im Repo: Whitelabel-Stand aus `2026-09-18-whitelabel-domain-branding-design.md`
(DOMAIN/BRAND_* in `.env`, Blueprints per `!Env`, `caddy/extra/` für emha-Spezifisches).

## 1. `install.sh` (Repo-Wurzel) und `scripts/install/lib.sh`

Aufruf durch den Kunden auf dem Server, als root, im geklonten Repo (z. B. `/opt/stack`):

```
./install.sh                         # interaktiv: fragt Domain, Marke, ACME-Mail, Admin-E-Mail
./install.sh --domain kunde.de --acme-email it@kunde.de --brand-name "Kunde Tools" --brand-wordmark kunde \
             --admin-email admin@kunde.de [--admin-password …] [--demo] [--yes] [--keep-extra]
./install.sh --check                 # nur Voraussetzungen prüfen, nichts ändern
```

Alle Logik in Funktionen in `scripts/install/lib.sh` (testbar), `install.sh` ist die dünne Hülle
(Argumente, Reihenfolge, Ausgabe). **Idempotent**: ein zweiter Lauf erkennt vorhandene `.env`,
Netze, Rollen, Cron-Einträge und überspringt sie; er überschreibt nie ein vorhandenes Secret.

Schritte, in dieser Reihenfolge:

1. **Preflight** (`--check` endet hier): root, Ubuntu/Debian, `docker` ≥ 24 mit `docker compose` v2,
   `git`, `openssl`, `curl`; Ports 80/443 frei; RAM ≥ 6 GB, Platte ≥ 40 GB frei (Warnung, kein Abbruch);
   DNS: `$DOMAIN`, `auth.$DOMAIN` und ein Wildcard-Test (`_probe.$DOMAIN`) müssen auf diese
   Maschine zeigen (Warnung mit klarer Erklärung, Abbruch nur ohne `--yes`).
2. **`.env` erzeugen** aus `.env.example`: alle Werte aus der Tabelle unten; Secrets mit
   `openssl rand -hex 32` (`DOKU_ENCRYPTION_KEY` genau 64 Hex-Zeichen, `AUTHENTIK_SECRET_KEY` 64 Zeichen,
   Postgres-Passwörter ohne Sonderzeichen, die Compose/psql stören: nur `[A-Za-z0-9]`, 32 Zeichen),
   `chmod 600`. Optionale Schlüssel (`ANTHROPIC_API_KEY`, `ELEVENLABS_API_KEY`, `AZURE_SPEECH_*`,
   `STATUS_SMTP_*`, `SHARE_SMTP_*`) bleiben leer und werden in der Zusammenfassung erklärt.
3. **emha-Spezifisches entfernen** (ohne `--keep-extra`): `caddy/extra/*.Caddyfile` löschen — die
   Staging-Kante würde beim Kunden Zertifikate für `*.staging.emha.app` anfordern.
4. **Host vorbereiten**: Docker-Netze `web` und `staging-link` (extern in Compose, letzteres leer
   aber Pflicht, weil Caddy daran hängt), Verzeichnisse `/opt/client-sites`, `/opt/client-sites-staging`,
   `/opt/status-disk-marker`, `/opt/backups` (700), `agent/dist` (leer, Bind-Mount von doku).
5. **Bauen und starten**: `docker compose build`, dann `up -d postgresql`, warten bis healthy,
   **App-Rollen und Datenbanken** anlegen (doku, know, go, profile: `CREATE ROLE … LOGIN PASSWORD`,
   `CREATE DATABASE … OWNER …`, Erweiterungen: `pg_trgm` für know — Agent prüft, welche Apps welche
   Erweiterung brauchen, Vorlage `scripts/staging/init-db.sh`), dann `up -d` für alles.
6. **Authentik**: warten bis `authentik-server` healthy (bis 5 Minuten), dann `ak apply_blueprint`
   für jede Datei in `authentik/blueprints/` in fester Reihenfolge (`dashboard-forward-auth`,
   `access-control`, `emha-branding`, `auth-hardening`) und Status aus der DB prüfen
   (`authentik_blueprints_blueprintinstance.status = successful`), sonst Abbruch mit Log-Auszug
   (`authentik_tasks_tasklog`, Muster aus dem Whitelabel-Memory).
7. **Bootstrap-Admin**: `AUTHENTIK_BOOTSTRAP_EMAIL/PASSWORD` in `.env` legen `akadmin` an. Passwort
   entweder `--admin-password` oder erzeugt und **einmal** in der Zusammenfassung gezeigt, nie geloggt.
8. **Backup-Cron** wie auf emha (03:15 `scripts/backup.sh`, monatlich `backup-restore-test.sh`),
   nur wenn noch kein Eintrag mit diesem Pfad existiert. `scripts/backup.sh` hat `STACK_DIR=/opt/stack`
   fest — auf `$(dirname "$0")/..` umstellen, damit ein anderer Klonpfad funktioniert.
9. **Demo-Daten** bei `--demo`: `scripts/demo/seed-all.sh`.
10. **Abschluss**: Gesundheitsprüfung (`docker compose ps`, `curl https://$DOMAIN` → 302 zur Anmeldung,
    `curl https://auth.$DOMAIN/shared/brand.js` enthält die Domain), Zusammenfassung: URLs, Admin-Login,
    nächste Schritte (Benutzer anlegen, Gruppen `tool-*` vergeben, optionale API-Schlüssel, Off-Site-Backup).

`.env`-Variablen (Quelle: `.env.example`, alle müssen der Installer kennen):
`DOMAIN ACME_EMAIL BRAND_NAME BRAND_WORDMARK BRAND_TAGLINE PG_PASS AUTHENTIK_SECRET_KEY
AUTHENTIK_BOOTSTRAP_EMAIL AUTHENTIK_BOOTSTRAP_PASSWORD KNOW_PG_PASS DOKU_PG_PASS GO_PG_PASS PROFILE_PG_PASS
DOKU_ENCRYPTION_KEY INTERNAL_SECRET KNOW_INTERNAL_SECRET DOKU_INTERNAL_SECRET CONVERT_INTERNAL_SECRET
LOOKUP_INTERNAL_SECRET SPEAK_INTERNAL_SECRET SHARE_INTERNAL_SECRET GO_INTERNAL_SECRET PROFILE_INTERNAL_SECRET
STATUS_INTERNAL_SECRET LABELS_INTERNAL_SECRET PASS_INTERNAL_SECRET SITES_ADMIN_INTERNAL_SECRET`
plus optional `ANTHROPIC_API_KEY ELEVENLABS_API_KEY AZURE_SPEECH_KEY AZURE_SPEECH_REGION`.

## 2. `update.sh` (Repo-Wurzel)

`./update.sh [ref]`: Backup (`scripts/backup.sh`), `git fetch` + fast-forward auf `origin/main`
(oder `ref`), nur geänderte Dienste bauen und neu starten (Logik aus `scripts/promote.sh`, die
Datei bleibt für emha erhalten und ruft künftig dieselbe Funktion), Caddy neu starten wenn
`caddy/` sich änderte, Blueprints neu anwenden wenn `authentik/` sich änderte, Gesundheitsprüfung.
Bricht ab, wenn der Arbeitsbaum lokale Änderungen hat.

## 3. Blueprints vervollständigen (`authentik/blueprints/`)

- `dashboard-forward-auth.yaml`: jeder Provider bekommt `redirect_uris` (zwei Einträge, Form wie
  in der Produktions-DB: `{url: "https://<host>/outpost.goauthentik.io/callback?X-authentik-auth-callback=true", matching_mode: strict, redirect_uri_type: authorization}`
  und `{url: "https://<host>?X-authentik-auth-callback=true", …}`, Host per `!Format` aus `DOMAIN`).
- Neu `auth-hardening.yaml`: Reputation-Policy „brute-force-block“ (check_ip, check_username,
  threshold −5, `failure_result` false) mit **negierter** Bindung an `default-authentication-flow`;
  MFA-Validierungsstufe des Anmelde-Flows mit `not_configured_action: configure` und
  `configuration_stages: [default-authenticator-totp-setup]`; Flow-Titel mit Marke
  (`!Format ["Anmeldung bei %s", !Env BRAND_NAME]` für `default-authentication-flow` und
  `default-source-authentication`; `initial-setup` entsprechend). Modell- und Feldnamen gegen die
  Produktions-DB verifizieren (nur SELECT), nicht raten.
- Prüfung: auf Staging anwenden (`ak apply_blueprint`), Status in der DB, Login weiterhin möglich.

## 4. Dokumentation

- `docs/betrieb/installation.md`: Kundeninstallation Schritt für Schritt (Server-Anforderungen,
  DNS mit Wildcard, Ports, Klonen, `install.sh`, erster Login, Benutzer und Gruppen, Branding
  anpassen, Backup-Ziel, Update, was der Stack an Fremddiensten optional nutzt und welche Daten
  dabei nach außen gehen). Deutsch, für einen IT-Admin beim Kunden.
- `docs/betrieb/produkt-vs-emha.md`: was im Repo emha-intern ist (Staging-Kante, `sites/_starter`
  und Agents-Prompts, `docs/`-Historie, `scripts/staging/`, `scripts/promote.sh`) und was Produkt.
- README-Verweis in `docs/betrieb/README.md`.

## 5. Untersuchungen (nur Bericht, kein Umbau)

- `docs/plans/2026-09-18-collector-whitelabel-umfang.md`: alle emha-Bezüge in `agent/` und in
  doku (`agent-api.js` Token-Präfix, `server.js` MSI/Installer, Pfade), was ein Umbenennen für
  bereits enrollte Agenten bedeutet, Vorschlag mit Aufwand.
- Verhalten ohne optionale Schlüssel: starten know, doku, speak, status, share ohne
  `ANTHROPIC_API_KEY`/`ELEVENLABS_API_KEY`/`AZURE_*`/SMTP sauber und melden es in der UI, oder
  crasht etwas beim ersten Aufruf? Befund mit Dateistellen; kleine Fixes (Guard + verständliche
  Meldung) dürfen umgesetzt werden.

## 6. Prüfung ohne Kundenserver

- `bash -n` und ShellCheck (im Docker-Image `koalaman/shellcheck` auf dem VPS oder lokal) für
  `install.sh`, `update.sh`, `scripts/install/lib.sh`.
- `scripts/install/test.sh`: reiner Bash-Testlauf für die Funktionen in `lib.sh` (Secret-Format,
  `.env`-Rendering mit allen Variablen, Idempotenz des Renderings, Argument-Parsing,
  Cron-Idempotenz gegen eine Fake-crontab, Preflight-Checks mit gestubbten Befehlen). Wird in
  `scripts/ci.sh` aufgenommen.
- Blueprints: auf Staging angewendet, Status successful, Login geprüft.
- Der echte Lauf auf einem frischen VPS ist ein eigener Schritt (dieser VPS hat dafür keinen Platz:
  8 GB RAM, 2 GB frei).
