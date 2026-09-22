# Einstellungen – Teil A: settings-Kern + Infrastruktur (2026-09-23)

Vertrag: `docs/superpowers/specs/2026-09-23-einstellungen-design.md`, Abschnitte 1–5, 7, 8 (A).
Nichts gepusht, nichts deployt, kein Serverzugriff. B (Benutzer & Rechte) und C (App-Anbindung)
sind eingemergt und verdrahtet.

## Was gebaut ist

| Bereich | Dateien |
|---|---|
| Dienst | `settings/server.js`, `Dockerfile` (npm ci --omit=dev, COPY lib/client/routes/public), `seed-demo.js` (nur Firmendaten, keine Geheimnisse), `package.json` + Lock |
| Speicher | `lib/db.js` (SQLite in `settings_data`: kv, notification_prefs, notification_defaults, notify_dedupe, audit) |
| Geheimnisse | `lib/crypto.js` AES-256-GCM, `SETTINGS_ENCRYPTION_KEY` (64 Hex), IV je Wert, AAD = Feldname (`smtp.password`, `imap.password`, `m365.clientSecret`) |
| Validierung | `lib/validate.js` — eigener, ablehnender Schritt für Unternehmen, Konnektor, Versand, notify |
| Konnektor | `lib/connector.js` (laden/speichern, Status, Versand 30 s, Test), `lib/smtp.js` (nodemailer + imapflow), `lib/graph.js` (Client-Credentials, Token-Cache, sendMail **im MIME-Format**, Posteingang ungelesen → `$value` → `isRead`) |
| Benachrichtigungen | `lib/events.js` (Katalog, eine Quelle), `lib/notify.js` (Auflösung, Prefs > Vorgabe > Katalog, Selbstausschluss, Dedupe 1 h, > 5 Empfänger → 202 + Hintergrund) |
| Eingang Service Desk | `lib/inbound.js` (60-s-Takt, Vertrag 5.5 + `headers`, 2xx/4xx gelesen, 5xx/401/403/404 ungelesen + Abbruch, Sperre über `GET tickets/api/internal/mail/inbound`) |
| Verzeichnis | `lib/directory.js` — nur Adapter über B's `lib/authentik` (`findByUsername`, `usersInGroup`, `isSuperuser`), kein zweiter Client |
| Protokoll | `lib/audit.js` — `audit(req, {…})` oder `audit({actor, …})`, Geheimnis-Schlüssel werden zu „(gesetzt)“ |
| Client | `settings/client/stack-mail.js` = C's Fassung (byteidentisch in tickets/status/share/doku), Drift-Test `test/client-copies.test.js` (alle vier Pflicht) |
| Oberfläche | `public/index.html`, `app.js`, `styles.css` — Reiter Mein Konto · Unternehmen · E-Mail · Benutzer & Rechte · Protokoll; lädt `users.js` (B) nach, sonst leerer Zustand |

## Entscheidungen / Abweichungen vom Vertrag

- **Graph sendet MIME statt JSON**: nur so bleiben `In-Reply-To`/`References` erhalten (JSON erlaubt
  nur X-Header). Folge: Graph-Grenze 4 MB je Anfrage → Nachrichten über ~3 MB (inkl. Anhänge) lehnt
  settings mit Klartext ab (502). SMTP hat die volle 10-MB-Grenze. Größere M365-Anhänge bräuchten
  Upload-Sessions (nicht gebaut).
- **Provider/Application/Outpost stehen in `dashboard-forward-auth.yaml`**, nicht in
  `access-control.yaml` (dort nur Policy + Binding): alle Provider und die Outpost-Liste leben dort.
  Keine Gruppe `tool-settings` — sie erschiene sonst als wirkungsloser Schalter in der Rechte-Matrix.
- `customers/lib/console/modules.js` um `settings` ergänzt (Pflicht, sonst rot in
  `console-modules.test.js`). `docs/betrieb/installation.md` Modultabelle ergänzt.
- 202 von notify: `{accepted, queued:true, recipients, sent:0, skipped}`.
- Eingangssperre: settings fragt tickets (`accepting/reason`); `TICKETS_IMAP_HOST` in settings'
  eigener Umgebung sperrt zusätzlich (nicht gesetzt in Compose).
