# UI-Runde 2026-09-23 — gemeinsamer Rahmen für alle Aufträge

Repo: emha.app-Stack (Node/Express-Apps, je App `<app>/server.js` + `<app>/public/`). Sprache in UI und
Kommentaren: Deutsch. Code-Bezeichner wie im Bestand.

## Schon erledigt (Basis-Commit 3838e52, nicht noch einmal bauen)
- `shared/fold.js`: `window.stackFold.wire(scopeEl, { storageKey })` macht jede
  `<section class="card" data-fold="key" [data-fold-default="closed"]>` einklappbar (Kopf = `.card-head`
  oder erstes `<h2>/<h3>`, Chevron-Knopf rechts, Klick auf die Überschrift klappt ebenfalls, Zustand in
  localStorage je Browser). `stackFold.open(key)` klappt eine Karte auf. CSS (`.fold-head`,
  `.fold-toggle`, `.is-folded`) steht in `shared/tokens.css`. Einbinden per
  `<script src="/shared/fold.js"></script>` VOR dem App-Skript. Mehrfaches `wire()` ist harmlos.
- `<select>` ist jetzt zentral gestaltet (auch die aufgeklappte Liste, `appearance: base-select`).
  Apps sollen normale `<select>` verwenden und KEINE eigenen Dropdown-Styles/-Komponenten bauen.
- Ankreuzfelder/Radios zentral gestaltet. Fokusabstand von Feldern zu Hinweisen zentral.

## Regeln (verbindlich)
- Keine Inline-Skripte, keine `on*=`-Attribute (CSP `script-src 'self'`).
- Gemeinsame Komponenten aus `shared/tokens.css` benutzen (`.card`, `.card-head`, `.data-table`,
  `.badge`, `.facts`, `.cluster`, `.stack`, `.field`, `.hint`, `.btn`, `.btn-secondary`, `.empty-state`);
  keine app-eigenen Kopien davon. Katalog: `shared/design.html`.
- Status nie nur per Farbe: immer Zeichen oder Wort (✓ ✕ ! – • › erlaubt, keine Emojis).
- Basisregeln für rohe Elemente mit `:where()`, nie `:is()`.
- Hell UND dunkel müssen stimmen: nur Tokens (`--bg`, `--card`, `--border`, `--text`, `--muted`,
  `--accent`, `--accent-solid`, `--accent-wash`, `--ok`, `--warn`, `--danger`, `--space-*`, `--fs-*`,
  `--radius*`), keine Hex-Farben.
- Nach Änderungen an `<app>/public/styles.css` bzw. `app.js` die `?v=`-Version im `index.html` hochzählen.
- Tests der App laufen lassen, soweit sie lokal laufen (`cd <app> && npm test` bzw. `node --test test/`).
  Lokal läuft Node 24, CI Node 20: native Module (better-sqlite3) können lokal scheitern — dann nur
  Syntax prüfen (`node --check`) und das im Bericht sagen.
- Nur die Dateien deiner App anfassen (plus ausdrücklich genannte). NICHT `shared/` ändern — braucht
  es dort etwas, im Bericht vorschlagen.
- Am Ende committen (eine oder wenige Commits, Deutsch, Nachricht endet mit
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`), NICHT pushen.
- Bericht (knapp): was geändert, welche Dateien, Tests, offene Punkte, was im Browser zu prüfen ist.
