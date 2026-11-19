# CLAUDE.md — Arbeitsregeln für dieses Repository

Gilt für jede Sitzung in diesem Repo, auch für Cloud-Sitzungen ohne Zugang zum Server. Chat auf
**Deutsch**; Code, Bezeichner und Commits wie im Repo.

## Was das ist
Selbst gehosteter Werkzeug-Stack einer IT-Firma: ~20 Apps (überwiegend Node/Express, je ein
Verzeichnis), Docker Compose, Caddy, Authentik-SSO, Postgres. Gemeinsame Oberfläche in `shared/`
(tokens.css, app-shell, dialog.js, row-menu.js …), Katalog `shared/design.html`, Regeln
`docs/ui-playbook.md`, Ist-Stand `docs/current-state.md`.

## Git und Ablauf
- **Nie auf `main` pushen, nie force-pushen.** Immer einen Branch (`feat/…`, `fix/…`) anlegen und
  pushen; zusammengeführt und ausgerollt wird außerhalb dieser Sitzung.
- Vor dem Push `scripts/ci.sh` (volle CI; braucht Docker und für die DB-Tests eine `.env`). Ohne
  Docker mindestens `node --test` in jeder geänderten App und
  `node --test scripts/test/ui-conventions.test.js`.
- Neue Migrationen nur als `<app>/migrations/YYYYMMDDHHMM_name.sql|js` (Runner `@emha/stack-core/migrate`,
  `docs/betrieb/migrationen.md`) — keine Nummern vorab vergeben; alte Mechanismen sind eingefroren.
  Angewendete Migrationsdateien nie ändern.
- Keine Geheimnisse, Hostnamen, Kunden- oder Personendaten in Code, Commits oder Doku.
- Commit-Nachrichten auf Deutsch, erste Zeile `<app>: <was>`.

## Bauregeln
Neue App: Assistant-Widget `/shared/assistant-widget.js` (Ausnahme know); alle Shared-Assets
relativ unter `/shared/…`; kein Hostname und kein Markenname im Code (`DOMAIN`/`BRAND_NAME` aus der
Umgebung, im Markup `data-link="dashboard|profile|password|admin|logout|app:<name>"` und
`data-brand="wordmark|name"`, aufgelöst von `/shared/links.js`; Links in andere Apps über
`window.stack.url(slug)`).

Head-Reihenfolge: `tokens.css`, `branding/brand.css`, `branding/favicon.svg`, `brand.js`, `theme.js`,
`links.js`, dann `app-shell.css`, `account-menu.js`, bei Bedarf `more-menu.js`/`tablist.js`,
`row-menu.js`, IMMER `dialog.js`, dann `app-shell.js`, `assistant-widget.js`;
`<html data-app="<app>">`. Jede Ansicht hat einen `.view-header` (H1 + Einleitung über der ersten
Karte). Keine app-eigenen Kopien gemeinsamer Komponenten — Aussehen gehört in `tokens.css`.
Jede App mit Datenbestand hat ein idempotentes `seed-demo.js` (`--dry-run`, `--help`).

Authentik: Policy immer mit Superuser-Bypass
(`return request.user.is_superuser or ak_is_group_member(request.user, name="tool-X")`);
ProxyProvider aus Vorlage kopieren und jedes Feld diffen; `redirect_uris` explizit setzen.

Caddy: reihenfolgeabhängiges in `route { }`, geteilte Auth nur über `handle`-Blöcke; Header am
Ursprung (Express) setzen, nicht in Caddy.

Node/Express:
- Authentik-Header UTF-8 dekodieren (`headerUtf8()`), kein `window.__USER__`.
- `app.set("trust proxy", true)`, sobald absolute URLs gebaut werden.
- Erste Middleware jeder App ist die App-Sperre `app.use(appLock(INTERNAL_SECRET))` aus
  `@emha/stack-core/http` (`X-Internal-Auth`, nur Caddy kennt das Geheimnis). App-zu-App-Aufrufe
  (`/api/internal/*`) nur über `serviceFetch`/`serviceAuth` aus `@emha/stack-core/service-auth`
  (Ed25519-Token, Allowlist je Route) — nie ein geteiltes Dienst-Geheimnis; „angebunden?" prüft
  `serviceAuth.canCall(<ziel>)`. Tests: `@emha/stack-core/service-auth-testkit`. Gemeinsamer Servercode
  liegt nur in `packages/stack-core`, nie als Kopie in `<app>/lib`.
- Keine Inline-Scripts, keine `onclick=` (CSP `script-src 'self'`).
- `package-lock.json` committen, Build mit `npm ci --omit=dev`.
- Dockerfiles kopieren mit `COPY . .`; was nicht ins Image darf (Tests, Daten, Secrets), steht in
  `<app>/.dockerignore` (geprüft von `scripts/test/dockerfiles.test.js`). Eigene Skripte/Styles in
  `public/` mit `?v=__BUILD__` einbinden — der Build setzt die Kennung ein, nie von Hand hochzählen.
- Validierung als eigener, ablehnender Schritt vor dem Persistieren.
- jsonb vor dem Schreiben `JSON.stringify()`; `JSON.parse` von LLM-Ausgaben immer im eigenen try/catch.

Postgres: Migrationen auf einer Wegwerf-Kopie proben; Verschlüsselung (AES-256-GCM, AAD mit
Tabelle/Feld/Kunde) nie umgehen.

Frontend/CSS:
- Basisregeln mit `:where()`, nie `:is()`; `!important` nur auf mechanische Longhands.
- Keine Emojis als Icons, nur Inline-SVG. Status nie nur per Farbe, immer mit Zeichen oder Wort.
- Theme im Cookie (theme.js), nicht in localStorage. Jede Ansicht hell UND dunkel prüfen.
- Nie `alert()/confirm()/prompt()` — `stackDialog.confirm/prompt/notice/warn/error`.
- Ankreuzfelder/Schalter nur zentral (`<label class="check">`, `<label class="switch-line">`).
- Listenzeilen (Playbook 7a): ganze Zeile öffnet über `.row-link`; Rechtsklick und „⋯" öffnen das
  gemeinsame Zeilenmenü (`shared/row-menu.js`); Links in andere Apps im selben Tab.
- `scripts/test/ui-conventions.test.js` prüft diese Regeln — bei Rot den Code anpassen, nie die Prüfung.
