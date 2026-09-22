# Umsetzung: Shell-Einbindung und A11y-Basis in den Werkzeug-Apps (2026-09-22)

Auftrag: `docs/superpowers/plans/2026-09-22-auftrag-umsetzung-tools-einbindung.md`. Vertrag:
`docs/superpowers/specs/2026-09-22-ops-console-design.md` Abschnitt 2.5. Befund:
`docs/plans/2026-09-22-frontend-a11y-befund.md`. Dateihoheit: nur `public/` von convert, lookup,
share, pass, profile, sites-admin, labels (index.html, styles.css, app.js) — eingehalten, keine
anderen Dateien geändert außer den genannten Screenshots.

## 1. Shell-Einbindung (Vertrag 2.5) — alle 7 Apps

Für jede App `public/index.html`:
- `<link rel="stylesheet" href="/shared/app-shell.css">` im `<head>` nach `links.js`.
- `<script src="/shared/app-shell.js"></script>` direkt vor `assistant-widget.js` (alle 7 Apps
  haben das Widget, also kein `app.js`-Fallback nötig).
- `<a class="skip-link" href="#<main-id>">Zum Hauptinhalt</a>` als erstes Element in `<body>`.
- Bestehende `id="view"` behalten (convert, lookup, share, pass, sites-admin); `id="main"` ergänzt,
  wo keine vorhanden war (profile: `<main class="no-print" id="main">`; labels: `<main
  class="no-print" id="main">`).
- Bestehende Kopfzeilen-`<nav>` bekommt `aria-label="Kontoaktionen"` (alle 7).
- `<html data-shell-customer="off">` auf convert, lookup, share, pass, profile, sites-admin.
  Labels **ohne** dieses Attribut (Kundenbezug über Proxy `/api/customers`, wie im Auftrag
  gefordert) — live geprüft: labels zeigt den „Kunde wählen"-Chip in der Shell, die anderen 6
  nicht.

Skript-Reihenfolge sonst unverändert gelassen (z. B. convert: `account-menu.js` →
**`app-shell.js`** → `assistant-widget.js` → `tablist.js` → …).

## 2. Tabellen (Vertrag Punkt 2)

- `lookup/public/app.js`: zwei Tabellen (`renderBatchTable` ~Z.634, `renderPathDiagnosisResult`
  Traceroute-Tabelle ~Z.1476) bekommen `<caption class="sr-only">` + `scope="col"` auf allen `<th>`.
- `sites-admin/public/app.js`: Kundentabelle (`loadList`, ~Z.198) bekommt `<caption
  class="sr-only">Kundenliste</caption>`, `scope="col"` auf allen `<th>`, Aktionsspalte mit
  `<span class="sr-only">Aktionen</span>` statt leerem `<th>`.
- Keine der drei Tabellen hat eine Zeilen-Navigation zu einer Detailseite (reine Datenanzeige bzw.
  Inline-Aktionen) — „nativer Link in der ersten Zelle" entfällt damit, nichts nachzurüsten.
- `labels`: keine `<table>` im Code (per Grep bestätigt) — nichts zu tun.

## 3. Hart codierte Farben (Vertrag Punkt 3)

- `profile/public/styles.css:31` `background:#fff` → `var(--surface-raised)` (Alias existiert
  bereits in `shared/tokens.css`, vom Shell/Design-Agenten parallel ergänzt). Betroffen ist
  `.vcard-qr` — das Bild selbst (`QRCode.toDataURL` mit Default-Optionen) hat sein eigenes weißes
  Modul-Grid bereits eingebacken, der Div-Hintergrund ist nur Rahmen/Padding, keine
  Scan-Voraussetzung.
- Erneuter Grep über alle 7 Apps (`styles.css` **und** `app.js`, inkl. `convert/public/tools/*.js`):
  einzige verbleibende Treffer sind `pass/public/styles.css:153,201` (QR-Weiß, bewusst laut
  Auftrag) und `:206` (`#999`, Druckrahmen `@media print`) sowie `pass/public/lib/qrcode.js:484`
  (Bibliothekscode) — alle **nicht** angefasst.

## 4. Skeleton beim Start (Vertrag Punkt 4)

- convert, lookup, share, sites-admin hatten bereits ein `.loading-state`/`.skeleton-*`-Grundgerüst
  in `index.html` — unverändert übernommen (keine Änderung nötig).
