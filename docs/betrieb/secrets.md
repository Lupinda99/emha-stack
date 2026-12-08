# Geheimnisse des Stacks: Manifest, Rotation, Log-Wächter

Stand 2026-10-01 (Paket secret-hygiene). Jedes Geheimnis aus `docker-compose.yml` ist hier benannt:
Zweck, Dienste, die es sehen, Herkunft, Rotationsweg, Folgen bei Verlust und empfohlenes
Rotationsintervall. Maschinenlesbar in `scripts/secrets/manifest.json` (Kopie für settings:
`settings/lib/secrets-manifest.json`, byte-identisch). Der Wächter `scripts/test/secrets-manifest.test.js`
hält Manifest, compose, `.env.example`, Installer und diese Seite zusammen.

Grundregeln: `.env` nie anzeigen, nie in Chat, Tickets oder Notizen kopieren. Alle Skripte unten geben
nur Namen aus, nie Werte. Vor jeder Rotation `scripts/backup.sh` (sichert auch `.env`).

## Rotationsprotokoll

`scripts/secrets/rotation-log.sh` schreibt je Rotation eine Zeile `<JJJJ-MM-TT> <NAME>` nach
`/opt/stack/secrets-rotation/rotation.log` (neben der `.env`, nicht im Repo, nur Namen und Daten).
Die Rotationsskripte rufen es selbst auf; nach einer Rotation von Hand den Aufruf nachholen:

```sh
scripts/secrets/rotation-log.sh SETTINGS_ENCRYPTION_KEY                 # heute
scripts/secrets/rotation-log.sh --date 2026-09-26 CUSTOMERS_UI_SECRET  # nachtragen
scripts/secrets/rotation-log.sh --init                                   # Grundstand, einmalig
```

`--init` vermerkt jedes Geheimnis des Manifests, das in der `.env` einen Wert hat und noch keinen
Eintrag besitzt, als `<heute> <NAME> erfasst`. Das Alter zählt dann ab heute; ein zweiter Lauf ändert
nichts. Neue Installationen bekommen den Grundstand von `install.sh`, eine bestehende einmal von Hand.

settings zeigt das Protokoll unter **Einstellungen → System** (nur Administratoren): je Schlüssel
letzte Rotation, Alter und Intervall, „! fällig“, sobald das Alter das Intervall überschreitet, und
„– nicht protokolliert“ ohne Eintrag. Fällige Schlüssel erscheinen zusätzlich als ein Eintrag in der
Aufmerksamkeit (Console, nur für admins). settings liest dafür nur das Verzeichnis
`./secrets-rotation` (in compose read-only nach `/run/secrets-rotation` gemountet, Pfad in
`SECRETS_ROTATION_LOG`); ohne die Variable ist der Reiter ausgeblendet. Die `.env` sieht settings nie.

## Einfache App-Geheimnisse: `rotate-secret.sh`

Für alle Geheimnisse mit Rotationsweg `scripts/secrets/rotate-secret.sh <NAME>` (App-Sperren
`*_INTERNAL_SECRET`, Kanten-Geheimnisse wie `CUSTOMERS_UI_SECRET`, `SETTINGS_PROXY_SECRET`,
`REMOTE_LOGIN_KEY`, `AUTHENTIK_SETTINGS_TOKEN` …):

```sh
cd /opt/stack
scripts/backup.sh
scripts/secrets/rotate-secret.sh --dry-run DOKU_INTERNAL_SECRET   # zeigt nur, welche Dienste neu entstehen
scripts/secrets/rotate-secret.sh DOKU_INTERNAL_SECRET             # tauschen, vermerken, Dienste neu erzeugen
```

Das Skript erzeugt einen neuen Zufallswert (Länge laut Manifest, Vorgabe 32 Byte Hex), ersetzt nur
diese Zeile der `.env`, vermerkt die Rotation und erzeugt ALLE Dienste, die den Schlüssel sehen
(laut Manifest, also auch Caddy), in EINEM `docker compose up -d` neu. Zwischen Tausch und Neustart
scheitern Aufrufe mit dem alten Wert kurz mit 401/403; mehrere Namen deshalb in einem Aufruf
rotieren. `--no-restart` tauscht nur und nennt den Befehl. Für alles andere verweigert es den Tausch
und nennt den richtigen Weg.

## Dienstschlüssel `SERVICE_KEY_*`

Rotation ohne Ausfall in drei Schritten mit `scripts/secrets/add-service-keys.sh .env --rotate|--promote|--retire <app>`,
siehe `docs/betrieb/service-auth.md`. Neue und beförderte Schlüssel stehen danach im
Rotationsprotokoll (`--rotate` allein zählt noch nicht).

## MeshCentral-Dienstkonto: `rotate-meshcentral-admin.sh`

Seit 2026-09-26 braucht kein Dienst das Kennwort des Kontos `emha` (meshctrl und doku melden sich mit
`REMOTE_LOGIN_KEY` an). Ein altes Kennwort gilt in MeshCentral aber weiter, bis es geändert wird.

```sh
scripts/secrets/rotate-meshcentral-admin.sh [--reset-wait 90] [--reset-timeout 120]
```

Erzeugt ein neues Kennwort (nie ausgegeben, nur über die Umgebung an docker) und prüft zuerst, solange
`remote` noch läuft, alles Vorbereitende (Konfiguration im Container, Anmeldung mit dem
Login-Schlüssel) — scheitert das, wird `remote` gar nicht angehalten. Dann hält es `remote` kurz an
(Agenten verbinden sich danach neu) und setzt das Kennwort mit `--resetaccount emha` in einem
Einweg-Container `remote-kennwort-<pid>`, startet `remote`, prüft per meshctrl die Anmeldung mit dem
Login-Schlüssel (der Weg von doku) und mit dem neuen Kennwort, ersetzt `REMOTE_ADMIN_PASS` in der
`.env` nur, wenn die Zeile existiert, und vermerkt die Rotation. Scheitert eine Prüfung, bleibt die
`.env` unverändert und das Skript endet mit Fehler. doku braucht keinen Neustart.

**Warum mit Frist** (Paket H1, 2026-10-02): MeshCentral 1.2.5 setzt das Kennwort in einem
Kindprozess, schreibt „Done.“ und beendet ihn — der Starter-Prozess davor bleibt aber stehen, und der
erste Lauf in Produktion hing deshalb über 30 Minuten (remote solange aus). Eine Variante mit
sofortigem Beenden hat MeshCentral nicht (`--launch` ohne Starter endet bei geschlossener
Standardeingabe sofort, womöglich vor dem Speichern). Das Skript erkennt den Erfolg deshalb an
„Done.“ in der Ausgabe und beendet den Einweg-Container selbst; nach `--reset-wait` Sekunden ohne
Bestätigung (harte Grenze `--reset-timeout`, Vorgabe 30 s mehr) startet es `remote` wieder, entfernt
den Einweg-Container und zeigt die Ausgabe von MeshCentral ohne Kennwort. Meldet MeshCentral „externe
Anmeldung“ (dann setzt es trotz „Done.“ kein Kennwort) oder ein unbekanntes Konto, bricht es ebenso
klar ab. Auswertung und Container-Skript: `scripts/secrets/lib.sh` (`mesh_reset_inner_script`,
`mesh_reset_verdict`), Tests in `scripts/test/secrets-scripts.test.js` (ohne Docker, mit Attrappen).

## Schlüssel mit Datenbezug: nur bei Verdacht