- 401/403/404 von tickets beim Eingang = Secret-/Einrichtungsfehler → Mail bleibt ungelesen (sonst
  gingen bei vertauschtem Secret alle Mails verloren).
- **Zwei getrennte Geheimnisse** (Nachtrag auf Wunsch des Orchestrators): `SETTINGS_INTERNAL_SECRET`
  öffnet ausschließlich `/api/internal/*` (App-Backends), `SETTINGS_PROXY_SECRET` ausschließlich die
  Oberfläche (nur Caddy + settings kennen es). Jedes Secret wird im anderen Bereich abgelehnt, der
  Pfadvergleich ist unabhängig von Groß-/Kleinschreibung (Express routet case-insensitiv). Damit kann
  kein Nachbarcontainer mit gefälschten `X-Authentik-*`-Headern Admin spielen. Caddy kennt das interne
  Secret nicht mehr. Tests für beide Richtungen in `test/api.test.js`.
- Dashboard-Kachel für Einstellungen bewusst nicht angelegt (nicht in der Dateihoheit; erreichbar
  über Kontomenü und Werkzeugmenü).

## Nachträge aus dem Sicherheitsreview (2026-09-23)

1. **Geheimnis an den Server gebunden:** Ändern sich Host, Port, Benutzer oder Sicherheit (SMTP,
   IMAP) bzw. Tenant-/Client-ID (M365), wird das gespeicherte Passwort/Secret verworfen und muss
   neu eingegeben werden (`takeSecret()` in `lib/validate.js`). Server, die auf einen Dienst dieses
   Stacks, localhost, 127/8, 0.0.0.0, ::1 oder Link-Local (169.254/16, fe80::/10) zeigen, lehnt die
   Validierung ab; LAN-Adressen und einteilige Namen außerhalb der Dienstliste bleiben erlaubt.
2. **`TICKETS_INBOUND_SECRET`** (nur settings + tickets) für den Mail-Eingang statt
   `SETTINGS_INTERNAL_SECRET` (tickets/server.js und Test angepasst). **Mengenbremse**
   `lib/ratelimit.js`: je App 60/min und gesamt 300/min auf `/api/internal/mail/send` und
   `/api/internal/notify`, sonst 429 mit Klartext und `Retry-After`. Höchstens 20 Empfänger je
   Versand (An + Cc).
3. **CSRF:** Ändernde Anfragen auf die Oberfläche (inkl. `/api/users`) nur mit
   `Sec-Fetch-Site: same-origin`, ersatzweise `Origin` = eigener Host; sonst 403.
4. **Admin nur über die frische Authentik-Auskunft** `isSuperuser` (Cache 60 s in lib/authentik),
   nicht mehr über `X-Authentik-Groups`.
5. **„Giftige" Mail:** Fehlversuche (5xx außer 503) je Nachricht in `inbound_failures`; nach 3
   Versuchen bleibt sie ungelesen im Postfach, wird protokolliert (`mail.inbound.poison`) und
   künftig übersprungen, ohne neuen Mails das Abrufkontingent wegzunehmen.
- P3: Dedupe wird vor dem Versand reserviert (bei Fehlschlag freigegeben); IMAP ohne TLS nur mit
  Pflicht-Häkchen; GCM mit `authTagLength: 16`; Graph liest die Größe über PR_MESSAGE_SIZE
  (`Integer 0x0E08`, message v1.0 hat kein `size`) und lädt Riesenmails nicht.

## Infrastruktur (Dateihoheit A)