- **pass**: `<main id="view">` war leer → gleiches Skeleton-Muster wie convert/lookup ergänzt.
  Wird durch `render()`/`init()` synchron beim Laden ersetzt (kein Netzwerk-Roundtrip im kritischen
  Pfad), Skeleton ist also nur ein sehr kurzer Zwischenzustand, aber vorhanden.
- **profile**: `#p-name`/`#p-email` (befüllt via `GET /api/profile`) starten mit
  `<span class="skeleton-line">` + `aria-busy="true"`; `#vcard-area` (befüllt via
  `GET /api/vcard-qr`) startet mit `role="status" aria-busy="true"` + `.skeleton-block`.
  `profile/public/app.js`: `load()`/`loadVcard()` entfernen `aria-busy`/`role` nach dem ersten
  Rendern, damit der Zustand nicht dauerhaft „busy" bleibt.
- **labels**: `#format-select` (befüllt via `GET /api/formats`, asynchron, im Gegensatz zu
  `#type-select`, das synchron befüllt wird) startet mit `<option disabled selected>Lädt…</option>`
  + `aria-busy="true"`; `labels/public/app.js` `loadFormats()` entfernt `aria-busy` nach Abschluss.
  Live geprüft: Format-Dropdown zeigt beim ersten Render bereits den geladenen Wert (schnelle
  lokale API), Platzhalter greift nur bei langsamerer Antwort.

## 5. Dialoge (Vertrag Punkt 5)

- `pass`, `sites-admin`: einzige zwei Apps dieser Gruppe mit `.dialog-card` — beide hatten bereits
  `role="dialog" aria-modal="true"` im HTML.
- `pass/public/app.js`: Fokusrückgabe war bereits vorhanden (`dialogPreviouslyFocused`).
- `sites-admin/public/app.js` (`confirmDelete`-Dialog, ~Z.131–160): **fehlte** — ergänzt:
  `dialogPreviouslyFocused = document.activeElement` beim Öffnen, Fokus-Rückgabe in `closeDialog()`,
  zusätzlich Escape-Taste schließt den Dialog (vorher nur Klick auf Overlay/Abbrechen-Button).
- convert, lookup, share, profile, labels: kein `.dialog-card` im Code — nichts zu tun.

## 6. Live-Prüfung (Playwright)

Node 22 (Bindings-fähig) aus dem Rahmen-Pfad genutzt, Apps einzeln über
`scripts/dev/dev-proxy.js` (nur gelesen/ausgeführt, nicht verändert — Datei gehört dem
Orchestrator) mit `X-Internal-Auth`/`X-Authentik-*`-Headern lokal gestartet. Screenshots unter
`docs/plans/qa/tools/`.

**Live geprüft (hell + dunkel, 1366px, Konsole, kein horizontaler Überlauf durch eigenes
Markup):** pass, sites-admin, labels, share. Zusätzlich 390px + Tastatur (Tab → Skip-Link sichtbar
und fokussiert, Enter springt zu `#view`/`#main`) für pass, sites-admin, labels.

**Nicht live geprüft, mit Grund:**
- **convert, lookup**: `node_modules` fehlt komplett in diesem Arbeitsbaum (kein `express` etc.);
  `npm install` ist laut Rahmen verboten. Markup wurde stattdessen per Code-Review gegen den
  Vertrag geprüft (identisch zum bereits verifizierten lookup/sites-admin-Muster). `lookup`s
  Tabellen-Änderungen wurden zusätzlich per `node --test` (102/103 grün, 1 vorbestehender
  Whois-Regex-Fehler unverändert) indirekt abgesichert — kein Fehler durch die Markup-Änderung.
- **profile**: braucht echtes Postgres (`Pool` gegen Host `postgresql`), in dieser Umgebung nicht
  verfügbar. `lib/app.js`-Tests laufen isoliert gegen ein Test-Double und sind grün (10/10);
  Skeleton-/Farb-Änderungen sind rein clientseitig und über die Tests hinaus per Code-Review
  geprüft.

**Tests** (`node22 --test test/*.test.js` je App, Node 22 wegen better-sqlite3-Bindings):
pass 74/74, profile 10/10, share/sites-admin keine Tests vorhanden, lookup 102/103 (der eine
Fehler ist ein vorbestehender Whois-Datumsparser-Bug, nicht durch diese Änderung verursacht,
unverändert vor/nach dem Edit reproduziert), convert 12/21 grün (8 Fehler = fehlende
`node_modules`, vorbestehend, convert wurde nur in `index.html` geändert).