`DOKU_ENCRYPTION_KEY`, `SETTINGS_ENCRYPTION_KEY`, `TICKETS_MAILBOX_KEY`, `TICKETS_WEBHOOK_KEY`,
`AUTHENTIK_SECRET_KEY` und die Datenbank-Passwörter haben bewusst kein einfaches Tauschskript: ein
falscher Schritt macht Daten unlesbar oder sperrt Dienste aus. Die Schritte stehen in der Tabelle
unten bzw. in `docs/betrieb/schluesselrotation.md` (settings) und `docs/module/doku.md` (doku).
Kommt `.env` oder ein Backup samt `.env` in falsche Hände, schützt eine Rotation nur die Zukunft:
Zugangsdaten bei den Anbietern zusätzlich erneuern.

## Log-Wächter

- **Zur Laufzeit**: `packages/stack-core/log-scrub.js` (`require("@emha/stack-core/log-scrub")`, keine
  Kopien, Wächter `scripts/test/log-scrub-env.test.js`) ist die erste Zeile jeder
  `server.js`. Es umhüllt `console.log/info/warn/error/debug/trace` und ersetzt durch `[entfernt]`:
  Werte aller Umgebungsvariablen, deren Name ein Geheimnis bezeichnet (`…_SECRET`, `…_KEY`, `…_PASS`,
  `…_PASSWORD`, `…_TOKEN`, auch `SERVICE_KEY_DOKU`, `PGPASSWORD`,
  `*_KEYS_RETIRED`-Listen) ab 12 Zeichen, Kennwörter in URL-Werten, die Werte von `Authorization`,
  `X-Service-Token`, `X-Internal-Auth`, `X-Console-Auth`, `X-Portal-Context`, `Cookie`, dazu
  `Bearer …` und Dienst-Tokens `v1.….…`. Ohne Fund gehen die Argumente unverändert an console.
  Zur Laufzeit entschlüsselte Geheimnisse meldet `require("./lib/log-scrub").register(wert)` an.
- **In der CI**: `scripts/test/no-secret-logging.test.js` verbietet `console.*(…)` mit einer
  Variablen oder Eigenschaft, deren Name ein Geheimnis bezeichnet (auch camelCase wie `apiKey`), und
  `JSON.stringify(process.env)`. Begründete Ausnahme: Kommentar `log-scrub: ok <Grund>` in der Zeile.
- `scripts/test/secrets-manifest.test.js` prüft außerdem, dass jede Container-Variable einer Node-App,
  die ein Geheimnis trägt, einen Namen hat, den der Log-Wächter erkennt.

## Neues Geheimnis anbinden

1. compose (`${NAME:-}` = leer heißt aus, `${NAME}` = Pflicht), `.env.example`, Installer
   (`scripts/install/lib.sh`: `ENV_SECRET_HEX`/`ENV_OPTIONAL`), ggf. Caddy-Umgebung.
2. Eintrag in `scripts/secrets/manifest.json` unter `geheimnisse` (Dienste genau wie in compose),
   Kopie nach `settings/lib/secrets-manifest.json`, dann `node scripts/secrets/manifest-table.js --write`.
3. Name so wählen, dass er auf `_SECRET`, `_KEY`, `_PASS`, `_PASSWORD` oder `_TOKEN` endet — sonst
   erkennt ihn der Log-Wächter nicht (der Manifest-Wächter schlägt dann an).

## Alle Geheimnisse

