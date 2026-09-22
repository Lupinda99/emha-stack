# Auftrag Umsetzung: Shell-Einbindung und A11y-Basis in den Werkzeug-Apps

Lies zuerst: Rahmen, Vertrag Abschnitt 2.5 (`docs/superpowers/specs/2026-09-22-ops-console-design.md`),
Frontend-Befund Abschnitte 2, 4, 5, 6, 8 und Tabelle „Was die Shell an Markup je App braucht".
Bericht: `docs/plans/2026-09-22-umsetzung-tools-einbindung.md`.

Dateihoheit: nur `public/`-Verzeichnisse von **convert, lookup, share, pass, profile, sites-admin,
labels** (index.html, styles.css, app.js). Keine Server-Dateien, keine anderen Apps.
Ports lokal: 3800–3806 (Apps), 8800–8806 (Dev-Proxy). Apps mit Node 22 aus dem Rahmen starten
(Env je App aus server.js ablesen, Datenverzeichnisse im Scratchpad; pass ist statisch: über
Dev-Proxy mit einem simplen statischen Server oder direkt Datei-Prüfung).

## Je App

1. Shell-Einbindung exakt nach Vertrag 2.5: `<link rel="stylesheet" href="/shared/app-shell.css">`
   nach `links.js`; `<script src="/shared/app-shell.js"></script>` direkt vor
   `assistant-widget.js` (bzw. vor `app.js`, wenn kein Widget). `<a class="skip-link" href="#<main-id>">Zum
   Hauptinhalt</a>` als erstes Body-Element; `<main>` bekommt `id="main"`, wenn keine id vorhanden
   (bestehende `id="view"` behalten, Skip-Link dann `#view`). Bestehende Kopfzeilen-`<nav>` bekommt
   `aria-label="Kontoaktionen"`. `<html … data-shell-customer="off">` bei convert, pass, share,
   profile, sites-admin, lookup (kein Kundenbezug); labels hat Kundenbezug (Proxy) → ohne Attribut.
2. Tabellen (lookup ×2, sites-admin ×1, labels falls vorhanden): `<caption class="sr-only">` +
   `scope="col"`; Zeilen mit Aktion: nativer Link in der ersten Zelle.
3. Hart codierte Farben (Befund 2): profile `styles.css:31` → `var(--surface-raised)`; pass QR-Weiß
   und Bibliothek NICHT anfassen. Weitere Treffer in diesen Apps prüfen (`grep -nE '#[0-9a-fA-F]{3,8}\b|rgba?\('`).
4. Skeleton beim Start (Befund 8) für convert, lookup, pass, profile, labels: `<main>` startet mit
   `.loading-state`/`.skeleton-*`, das die spätere Struktur nachbildet, bis der erste Render kommt.
5. Dialoge (falls `.dialog-card` in diesen Apps): `role="dialog" aria-modal="true"`, Fokusrückgabe.
6. Prüfen: hell/dunkel, 390/1366 px, kein horizontaler Überlauf, Tastatur, keine Konsolenfehler;
   jede App einmal im Browser (Playwright-MCP) mit Shell sichtbar (Shell-Dateien kommen parallel
   vom Shell-Agenten; existiert `shared/app-shell.js` noch nicht, Einbindung trotzdem setzen —
   404 ist im statischen Modus harmlos — und im Bericht vermerken). Screenshots nach
   `docs/plans/qa/tools/`.