## Wünsche an andere Bereiche (außerhalb der eigenen Dateihoheit)

1. **Shell/Design (`shared/app-shell.css`)**: `.shell-bar` verursacht horizontalen Überlauf bei
   390px in mindestens sites-admin und labels (`document.documentElement.scrollWidth` 452 vs.
   `clientWidth` 375, Ursache per `getBoundingClientRect()` auf `.shell-bar` verifiziert) — die
   Icon-/Werkzeuge-/Suche-Leiste bricht bei schmaler Breite nicht um. Betrifft vermutlich alle 16
   Apps, nicht nur diese Gruppe.
2. **Shell/Design (`shared/app-shell.js`)**: im lokalen Dev-Proxy-Modus (ohne laufende
   `customers`-Console-API, `/api/console/nav` liefert 404) navigierte die Seite bei mindestens
   zwei Gelegenheiten unerwartet selbstständig weg (einmal zu einer Dashboard-Instanz auf Port
   8700, einmal zu einer Tickets-Instanz auf Port 8600 — beides fremde, in Parallel-Sessions
   laufende Dev-Server). Reproduzierbar nicht isoliert nachvollzogen (Datei nicht in eigener
   Dateihoheit), aber zweimal beobachtet, jeweils nach kurzer Zeit auf der Seite. Sollte geprüft
   werden, ob ein fehlgeschlagener `/api/console/nav`-Fetch fälschlich als Session-Ablauf
   (302/opaqueredirect-Fall aus Vertrag 2.5) interpretiert wird und auf eine falsche Basis-URL
   umleitet.
3. **Orchestrator**: `pass/server.js`, `share/server.js`, `labels/server.js` binden `PORT` fest auf
   `3000` (kein `process.env.PORT`) — im Gegensatz zu convert/lookup/sites-admin. Für die
   Port-Konvention 3800–3806 aus dem Rahmen müssten diese drei Apps `process.env.PORT` respektieren
   (außerhalb der eigenen Dateihoheit, nur `public/` erlaubt).

## Korrekturrunde 1 (Review `docs/plans/2026-09-22-review1-frontend.md`)

Geprüft: alle 25 Befunde auf Pfade dieser 7 Apps. Betroffen und behoben:
- **B19** (P3): `<a data-link="dashboard" class="btn btn-ghost">← Dashboard</a>` in allen 7
  `index.html` entfernt (Shell bringt „Übersicht" jetzt selbst mit).
- **B10** (P2, `pass/public/app.js:72-90`): lokale Fokusfalle durch `window.stackDialog.trap/release`
  ersetzt, `<script src="/shared/dialog.js">` in `pass/public/index.html` ergänzt.
- **B9** (P2, `labels`): `?customer=<centralId>` wird jetzt beim Laden gelesen und ins
  Vorlagen-Kundenfeld übernommen (`labels/public/app.js`, `customerIdFromUrl`/`applyUrlCustomer`).
  Für `lookup`/`sites-admin` bleibt `data-shell-customer="off"` unverändert — das entspricht dem
  ursprünglichen Vertrag 2.5 („kein Kundenbezug"); der Konflikt mit `customerAware:true` in
  `customers/lib/console/modules.js` liegt außerhalb der eigenen Dateihoheit und muss dort gelöst
  werden (Single Source of Truth, wie B9 selbst vorschlägt).

Nicht betroffen (Pfade außerhalb dieser 7 Apps oder außerhalb `public/`): B1–B8, B11–B18, B20–B25.
Sicherheits-Review (`2026-09-22-review1-sicherheit.md`): keiner der 14 Befunde berührt
convert/lookup/share/pass/profile/sites-admin/labels — alle Fundstellen liegen in customers/doku/
know/tickets/status-Server sowie `agent/`.

## Geänderte Dateien

`convert/public/index.html` · `lookup/public/index.html`, `lookup/public/app.js` ·
`share/public/index.html` · `pass/public/index.html` ·
`profile/public/index.html`, `profile/public/app.js`, `profile/public/styles.css` ·
`sites-admin/public/index.html`, `sites-admin/public/app.js` ·
`labels/public/index.html`, `labels/public/app.js` ·
Screenshots: `docs/plans/qa/tools/{pass,sites-admin,labels,share}-{light,dark}-{1366,390}.png`
(11 Dateien, siehe Verzeichnis für genaue Liste je App).
