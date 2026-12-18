# Dienst-zu-Dienst-Auth mit signierten Kurzzeit-Tokens

Stand 2026-10-01 (Paket service-auth), strikt seit 2026-11-18 (vf-w2-h), nur noch Tokens seit 2026-11-19 (vf-w3b-auth). Betrifft alle Aufrufe der Apps untereinander im Docker-Netz
(`/api/internal/*`, doku `/metrics`). Nicht betroffen: Nutzer-Anmeldung (Authentik-Header), die
App-Sperre Caddy → App (`<APP>_INTERNAL_SECRET`), Caddy → customers (`CUSTOMERS_UI_SECRET`), RMM-Agent.

## Wie es funktioniert

- Jede App hat ein eigenes **Ed25519-Paar**. Der private Schlüssel `SERVICE_KEY_<APP>` (base64 PKCS8-DER)
  steht nur in der Umgebung dieser App, die öffentlichen Schlüssel aller Apps in `SERVICE_PUBKEYS`
  (`app:<base64 SPKI-DER>,…`) in jeder App. Für `sites` (Dienst `sites-gateway`) heißt er `SERVICE_KEY_SITES`.
- Je Aufruf signiert der Absender ein Token `v1.<payload>.<signatur>` mit `{iss, aud, iat, exp, jti}`,
  höchstens 5 Minuten gültig, nur einmal verwendbar, und schickt es als `X-Service-Token`.
- Der Empfänger prüft Signatur, Ziel (`aud` = er selbst), Zeit (30 s Toleranz) und Wiederholung und
  ob der Absender (`iss`) diesen Pfad aufrufen darf (Allowlist je Route, z. B.
  `settings/lib/internal-callers.js`, `customers/lib/caller-auth.js`). Nutzer-Kopfzeilen
  (`X-Console-Actor/-Groups`, `X-Doku-Actor`) gelten nur vom legitimen Absender (doku nimmt `X-Console-Groups` für die Gerätekarte der Ticketakte,
  `GET /api/internal/devices/:key/brief`, nur von tickets an, sonst nur vom Kundenstamm).
- doku `/api/internal/portal/devices[/:ref]` (Gerätesicht im Kundenportal) nimmt NUR ein Token von portal an und
  zusätzlich den von customers signierten `X-Portal-Context` mit Abschnitt `devices` (`PORTAL_CONTEXT_SECRET` in doku).
- doku `/api/internal/rmm/api/*` (öffentliche API, RMM-Teil, Paket api-rmm) nimmt NUR ein Token von
  tickets an, weil der Aufrufer dort den handelnden Nutzer (`X-Api-Actor`) nennt. Fehlt `SERVICE_KEY_TICKETS`, antworten die
  RMM-Routen der öffentlichen API mit `503 upstream_unavailable`.
- settings `GET /api/internal/company/portal-public` (nur Name, Telefon, E-Mail, Impressum, Datenschutz der Firma)
  nimmt Tokens von portal (Fuß des Kundenportals), **share → settings** und **pass → settings** an (Ausweg der
  Abrufseiten „Link nicht mehr gültig“, `@emha/stack-core/customer-exit`, Design-Welle 4). Fehlt `SERVICE_KEY_SHARE`
  bzw. `SERVICE_KEY_PASS` oder `SERVICE_PUBKEYS`, zeigt die Seite still nur den Hinweissatz, ohne Kontaktdaten.
- Code: `packages/stack-core/service-auth.js`, in den Apps `require("@emha/stack-core/service-auth")`
  (keine Kopien mehr seit M1, 2026-11-19; Wächter `scripts/test/service-auth-env.test.js`). Nur `node:crypto`, kein Token-Dienst.

## Einrichten (einmalig, nach dem Ausrollen des Codes)

```sh
cd /opt/stack
scripts/backup.sh                         # sichert auch .env
scripts/secrets/add-customers-secrets.sh  # CUSTOMERS_UI_SECRET (App-Sperre der customers-Oberfläche), falls noch nicht da
scripts/secrets/add-service-keys.sh       # ergänzt fehlende SERVICE_KEY_<APP>, baut SERVICE_PUBKEYS; gibt nur Namen aus
docker compose up -d                      # ALLE Dienste neu erzeugen (jeder braucht SERVICE_PUBKEYS)
docker compose logs --since 10m | grep -E 'service-auth \(.*\): SERVICE_(KEY_|PUBKEYS)|kein gültiger Ed25519|in SERVICE_PUBKEYS ist ungültig'   # muss leer sein
```

Das Skript ist idempotent (vorhandene Schlüssel bleiben) und nutzt `node` vom Host oder, falls es
keins gibt, `node:24-alpine` ohne Netz. Neue Installationen bekommen die Schlüssel von `install.sh`.

## Nur Tokens (seit 2026-11-19)

Verlauf: bis 2026-11-18 Übergang mit dem Schalter `SERVICE_AUTH_STRICT=1` (in Prod seit 02./05.10. an,
bis 18.11. ohne einen einzigen Rückfall in den Logs); seit 2026-11-18 strikt ohne Schalter (Paket
vf-w2-h); seit 2026-11-19 sind die alten Dienst-Geheimnisse ganz entfernt (Paket vf-w3b-auth).

