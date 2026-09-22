# Auftrag: Frontend/A11y Engineer (Analysephase)

Rahmen: `docs/superpowers/plans/2026-09-22-ops-console-agent-rahmen.md` (zuerst lesen).
Bericht: `docs/plans/2026-09-22-frontend-a11y-befund.md`. Nur lesen; einzige geschriebene Datei
ist der Bericht. Deutsch, mit Dateipfaden/Zeilen.

## Prüfumfang (Code, kein Browser nötig; Befunde belegen)

1. **Shared-Komponenten** in `shared/tokens.css` (alle 1781 Zeilen lesen): Welche Komponenten gibt
   es, welche fehlen für Abschnitt 17/18 des Nutzerauftrags (Sidepanel, mobile Nav, Filterleiste,
   Toast/Live-Region, Auto-Save-Anzeige, Fehler-/Teilfehler-/Offline-/Retry-Zustand, kritische
   Aktion, Hintergrundauftrag). Token-Inventar: gibt es `surface/surface-raised/surface-subtle/
   text-primary/-secondary/-muted/border-default/-strong/action-primary/status-*/focus-ring`
   bereits (ggf. unter anderem Namen wie `--card/--bg/--text/--muted/--border/--accent/--ok/--warn/
   --danger/--info`)? Vorschlag: Alias-Schicht (neue semantische Namen zeigen auf bestehende
   Werte), keine Umbenennung im Bestand.
2. **Hart codierte Farben**: `grep -rnE '#[0-9a-fA-F]{3,8}\b|rgba?\(' <app>/public/*.css <app>/public/*.js`
   je App (ohne node_modules, ohne SVG-`fill="none"`/`currentColor`). Tabelle je App: Anzahl, die
   wichtigsten Stellen, welches Token ersetzt. Doku besonders (`doku/public/styles.css`, 1399
   Zeilen) und tickets/status/know.
3. **Reduced Motion**: Finde die globale `prefers-reduced-motion`-Regel in tokens.css und alle
   App-eigenen; entwirf die gezielte Ersatzregel (welche Animationen aus, welche kurzen
   Opazitäts-Rückmeldungen bleiben).
4. **Touch-Ziele**: Know-Tagbuttons (~20 px), Brand-/Breadcrumb-Links (~24 px), Tabs (~43 px),
   doku `.btn-icon` (bewusste Ausnahme — nicht anfassen, aber dokumentieren), Chips, Tabellen-
   Aktionen. Je Fund: Selektor, aktuelle Höhe (aus CSS abgeleitet), Vorschlag (min-height 44 oder
   Padding/Hit-Area via `::before`).
5. **Tabellen**: alle `<table>`-Renderer (`grep -rn '<table' <app>/public/app.js`): caption/aria-
   label, `scope="col"`, `scope="row"`, klickbare Zeilen (tickets: Zeile fokussierbar, aber kein
   Link — Vorschlag: erster Zellinhalt als `<a>`, Zeile per JS-Klick-Delegation, `aria-label`),
   mobile Kartenfallback.
6. **Skip-Links, Landmarks, Fokus**: je App `index.html`: gibt es `<main id>`, Skip-Link,
   `<nav aria-label>`, Fokusstile (`:focus-visible` in tokens.css), Dialoge (Fokusfalle, Rückgabe,
   `aria-modal`), Live-Regions.
7. **Responsive**: Breakpoints in tokens.css und Apps; wo Tab-Leisten/Tabellen auf 375 px
   überlaufen (tickets 8 Tabs, 9 Spalten; doku Tabellen; status). Horizontal-Overflow-Risiken
   (`grep -rn 'white-space: nowrap\|min-width'`).
8. **Ladezustände**: welche Apps zeigen Skeletons, welche leeren `<main>` beim Start (`grep -rn
   skeleton`), welche Fetches seriell statt parallel laufen (Startpfad je App: `init()`/
   `dispatchRoute()`).
9. **Performance-Ist (statisch)**: Anzahl/Größe der JS-/CSS-Dateien je App-Seite (`ls -la`,
   `<script>`-Tags in index.html, `defer`?), `express.static maxAge`, `theme.js` blocking,
   Compression in Caddy. Was ist mit vertretbarem Aufwand messbar besser (z. B. `defer` für
   nicht-kritische Shared-Skripte, `preload` tokens.css, `Cache-Control` für `/shared/*` mit
   Versions-Query)?

## Ergebnis

Befundtabelle (P1/P2/P3) + für jede P1 die konkrete Änderung (Datei, Selektor, Diff-Skizze) +
Vorschlag für neue Shared-Komponenten (Markup + CSS-Skizze, beide Themes) + Abschnitt „Was die
Shell an Markup je App braucht" (z. B. `<main id="main">`, `data-app`, Kopfzeilen-Struktur —
liste je App den heutigen Zustand der `index.html`-Kopfzeile in einer Tabelle).
