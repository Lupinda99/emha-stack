# Dienst-zu-Dienst-Auth mit signierten Kurzzeit-Tokens

Stand 2026-10-01 (Paket service-auth), strikt als Standard seit 2026-11-18 (Paket vf-w2-h). Betrifft alle Aufrufe der Apps untereinander im Docker-Netz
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
- **Ohne Übergang:** doku `/api/internal/rmm/api/*` (öffentliche API, RMM-Teil, Paket api-rmm) nimmt
  NUR ein Token von tickets an — kein altes Geheimnis, auch nicht vor `SERVICE_AUTH_STRICT=1`, weil der
  Aufrufer dort den handelnden Nutzer (`X-Api-Actor`) nennt. Fehlt `SERVICE_KEY_TICKETS`, antworten die
  RMM-Routen der öffentlichen API mit `503 upstream_unavailable`.
- Code: `packages/stack-core/service-auth.js`, in den Apps `require("@emha/stack-core/service-auth")`
  (keine Kopien mehr seit M1, 2026-11-19; Wächter `scripts/test/service-auth-env.test.js`). Nur `node:crypto`, kein Token-Dienst.

## Einrichten (einmalig, nach dem Ausrollen des Codes)

```sh
cd /opt/stack
scripts/backup.sh                         # sichert auch .env
scripts/secrets/add-customers-secrets.sh  # Welle A: CUSTOMERS_SECRET_PASS (ohne bleiben pass-Ereignisse aus)
scripts/secrets/add-service-keys.sh       # ergänzt fehlende SERVICE_KEY_<APP>, baut SERVICE_PUBKEYS; gibt nur Namen aus
docker compose up -d                      # ALLE Dienste neu erzeugen (jeder braucht SERVICE_PUBKEYS)
docker compose logs --since 10m | grep -E 'service-auth \(.*\): SERVICE_(KEY_|PUBKEYS)|kein gültiger Ed25519|in SERVICE_PUBKEYS ist ungültig'   # muss leer sein
```

Das Skript ist idempotent (vorhandene Schlüssel bleiben) und nutzt `node` vom Host oder, falls es
keins gibt, `node:24-alpine` ohne Netz. Neue Installationen bekommen die Schlüssel von `install.sh`.

## Strikt ist Standard (seit 2026-11-18)

Bis 2026-11-18 gab es einen Übergang mit dem Schalter `SERVICE_AUTH_STRICT=1`. In Prod war er seit
dem 02./05.10. an; die Logs aller 17 Apps zeigten bis zum 18.11. keine einzige Zeile
`legacy abgelehnt`, `Token abgelehnt` oder `nicht in der Allowlist`. Seitdem (Paket vf-w2-h):

- Ein **Empfänger mit eigenem Schlüssel und `SERVICE_PUBKEYS`** nimmt auf Dienst-Routen nur noch
  Tokens an. Das alte Geheimnis wird abgelehnt (`service-auth: legacy abgelehnt <iss?> <pfad>`,
  Antwort wie bei einem falschen Geheimnis: 401/403/404 je Route). Ein Token eines nicht erlaubten
  Absenders → 403 bzw. der Ablehnungsstatus der Route.
- Ein **Absender mit eigenem Schlüssel** schickt nur noch `X-Service-Token` — kein
  `X-Internal-Auth`, kein `X-Stack-Caller`/`X-Origin-App`. Auch ein Geheimnis, das eine Aufrufstelle
  selbst in die Header legt, entfernt der customers-caller-Wrapper, sobald ein Token mitgeht.
- **Ohne eingerichtete Schlüssel** (lokale Entwicklung, Unit-Tests) sendet und prüft eine App wie
  früher das alte Geheimnis und warnt beim Start (`… fehlt — sende nur die alten Header …`). In Prod
  darf diese Warnung nie erscheinen.
- `SERVICE_AUTH_STRICT` wird nicht mehr gelesen; compose, `.env.example`, Installer und Manifest
  kennen ihn nicht mehr. Die Zeile in einer bestehenden `.env` ist wirkungslos und kann weg.

Die App-Sperre (Caddy → App, `X-Internal-Auth` mit `<APP>_INTERNAL_SECRET` bzw.
`CUSTOMERS_UI_SECRET`/`SETTINGS_PROXY_SECRET`) ist **kein** Teil davon und bleibt dauerhaft: Caddy
kann keine Ed25519-Tokens signieren, und ohne die Sperre könnte jeder Nachbarcontainer im Netz
`edge` mit selbst gesetzten `X-Authentik-*`-Kopfzeilen als beliebiger Nutzer auftreten.

Prüfen nach dem Ausrollen:

```sh
docker compose logs --since 30m | grep 'service-auth' | grep -v 'strikt — alte Geheimnisse'   # muss leer sein
```

Zurück gibt es nicht per Schalter, nur per Rückrollen des Codes (die alten Geheimnisse stehen noch in
`.env` und compose, siehe unten).

## Rückbau der alten Geheimnisse (offen)

Die Dienst-Geheimnisse des alten Wegs öffnen in Prod nichts mehr, stehen aber noch in compose und
`.env`, weil viele Aufrufstellen an ihnen noch erkennen, ob eine Verbindung „eingerichtet" ist
(z. B. `if (!process.env.CUSTOMERS_INTERNAL_SECRET) return`). Betroffen: `CUSTOMERS_INTERNAL_SECRET`,
`SETTINGS_INTERNAL_SECRET`, `TICKETS_ALERTS_SECRET`, `SETTINGS_PERMS_SECRET` (Alias) und die
schmalen Kundenstamm-Geheimnisse `CUSTOMERS_SECRET_<APP>`. Vor dem Streichen müssen diese
Prüfungen auf `serviceAuth.hasOwnKey(<app>)` umgestellt und die Tests auf Tokens umgeschrieben
werden (Inventar im Bericht des Pakets vf-w2-h). Die `<APP>_INTERNAL_SECRET` der App-Sperre
bleiben.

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