- `docker-compose.yml`: Dienst `settings` (Netz `web`, erreicht `authentik-server:9000` und
  `tickets:3000`), Volume `settings_data`; `SETTINGS_INTERNAL_SECRET` + `SETTINGS_URL` für
  tickets/status/share/**doku**, Caddy-Env; `AUTHENTIK_SETTINGS_TOKEN: ${…:-}` im Anker
  `authentik-env` (Server + Worker).
- `caddy/Caddyfile`: Host `settings.{$DOMAIN}` (shared_assets, console_api, `/api/internal/*` → 404,
  sso_app); `caddy/extra/emha-staging-edge.Caddyfile`: `settings.staging.emha.app` in der Hostliste.
- `.env.example`, `scripts/install/lib.sh` (ENV_PFLICHT + ENV_SECRET_HEX: alle drei neuen Variablen),
  `scripts/backup-scope.sh` (`settings_data`), `scripts/ci.sh` (Tests, Drift-Test in
  „Modulübergreifende Tests", Build-Liste), `scripts/demo/seed-all.sh`.
- `shared/app-shell.js`: Werkzeugmenü „Einstellungen"; Kontomenü-Zeile in tickets/doku/customers/know
  (settings hat sie selbst).

## Prüfung

- `settings`: 92 Tests grün unter Node 22.20 (inkl. 30 von B): Verschlüsselung (Rundlauf, falscher
  Schlüssel, AAD, Manipulation), Validierung, notify (Gruppen, Prefs, Selbstausschluss, Dedupe,
  202), Graph-/SMTP-/IMAP-Adapter gegen Attrappen (Token-Cache, 401-Retry, MIME, fehlende Rollen),
  Eingang 2xx/4xx/5xx/Sperre/Schleifenschutz, Client, Seed, API-Rechte (403, Superuser).
- `customers`: 190 Tests grün (Modulliste); Modulübergreifende Tests grün.
- Oberfläche lokal über dev-proxy (3510/8510, B's Authentik-Attrappe auf 3511): hell und dunkel,
  1280 und 390 px ohne horizontales Scrollen; Validierungsfehler am Feld, Passwort nie im DOM,
  Verbindungstest zeigt Klartextfehler, Protokoll mit vorher/nachher, Benutzer-Reiter von B lädt.
  notify gegen die Attrappe: Gruppe → Nutzer → Adresse, inaktiv und Selbstausschluss korrekt.
- Kein Docker lokal: `caddy validate`, `docker compose config` und Image-Build laufen erst in der CI.
  YAML von Compose/Blueprints per PyYAML geparst, Shell-Skripte per `bash -n`.
- `code-simplifier`/`code-review` nicht als eigene Agenten gelaufen — beim Merge nachholen.

## Für den Orchestrator auf dem Server

1. `.env` Staging **und** Produktion (nie lesen, nur anhängen), je eigene Werte:
   `grep -q '^SETTINGS_INTERNAL_SECRET=' .env || echo "SETTINGS_INTERNAL_SECRET=$(openssl rand -hex 32)" >> .env`,
   ebenso `SETTINGS_PROXY_SECRET`, `TICKETS_INBOUND_SECRET`, `SETTINGS_ENCRYPTION_KEY` und `AUTHENTIK_SETTINGS_TOKEN`.
   Lokal (dev-proxy): settings mit `SETTINGS_PROXY_SECRET=dev-secret` starten, der Proxy schickt
   `INTERNAL_SECRET` (Vorgabe `dev-secret`).
2. Deploy (baut `settings`, startet tickets/status/share/doku/caddy/authentik-server+worker mit neuer
   Umgebung neu). Caddy nach Caddyfile-Änderung **neu starten**, nicht nur reload (Bauregel 9);
   Staging-Kante (Prod-Caddy) ebenfalls.
3. Blueprints anwenden (Staging von Hand): `dashboard-forward-auth.yaml`, `access-control.yaml`,
   `settings-service-account.yaml` (B). Danach im Outpost prüfen, dass `settings-provider`
   enthalten ist; ProxyProvider-Felder gegen `customers-provider` diffen.
4. Live prüfen: `https://settings.<domain>` im frischen Browser (SSO-Login, Auth-Logs), Nicht-Admin
   sieht nur „Mein Konto"; `https://settings.<domain>/api/internal/mail/status` → 404 von außen;
   `docker compose exec tickets wget -qO- --header "X-Internal-Auth: …" http://settings:3000/api/internal/mail/status`.
5. Konnektor einrichten und „Verbindung testen" + „Testmail an mich" (SMTP und/oder M365). Für
   den zentralen Eingang: bei tickets `TICKETS_IMAP_*` leer lassen (sonst „durch Umgebung belegt").
6. Backup: `scripts/backup-scope-check.sh` sieht das neue Volume `settings_data`.