<!-- manifest:start -->
| Schlüssel | Zweck | Dienste | Erzeugt von | Rotation | Intervall | Bei Verlust |
|---|---|---|---|---|---|---|
| `ANTHROPIC_API_KEY` | KI-Funktionen (Assistent, Zusammenfassungen) in doku, know, speak, tickets. | doku, know, speak, tickets | von Hand (beim Anbieter) | beim Anbieter | 365 Tage | Funktion fällt aus, bis ein neuer Wert vom Anbieter eingetragen ist. |
| `AUTHENTIK_BOOTSTRAP_PASSWORD` | Startpasswort von akadmin, nur beim allerersten Start von Authentik gelesen. | authentik-server, authentik-worker | install.sh | Schritte (unten) | bei Verdacht | Keine Folgen nach dem ersten Start. |
| `AUTHENTIK_SECRET_KEY` | Signierschlüssel von Authentik (Sitzungen, Cookies, Tokens). | authentik-server, authentik-worker | install.sh | Schritte (unten) | bei Verdacht | Alle Sitzungen ungültig, Nutzer melden sich neu an. Keine Daten verloren. |
| `AUTHENTIK_SETTINGS_TOKEN` | API-Token des Dienstkontos svc-settings in Authentik (Blueprint settings-service-account.yaml legt ihn mit diesem Wert an); settings verwaltet damit Benutzer & Rechte. | authentik-server, authentik-worker, settings | install.sh | `scripts/secrets/rotate-secret.sh AUTHENTIK_SETTINGS_TOKEN` | 180 Tage | Neu erzeugen mit rotate-secret.sh; kein Datenverlust. Bis dahin scheitern die betroffenen Aufrufe (fail-closed). Der Blueprint legt den Token beim Neustart des Workers mit dem neuen Wert an; bis dahin ist „Benutzer & Rechte“ aus. |
| `AZURE_SPEECH_KEY` | Azure-Sprachausgabe in speak. | speak | von Hand (beim Anbieter) | beim Anbieter | 365 Tage | Funktion fällt aus, bis ein neuer Wert vom Anbieter eingetragen ist. |
| `CONSOLE_PROXY_SECRET` | Ops-Console: Caddy stempelt /api/console/* aller Hosts mit X-Console-Auth an customers. | caddy, customers | install.sh | `scripts/secrets/rotate-secret.sh CONSOLE_PROXY_SECRET` | 365 Tage | Neu erzeugen mit rotate-secret.sh; kein Datenverlust. Bis dahin scheitern die betroffenen Aufrufe (fail-closed). Ohne es fallen Glocke, Palette und Shell-Kunde in allen Apps aus. |
| `CONVERT_INTERNAL_SECRET` | App-Sperre von convert: Caddy stempelt es als X-Internal-Auth auf jede Anfrage hinter Authentik (Snippet sso_app); im Container als INTERNAL_SECRET. Ohne passenden Wert antwortet convert 403. | caddy, convert | install.sh | `scripts/secrets/rotate-secret.sh CONVERT_INTERNAL_SECRET` | 365 Tage | Neu erzeugen mit rotate-secret.sh; kein Datenverlust. Bis dahin scheitern die betroffenen Aufrufe (fail-closed). |
| `CUSTOMERS_UI_SECRET` | Oberfläche von customers (/, /api/*, /api/console/*): nur Caddy und customers kennen es; im Container als UI_SECRET. | caddy, customers | install.sh, scripts/secrets/add-customers-secrets.sh | `scripts/secrets/rotate-secret.sh CUSTOMERS_UI_SECRET` | 365 Tage | Neu erzeugen mit rotate-secret.sh; kein Datenverlust. Bis dahin scheitern die betroffenen Aufrufe (fail-closed). |
| `DOKU_ENCRYPTION_KEY` | AES-256-GCM-Schlüssel der Feldverschlüsselung in doku (Zugangsdaten, Geheimnisse der Kunden; AAD Tabelle/Feld/Kunde). | doku | install.sh | Schritte (unten) | bei Verdacht | Alle verschlüsselten Felder in doku (Zugangsdaten der Kunden) sind unwiederbringlich unlesbar. Ohne ihn startet doku nicht bereit. |
| `DOKU_ENCRYPTION_KEYS_RETIRED` | Frühere Schlüssel von doku, nur zum Lesen alter Werte nach einer Rotation. | doku | von Hand bei der Rotation von DOKU_ENCRYPTION_KEY | Schritte (unten) | bei Verdacht | Werte, die noch unter einem früheren Schlüssel liegen, sind unlesbar. |
| `DOKU_INTERNAL_SECRET` | App-Sperre von doku: Caddy stempelt es als X-Internal-Auth auf jede Anfrage hinter Authentik (Snippet sso_app); im Container als INTERNAL_SECRET. Ohne passenden Wert antwortet doku 403. | caddy, doku | install.sh | `scripts/secrets/rotate-secret.sh DOKU_INTERNAL_SECRET` | 365 Tage | Neu erzeugen mit rotate-secret.sh; kein Datenverlust. Bis dahin scheitern die betroffenen Aufrufe (fail-closed). |
| `DOKU_PG_PASS` | Postgres-Passwort der Rolle doku (doku); im Container als PGPASSWORD. | doku | install.sh | Schritte (unten) | 365 Tage | Kein Datenverlust: als Superuser neu setzen (ALTER ROLE doku). Bis dahin startet doku nicht. |
| `ELEVENLABS_API_KEY` | Natürliche Stimmen in speak. | speak | von Hand (beim Anbieter) | beim Anbieter | 365 Tage | Funktion fällt aus, bis ein neuer Wert vom Anbieter eingetragen ist. |
| `EMERGENCY_INTERNAL_SECRET` | App-Sperre von emergency: Caddy stempelt es als X-Internal-Auth auf jede Anfrage hinter Authentik (Snippet sso_app); im Container als INTERNAL_SECRET. Ohne passenden Wert antwortet emergency 403. | caddy, emergency | install.sh | `scripts/secrets/rotate-secret.sh EMERGENCY_INTERNAL_SECRET` | 365 Tage | Neu erzeugen mit rotate-secret.sh; kein Datenverlust. Bis dahin scheitern die betroffenen Aufrufe (fail-closed). |
| `GO_INTERNAL_SECRET` | App-Sperre von go: Caddy stempelt es als X-Internal-Auth auf jede Anfrage hinter Authentik (Snippet sso_app); im Container als INTERNAL_SECRET. Ohne passenden Wert antwortet go 403. | caddy, go | install.sh | `scripts/secrets/rotate-secret.sh GO_INTERNAL_SECRET` | 365 Tage | Neu erzeugen mit rotate-secret.sh; kein Datenverlust. Bis dahin scheitern die betroffenen Aufrufe (fail-closed). |
| `GO_PG_PASS` | Postgres-Passwort der Rolle go (go); im Container als PGPASSWORD. | go | install.sh | Schritte (unten) | 365 Tage | Kein Datenverlust: als Superuser neu setzen (ALTER ROLE go). Bis dahin startet go nicht. |
| `INTERNAL_SECRET` | App-Sperre des Dashboards (Caddy-Host des Dashboards, Snippet sso_app). | caddy | install.sh | `scripts/secrets/rotate-secret.sh INTERNAL_SECRET` | 365 Tage | Neu erzeugen mit rotate-secret.sh; kein Datenverlust. Bis dahin scheitern die betroffenen Aufrufe (fail-closed). |
| `KNOW_INTERNAL_SECRET` | App-Sperre von know: Caddy stempelt es als X-Internal-Auth auf jede Anfrage hinter Authentik (Snippet sso_app); im Container als INTERNAL_SECRET. Ohne passenden Wert antwortet know 403. | caddy, know | install.sh | `scripts/secrets/rotate-secret.sh KNOW_INTERNAL_SECRET` | 365 Tage | Neu erzeugen mit rotate-secret.sh; kein Datenverlust. Bis dahin scheitern die betroffenen Aufrufe (fail-closed). |
| `KNOW_PG_PASS` | Postgres-Passwort der Rolle know (know); im Container als PGPASSWORD. | know | install.sh | Schritte (unten) | 365 Tage | Kein Datenverlust: als Superuser neu setzen (ALTER ROLE know). Bis dahin startet know nicht. |
| `LABELS_INTERNAL_SECRET` | App-Sperre von labels: Caddy stempelt es als X-Internal-Auth auf jede Anfrage hinter Authentik (Snippet sso_app); im Container als INTERNAL_SECRET. Ohne passenden Wert antwortet labels 403. | caddy, labels | install.sh | `scripts/secrets/rotate-secret.sh LABELS_INTERNAL_SECRET` | 365 Tage | Neu erzeugen mit rotate-secret.sh; kein Datenverlust. Bis dahin scheitern die betroffenen Aufrufe (fail-closed). |
| `LOOKUP_INTERNAL_SECRET` | App-Sperre von lookup: Caddy stempelt es als X-Internal-Auth auf jede Anfrage hinter Authentik (Snippet sso_app); im Container als INTERNAL_SECRET. Ohne passenden Wert antwortet lookup 403. | caddy, lookup | install.sh | `scripts/secrets/rotate-secret.sh LOOKUP_INTERNAL_SECRET` | 365 Tage | Neu erzeugen mit rotate-secret.sh; kein Datenverlust. Bis dahin scheitern die betroffenen Aufrufe (fail-closed). |
| `PASS_INTERNAL_SECRET` | App-Sperre von pass: Caddy stempelt es als X-Internal-Auth auf jede Anfrage hinter Authentik (Snippet sso_app); im Container als INTERNAL_SECRET. Ohne passenden Wert antwortet pass 403. | caddy, pass | install.sh | `scripts/secrets/rotate-secret.sh PASS_INTERNAL_SECRET` | 365 Tage | Neu erzeugen mit rotate-secret.sh; kein Datenverlust. Bis dahin scheitern die betroffenen Aufrufe (fail-closed). |
| `PG_PASS` | Passwort des Postgres-Superusers authentik (Cluster und Authentik-Datenbank). | authentik-server, authentik-worker, postgresql | install.sh | Schritte (unten) | 365 Tage | Kein Datenverlust: im Container über den Unix-Socket (trust) neu setzen. Bis dahin ist Authentik und damit jede Anmeldung aus. |
| `PORTAL_CONTEXT_SECRET` | Signiert den Kontext X-Portal-Context (customers signiert, tickets/know/runbooks/emergency/status/share/doku prüfen); portal kennt es nicht. | customers, doku, emergency, know, runbooks, share, status, tickets | install.sh | `scripts/secrets/rotate-secret.sh PORTAL_CONTEXT_SECRET` | 365 Tage | Neu erzeugen mit rotate-secret.sh; kein Datenverlust. Bis dahin scheitern die betroffenen Aufrufe (fail-closed). Laufende Portal-Sitzungen müssen sich neu anmelden. |
| `PORTAL_INTERNAL_SECRET` | App-Sperre von portal: Caddy stempelt es als X-Internal-Auth auf jede Anfrage hinter Authentik (Snippet sso_app); im Container als INTERNAL_SECRET. Ohne passenden Wert antwortet portal 403. | caddy, portal | install.sh | `scripts/secrets/rotate-secret.sh PORTAL_INTERNAL_SECRET` | 365 Tage | Neu erzeugen mit rotate-secret.sh; kein Datenverlust. Bis dahin scheitern die betroffenen Aufrufe (fail-closed). |
| `PROFILE_INTERNAL_SECRET` | App-Sperre von profile: Caddy stempelt es als X-Internal-Auth auf jede Anfrage hinter Authentik (Snippet sso_app); im Container als INTERNAL_SECRET. Ohne passenden Wert antwortet profile 403. | caddy, profile | install.sh | `scripts/secrets/rotate-secret.sh PROFILE_INTERNAL_SECRET` | 365 Tage | Neu erzeugen mit rotate-secret.sh; kein Datenverlust. Bis dahin scheitern die betroffenen Aufrufe (fail-closed). |
| `PROFILE_PG_PASS` | Postgres-Passwort der Rolle profile (profile); im Container als PGPASSWORD. | profile | install.sh | Schritte (unten) | 365 Tage | Kein Datenverlust: als Superuser neu setzen (ALTER ROLE profile). Bis dahin startet profile nicht. |
| `REMOTE_ADMIN_PASS` | Kennwort des MeshCentral-Dienstkontos emha (Site-Admin). Seit 2026-09-26 nirgends mehr gelesen (meshctrl meldet sich mit REMOTE_LOGIN_KEY an); ältere Installationen haben die Zeile noch in .env. | – | früher scripts/remote-setup.sh, heute nicht gespeichert | `scripts/secrets/rotate-meshcentral-admin.sh` | 365 Tage | Kein Ausfall (kein Dienst nutzt es). Das Formular-Login als emha ist dann nicht mehr möglich; rotate-meshcentral-admin.sh setzt ein neues. |
| `REMOTE_LOGIN_KEY` | Login-Schlüssel von MeshCentral (remote/emha-init.sh): doku erzeugt damit Login-Tokens für Sitzungen und steuert MeshCentral über control.ashx (doku/lib/mesh-control.js). | doku, remote | scripts/remote-setup.sh | `scripts/secrets/rotate-secret.sh REMOTE_LOGIN_KEY` | 365 Tage | Neu erzeugen mit rotate-secret.sh; kein Datenverlust. Bis dahin scheitern die betroffenen Aufrufe (fail-closed). Bis dahin keine Fernsteuerung und keine MeshCentral-Benutzerverwaltung aus doku. |
| `RUNBOOKS_INTERNAL_SECRET` | App-Sperre von runbooks: Caddy stempelt es als X-Internal-Auth auf jede Anfrage hinter Authentik (Snippet sso_app); im Container als INTERNAL_SECRET. Ohne passenden Wert antwortet runbooks 403. | caddy, runbooks | install.sh | `scripts/secrets/rotate-secret.sh RUNBOOKS_INTERNAL_SECRET` | 365 Tage | Neu erzeugen mit rotate-secret.sh; kein Datenverlust. Bis dahin scheitern die betroffenen Aufrufe (fail-closed). |
| `SERVICE_KEY_CUSTOMERS` | Privater Ed25519-Schlüssel von customers für signierte Dienst-Tokens (X-Service-Token, lib/service-auth.js). Steht nur im eigenen Container; der öffentliche Teil in SERVICE_PUBKEYS. | customers | scripts/secrets/add-service-keys.sh (install.sh ruft es auf) | `scripts/secrets/add-service-keys.sh .env --rotate customers` … | 365 Tage | add-service-keys.sh erzeugt ein neues Paar. Bis dahin scheitern die Dienstaufrufe von customers (nur Tokens öffnen Dienst-Routen). |
| `SERVICE_KEY_DOKU` | Privater Ed25519-Schlüssel von doku für signierte Dienst-Tokens (X-Service-Token, lib/service-auth.js). Steht nur im eigenen Container; der öffentliche Teil in SERVICE_PUBKEYS. | doku | scripts/secrets/add-service-keys.sh (install.sh ruft es auf) | `scripts/secrets/add-service-keys.sh .env --rotate doku` … | 365 Tage | add-service-keys.sh erzeugt ein neues Paar. Bis dahin scheitern die Dienstaufrufe von doku (nur Tokens öffnen Dienst-Routen). |
| `SERVICE_KEY_EMERGENCY` | Privater Ed25519-Schlüssel von emergency für signierte Dienst-Tokens (X-Service-Token, lib/service-auth.js). Steht nur im eigenen Container; der öffentliche Teil in SERVICE_PUBKEYS. | emergency | scripts/secrets/add-service-keys.sh (install.sh ruft es auf) | `scripts/secrets/add-service-keys.sh .env --rotate emergency` … | 365 Tage | add-service-keys.sh erzeugt ein neues Paar. Bis dahin scheitern die Dienstaufrufe von emergency (nur Tokens öffnen Dienst-Routen). |
| `SERVICE_KEY_GO` | Privater Ed25519-Schlüssel von go für signierte Dienst-Tokens (X-Service-Token, lib/service-auth.js). Steht nur im eigenen Container; der öffentliche Teil in SERVICE_PUBKEYS. | go | scripts/secrets/add-service-keys.sh (install.sh ruft es auf) | `scripts/secrets/add-service-keys.sh .env --rotate go` … | 365 Tage | add-service-keys.sh erzeugt ein neues Paar. Bis dahin scheitern die Dienstaufrufe von go (nur Tokens öffnen Dienst-Routen). |
| `SERVICE_KEY_KNOW` | Privater Ed25519-Schlüssel von know für signierte Dienst-Tokens (X-Service-Token, lib/service-auth.js). Steht nur im eigenen Container; der öffentliche Teil in SERVICE_PUBKEYS. | know | scripts/secrets/add-service-keys.sh (install.sh ruft es auf) | `scripts/secrets/add-service-keys.sh .env --rotate know` … | 365 Tage | add-service-keys.sh erzeugt ein neues Paar. Bis dahin scheitern die Dienstaufrufe von know (nur Tokens öffnen Dienst-Routen). |
| `SERVICE_KEY_LABELS` | Privater Ed25519-Schlüssel von labels für signierte Dienst-Tokens (X-Service-Token, lib/service-auth.js). Steht nur im eigenen Container; der öffentliche Teil in SERVICE_PUBKEYS. | labels | scripts/secrets/add-service-keys.sh (install.sh ruft es auf) | `scripts/secrets/add-service-keys.sh .env --rotate labels` … | 365 Tage | add-service-keys.sh erzeugt ein neues Paar. Bis dahin scheitern die Dienstaufrufe von labels (nur Tokens öffnen Dienst-Routen). |
| `SERVICE_KEY_LOOKUP` | Privater Ed25519-Schlüssel von lookup für signierte Dienst-Tokens (X-Service-Token, lib/service-auth.js). Steht nur im eigenen Container; der öffentliche Teil in SERVICE_PUBKEYS. | lookup | scripts/secrets/add-service-keys.sh (install.sh ruft es auf) | `scripts/secrets/add-service-keys.sh .env --rotate lookup` … | 365 Tage | add-service-keys.sh erzeugt ein neues Paar. Bis dahin scheitern die Dienstaufrufe von lookup (nur Tokens öffnen Dienst-Routen). |
| `SERVICE_KEY_PASS` | Privater Ed25519-Schlüssel von pass für signierte Dienst-Tokens (X-Service-Token, lib/service-auth.js). Steht nur im eigenen Container; der öffentliche Teil in SERVICE_PUBKEYS. | pass | scripts/secrets/add-service-keys.sh (install.sh ruft es auf) | `scripts/secrets/add-service-keys.sh .env --rotate pass` … | 365 Tage | add-service-keys.sh erzeugt ein neues Paar. Bis dahin scheitern die Dienstaufrufe von pass (nur Tokens öffnen Dienst-Routen). |
| `SERVICE_KEY_PORTAL` | Privater Ed25519-Schlüssel von portal für signierte Dienst-Tokens (X-Service-Token, lib/service-auth.js). Steht nur im eigenen Container; der öffentliche Teil in SERVICE_PUBKEYS. | portal | scripts/secrets/add-service-keys.sh (install.sh ruft es auf) | `scripts/secrets/add-service-keys.sh .env --rotate portal` … | 365 Tage | add-service-keys.sh erzeugt ein neues Paar. Bis dahin scheitern die Dienstaufrufe von portal (nur Tokens öffnen Dienst-Routen). |
| `SERVICE_KEY_PROFILE` | Privater Ed25519-Schlüssel von profile für signierte Dienst-Tokens (X-Service-Token, lib/service-auth.js). Steht nur im eigenen Container; der öffentliche Teil in SERVICE_PUBKEYS. | profile | scripts/secrets/add-service-keys.sh (install.sh ruft es auf) | `scripts/secrets/add-service-keys.sh .env --rotate profile` … | 365 Tage | add-service-keys.sh erzeugt ein neues Paar. Bis dahin scheitern die Dienstaufrufe von profile (nur Tokens öffnen Dienst-Routen). |
| `SERVICE_KEY_RUNBOOKS` | Privater Ed25519-Schlüssel von runbooks für signierte Dienst-Tokens (X-Service-Token, lib/service-auth.js). Steht nur im eigenen Container; der öffentliche Teil in SERVICE_PUBKEYS. | runbooks | scripts/secrets/add-service-keys.sh (install.sh ruft es auf) | `scripts/secrets/add-service-keys.sh .env --rotate runbooks` … | 365 Tage | add-service-keys.sh erzeugt ein neues Paar. Bis dahin scheitern die Dienstaufrufe von runbooks (nur Tokens öffnen Dienst-Routen). |
| `SERVICE_KEY_SETTINGS` | Privater Ed25519-Schlüssel von settings für signierte Dienst-Tokens (X-Service-Token, lib/service-auth.js). Steht nur im eigenen Container; der öffentliche Teil in SERVICE_PUBKEYS. | settings | scripts/secrets/add-service-keys.sh (install.sh ruft es auf) | `scripts/secrets/add-service-keys.sh .env --rotate settings` … | 365 Tage | add-service-keys.sh erzeugt ein neues Paar. Bis dahin scheitern die Dienstaufrufe von settings (nur Tokens öffnen Dienst-Routen). |
| `SERVICE_KEY_SHARE` | Privater Ed25519-Schlüssel von share für signierte Dienst-Tokens (X-Service-Token, lib/service-auth.js). Steht nur im eigenen Container; der öffentliche Teil in SERVICE_PUBKEYS. | share | scripts/secrets/add-service-keys.sh (install.sh ruft es auf) | `scripts/secrets/add-service-keys.sh .env --rotate share` … | 365 Tage | add-service-keys.sh erzeugt ein neues Paar. Bis dahin scheitern die Dienstaufrufe von share (nur Tokens öffnen Dienst-Routen). |
| `SERVICE_KEY_SITES` | Privater Ed25519-Schlüssel von sites (Dienst sites-gateway) für signierte Dienst-Tokens (X-Service-Token, lib/service-auth.js). Steht nur im eigenen Container; der öffentliche Teil in SERVICE_PUBKEYS. | sites-gateway | scripts/secrets/add-service-keys.sh (install.sh ruft es auf) | `scripts/secrets/add-service-keys.sh .env --rotate sites` … | 365 Tage | add-service-keys.sh erzeugt ein neues Paar. Bis dahin scheitern die Dienstaufrufe von sites (nur Tokens öffnen Dienst-Routen). |
| `SERVICE_KEY_SPEAK` | Privater Ed25519-Schlüssel von speak für signierte Dienst-Tokens (X-Service-Token, lib/service-auth.js). Steht nur im eigenen Container; der öffentliche Teil in SERVICE_PUBKEYS. | speak | scripts/secrets/add-service-keys.sh (install.sh ruft es auf) | `scripts/secrets/add-service-keys.sh .env --rotate speak` … | 365 Tage | add-service-keys.sh erzeugt ein neues Paar. Bis dahin scheitern die Dienstaufrufe von speak (nur Tokens öffnen Dienst-Routen). |
| `SERVICE_KEY_STATUS` | Privater Ed25519-Schlüssel von status für signierte Dienst-Tokens (X-Service-Token, lib/service-auth.js). Steht nur im eigenen Container; der öffentliche Teil in SERVICE_PUBKEYS. | status | scripts/secrets/add-service-keys.sh (install.sh ruft es auf) | `scripts/secrets/add-service-keys.sh .env --rotate status` … | 365 Tage | add-service-keys.sh erzeugt ein neues Paar. Bis dahin scheitern die Dienstaufrufe von status (nur Tokens öffnen Dienst-Routen). |
| `SERVICE_KEY_TICKETS` | Privater Ed25519-Schlüssel von tickets für signierte Dienst-Tokens (X-Service-Token, lib/service-auth.js). Steht nur im eigenen Container; der öffentliche Teil in SERVICE_PUBKEYS. | tickets | scripts/secrets/add-service-keys.sh (install.sh ruft es auf) | `scripts/secrets/add-service-keys.sh .env --rotate tickets` … | 365 Tage | add-service-keys.sh erzeugt ein neues Paar. Bis dahin scheitern die Dienstaufrufe von tickets (nur Tokens öffnen Dienst-Routen). |
| `SETTINGS_ENCRYPTION_KEY` | AES-256-GCM-Schlüssel für Geheimnisse in der settings-Datenbank (SMTP/IMAP-Passwort, M365-Clientschlüssel, Buchhaltungs-API, Chat-Webhook-Adressen). | settings | install.sh | Schritte (unten) | bei Verdacht | Gespeicherte Geheimnisse von settings sind unlesbar und müssen neu eingegeben werden (Mail-Konnektor, M365, Buchhaltung, Chat-Kanäle). |
| `SETTINGS_ENCRYPTION_KEYS_RETIRED` | Frühere Schlüssel von settings, nur zum Lesen nach einer Rotation (kommagetrennt, „etikett:hex“). | settings | von Hand bei der Rotation von SETTINGS_ENCRYPTION_KEY | Schritte (unten) | bei Verdacht | Werte, die noch unter einem früheren Schlüssel liegen, sind unlesbar. |
| `SETTINGS_PROXY_SECRET` | Oberfläche von settings: nur Caddy und settings kennen es. | caddy, settings | install.sh | `scripts/secrets/rotate-secret.sh SETTINGS_PROXY_SECRET` | 365 Tage | Neu erzeugen mit rotate-secret.sh; kein Datenverlust. Bis dahin scheitern die betroffenen Aufrufe (fail-closed). |
| `SHARE_INTERNAL_SECRET` | App-Sperre von share: Caddy stempelt es als X-Internal-Auth auf jede Anfrage hinter Authentik (Snippet sso_app); im Container als INTERNAL_SECRET. Ohne passenden Wert antwortet share 403. | caddy, share | install.sh | `scripts/secrets/rotate-secret.sh SHARE_INTERNAL_SECRET` | 365 Tage | Neu erzeugen mit rotate-secret.sh; kein Datenverlust. Bis dahin scheitern die betroffenen Aufrufe (fail-closed). |
| `SHARE_SMTP_PASS` | SMTP-Passwort für Freigabe-Mails von share (Ausweichweg neben dem zentralen Mail-Konnektor). | share | von Hand (Postfach-Anbieter) | beim Anbieter | 365 Tage | Versand bzw. Abruf über dieses Postfach fällt aus, bis das neue Passwort eingetragen ist. |
| `SITES_ADMIN_INTERNAL_SECRET` | App-Sperre von sites-admin: Caddy stempelt es als X-Internal-Auth auf jede Anfrage hinter Authentik (Snippet sso_app); im Container als INTERNAL_SECRET. Ohne passenden Wert antwortet sites-admin 403. | caddy, sites-admin | install.sh | `scripts/secrets/rotate-secret.sh SITES_ADMIN_INTERNAL_SECRET` | 365 Tage | Neu erzeugen mit rotate-secret.sh; kein Datenverlust. Bis dahin scheitern die betroffenen Aufrufe (fail-closed). |
| `SMS_GATEWAY_TOKEN` | Zugangsschlüssel des SMS-Gateways für den SMS-Kanal der RMM-Benachrichtigungen (doku/lib/sms.js). Leer = Gateway ohne Schlüssel bzw. Kanal nicht eingerichtet. | doku | von Hand (beim SMS-Anbieter) | beim Anbieter | 365 Tage | SMS-Benachrichtigungen scheitern, bis ein neuer Schlüssel eingetragen ist; die übrigen Kanäle laufen weiter. |
| `SPEAK_INTERNAL_SECRET` | App-Sperre von speak: Caddy stempelt es als X-Internal-Auth auf jede Anfrage hinter Authentik (Snippet sso_app); im Container als INTERNAL_SECRET. Ohne passenden Wert antwortet speak 403. | caddy, speak | install.sh | `scripts/secrets/rotate-secret.sh SPEAK_INTERNAL_SECRET` | 365 Tage | Neu erzeugen mit rotate-secret.sh; kein Datenverlust. Bis dahin scheitern die betroffenen Aufrufe (fail-closed). |
| `STATUS_INTERNAL_SECRET` | App-Sperre von status: Caddy stempelt es als X-Internal-Auth auf jede Anfrage hinter Authentik (Snippet sso_app); im Container als INTERNAL_SECRET. Ohne passenden Wert antwortet status 403. | caddy, status | install.sh | `scripts/secrets/rotate-secret.sh STATUS_INTERNAL_SECRET` | 365 Tage | Neu erzeugen mit rotate-secret.sh; kein Datenverlust. Bis dahin scheitern die betroffenen Aufrufe (fail-closed). |
| `STATUS_SMTP_PASS` | SMTP-Passwort für Monitoring-Mails von status (Ausweichweg neben dem zentralen Mail-Konnektor). | status | von Hand (Postfach-Anbieter) | beim Anbieter | 365 Tage | Versand bzw. Abruf über dieses Postfach fällt aus, bis das neue Passwort eingetragen ist. |
| `TICKETS_IMAP_PASS` | IMAP-Passwort des Service-Desk-Postfachs (Ausweichweg neben dem zentralen Mail-Eingang). | tickets | von Hand (Postfach-Anbieter) | beim Anbieter | 365 Tage | Versand bzw. Abruf über dieses Postfach fällt aus, bis das neue Passwort eingetragen ist. |
| `TICKETS_INTERNAL_SECRET` | App-Sperre von tickets: Caddy stempelt es als X-Internal-Auth auf jede Anfrage hinter Authentik (Snippet sso_app); im Container als INTERNAL_SECRET. Ohne passenden Wert antwortet tickets 403. | caddy, tickets | install.sh | `scripts/secrets/rotate-secret.sh TICKETS_INTERNAL_SECRET` | 365 Tage | Neu erzeugen mit rotate-secret.sh; kein Datenverlust. Bis dahin scheitern die betroffenen Aufrufe (fail-closed). |
| `TICKETS_MAILBOX_KEY` | Schlüssel (HKDF → AES-256-GCM) für die Passwörter der Postfächer in tickets. | tickets | von Hand (openssl rand -hex 32) | Schritte (unten) | bei Verdacht | Gespeicherte Postfach-Passwörter sind unlesbar und müssen neu eingegeben werden. |
| `TICKETS_SMTP_PASS` | SMTP-Passwort des Service Desk (Ausweichweg neben dem zentralen Mail-Konnektor). | tickets | von Hand (Postfach-Anbieter) | beim Anbieter | 365 Tage | Versand bzw. Abruf über dieses Postfach fällt aus, bis das neue Passwort eingetragen ist. |
| `TICKETS_WEBHOOK_KEY` | Schlüssel (AES-256-GCM) für die Signatur-Geheimnisse der Webhooks in tickets. | tickets | von Hand (openssl rand -hex 32) | Schritte (unten) | bei Verdacht | Webhook-Signaturen lassen sich nicht mehr erzeugen; jedes Webhook-Geheimnis muss erneuert werden. |

Rotationsschritte, die kein einzelner Skriptaufruf sind:

- `ANTHROPIC_API_KEY`: Beim Anbieter (Anthropic Console) neuen Schlüssel erzeugen, in .env eintragen, docker compose up -d doku know speak tickets, alten beim Anbieter widerrufen. Danach rotation-log.sh ANTHROPIC_API_KEY.
- `AUTHENTIK_BOOTSTRAP_PASSWORD`: Wirkt nur beim ersten Start. Das Passwort von akadmin in Authentik selbst ändern (Admin-Oberfläche); danach darf die Zeile leer werden.
- `AUTHENTIK_SECRET_KEY`: Nur bei Verdacht: neuen Wert (openssl rand -hex 32), docker compose up -d authentik-server authentik-worker. Alle Nutzer werden abgemeldet. Danach rotation-log.sh AUTHENTIK_SECRET_KEY.
- `AZURE_SPEECH_KEY`: Beim Anbieter (Azure-Portal) neuen Schlüssel erzeugen, in .env eintragen, docker compose up -d speak, alten beim Anbieter widerrufen. Danach rotation-log.sh AZURE_SPEECH_KEY.
- `DOKU_ENCRYPTION_KEY`: Nur bei Verdacht und nach Backup: alten Wert als v1:<hex> nach DOKU_ENCRYPTION_KEYS_RETIRED, neuen Wert (openssl rand -hex 32) setzen, docker compose up -d doku; Log auf FELDVERSCHLUESSELUNG prüfen. Danach rotation-log.sh DOKU_ENCRYPTION_KEY. (docs/module/doku.md)
- `DOKU_ENCRYPTION_KEYS_RETIRED`: Wird nicht rotiert: Einträge erst entfernen, wenn alle Werte umgeschlüsselt sind. (docs/module/doku.md)
- `DOKU_PG_PASS`: Backup; neues Passwort (nur [A-Za-z0-9], 32 Zeichen) per docker compose exec postgresql psql -U authentik -c "ALTER ROLE doku PASSWORD '…'" setzen, denselben Wert als DOKU_PG_PASS in .env, docker compose up -d doku; Test über den Netzwerkpfad (psql -h postgresql aus einem anderen Container). Danach rotation-log.sh DOKU_PG_PASS.
- `ELEVENLABS_API_KEY`: Beim Anbieter (ElevenLabs) neuen Schlüssel erzeugen, in .env eintragen, docker compose up -d speak, alten beim Anbieter widerrufen. Danach rotation-log.sh ELEVENLABS_API_KEY.
- `GO_PG_PASS`: Backup; neues Passwort (nur [A-Za-z0-9], 32 Zeichen) per docker compose exec postgresql psql -U authentik -c "ALTER ROLE go PASSWORD '…'" setzen, denselben Wert als GO_PG_PASS in .env, docker compose up -d go; Test über den Netzwerkpfad (psql -h postgresql aus einem anderen Container). Danach rotation-log.sh GO_PG_PASS.
- `KNOW_PG_PASS`: Backup; neues Passwort (nur [A-Za-z0-9], 32 Zeichen) per docker compose exec postgresql psql -U authentik -c "ALTER ROLE know PASSWORD '…'" setzen, denselben Wert als KNOW_PG_PASS in .env, docker compose up -d know; Test über den Netzwerkpfad (psql -h postgresql aus einem anderen Container). Danach rotation-log.sh KNOW_PG_PASS.
- `PG_PASS`: Backup; docker compose exec postgresql psql -U authentik -c "ALTER ROLE authentik PASSWORD '…'"; denselben Wert als PG_PASS in .env; docker compose up -d postgresql authentik-server authentik-worker. Danach rotation-log.sh PG_PASS.
- `PROFILE_PG_PASS`: Backup; neues Passwort (nur [A-Za-z0-9], 32 Zeichen) per docker compose exec postgresql psql -U authentik -c "ALTER ROLE profile PASSWORD '…'" setzen, denselben Wert als PROFILE_PG_PASS in .env, docker compose up -d profile; Test über den Netzwerkpfad (psql -h postgresql aus einem anderen Container). Danach rotation-log.sh PROFILE_PG_PASS.
- `SERVICE_KEY_CUSTOMERS`: scripts/secrets/add-service-keys.sh .env --rotate customers; dann --promote customers; dann --retire customers (je docker compose up -d) (docs/betrieb/service-auth.md)
- `SERVICE_KEY_DOKU`: scripts/secrets/add-service-keys.sh .env --rotate doku; dann --promote doku; dann --retire doku (je docker compose up -d) (docs/betrieb/service-auth.md)
- `SERVICE_KEY_EMERGENCY`: scripts/secrets/add-service-keys.sh .env --rotate emergency; dann --promote emergency; dann --retire emergency (je docker compose up -d) (docs/betrieb/service-auth.md)
- `SERVICE_KEY_GO`: scripts/secrets/add-service-keys.sh .env --rotate go; dann --promote go; dann --retire go (je docker compose up -d) (docs/betrieb/service-auth.md)
- `SERVICE_KEY_KNOW`: scripts/secrets/add-service-keys.sh .env --rotate know; dann --promote know; dann --retire know (je docker compose up -d) (docs/betrieb/service-auth.md)
- `SERVICE_KEY_LABELS`: scripts/secrets/add-service-keys.sh .env --rotate labels; dann --promote labels; dann --retire labels (je docker compose up -d) (docs/betrieb/service-auth.md)
- `SERVICE_KEY_LOOKUP`: scripts/secrets/add-service-keys.sh .env --rotate lookup; dann --promote lookup; dann --retire lookup (je docker compose up -d) (docs/betrieb/service-auth.md)
- `SERVICE_KEY_PASS`: scripts/secrets/add-service-keys.sh .env --rotate pass; dann --promote pass; dann --retire pass (je docker compose up -d) (docs/betrieb/service-auth.md)
- `SERVICE_KEY_PORTAL`: scripts/secrets/add-service-keys.sh .env --rotate portal; dann --promote portal; dann --retire portal (je docker compose up -d) (docs/betrieb/service-auth.md)
- `SERVICE_KEY_PROFILE`: scripts/secrets/add-service-keys.sh .env --rotate profile; dann --promote profile; dann --retire profile (je docker compose up -d) (docs/betrieb/service-auth.md)
- `SERVICE_KEY_RUNBOOKS`: scripts/secrets/add-service-keys.sh .env --rotate runbooks; dann --promote runbooks; dann --retire runbooks (je docker compose up -d) (docs/betrieb/service-auth.md)
- `SERVICE_KEY_SETTINGS`: scripts/secrets/add-service-keys.sh .env --rotate settings; dann --promote settings; dann --retire settings (je docker compose up -d) (docs/betrieb/service-auth.md)
- `SERVICE_KEY_SHARE`: scripts/secrets/add-service-keys.sh .env --rotate share; dann --promote share; dann --retire share (je docker compose up -d) (docs/betrieb/service-auth.md)
- `SERVICE_KEY_SITES`: scripts/secrets/add-service-keys.sh .env --rotate sites; dann --promote sites; dann --retire sites (je docker compose up -d) (docs/betrieb/service-auth.md)
- `SERVICE_KEY_SPEAK`: scripts/secrets/add-service-keys.sh .env --rotate speak; dann --promote speak; dann --retire speak (je docker compose up -d) (docs/betrieb/service-auth.md)
- `SERVICE_KEY_STATUS`: scripts/secrets/add-service-keys.sh .env --rotate status; dann --promote status; dann --retire status (je docker compose up -d) (docs/betrieb/service-auth.md)
- `SERVICE_KEY_TICKETS`: scripts/secrets/add-service-keys.sh .env --rotate tickets; dann --promote tickets; dann --retire tickets (je docker compose up -d) (docs/betrieb/service-auth.md)
- `SETTINGS_ENCRYPTION_KEY`: Backup; alten Wert nach SETTINGS_ENCRYPTION_KEYS_RETIRED verschieben, neuen mit openssl rand -hex 32 setzen; docker compose up -d settings (schlüsselt beim Start um); Log und Oberfläche prüfen; alten Schlüssel nach 14 Tagen aus _RETIRED entfernen. Danach rotation-log.sh SETTINGS_ENCRYPTION_KEY. (docs/betrieb/schluesselrotation.md)
- `SETTINGS_ENCRYPTION_KEYS_RETIRED`: Wird nicht rotiert: Einträge nach 14 Tagen entfernen (siehe SETTINGS_ENCRYPTION_KEY). (docs/betrieb/schluesselrotation.md)
- `SHARE_SMTP_PASS`: Passwort beim Postfach-Anbieter ändern, in .env eintragen, docker compose up -d share. Danach rotation-log.sh SHARE_SMTP_PASS.
- `SMS_GATEWAY_TOKEN`: Beim SMS-Anbieter neuen Schlüssel erzeugen, in .env eintragen, docker compose up -d doku, in doku unter Benachrichtigungen „Test senden“, alten Schlüssel beim Anbieter widerrufen. Danach rotation-log.sh SMS_GATEWAY_TOKEN.
- `STATUS_SMTP_PASS`: Passwort beim Postfach-Anbieter ändern, in .env eintragen, docker compose up -d status. Danach rotation-log.sh STATUS_SMTP_PASS.
- `TICKETS_IMAP_PASS`: Passwort beim Postfach-Anbieter ändern, in .env eintragen, docker compose up -d tickets. Danach rotation-log.sh TICKETS_IMAP_PASS.
- `TICKETS_MAILBOX_KEY`: Kein Ersatzschlüssel: neuen Wert setzen, docker compose up -d tickets, danach die Passwörter aller Postfächer in tickets neu eingeben. rotation-log.sh TICKETS_MAILBOX_KEY. (docs/module/tickets.md)
- `TICKETS_SMTP_PASS`: Passwort beim Postfach-Anbieter ändern, in .env eintragen, docker compose up -d tickets. Danach rotation-log.sh TICKETS_SMTP_PASS.
- `TICKETS_WEBHOOK_KEY`: Kein Ersatzschlüssel: neuen Wert setzen, docker compose up -d tickets, danach das Geheimnis jedes Webhooks erneuern und beim Empfänger eintragen. rotation-log.sh TICKETS_WEBHOOK_KEY. (docs/module/tickets.md)

Kein Geheimnis (Konfiguration, 60 Schlüssel): `ACME_EMAIL` (Kontaktadresse für Let's Encrypt (Caddy).); `API_ACTION_RATE_MAX` (Handlungen über die öffentliche API (RMM) je Schlüssel und Minute in tickets, Vorgabe 60.); `AUTHENTIK_BOOTSTRAP_EMAIL` (Mailadresse von akadmin beim ersten Start.); `AZURE_SPEECH_REGION` (Region des Azure-Sprachdienstes (speak).); `BRAND_NAME` (Markenname (Whitelabel).); `BRAND_TAGLINE` (Unterzeile der Marke (Whitelabel).); `BRAND_WORDMARK` (Wortmarke im Kopf der Apps (Whitelabel).); `CADDY_DEV_TLS` (Nur Dev-Server ohne öffentliche Erreichbarkeit: local_certs = interne Zertifikate statt Let's Encrypt (docs/betrieb/staging.md). Produktiv und beim Kunden leer.); `DOKU_PGPOOL_CONNECT_TIMEOUT_MS` (Verbindungs-Timeout des Postgres-Pools von doku.); `DOKU_PGPOOL_MAX` (Größe des Postgres-Pools von doku.); `DOMAIN` (Basisdomain des Stacks (Pflicht).); `INCIDENT_ALLOW_HOSTS` (Erlaubte Hosts für Vorfall-Abrufe in doku.); `M365_DEMO` (Demo-Modus des M365-Imports in settings.); `REMOTE_MESH_CONSENT` (MeshCentral-Gerätegruppe „mit Zustimmung“ (von remote-setup.sh angelegt).); `REMOTE_MESH_UNATTENDED` (MeshCentral-Gerätegruppe „ohne Rückfrage“ (von remote-setup.sh angelegt).); `REMOTE_WEBRTC` (WebRTC in MeshCentral an/aus.); `RMM_DEVICE_EVENTS_DAYS` (Aufbewahrung der Geräte-Ereignisse (Timeline) in doku (Tage, 90–3650, Vorgabe 400).); `RMM_METRICS_DAILY_DAYS` (Aufbewahrung der Tageswerte der RMM-Metriken (Tage).); `RMM_METRICS_HOURLY_DAYS` (Aufbewahrung der Stundenwerte der RMM-Metriken (Tage).); `RMM_METRICS_RAW_DAYS` (Aufbewahrung der Rohwerte der RMM-Metriken (Tage).); `SCOPE_ENFORCE` (Kundenkreis für alle Apps: off, log oder on; leer = off (docs/betrieb/kundenkreis.md).); `SCOPE_ENFORCE_CUSTOMERS` (Kundenkreis nur für customers, übersteuert SCOPE_ENFORCE (Notbremse je App).); `SCOPE_ENFORCE_DOKU` (Kundenkreis nur für doku, übersteuert SCOPE_ENFORCE (Notbremse je App).); `SCOPE_ENFORCE_EMERGENCY` (Kundenkreis nur für emergency, übersteuert SCOPE_ENFORCE (Notbremse je App).); `SCOPE_ENFORCE_GO` (Kundenkreis nur für go, übersteuert SCOPE_ENFORCE (Notbremse je App).); `SCOPE_ENFORCE_KNOW` (Kundenkreis nur für know, übersteuert SCOPE_ENFORCE (Notbremse je App).); `SCOPE_ENFORCE_LABELS` (Kundenkreis nur für labels, übersteuert SCOPE_ENFORCE (Notbremse je App).); `SCOPE_ENFORCE_LOOKUP` (Kundenkreis nur für lookup, übersteuert SCOPE_ENFORCE (Notbremse je App).); `SCOPE_ENFORCE_RUNBOOKS` (Kundenkreis nur für runbooks, übersteuert SCOPE_ENFORCE (Notbremse je App).); `SCOPE_ENFORCE_SETTINGS` (Kundenkreis nur für settings, übersteuert SCOPE_ENFORCE (Notbremse je App).); `SCOPE_ENFORCE_SHARE` (Kundenkreis nur für share, übersteuert SCOPE_ENFORCE (Notbremse je App).); `SCOPE_ENFORCE_SPEAK` (Kundenkreis nur für speak, übersteuert SCOPE_ENFORCE (Notbremse je App).); `SCOPE_ENFORCE_STATUS` (Kundenkreis nur für status, übersteuert SCOPE_ENFORCE (Notbremse je App).); `SCOPE_ENFORCE_TICKETS` (Kundenkreis nur für tickets, übersteuert SCOPE_ENFORCE (Notbremse je App).); `SCOPE_REMOTE` (Fernsteuerung für Konten mit Kundenbeschränkung (doku): off oder on; leer = off (gesperrt).); `SECURITY_CONTACT` (Sicherheitskontakt (security.txt) im Kundenportal.); `SERVICE_PUBKEYS` (Öffentliche Ed25519-Schlüssel aller Apps (app:<base64>,…); kein Geheimnis, von add-service-keys.sh gebaut.); `SHARE_SMTP_FROM` (Absender der Freigabe-Mails (share).); `SHARE_SMTP_HOST` (SMTP-Server für share.); `SHARE_SMTP_PORT` (SMTP-Port für share.); `SHARE_SMTP_SECURE` (TLS für SMTP in share.); `SHARE_SMTP_USER` (SMTP-Benutzer für share.); `SMS_DAILY_CAP` (Höchstzahl SMS-Zustellungen je Benachrichtigungsregel und Tag in doku, Vorgabe 50.); `SMS_GATEWAY_FORMAT` (Kopfzeile des SMS-Gateways: json (Authorization: Bearer, Vorgabe) oder seven (X-Api-Key).); `SMS_GATEWAY_FROM` (Absenderkennung der SMS (höchstens 11 Zeichen), optional.); `SMS_GATEWAY_URL` (https-Adresse des SMS-Gateways (doku); leer = SMS-Kanal nicht eingerichtet. Schlüssel nie in die Query, sondern in SMS_GATEWAY_TOKEN.); `STATUS_SMTP_ALLOW_PLAIN` (Unverschlüsselten SMTP in status erlauben.); `STATUS_SMTP_FROM` (Absender der Monitoring-Mails.); `STATUS_SMTP_HOST` (SMTP-Server für status.); `STATUS_SMTP_PORT` (SMTP-Port für status.); `STATUS_SMTP_USER` (SMTP-Benutzer für status.); `TICKETS_IMAP_FOLDER` (IMAP-Ordner des Service-Desk-Postfachs.); `TICKETS_IMAP_HOST` (IMAP-Server des Service Desk.); `TICKETS_IMAP_PORT` (IMAP-Port des Service Desk.); `TICKETS_IMAP_SECURE` (TLS für IMAP im Service Desk.); `TICKETS_IMAP_USER` (IMAP-Benutzer des Service Desk.); `TICKETS_SMTP_FROM` (Absender der Service-Desk-Mails.); `TICKETS_SMTP_HOST` (SMTP-Server des Service Desk.); `TICKETS_SMTP_PORT` (SMTP-Port des Service Desk.); `TICKETS_SMTP_USER` (SMTP-Benutzer des Service Desk.).
<!-- manifest:end -->
