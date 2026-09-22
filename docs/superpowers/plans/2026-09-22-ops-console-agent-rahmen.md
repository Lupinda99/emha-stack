# Rahmen für alle Agenten: EMHA Operations Console (2026-09-22)

Dieser Rahmen gilt für jeden Agenten dieser Runde. Zuerst vollständig lesen, dann den eigenen
Auftrag (Abschnitt „Aufträge" unten bzw. der Prompt).

## Ziel der Runde

Aus 15 guten Werkzeugen unter einem Login wird eine zusammenhängende **Operations Console** für
ein IT-Systemhaus: gemeinsame App-Shell (Navigation, Kundenkontext, Command Palette), Dashboard
als Attention Queue, Kunden-Cockpit als Arbeitszentrum, kontextabhängiger Assistent, saubere
Ereignisbasis, gehärteter Agent-Plan. **Kein visueller Neustart**: IBM Plex Sans, Blau/Grau,
Rasterhintergrund, Light/Dark bleiben. Bestehende Funktionen und Daten bleiben erhalten.

## Repo, Werkzeuge, Grenzen

- Arbeitsbaum: `C:\Users\User\emha-stack`, Branch `feat/ops-console` (von `main`@b1166ac).
  Remote `origin` = Server-Klon `/opt/work/vendor` auf dem VPS. **Agenten pushen nicht, deployen
  nicht, nutzen kein SSH** — das macht der Orchestrator.
- Regeln: `C:\Users\User\.claude\CLAUDE.md` (Bauregeln 1–21) gelten uneingeschränkt. Besonders:
  keine Inline-Scripts, kein `onclick=`, CSP `script-src 'self'`; alle Shared-Assets relativ
  `/shared/…`; keine Hostnamen im Code (`window.stack.url("app")`, `data-link`); keine Emojis als
  Icons, nur Inline-SVG; Status nie nur per Farbe; `:where()` für Basisregeln; UTF-8-Header
  (`headerUtf8`); Internal-Auth-Middleware zuerst; `JSON.stringify` für jsonb.
- Design-Referenz: `shared/design.html` (Komponenten, beide Themes), Tokens `shared/tokens.css`.
- Node lokal ist 24 (kein better-sqlite3-Binding). Portables Node 22 mit Bindings:
  `C:\Users\User\AppData\Local\Temp\claude\C--Users-User\62841d8c-cb3b-4750-a9f4-2abf93cf0d03\scratchpad\node22\node.exe`
  Tests je App: `cd <app> && <node22> --test "test/*.test.js"` (Pfadmuster in Anführungszeichen,
  `node --test test/` löst unter Windows das Verzeichnis als Modul auf). `npm install` NICHT
  ausführen (hängt `allowScripts` an package.json; node_modules liegen schon da, außer know/lookup/
  pass/share/go — dort nur Tests, die ohne Module laufen, oder Test im Container beim Orchestrator).
  Verbindlich ist der CI-Lauf im Node-20-Image auf dem VPS (`scripts/ci.sh`), den der Orchestrator
  auslöst.
- Ports für lokale Dev-Server: jeder Agent bekommt eigene Ports (im Auftrag genannt); Windows
  erlaubt Doppelbindung, fremde Server nie abschießen.
- Dockerfiles kopieren Dateien EINZELN: neue Top-Level-JS-Dateien einer App in die COPY-Zeile
  eintragen, sonst startet der Container nicht. Neue Shared-Dateien liegen unter `shared/` und
  werden vom shared-Container ausgeliefert (kein Build nötig).
- Berichte/Spezifikationen nach `docs/plans/2026-09-22-<thema>.md` bzw.
  `docs/superpowers/specs/2026-09-22-<thema>-design.md`. Deutsch, knapp, mit Dateipfaden.
- Keine Platzhalter, keine Fake-Funktionen, keine Behauptungen über Tests, die nicht liefen.
  Was nicht geht, steht im Bericht als „nicht umgesetzt, weil …".
- **Dateihoheit**: jeder Agent ändert nur die Pfade, die sein Auftrag nennt. Braucht er eine
  Änderung anderswo, schreibt er sie als konkreten Wunsch (Datei, Zeile, Diff-Skizze) in seinen
  Bericht unter „Wünsche an andere Bereiche". Der Orchestrator führt zusammen.
- Keine weiteren Agenten starten (keine Agentenketten). Keine Hooks installieren.

## Ist-Stand in Kurzform (verifiziert 2026-09-22)

- 18 Compose-Dienste; Apps: `customers` (zentraler Kundenstamm, SQLite), `tickets`, `runbooks`,
  `emergency` (SQLite), `doku` (Postgres, 16 Migrationen, echte Kundendaten!, RMM/Agent-API),
  `know` (Postgres), `status`, `lookup`, `share`, `speak`, `convert`, `go`, `labels`, `profile`,
  `sites-admin`, `pass` (statisch), `dashboard` (statisch, Caddy `templates`), `authbrand`,
  `shared` (statischer Container für `/shared/*`).
- Caddy: `caddy/Caddyfile`, Snippets `shared_assets` (öffentlich `/shared/*` → shared:80) und
  `sso_app <upstream> <secret>` (`handle { route { strip_client_identity; outpost; forward_auth;
  reverse_proxy } }`). Jeder App-Host importiert beide. CSP `default-src 'self'`.
- Identität: Caddy forward_auth setzt `X-Authentik-Username|Name|Email|Groups` (Gruppen mit `|`
  getrennt, `admins` = Admin). Apps nutzen `tool-<app>`-Gruppen; die Blueprints binden Policies
  mit Superuser-Bypass; neue Module (customers/tickets/runbooks/emergency/status/labels) haben
  Policy `return True`.
- Kundenstamm: `customers` hält die globale Kunden-ID (`customers.id` uuid, Nummer `K-1001`).
  Jede App hält eine lokale `customers`-Tabelle mit `central_id` (Sync-Bibliothek
  `customers/client/customers-sync.js`, byte-identische Kopien in `<app>/lib/`, Pull 60 s, Merge-
  Remap, Tombstones). Variante B (know/go/lookup/labels): Server-Proxy `/api/customers` +
  Spalte `customer_central_id`. Cockpit: customers ruft je App
  `GET http://<app>:3000/api/internal/customers/:centralId/summary` mit
  `X-Internal-Auth: CUSTOMERS_INTERNAL_SECRET` (Liste `customers/lib/apps.js`). Deep-Links aus dem
  Cockpit: `https://<app>.<domain>/#/…?customer=<centralId>`.
- Shared: `tokens.css` (1781 Zeilen, Komponenten), `theme.js` (Cookie auf Basisdomain),
  `links.js` (`window.stack`), `account-menu.js`, `assistant-widget.js` (FAB, ruft
  `/api/assistant/interpret` der eigenen Origin; Knopf nur, wenn `OPTIONS` `Allow: POST` liefert),
  `tablist.js`, `design.html`.
- Assistent-Backends: doku (`/api/assistant/interpret`, `ASSISTANT_ACTIONS`-Tabelle), tickets
  (Assistent seit 21.09.), know (eigener KI-FAB). Alle über Anthropic API.
- Agent/RMM: `agent/` (C#/.NET 8 Collector 1.1 + Agent 2.0.2, MSI via wixl), `doku/agent-api.js`
  (`/api/agent/v1/enroll|heartbeat|commands|result|metrics|inventory`), `command-state.js`,
  `permissions.js` (`rmm-operator`/`rmm-admin`), Feature-Flags, Quarantäne, Audit v2.
  **Kein Code-Signing** (Zertifikat bestellt, nicht da). Masterplan: `docs/plans/2026-09-16-
  masterplan-rundumschlag.md`, Ist: `docs/current-state.md`, API: `docs/agent-api.openapi.yaml`.
- Tests: `node:test` je App (`<app>/test/`), doku zusätzlich DB-Tests im Container; CI
  `scripts/ci.sh` (Builds + Tests + Caddyfile-Validierung + Migrationsprüfsummen). Migrationen nur
  in doku (`doku/migrations/NNN_*.sql`, angewendete nie ändern, auf Wegwerf-Kopie proben).
- Deploy: `git push` → Staging `deploy.sh` → Prüfung → `promote.sh` (Orchestrator).

## Architektur-Hypothese des Orchestrators (vom Lead Architect zu bestätigen oder zu ändern)

1. **Console-API im Dienst `customers`** (kein neuer Dienst; customers kennt schon alle Apps und
   das gemeinsame Secret): `GET /api/console/nav` (Module + Rechte des Nutzers + Favoriten/
   Zuletzt), `GET /api/console/attention` (Fan-out an alle Apps `GET /api/internal/attention`),
   `GET /api/console/search?q=` (Fan-out `GET /api/internal/search?q=&limit=`), `GET
   /api/console/customers/:id/quick` (Chip-Daten + Schnellaktionen), `GET/PUT
   /api/console/prefs` (Favoriten, Zuletzt, gespeicherte Filter, Startansicht — je Nutzer, SQLite
   in customers), `GET /api/console/timeline?customer=` (Phase C, aus Events).
   Jede App: `GET /api/internal/attention` und `GET /api/internal/search` unter demselben Secret-
   Schema wie `summary` (Timeout 3 s, Ausfall = degradiert, nie Gesamtfehler).
2. **Erreichbarkeit auf jedem Host**: Caddy-Snippet `console_api` = `handle /api/console/*` mit
   eigenem `route { strip_client_identity; forward_auth; reverse_proxy customers:3000 {
   header_up X-Internal-Auth {env.CUSTOMERS_INTERNAL_SECRET} } }`, vor `sso_app` importiert.
   Damit ruft die Shell auf tickets.<domain> same-origin `/api/console/…` (CSP bleibt `'self'`,
   kein CORS). Keine App darf `/api/console/*` selbst belegen.
   **Rechte**: customers filtert Module nach Gruppen des Nutzers (`admins` = alles; sonst
   `tool-<app>`; Module mit Policy `return True` = alle). Ergebnisse aus einer App, für die der
   Nutzer nicht berechtigt ist, werden nie angefragt.
3. **Shell** = `shared/app-shell.js` + `shared/app-shell.css`, eingebunden in jeder App-Seite
   nach `links.js`. Rendert in die bestehende `<header class="app-header">` hinein (Markenlink
   bleibt): Navigation (Übersicht, Kunden, Service Desk, Dokumentation/RMM, Monitoring, Runbooks,
   Wissen; Toolbox-Menü mit lookup/pass/share/speak/convert/labels/go/sites/profile; aktiver
   Bereich = `data-app` des `<html>`), Kundenchip (Cookie `stack_customer=<centralId>` auf der
   Basisdomain, wie `theme.js`), Suchknopf/Ctrl+K → Command Palette (Dialog, `role="dialog"`,
   Fokusfalle korrekt, Escape), Skip-Link „Zum Hauptinhalt". Mobil: Hamburger → Sheet, Nav als
   Liste, Chip unter der Kopfzeile. Die Shell darf ohne API laufen (statische Navigation aus
   `window.stack.url`), API reichert nur an.
4. **Kundenkontext**: `window.stack.customer` (`{id, name, number}` oder null), Ereignis
   `stack:customer` auf `document`; Apps mit `?customer=<centralId>`-Deep-Link-Unterstützung
   (bestehende Konvention) reagieren beim Laden; die Shell hängt `?customer=` an Nav-Links, wenn
   ein Kunde aktiv ist und das Zielmodul Kundenbezug hat.
5. **Attention Queue** = Dashboard-Startseite (`dashboard/index.html` + `dashboard/app.js`, statisch,
   ruft `/api/console/attention`), darunter „Meine Arbeit", Zuletzt/Favoriten, gruppierte Module
   (Kunden & Dokumentation / Service & Prozesse / Infrastruktur & Sicherheit / Toolbox &
   Marketing). Einheitliches Element-Schema: `{ id, severity:"critical|warning|info", module,
   customer:{id,name}|null, object:{type,label,url}, problem, since:<iso>, impact, owner, action:
   {label,url} }`.
6. **Ereignisbasis (Phase C, Grundlage)**: Tabelle `events` in customers (SQLite) +
   `POST /api/internal/events` (idempotent über `event_id`, Schema `{schema:"stack.event/1",
   event_id, type, ts, customer_id, actor:{kind,name}, subject:{type,id,label,url}, data}`), Client
   `customers/client/stack-events.js` (byte-identische Kopien wie customers-sync; lokale Outbox-
   Tabelle, Retry mit Backoff, Dead-Letter nach N Versuchen, keine Geheimnisse im Payload). Keine
   Workflow-Engine in dieser Runde; Timeline liest aus `events`.
7. **Assistent je Modul**: `shared/assistant-widget.js` liest `GET /api/assistant/profile` der
   eigenen Origin (`{ title, intro, examples:[…], capabilities:[…] }`), sonst generischer Text
   ohne Netzwerk-Beispiel. Backends definieren Profil + erlaubte Aktionen serverseitig.
8. **Reduced Motion**: der globale `*{animation-duration:.01ms}`-Kill in tokens.css wird durch
   gezielte Regeln ersetzt (Transformationen/Parallax/Shimmer aus, Opazitäts-Rückmeldungen bleiben
   kurz, Fokus-/Statuswechsel sichtbar).

## Aufträge (Analysephase, nur lesen + eigenen Bericht schreiben)

- **Lead Architect (Opus)** → `docs/plans/2026-09-22-ops-console-architektur.md`
- **Security/RMM Reviewer (Opus)** → `docs/plans/2026-09-22-agent-sicherheit.md`
- **UX/Product Designer (Sonnet)** → `docs/plans/2026-09-22-ux-konzept.md`
- **Frontend/A11y Engineer (Sonnet)** → `docs/plans/2026-09-22-frontend-a11y-befund.md`
- **QA/Regression (Sonnet)** → `docs/plans/2026-09-22-qa-baseline.md` + Screenshots

Die Umsetzungsphase bekommt eigene Aufträge nach der Zusammenführung.
