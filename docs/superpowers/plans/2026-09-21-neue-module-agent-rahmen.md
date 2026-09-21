# Agent-Rahmen: neue Module (2026-09-21)

Gilt für jeden Bau-Agenten, der ein neues Modul in diesen Stack einbaut. Jeder Agent baut GENAU
ein Verzeichnis `<app>/` im lokalen Klon `C:\Users\User\emha-stack` (Branch `feat/verkaufsreife`)
und fasst NICHTS außerhalb an — `docker-compose.yml`, `caddy/Caddyfile`, `authentik/blueprints`,
`dashboard/`, `scripts/`, `install.sh`, `docs/betrieb/` verdrahtet der Orchestrator zentral.
Ausnahme: die App-eigene Doku `docs/module/<app>.md` schreibt der Agent selbst.

## 1. Was der Stack ist

Docker-Compose-Stack für IT-Systemhäuser (Whitelabel-Produkt). Jede App ist ein eigener
Node-20/Express-Dienst auf Port 3000 hinter Caddy; Caddy prüft die Anmeldung per Authentik-
forward_auth und reicht die Identität als `X-Authentik-*`-Header weiter, dazu `X-Internal-Auth`
mit einem app-eigenen Geheimnis. Die App hat KEINE eigene Anmeldung. Oberfläche: eine statische
`public/index.html` + `public/app.js` + `public/styles.css` (Vanilla JS, keine Frameworks, kein
Build-Schritt), Designsystem aus `/shared/tokens.css` (im Klon: `shared/tokens.css`,
Komponentenkatalog `shared/design.html` — vorher lesen, Komponenten von dort verwenden statt
neu erfinden: `.data-table`, `.badge`, `.chip`, `.dialog-card`, `.btn`/`.btn-ghost`/`.btn-primary`,
`.tabs`/`.tab-btn`, `.empty-state`, `.skeleton`, `.input-with-actions`, Formularfelder).

**Referenz-App zum Abschreiben: `status/`** (server.js, lib/db.js, lib/ratelimit.js,
public/index.html, public/app.js, public/styles.css, test/, seed-demo.js, Dockerfile). Wo dieser
Rahmen nichts anderes sagt, gilt: so wie status.

## 2. Pflichtbausteine Backend (`server.js`)

Reihenfolge und Inhalt exakt wie in `status/server.js` bzw. `profile/server.js`:

1. Async-Route-Wrapper (Express 4 hängt sonst bei abgelehnten Promises) — Block aus
   `profile/server.js` übernehmen.
2. `GET /healthz` → `ok` (VOR der Internal-Auth-Sperre, für den Docker-Healthcheck).
3. Internal-Auth-Middleware: `X-Internal-Auth` timing-safe gegen `process.env.INTERNAL_SECRET`,
   fail-closed bei leerem Secret, 403 `Forbidden` als text/plain. Erste `app.use`.
4. `app.set("trust proxy", true)`, `express.json({ limit: "256kb" })` (größer nur bei Bedarf,
   begründet), `express.static(path.join(__dirname, "public"), { maxAge: "5m" })`.
5. `headerUtf8(req, name)` (latin1 → utf8) für JEDEN `X-Authentik-*`-Zugriff.
   `authUser(req)` liefert `{ username, name, email, groups, isAdmin }` (`isAdmin` =
   Gruppe `admins`). `GET /api/me` liefert `{ name, email, isAdmin }` (das Kontomenü liest es).
6. Öffentliche (unauthentifizierte) Pfade — nur wenn das Modul sie braucht — bekommen IMMER den
   Rate-Limiter (`lib/ratelimit.js` aus status kopieren), Token mit ≥ 128 Bit Entropie
   (`crypto.randomBytes(16).toString("base64url")` oder länger), Token-Vergleich per Datenbank-
   Lookup (kein Enumerieren), keine Nutzerdaten in Fehlermeldungen. Öffentliche Pfade liegen
   unter EINEM Präfix je Zweck (z. B. `/s/:id`, `/api/public/*`), damit Caddy sie als
   `@public`-Matcher trennen kann. Nenne die Liste dieser Pfade oben in server.js in einem
   Kommentar `// PUBLIC PATHS:` — der Orchestrator baut daraus den Caddy-Block.
7. Validierung als eigener, ablehnender Schritt vor dem Persistieren (400 mit deutschem
   `{ error: "…" }`), nie in einer best-effort-Funktion. Längenlimits auf jedem Textfeld.