- Ein **Empfänger** nimmt auf Dienst-Routen NUR ein gültiges Token eines erlaubten Absenders an.
  Kein oder ungültiges Token → 401 (bzw. der Ablehnungsstatus der Route, oft 404), fremder Absender
  → 403. `X-Internal-Auth` mit einem Dienst-Geheimnis öffnet nichts mehr — kein Code prüft es noch.
- Ein **Absender** schickt NUR `X-Service-Token`. `serviceHeaders`/`serviceFetch` und der
  customers-caller-Wrapper entfernen `X-Internal-Auth`, `X-Stack-Caller` und `X-Origin-App`, auch
  wenn eine Aufrufstelle sie selbst setzt.
- **Ohne eigenen Schlüssel** geht nichts: die Aufrufstellen prüfen `serviceAuth.canCall(<ziel>)` (eigener
  gültiger `SERVICE_KEY_<APP>`, Ziel in `SERVICE_PUBKEYS`, nicht in `SERVICE_OFF`) statt früher „Geheimnis gesetzt?" und schalten die jeweilige
  Anbindung ab (Kundenstamm-Abgleich, Mail über settings, Alarm → Ticket …). Beim Start warnt die
  App (`… fehlt — Dienstaufrufe von und zu dieser App schlagen fehl`). In Prod darf das nie erscheinen.
- Tests richten Schlüssel mit `@emha/stack-core/service-auth-testkit` ein (`install(app)`,
  `headers(iss, aud)`).

Entfernt (compose, `.env.example`, Installer, Manifest): `CUSTOMERS_INTERNAL_SECRET`,
`CUSTOMERS_SECRET_<APP>` (13), `CUSTOMERS_CALLER_SECRET`, `SETTINGS_INTERNAL_SECRET`,
`SETTINGS_PERMS_SECRET`, `PERMS_READ_SECRET`, `PORTAL_API_SECRET`, `PORTAL_ADMIN_SECRET`,
`PORTAL_AUDIT_SECRET`, `PORTAL_INVITE_SECRET`, `PORTAL_NOTIFY_SECRET`, `TICKETS_ALERTS_SECRET`,
`TICKETS_INBOUND_SECRET`, `TICKETS_RUNBOOKS_SECRET`, `CONTACT_SCRUB_SECRET`,
`EMERGENCY_INCIDENT_SECRET`, `M365_SYNC_SECRET`, `BILLING_PUSH_SECRET`. Zeilen dazu in einer
bestehenden `.env` sind wirkungslos und können weg.

**Bleibt dauerhaft** (kein Teil davon): die App-Sperre Caddy → App (`X-Internal-Auth` mit
`<APP>_INTERNAL_SECRET`; bei customers `CUSTOMERS_UI_SECRET` — jetzt Pflicht, kein Rückfall mehr;
bei settings `SETTINGS_PROXY_SECRET`; dazu `CONSOLE_PROXY_SECRET`) und `PORTAL_CONTEXT_SECRET`
(signierter Portal-Kontext, keine Dienst-Auth). Caddy kann keine Ed25519-Tokens signieren, und ohne
die Sperre könnte jeder Nachbarcontainer im Netz `edge` mit selbst gesetzten `X-Authentik-*`-Kopfzeilen
als beliebiger Nutzer auftreten.

Prüfen nach dem Ausrollen:

```sh
docker compose logs --since 30m | grep 'service-auth' | grep -v 'eingerichtet — Dienst-Routen nur per Token'   # muss leer sein
```

## Rotation eines Schlüssels

Ohne Ausfall in drei Schritten, jeweils mit `docker compose up -d` (alle Dienste) dazwischen:

```sh
scripts/secrets/add-service-keys.sh .env --rotate doku    # neues Paar als SERVICE_KEY_DOKU_NEXT; öffentlich schon gültig
docker compose up -d
scripts/secrets/add-service-keys.sh .env --promote doku   # NEXT wird aktiv, das alte bleibt als _OLD öffentlich gültig
docker compose up -d
scripts/secrets/add-service-keys.sh .env --retire doku    # _OLD entfernen, SERVICE_PUBKEYS ohne den alten Schlüssel
docker compose up -d
```

Neu erzeugte Schlüssel und `--promote` landen im Rotationsprotokoll neben der `.env`
(`secrets-rotation/rotation.log`, Einstellungen → System, `docs/betrieb/secrets.md`); `--rotate` allein noch nicht.

`SERVICE_PUBKEYS` darf eine App mehrfach enthalten; der Empfänger nimmt jeden ihrer Schlüssel. Bei
Verdacht auf einen kompromittierten Schlüssel: `--rotate`, `--promote` und `--retire` direkt
hintereinander (kurze Fehler während der Neuerzeugung möglich — es gibt keinen Rückfall auf das alte Geheimnis mehr).
