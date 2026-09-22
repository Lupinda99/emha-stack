# Auftrag Umsetzung: App-Shell und Designsystem (`shared/`)

Lies zuerst: Rahmen (`docs/superpowers/plans/2026-09-22-ops-console-agent-rahmen.md`), Vertrag
(`docs/superpowers/specs/2026-09-22-ops-console-design.md`, Abschnitte 1.1, 2.1, 2.4, 2.5),
UX-Konzept (`docs/plans/2026-09-22-ux-konzept.md` Abschnitte 1, 2, 9, 10), Frontend-Befund
(`docs/plans/2026-09-22-frontend-a11y-befund.md` Abschnitte 1.3, 3, 4, „Vorschlag neue
Shared-Komponenten", Skip-Link). Bericht: `docs/plans/2026-09-22-umsetzung-shell.md`.

Dateihoheit: nur `shared/*` (tokens.css, neue app-shell.js/app-shell.css/dialog.js,
assistant-widget.js, design.html, Caddyfile). Keine App-Dateien. Für Live-Prüfung: eine App lokal
starten (z. B. tickets: Port 3600, `TICKETS_DATA_DIR` im Scratchpad, `INTERNAL_SECRET=dev-secret`,
`CUSTOMERS_URL=http://127.0.0.1:3601`, customers auf 3601), Dev-Proxy `node scripts/dev/dev-proxy.js
--app tickets --upstream 3600 --port 8600 --console 3601`. Die Console-API entsteht parallel
(Customers-Agent) — bis sie da ist, im statischen Modus testen (API 404 → Shell läuft trotzdem);
danach mit `CONSOLE_PROXY_SECRET=dev-secret` für customers. Shell-Script vorübergehend in eine
lokale Kopie der tickets-index.html einbinden (nicht committen) oder per DevTools-Injektion.

## Aufgaben

1. **`shared/tokens.css`**: Alias-Schicht (Befund 1.3, Block exakt so, nach den `:root`-Blöcken;
   `--shadow-2: var(--shadow-lg)` ergänzen); Reduced-Motion-Ersatzregel (Befund 3, ersetzt Zeilen
   1380–1388 1:1, gezielt statt Blanket); `.skip-link` (Befund, Skizze); `.tab-btn` min-height 44;
   `.chip` Padding + `::before`-Hit-Area 44 (position: relative; Bestandsoptik bleibt kompakt);
   `.app-header .brand a` Hit-Area; neue Bausteine mit beiden Themes: `.toast-region/.toast`,
   `.degraded-banner`, `.filterbar`, `.sidepanel*`, `.sheet` (mobiles Menü von unten),
   `.attention-row` (Priorität-Streifen + Felder, Priorität als Zeichen+Wort: ● kritisch, ! Warnung,
   i Info), `.data-table.is-compact`, `.autosave-status` (Text „Speichert …/Gespeichert ✓/Speichern
   fehlgeschlagen ✕"), `.row-link` (Tabellenzeilen-Link), `.card-list` (mobile Kartenliste als
   Fallback für Tabellen: `@media (max-width:640px) .data-table.is-cards` → Zeilen als Karten mit
   `data-label`-Beschriftung je Zelle). `.section-label` prüfen/ergänzen. Alles mit `:where()` für
   rohe Elemente, keine Pseudoklassen in Basisregeln, `!important` nur mechanisch.
2. **`shared/dialog.js`**: `window.stackDialog = { trap(el, {onClose}), release(), getFocusable(el) }`
   nach dem know-Muster (`know/public/app.js:632-659`), Fokusrückgabe auf den Öffner, Escape.
   Von der Shell selbst genutzt; Apps können es übernehmen.
3. **`shared/app-shell.css` + `shared/app-shell.js`** (IIFE, kein Inline-Script, CSP-konform, keine
   Emojis, Inline-SVG-Icons im Stil der Dashboard-Icons):
   - Rendert in die bestehende `<header class="app-header">`: nach `.brand` eine
     `<nav class="shell-nav" aria-label="Hauptnavigation">` mit den 7 Kernbereichen (Übersicht →
     dashboard, Kunden → customers, Service Desk → tickets, Dokumentation → doku, Monitoring →
     status, Runbooks → runbooks, Wissen → know) + Toolbox-Menü (lookup, pass, share, speak, convert,
     labels, go, sites, profile; `.account-dropdown`-Muster, Knopf mit `aria-haspopup`/`aria-expanded`),
     Kundenchip, Suchknopf („Suche" + `<kbd>Ctrl K</kbd>` ab 880 px). Aktiver Bereich aus
     `<html data-app>` (`aria-current="page"`). Bestehende `nav` (Theme/Konto) bleibt rechts.
   - Statisch aus `window.stack.url(slug)`. Dann `GET /api/console/nav` (same-origin): Module ohne
     `allowed` ausblenden, Favoriten (Stern im Toolbox-Menü/Nav), Zuletzt, `prefs.activeCustomer`.
     Antwort 401/403/404/Netzfehler → statischer Modus bleibt, kein Fehler sichtbar. `res.redirected`
     oder `type === "opaqueredirect"` (Session abgelaufen) → `location.reload()` einmalig.
   - **Kundenkontext**: `window.stack.customer` (`{id,name,number}|null`), Quelle Prefs; Sofort-
     Render aus `sessionStorage` (per Origin), dann API. Chip-Zustände laut UX: „Kunde wählen"
     (dashed), aktiv (Name · Nummer, Menü), auf `data-shell-customer="off"`-Seiten gedämpft mit
     `title`. Chip-Menü: Aktionen aus `/api/console/customers/:id/quick` (Ticket anlegen, Geräte,
     Dokumentation, Runbook starten, Monitoring, Zugangsdaten sofern geliefert), Trennlinie, „Kunde
     wechseln" (öffnet Palette im Kundenmodus), „Kunde entfernen" (`PUT prefs activeCustomer:null`).
     Setzen: `PUT /api/console/prefs {activeCustomer}` + `POST /api/console/recent`. Ereignis
     `document.dispatchEvent(new CustomEvent("stack:customer",{detail}))`. Nav-Links zu Modulen mit
     `customerAware` bekommen `?customer=<id>` als Query VOR einem etwaigen Hash (`https://tickets.<d>/?customer=<id>`
     — Apps lesen beides; Vertrag: Apps parsen `?customer=` aus `location.search` UND aus dem
     Hash-Query). Beim Laden: steht `?customer=<uuid>` in der URL und weicht vom aktiven Kunden ab,
     Chip zeigt diesen Kunden (URL gewinnt), aber Prefs werden nicht überschrieben.
   - **Command Palette** (Ctrl/Cmd+K, Suchknopf, `/` nicht belegen — Apps nutzen es): Dialog
     `role="dialog" aria-modal="true" aria-label="Suche und Befehle"`, oben mittig, Fokusfalle via
     dialog.js, Eingabe mit `role="combobox"` + Listbox (`aria-activedescendant`), Gruppen in fester
     Reihenfolge, ↑↓/Enter/Escape, Debounce 250 ms, ab 2 Zeichen `GET /api/console/search`,
     Leerzustand „Zuletzt geöffnet" aus Prefs + Module/Aktionen, Ladezustand `.skeleton-line`,
     `degraded` als gedämpfte Zeile „<Modul> nicht erreichbar", Ergebnisse nur `textContent`.
     Kundenmodus (Chip → „Kunde wechseln"): nur Gruppe Kunden, Enter setzt Kundenkontext. Hinweis-
     zeile „Nur <Kunde> — alle Kunden durchsuchen" wenn Kontext aktiv (Toggle setzt `customer=`).
     Ohne API: Palette zeigt Module + Hinweis „Suche auf dieser Seite nicht verfügbar".
   - **Mobil (< 640 px)**: Hamburger (`.icon-btn`, `aria-expanded`) öffnet `.sheet` (Fokusfalle,
     Escape, Scroll-Lock) mit „Suchen…", 7 Kernbereichen, Toolbox-Abschnitt, Zuletzt. Kundenchip
     volle Breite unter der Kopfzeile (außerhalb des Sheets). Tablet (640–880): Nav-Icons mit
     `aria-label` + `title`. Kein horizontaler Überlauf bei 320/375/390 px.
   - Skip-Link: falls die Seite keinen hat, fügt die Shell `<a class="skip-link" href="#<id des
     ersten <main>>">Zum Hauptinhalt</a>` als erstes Body-Element ein (fehlt die id, setzt sie
     `id="main"`). Bestehende `nav` ohne `aria-label` bekommt `aria-label="Kontoaktionen"`.
   - `window.stack.shell = { openPalette(), setCustomer(c), toast(msg, variant), refreshNav() }`;
     Toast-Region einmalig einfügen (`role="status" aria-live="polite"`). `window.stack.customer`
     als Getter (links.js friert `window.stack` ein — Shell setzt deshalb `window.stackShell` und
     ergänzt `stack` nur, wenn möglich; Vertrag: Apps lesen `window.stackShell.customer`).
   - Rechte: nichts rendern, was der Server nicht liefert; Palette-Aktionen sind Navigation.
4. **`shared/assistant-widget.js`**: `GET /api/assistant/profile` laden (Vertrag 2.4); Titel,
   Intro, Platzhalter, Beispiel-Chips (klick → Eingabe) daraus; ohne Profil generische Texte
   (Platzhalter „Frage oder Auftrag, z. B. ‚Zeige offene Punkte von Kunde …'"), **kein doku-Port-
   Beispiel mehr**. Vorschlag-Karte zeigt Risiko (`read/write/critical` mit Wort) und betroffene
   Objekte; kritisch = zusätzliche Eingabe „AUSFÜHREN" vor dem Knopf. Fokusverhalten bleibt.
   Aktiver Kunde (`window.stackShell.customer`) wird als `context.customer` mitgesendet.
5. **`shared/design.html`**: neue Bausteine + Shell-Kopfzeile dokumentieren (beide Themes).
6. **`shared/Caddyfile`**: Cache-Header unverändert (Versionierung ist Folgeticket).
7. Prüfen: mit Playwright-MCP hell/dunkel, 390/768/1366 px, Tastatur (Tab-Reihenfolge, Escape,
   Palette), `getComputedStyle` für Touch-Ziele (≥ 44 px), keine Konsolenfehler, kein horizontaler
   Überlauf (`document.documentElement.scrollWidth <= innerWidth`). Screenshots nach
   `docs/plans/qa/shell/`.

Wünsche (z. B. an Apps: `data-shell-customer="off"` auf convert/pass/share/profile/sites/lookup/
labels/speak-Seiten) in den Bericht.