8. Fehler-Middleware am Ende (500 → `{ error: "Interner Fehler" }`, Details nur ins Log) und
   `process.on("unhandledRejection", …)` wie status.
9. Kein Hostname, kein Markenname im Code: `const DOMAIN = process.env.DOMAIN || "localhost";
   const BRAND_NAME = process.env.BRAND_NAME || DOMAIN;` Absolute URLs nur aus
   `process.env.PUBLIC_BASE_URL` (Compose setzt `https://<app>.${DOMAIN}`).
10. Optionaler E-Mail-Versand: nur wenn `<APP>_SMTP_HOST/PORT/FROM` gesetzt sind (Muster
    `status/lib/alerts.js`, nodemailer); fehlt es, ist die Funktion in der UI ausgeblendet und
    nichts bricht. Absender/Betreff verwenden `BRAND_NAME`, nie eine feste Marke.
11. Logging: eine Zeile JSON je Request ist nicht nötig; Fehler mit `console.error`, nie Secrets
    oder Klartext-Geheimnisse loggen.

## 3. Datenhaltung

- SQLite über `better-sqlite3` (WAL, foreign_keys ON) in `process.env.<APP>_DATA_DIR || "/data"`,
  Datei `<app>.sqlite`. Schema per `CREATE TABLE IF NOT EXISTS` in `lib/db.js` plus eine Tabelle
  `schema_version` für spätere `ALTER`-Schritte (Funktion `migrate(db)` mit nummerierten
  Schritten, idempotent).
- Zeitstempel als Unix-Millisekunden (INTEGER). Freitext-Suche per `LIKE`, kein FTS nötig.
- Jede App mit Datenbestand bekommt `seed-demo.js` (idempotent, `--dry-run`, `--help`, wird ins
  Image kopiert) mit den drei fiktiven Demo-Kunden: **Musterbau GmbH** (Ulm), **Zahnarztpraxis
  Dr. Beispiel** (Augsburg), **Kanzlei Muster & Partner** (Stuttgart). Domains `.example`,
  Personen frei erfunden, keine echten Firmen. Der Seed erkennt vorhandene Daten am Namen.

## 4. Pflichtbausteine Frontend

`public/index.html` — Kopf und Kopfzeile 1:1 aus `status/public/index.html` übernehmen
(`<html lang="de" data-app="<app>">`, Head-Reihenfolge tokens.css → branding/brand.css →
favicon.svg → brand.js → theme.js → links.js → eigene styles.css; Kopfzeile mit
`data-link="dashboard"`, `data-brand="wordmark"`, Theme-Toggle, Kontomenü mit „Profil
bearbeiten"/„Passwort ändern"/Admin-Panel/Abmelden; am Ende `/shared/account-menu.js`,
`/shared/tablist.js` (wenn Reiter), `/shared/assistant-widget.js`, `/app.js`).

Regeln:
- Kein Inline-Script, kein `onclick=`, kein `style=`-Attribut mit Logik; CSP ist
  `script-src 'self'`. Alles per `addEventListener`.
- Jede Ausgabe fremder Daten über `escapeHtml()` (Version aus status/app.js, escaped auch
  Anführungszeichen). Vorzugsweise `textContent`.
- Keine Emojis als Icons, nur Inline-SVG (24er viewBox, stroke currentColor, stroke-width 2,
  `aria-hidden="true"`), Stil wie die vorhandenen Icons in status/app.js.
- Status nie nur per Farbe: immer Wort oder Zeichen dazu (`.badge` mit Text).
- Leerzustände mit Handlungsaufforderung (`.empty-state` aus dem Designsystem: Überschrift,
  ein Satz, Schaltfläche). Ladezustände mit `.skeleton`.
- Formulare: `<label for>`, Pflichtfelder markiert, Fehlermeldung als Text unter dem Feld,
  Speichern per Enter, Abbrechen per Escape in Dialogen. Tastaturbedienbar, sichtbarer Fokus
  (kommt aus tokens.css, nicht überschreiben).
- Geheimnis-Felder (Token, Links mit Schlüssel): standardmäßig maskiert, Auge-Aufdecken,
  Kopieren-Button (`maskedFieldHtml`/`wireMaskedFields` aus status/app.js übernehmen).
- Hell UND dunkel prüfen (Theme-Toggle in der Kopfzeile). `styles.css` enthält nur, was es
  ausschließlich in dieser App gibt; Farben nur über `var(--…)`-Tokens, nie Hex-Werte.
