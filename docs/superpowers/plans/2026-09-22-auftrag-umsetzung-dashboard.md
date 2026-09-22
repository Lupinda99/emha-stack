# Auftrag Umsetzung: Dashboard = Operations Console (`dashboard/`)

Lies zuerst: Rahmen, Vertrag (`docs/superpowers/specs/2026-09-22-ops-console-design.md` 2.1, 2.5),
UX-Konzept Abschnitt 3 (`docs/plans/2026-09-22-ux-konzept.md`), Frontend-Befund „Vorschlag neue
Shared-Komponenten". Bericht: `docs/plans/2026-09-22-umsetzung-dashboard.md`.

Dateihoheit: nur `dashboard/index.html`, `dashboard/app.js`, `dashboard/Caddyfile`. Die Seite ist
statisch (Caddy `templates`, `{{env …}}`) — kein Backend, keine Inline-Scripts, Daten nur über
`/api/console/*` (same-origin, kommt per Caddy-Snippet; Console-API baut parallel der
Customers-Agent nach Vertrag 2.1). Shared-Bausteine (`.attention-row`, `.degraded-banner`,
`.skeleton-*`, `.empty-state`, `.chip`, `.section-label`) liefert der Shell-Agent in
`shared/tokens.css`/`app-shell.css` — Klassennamen laut Vertrag/Frontend-Befund verwenden; falls
beim Testen noch nicht vorhanden, lokal minimal in `<style>` überbrücken und im Bericht vermerken.

Lokal testen: `dashboard/index.html` enthält Go-Templates; für den Test eine gerenderte Kopie im
Scratchpad erzeugen (Platzhalter `{{env "DOMAIN" | html}}` → `localhost:8700` usw., Skript im
Scratchpad) und über einen kleinen statischen Server + `scripts/dev/dev-proxy.js --app dashboard
--upstream <statischer Port> --port 8700 --console 3701` (customers lokal auf 3701 mit
`CONSOLE_PROXY_SECRET=dev-secret`, `INTERNAL_SECRET=dev-secret`, Seed-Daten) prüfen.

## Aufgaben

1. **Struktur** (`index.html`, Reihenfolge): Skip-Link, Kopfzeile (bleibt; Shell-Einbindung laut
   Vertrag 2.5: `app-shell.css` im Head, `app-shell.js` vor `assistant-widget.js`), `<main id="main">`:
   a) Kopfzeile „<n> brauchen Aufmerksamkeit · <m> Module ohne Befund" (Text, keine KPI-Kacheln),
   b) **Attention Queue** (`section aria-labelledby`): Liste `.attention-row` mit Priorität
   (Zeichen + Wort), Kunde (Link auf Kundenakte `https://customers.<d>/#/kunden/<id>`), Objekt
   (Link), Problem, Alter („seit 4 Min."/„seit 26 h"/„seit 3 Tagen"), Auswirkung, Zuständig
   („nicht zugewiesen"), Aktion (`.btn btn-primary btn-sm`). Sortierung critical → warning → info,
   dann Alter. Standard: alle; Umschalter „Meine Arbeit (n)" (`mine=1`) als `.chip[aria-pressed]`.
   Kundenkontext (`window.stackShell.customer`) filtert die Queue (`customer=`), mit Hinweiszeile
   und „alle Kunden anzeigen". Degradiert: `.degraded-banner` „<Modul> nicht erreichbar — Ergebnisse
   können unvollständig sein" + „erneut versuchen". Leer: `.empty-state` „Nichts wartet. Alle
   Module melden sich ohne Befund." Laden: 3 Skeleton-Zeilen (nie leere Fläche). Fehler der API
   insgesamt (404 = Console noch nicht aktiv): Queue-Bereich zeigt ruhig „Übersicht nicht verfügbar"
   und die Modulgruppen bleiben voll nutzbar.
   c) „Zuletzt geöffnete Kunden" (Chips aus `prefs.recentCustomers`, Klick setzt Kundenkontext über
   `window.stackShell.setCustomer` und öffnet die Kundenakte), „Favoriten" (Module),
   d) **Modulgruppen** (vier `<section>` mit `.section-label`: Kunden & Dokumentation [customers,
   doku], Service & Prozesse [tickets, runbooks, know, emergency], Infrastruktur & Sicherheit
   [status], Toolbox & Marketing [lookup, pass, share, speak, convert, labels, go, sites, profile
   als kompakte `.chip`-Reihe]). `.module`-Kacheln bleiben in Optik/Ikonen erhalten (Port-Nummern
   bleiben, Bauregel/Memory: Grid nie nach Nutzung umsortieren). Module ohne Recht (`allowed:false`
   aus `/api/console/nav`) ausblenden; ohne API alle zeigen.
   e) Modul-Suche (bestehend) bleibt, wird aber sekundär (unter der Queue) — Ctrl+K übernimmt die
   Shell; `/`-Shortcut bleibt für die Modulsuche.
   f) Fußzeile ohne feste „15 Module"-Zahl (aus DOM zählen).
2. **`app.js`**: bestehende Funktionen (Modulsuche, Zuletzt verwendet localStorage) erhalten;
   neu: `loadAttention()`, `renderQueue()`, Zeitformat, `mine`-Toggle, Auto-Refresh alle 60 s
   (nur wenn Tab sichtbar), Live-Region `role="status"` meldet „n Einträge, davon k kritisch"
   nur bei Änderung. Alles `textContent`, keine HTML-Einschleusung aus API-Texten.
3. **Zustände/A11y**: Landmarken, Überschriftenhierarchie (h1 Marke/Seite, h2 je Abschnitt),
   Tastatur, Fokus sichtbar, beide Themes, 390/768/1366 px ohne horizontalen Überlauf.
4. Screenshots hell/dunkel/mobil nach `docs/plans/qa/dashboard/`, Bericht mit Wünschen.
