# Dienst-zu-Dienst-Auth mit signierten Kurzzeit-Tokens

Stand 2026-10-01 (Paket service-auth). Betrifft alle Aufrufe der Apps untereinander im Docker-Netz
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
- Code: `lib/service-auth.js` (kanonisch `customers/client/service-auth.js`, byte-identische Kopien,
  Wächter `scripts/test/service-auth-env.test.js`). Nur `node:crypto`, kein Token-Dienst.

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

## Übergang

Bis `SERVICE_AUTH_STRICT=1` gesetzt ist, schicken Absender zusätzlich das bisherige Geheimnis
(`X-Internal-Auth`, z. B. `CUSTOMERS_INTERNAL_SECRET`, `TICKETS_ALERTS_SECRET`) und ihren Namen.
Empfänger nehmen ein gültiges Token, sonst das alte Geheimnis und protokollieren
`service-auth: legacy akzeptiert (würde ablehnen) <ip> <pfad>` (je Pfad höchstens alle 10 Minuten).
Ein gültiges Token eines nicht erlaubten Absenders erzeugt `… steht nicht in der Allowlist … (würde
ablehnen)` und fällt auf das alte Geheimnis zurück. Fehlt einer App ihr `SERVICE_KEY_<APP>`, schickt
sie nur die alten Header und prüft nur alt (Warnung beim Start) — ein Promote vor dem Skript ist
also harmlos. Ausnahme: status liest doku `/metrics` im Übergang mit `CUSTOMERS_INTERNAL_SECRET`;
`DOKU_INTERNAL_SECRET` steht nicht mehr im status-Container.

## Strict schalten

1. Nach dem Einrichten einige Stunden (mindestens ein Tageslauf: Abgleich, Berichte, Fristen)
   die Logs prüfen: `docker compose logs --since 24h | grep 'service-auth:'`. Es dürfen keine Zeilen
   `legacy akzeptiert` und `nicht in der Allowlist` mehr kommen — jede nennt Pfad und Absender.
2. `SERVICE_AUTH_STRICT=1` in `.env`, dann `docker compose up -d`.
3. Danach lehnen die Empfänger den alten Weg ab (`service-auth: legacy abgelehnt <iss?> <pfad>`,
   Antwort wie bei einem falschen Geheimnis: 401/403/404 je Route). Die App-Sperre (Caddy) bleibt
   unverändert. Strict wirkt nur in Apps mit eigenem Schlüssel und gesetztem `SERVICE_PUBKEYS`.
4. Zurück: Zeile auf `SERVICE_AUTH_STRICT=` und erneut `docker compose up -d`.

Die alten Geheimnisse bleiben bis zu einem eigenen Rückbau-Paket in `.env` und compose (die Absender
schicken sie mit; manche Aufrufstellen prüfen noch, ob sie gesetzt sind).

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
hintereinander (kurze Fehler während der Neuerzeugung möglich, im Übergang fängt sie das alte Geheimnis ab).