- Datum/Zahlen mit `toLocaleString("de-DE")`. Alle Texte Deutsch, Du-Form vermeiden, neutral
  („Ticket anlegen", „Noch keine Einträge").
- Eine kurze In-App-Hilfe: erster Leerzustand erklärt in zwei Sätzen, wofür das Modul da ist.
- Druckansicht, wo es eine Auswertung/einen Nachweis gibt: `@media print` in styles.css
  (Kopfzeile/Navigation ausblenden, Tabelle vollbreit).

## 5. Tests und lokale Prüfung

- `test/*.test.js` mit `node:test` + `node:assert/strict`, keine weiteren Test-Abhängigkeiten.
  Reine Logik in `lib/` (Validierung, Berechnung, Zustandsübergänge) direkt testen; die HTTP-API
  mit einem In-Prozess-Server auf Port 0 testen (`server.js` exportiert `createApp()`/`start()`
  so, dass `require` ohne Nebenwirkung ist: nur `if (require.main === module) start()` startet
  wirklich). Testdaten in `fs.mkdtempSync(path.join(os.tmpdir(), "<app>-"))`, Umgebung
  `INTERNAL_SECRET=test`, `<APP>_DATA_DIR=<tmp>`. Mindestens: 403 ohne Internal-Auth, 400 bei
  ungültiger Eingabe, Happy-Path je Kernobjekt, öffentliche Pfade inkl. Rate-Limit und
  Ablauf/Löschung, Seed-Idempotenz (zweimal ausführen, gleiche Anzahl).
- Lokal ausführen: `cd <app> && npm install && node --test test/` (Node 24 lokal ist in Ordnung,
  das Image nutzt Node 20 — keine Node-24-only-APIs verwenden). `npm install` erzeugt die
  `package-lock.json`, die committed wird; das Dockerfile baut mit `npm ci`.
  `node_modules/` ist git-ignoriert.
- Oberfläche im Browser prüfen: App starten
  (`INTERNAL_SECRET=dev-secret <APP>_DATA_DIR=<tmp> node server.js`), dann
  `node scripts/dev/dev-proxy.js --app <app> --upstream 3000 --port 8080` und mit Playwright
  (MCP `browser_navigate` auf `http://localhost:8080`) Screenshots hell und dunkel, Leerzustand,
  gefüllt (nach `node seed-demo.js`), Formular mit Fehler. Console-Fehler = Befund, beheben.
  Unter Windows Umgebungsvariablen per PowerShell `$env:X="…"` setzen.
- `Dockerfile` wie `status/Dockerfile` (zweistufig, better-sqlite3 baut nativ; `USER node`;
  `/data` anlegen; `seed-demo.js` kopieren; `EXPOSE 3000`; `CMD ["node","server.js"]`).
  Ein lokaler Docker-Build ist nicht möglich (kein Docker unter Windows) — deshalb: keine
  Abhängigkeit, die nicht rein aus npm kommt; Alpine-Kompatibilität beachten.

## 6. package.json

`"private": true`, `"type": "commonjs"`, Scripts `start`, `test` (`node --test test/`),
`seed:demo`. Abhängigkeiten minimal: `express ^4.21`, `better-sqlite3 ^11`, optional
`nodemailer ^7`. `overrides: { qs: "^6.14.0" }` wie status. Keine devDependencies.

## 7. Doku

`docs/module/<app>.md` (Deutsch, für Reseller-Admin und Anwender): Zweck (3 Sätze), für wen,
Erste Schritte, Funktionen, öffentliche Pfade und was sie preisgeben, Umgebungsvariablen
(mit Pflicht/optional), Datenhaltung und Backup-Volume, Demo-Daten, Grenzen/nicht enthalten.
Dazu am Ende von `<app>/server.js` NICHTS — die Doku liegt nur in docs/module.

## 8. Abgabe

Am Ende antwortet der Agent mit: Liste der Dateien, Anzahl Tests und Ergebnis (wörtliche
letzte Zeilen von `node --test`), Liste der öffentlichen Pfade, benötigte Umgebungsvariablen
(Name, Pflicht/optional, Bedeutung), Volume-Name (`<app>_data` → `/data`), was bewusst nicht
gebaut wurde. Keine Änderungen außerhalb `<app>/` und `docs/module/<app>.md`. Nicht committen —
das macht der Orchestrator.
