# Frontend/A11y-Befund: EMHA Operations Console (2026-09-22)

Analysephase, nur Code gelesen (kein Browser). Rahmen: `docs/superpowers/plans/2026-09-22-ops-console-agent-rahmen.md`.
Auftrag: `docs/superpowers/plans/2026-09-22-auftrag-analyse-frontend-a11y.md`. Geprüft: alle Apps mit
`<app>/public/` (16 Stück: convert, customers, doku, emergency, go, know, labels, lookup, pass,
profile, runbooks, share, sites-admin, speak, status, tickets) plus `shared/tokens.css` (1782 Zeilen,
vollständig gelesen) und `shared/*.js`.

---

## 1. Shared-Komponenten in `shared/tokens.css`

### 1.1 Vorhandene Bausteine (Klassen, Zeile = erste Definition)

`btn`/`btn-primary`/`btn-danger`/`btn-ghost`/`btn-sm`, `icon-btn` (44×44, Kopfleiste), `btn-icon`
(30×30, Zeichenknopf in Zeilen/Feldern), `card`/`card-head`/`card-sm`, `data-table`/`table-wrap`
(nur `overflow-x:auto`, kein Kartenfallback), `tabs`/`tab-btn`/`tab-group-label` (inkl.
`.tabs.is-pills`), `chips`/`chip`/`chip-count`/`chip-group-label`, `badge`/`badge-solid`/
`badge-ok`/`-warn`/`-danger`/`-info`, `callout`/`callout-ok`/`-warn`/`-danger`, `field`/
`field-group`/`field-row`/`field-label`/`field-error`, `flash`/`flash-error`, `dialog-card`
(+ `overlay`), `menu`/`menu-item` (Kontomenü, Zeilenmenü), `list`/`list-row`, `empty-state`,
`skeleton-line`/`skeleton-block`, `spinner`, `status-ok`/`-warn`/`-fail`/`-unknown` (mit `.dot`),
`facts`/`fact`, `stack`/`cluster`/`grid-auto`, `hint`, `mono`, `sr-only`, `app-header`/`brand`/
`account-menu`/`account-btn`/`account-dropdown`/`account-item`.

Quelle für alle: `shared/tokens.css:1–1781` (Kopf dokumentiert unter Punkt 5 „Bausteine" ab Zeile 39
selbst, dass `.btn-icon` vorher 5× und `.tabs/.tab-btn` 4× dupliziert waren — bereits konsolidiert).

### 1.2 Fehlende Komponenten (für Abschnitt 17/18 des Nutzerauftrags)

Keine einzige Zeile Treffer für: `sidepanel`/`side-panel`, `filterbar`/`filter-bar`, `toast`,
`live-region` (nur punktuelles `aria-live` in einzelnen App-`index.html`, keine Shared-Klasse),
`offline`, `retry`, `\.tag\b` (die Klasse `.chip`/`.chip[aria-pressed]` deckt Filter ab, aber kein
generischer Status-Tag). Fehlt komplett:

- **Sidepanel** (Kunden-Cockpit, Command Palette braucht Ähnliches) — keine Slide-in-/Overlay-Klasse
  außer dem modalen `.dialog-card`.
- **Mobile Nav / Sheet** — keine Hamburger-/Sheet-Komponente; `.app-header nav` ist reines Flex ohne
  Breakpoint-Verhalten.
- **Filterleiste** — `.chips` existiert als Pillengruppe, aber keine Leiste mit Label + Chips +
  Reset in einem Baustein.
- **Toast/Live-Region** — `.flash`/`.flash-error` ist eine *statische* Inline-Meldung im Formularfluss
  (`shared/tokens.css:1234`), kein zeitgesteuertes Toast mit `role="status"`/`aria-live` außerhalb des
  Layoutflusses. Einzelne Apps bauen sich eigene `aria-live`-Regionen (z. B. `tickets/public/index.html`
  Benachrichtigungs-Badge, Zeile 27: `<p class="sr-only" id="notif-live" role="status"
  aria-live="polite"></p>`) — nicht als Shared-Komponente wiederverwendbar.
- **Auto-Save-Anzeige** — kein Baustein; `.btn[aria-busy="true"]`/`.btn.is-busy`
  (`shared/tokens.css:756`) deckt nur „Knopf während des Speicherns" ab, nicht ein feldnahes
  „Gespeichert ✓ / Speichert …"-Muster.
- **Fehler-/Teilfehler-/Offline-/Retry-Zustand** — `.callout-danger` existiert für einen einzelnen
  Block, aber kein Muster für „3 von 5 Quellen nicht erreichbar" (genau das, was die Attention Queue
  und `GET /api/console/attention` laut Rahmen Punkt 1/5 brauchen: Fan-out mit Teilausfällen).
- **Kritische Aktion** — `.btn-danger` existiert, aber kein Bestätigungs-/Doppelklick-Muster über den
  generischen `.dialog-card` hinaus.
- **Hintergrundauftrag** (RMM-Befehle, Exporte) — kein Fortschritts-/Warteschlangen-Baustein; doku
  hat eigene `.cmd-status`/`.agent-history-row`-Klassen (`doku/public/styles.css:1199–1207`), nicht
  geteilt.

### 1.3 Token-Inventar

`shared/tokens.css` definiert 61 eindeutige Custom Properties (`:root`, gespiegelt unter
`:root[data-theme="dark"]`). Die vom Auftrag angefragten Namen existieren **nicht** unter diesen
Bezeichnern — es gibt aber funktional entsprechende ältere Namen:

| Angefragt (Auftrag) | Existiert als | Zeile (hell/dunkel) |
|---|---|---|
| `surface` | — (kein Äquivalent) | – |
| `surface-raised` | `--card` | 59 / ~198 |
| `surface-subtle` | — (kein Äquivalent) | – |
| `text-primary` | `--text` | 60 / ~199 |
| `text-secondary` | — (kein Äquivalent, nur ein Grauton) | – |
| `text-muted` | `--muted` | 62 / ~201 |
| `border-default` | `--border` | 61 / ~200 |
| `border-strong` | — (kein zweiter Rahmenton) | – |
| `action-primary` | `--accent-solid` | 70 / 209 |
| `status-ok/-warn/-danger/-info` | `--ok`/`--warn`/`--danger`/`--info` | 90–93 / 214–217 |
| `focus-ring` | `--accent` (verwendet in `:focus-visible`, Zeile 344) | 344 |

Zusätzlich: `doku/public/styles.css` verwendet an mehreren Stellen Token-Namen, die es in
`shared/tokens.css` **gar nicht gibt**, mit hartem Hex-Fallback — dieser Fallback ist dadurch live
aktiv und weicht von den echten Marken-/Statusfarben ab (siehe P1-3 unten):

- `var(--warning, #c98a00)` (`doku/public/styles.css:1200`) — `--warning` existiert nicht, tokens.css
  kennt nur `--warn: #8a6400` (hell) / `#d9a441` (dunkel). Fallback-Farbe weicht ab.
- `var(--success, #2e9e5b)` (`doku/public/styles.css:1207`) — `--success` existiert nicht, tokens.css
  kennt nur `--ok: #3f7d4e` (hell) / `#6aae7c` (dunkel). Fallback-Farbe weicht ab.
- `var(--accent-contrast, #fff)` (`doku/public/styles.css:1188`) — existiert nirgends, aber laut
  Kommentaren in tokens.css (Zeile 70/209: „gegen weiße Schrift" berechnet) ist `#fff` tatsächlich der
  korrekte, themenunabhängige Wert — kandidiert als echter neuer Token, kein Alias.
- `var(--surface-2, rgba(127,127,127,.06))` und `var(--surface-2, rgba(127,127,127,.15))`
  (`doku/public/styles.css:1199,1202`) — zwei verschiedene Deckkraftstufen unter demselben
  nicht-existenten Namen; braucht einen echten neuen Ton, kein reiner Alias.

**Vorschlag: Alias-Schicht** (neuer Block in `shared/tokens.css`, direkt nach den bestehenden
`:root`/`:root[data-theme="dark"]`-Blöcken, Bestand bleibt unverändert):

```css
/* --- Semantische Alias-Schicht (Ops-Console, 2026-09-22) ---------------------
   Zeigt nur auf bestehende Werte, ersetzt nichts. Neue Bausteine (Sidepanel,
   Toast, Filterleiste, Shell) benutzen diese Namen; Bestand bleibt unverändert
   auf --bg/--card/--text/--muted/--border/--accent-solid/--ok/--warn/--danger. */
:root {
  --surface: var(--bg);
  --surface-raised: var(--card);
  --surface-subtle: color-mix(in srgb, var(--card) 55%, var(--bg));
  --text-primary: var(--text);
  --text-secondary: var(--muted);
  --text-muted: var(--muted);
  --border-default: var(--border);
  --action-primary: var(--accent-solid);
  --action-primary-hover: var(--accent-solid-hover);
  --status-ok: var(--ok);
  --status-warn: var(--warn);
  --status-danger: var(--danger);
  --status-info: var(--info);
  --focus-ring: var(--accent);
  /* Kein Alias, weil es keinen zweiten Grau-/Rahmenton im Bestand gibt — echte
     neue Werte, s. Begründung oben (doku-Fallbacks driften sonst weiter ab): */
  --border-strong: color-mix(in srgb, var(--text) 28%, var(--border));
  --success: var(--ok);        /* deckt doku var(--success, #2e9e5b) ab */
  --warning: var(--warn);      /* deckt doku var(--warning, #c98a00) ab */
  --accent-contrast: #fff;     /* themenunabhängig, s. Kommentar --accent-solid */
  --surface-2: color-mix(in srgb, var(--text) 8%, transparent);   /* ersetzt rgba(127,127,127,.06/.15) */
}
```
Dark-Theme-Block braucht keine eigene Wiederholung außer `--border-strong`/`--surface-2` (beide über
`color-mix` bereits themenrelativ) und `--accent-contrast` (konstant `#fff` in beiden Themes laut
Kommentar). Sobald `--warning`/`--success` real existieren, springen `doku/public/styles.css:1200,1207`
automatisch auf die korrekten Marken-Töne — kein Diff in doku nötig, nur der neue Block in tokens.css.

---

## 2. Hart codierte Farben (`grep -rnE '#[0-9a-fA-F]{3,8}\b|rgba?\('`, ohne node_modules/SVG-`fill`)

| App | Treffer | Wichtigste Stellen | Ersetzt durch |
|---|---:|---|---|
| **doku** | 42 | `styles.css:22–28` (7× `--type-*` Legendenfarben für Netzobjekte, bewusst eigenständige Palette – kein Alias-Kandidat); `styles.css:1188` `--accent-contrast,#fff`; `styles.css:1199/1202` `--surface-2,rgba(127,127,127,…)`; `styles.css:1200` `--warning,#c98a00` (driftet von `--warn`); `styles.css:1207` `--success,#2e9e5b` (driftet von `--ok`); `app.js:6858` Inline-`style="border-left:3px solid var(--danger,#d0413b)"` | neue Alias-/Realwerte aus 1.3 (`--warning`,`--success`,`--accent-contrast`,`--surface-2`); `--danger`-Fallback ist harmlos (Token existiert bereits, Fallback greift nie) |
| **go** | 7 | `styles.css:128,257` `background:#fff`/`color:#fff` auf `--warn`-Fläche (Kommentar Zeile 249 dokumentiert selbst einen früheren Kontrastfehler); `styles.css:273` `.preview-box` fest `#fff`/`#111`; `styles.css:276` `.edit-overlay` `rgba(0,0,0,0.5)` | `--accent-contrast`/`--surface`/`--text-primary`; Overlay-Hintergrund auf neuen `--scrim`-artigen Wert (s. Dialog-Vorschlag) |
| **emergency** | 13 (11 davon in `@media print`, Zeile 190–204) | `styles.css:194–203`: `--bg/--card/--text/--border/--danger/--ok/--warn/--accent`→feste Hex-Werte, **absichtlich** dokumentiert („Schwarz auf Weiß unabhängig vom Thema … Drucker kennt kein dunkles Thema", Zeile 191/192) | **nicht anfassen** — bewusste Ausnahme, wie doku `.btn-icon` |
| **know** | 4 | `styles.css:99,427` `color:#fff` auf `--accent-solid`-Fläche; `styles.css:255,370` weitere `#fff` auf farbigem Grund | `--accent-contrast` |
| **tickets** | 3 | `styles.css:183` `color:#fff`; `styles.css:199,303` `box-shadow: var(--shadow-2, 0 8px 24px rgb(0 0 0 / 18%))` (Fallback aktiv, `--shadow-2` existiert nicht, tokens.css kennt nur `--shadow-lg`) | `--accent-contrast`; `--shadow-2`→`--shadow-lg`-Alias ergänzen |
| **pass** | 5 | `styles.css:153,201` QR-Code-Hintergrund `#fff` (**bewusst** — QR-Codes brauchen echtes Weiß unabhängig vom Theme, sonst scannt das Gerät nicht); `lib/qrcode.js:484` Bibliothekscode | **nicht anfassen** (QR-Kontrast), Bibliothekscode ohnehin extern |
| **profile** | 1 | `styles.css:31` `background:#fff` | `--surface-raised` |
| **runbooks** | 6 | alle in `@media print` (`styles.css:145–156`) | **nicht anfassen** — Druckausgabe, gleiche Begründung wie emergency |
| convert/customers/labels/lookup/share/sites-admin/speak/status | 0 | — | — |

**Fazit:** nur go/know/profile/tickets + der Token-lücken-Teil von doku sind echte P2-Fixes; emergency/
runbooks/pass-Treffer sind dokumentierte, korrekte Ausnahmen und sollen nicht angefasst werden.

---

## 3. Reduced Motion

Globale Regel: `shared/tokens.css:1380–1388`:

```css
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.01ms !important;
    scroll-behavior: auto !important;
  }
  .skeleton-line, .skeleton-block { background: var(--border); }
}
```
Das killt ausnahmslos **jede** Animation/Transition — auch die kurzen Statusrückmeldungen, die laut
Rahmen Punkt 8 bleiben sollen (`.flash`/`.flash-error` Fade-in `shared/tokens.css:1234–1240`,
`.btn[aria-busy]`-Spinner `shared/tokens.css:756–762`, `.dialog-card`-Einblendung `shared/tokens.css:1148–1157`,
Hover-Übergänge auf `.chip`/`.tab-btn`/`.btn-icon`). Einzige App-eigene Regel: `doku/public/styles.css:1064–1066`
(`prefers-reduced-motion: no-preference`, gated nur eine Eintritts-Animation für `.dev-detail`, kein
`reduce`-Gegenstück, keine Kollision zu erwarten).

**Vorschlag Ersatzregel** (ersetzt den `reduce`-Block 1:1, gleiche Stelle):

```css
@media (prefers-reduced-motion: reduce) {
  /* Bewegung/Parallax/Shimmer aus: Layoutverschiebende oder dekorative Animation. */
  main, .dialog-card, .account-dropdown, .menu, .skeleton-line, .skeleton-block,
  *[class*="parallax"] {
    animation: none !important;
  }
  .skeleton-line, .skeleton-block { background: var(--border); animation: none !important; }
  /* Kurze Opazitäts-Rückmeldung bleibt hörbar/sichtbar, nur schneller statt bewegt: */
  .flash, .flash-error, .btn[aria-busy="true"]::before, .btn.is-busy::before {
    transition-duration: 120ms;
  }
  /* Fokus-/Statuswechsel (Farbe, Rahmen, outline) bleiben in normaler Dauer sichtbar —
     kein *,*::before,*::after-Blanket-Override mehr, darum keine Zeile dafür nötig. */
  html { scroll-behavior: auto; }
}
```
Damit fallen genau die layoutbewegten/dekorativen Keyframes (`view-in`, `dialog-in`, `menu-in`,
zukünftige Parallax-Klassen) weg, während Hover-/Fokus-Farbübergänge (`.chip:hover`, `.tab-btn`,
`:focus-visible`) unangetastet bleiben — die sind für die Wahrnehmung von Zustand wichtig, nicht
Bewegung im WCAG-2.3.3-Sinn.

---

## 4. Touch-Ziele

| Selektor | Datei:Zeile | Aktuelle Höhe (aus CSS) | Vorschlag |
|---|---|---|---|
| `know/public/styles.css` `.tag-chip` | `88–97` | `padding:2px 8px` + `--fs-2xs` (~11px) ≈ **20–21px** | `min-height:44px` nicht sinnvoll (Tag-Wolke), stattdessen `padding:0.45rem 0.7rem` (≈ 28px) **plus** unsichtbare Hit-Area via `::before{content:"";position:absolute;inset:-10px}` auf `position:relative` |
| `know/public/styles.css` `.tag` | `239–247` | `padding:1px 6px` ≈ **18–19px** | wie `.tag-chip`, gleiche `::before`-Hit-Area (read-only Anzeige, aber teils klickbar für Filter) |
| `shared/tokens.css` `.chip` | `932–945` | `padding:0.25rem 0.7rem` + `--fs-xs` ≈ **24–25px** | `padding:0.4rem 0.8rem` → ≈ 32px, plus `::before`-Hit-Area auf 44px, da `.chip` shared ist (wirkt auf alle Apps) |
| `shared/tokens.css` `.tab-btn` | `868–889` | `min-height:40px` | `min-height:44px` (eine Zeile, shared) |
| `shared/tokens.css` `.app-header .brand a` | `1274–1278` | kein `padding`/`min-height` — Klickfläche = reine Zeilenhöhe (`--fs-base` × `line-height`) ≈ **22–24px** | `padding-block:0.6rem;margin-block:-0.6rem` (vergrößert Hit-Area ohne Layoutverschiebung) |
| `doku/public/styles.css` `.btn-icon` (über `shared/tokens.css:726–741`) | `726` (shared) | **30×30px** | **bewusste Ausnahme laut Auftrag — nicht anfassen.** Kommentar in `shared/tokens.css:722–725` begründet die Größe explizit (rahmenlos in Zeilen/Feldern, sonst „Knopfleiste"-Optik); dieselbe Klasse wird auch in know/labels/lookup/pass verwendet, überall identisch beabsichtigt. |
| Tabellen-Aktionen (`.btn-icon` in `data-table`-Zellen, z. B. `tickets/public/app.js:415,1059,1077`) | — | 30×30px (gleiche shared Klasse) | wie oben, bewusste Ausnahme; falls die Shell hier künftig Primäraktionen statt Sekundäraktionen platziert, dann `.btn-sm` (Zeile ~693–698, `min-height:32px`) statt `.btn-icon` verwenden |

---

## 5. Tabellen (`grep -rn '<table' <app>/public/app.js`)

~55 Tabellen-Renderer in 11 Apps (customers, doku ×15, emergency ×6, know 0, lookup ×2, runbooks ×6,
sites-admin ×1, status ×13, tickets ×14). **Kein einziger** hat `scope="col"`, `scope="row"`,
`<caption>` oder `aria-label` am `<table>` (0 Treffer über alle Apps hinweg per Regex-Scan). Alle
nutzen `.table-wrap { overflow-x: auto; }` (`shared/tokens.css:1219` Bereich) als einzige
Responsive-Strategie — **kein** Kartenfallback irgendwo im Stack.

**Klickbare Zeilen** — nur `tickets` implementiert das im Auftrag beschriebene Muster
(`tickets/public/app.js:437–461`):
```js
(t) => `<tr class="ticket-row" data-id="${t.id}" tabindex="0">…</tr>`
...
function wireTicketRows(scope) {
  scope.querySelectorAll(".ticket-row").forEach((row) => {
    const go = () => navigate(`#/tickets/${row.dataset.id}`);
    row.addEventListener("click", (e) => { if (!e.target.closest(".select-cell")) go(); });
    row.addEventListener("keydown", (e) => {
      if (e.target.closest(".select-cell")) return;
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); go(); }
    });
  });
}
```
`tabindex="0"` + Enter/Space-Handler sind vorhanden, aber die Zeile ist kein `<a>`, hat kein
`role="link"`/`aria-label` und keinen Mittelklick-„neuer Tab"-Pfad — Screenreader-Nutzer bekommen eine
namenlose `<tr>` vorgelesen, Maus-Power-User können nicht strg-klicken. **Vorschlag** (Diff-Skizze,
`tickets/public/app.js:433–450`, Spalte „Nr." wird Link, Zeile bleibt klickbar):

```diff
-      <td class="ticket-number">${escapeHtml(t.label)}</td>
+      <td class="ticket-number"><a href="#/tickets/${t.id}" class="row-link">${escapeHtml(t.label)}</a></td>
```
```diff
 function wireTicketRows(scope) {
   scope.querySelectorAll(".ticket-row").forEach((row) => {
-    const go = () => navigate(`#/tickets/${row.dataset.id}`);
-    row.addEventListener("click", (e) => { if (!e.target.closest(".select-cell")) go(); });
-    row.addEventListener("keydown", (e) => {
-      if (e.target.closest(".select-cell")) return;
-      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); go(); }
-    });
+    // Zeilenklick delegiert an den echten Link (Strg-Klick/neuer Tab funktioniert automatisch);
+    // tabindex/keydown auf der <tr> entfallen, der <a> ist ohnehin fokussierbar.
+    row.addEventListener("click", (e) => {
+      if (e.target.closest(".select-cell, a")) return;
+      row.querySelector(".row-link")?.click();
+    });
   });
 }
```
Dieselbe Umstellung gilt sinngemäß für alle anderen Tabellen mit interaktiven Zeilen (doku
`data-table`/`sortable-table`, `status/public/app.js` Monitor-Listen).

**scope/caption-Fix** (Beispiel-Diff für einen typischen Renderer, `tickets/public/app.js:434`):
```diff
-    <thead><tr>...<th>Nr.</th><th>Titel</th>...</tr></thead>
+    <caption class="sr-only">Ticketliste</caption>
+    <thead><tr>...<th scope="col">Nr.</th><th scope="col">Titel</th>...</tr></thead>
```
Analog für alle ~55 Renderer — mechanischer Fix, aber wegen der Menge P1 (Umfang) statt Einzel-P3.

---

## 6. Skip-Links, Landmarks, Fokus

| App | `<main id>` | Skip-Link | `<nav aria-label>` | `data-app` |
|---|---|---|---|---|
| convert | ✓ `id="view"` | ✗ | ✗ | ✓ |
| customers | ✗ | ✗ | ✗ | ✓ |
| doku | ✓ `id="view"` | ✗ | ✗ | ✓ |
| emergency | ✗ | ✗ | ✗ | ✓ |
| go | ✓ `id="view"` | ✗ | ✓ (`role="tablist" aria-label="Bereiche"`, Subnav — nicht die Hauptnav) | ✓ |
| know | ✗ | ✗ | ✗ | ✓ |
| labels | ✗ | ✗ | ✗ | ✓ |
| lookup | ✓ `id="view"` | ✗ | ✗ | ✓ |
| pass | ✓ `id="view"` | ✗ | ✗ | ✓ |
| profile | ✗ | ✗ | ✗ | ✓ |
| runbooks | ✗ | ✗ | ✗ | ✓ |
| share | ✓ `id="view"` | ✗ | ✗ | ✓ |
| sites-admin | ✓ `id="view"` | ✗ | ✗ | ✓ |
| speak | ✓ `id="view"` | ✗ | ✗ | ✓ |
| status | ✗ | ✗ | ✗ | ✓ |
| tickets | ✗ | ✗ | ✗ | ✓ |

**0 von 16 Apps** haben einen Skip-Link. **7 von 16** (customers, emergency, know, labels, profile,
status, tickets) haben gar kein `id` auf `<main>` — Skip-Link-Ziel und geplantes Shell-Markup
(„braucht `<main id="main">`") fehlen dort komplett. Nur `go` beschriftet irgendein `<nav>`; die
Haupt-Kopfzeilen-`<nav>` (`.app-header nav`, aus `tickets/public/index.html:18` z. B.) ist in **keiner**
App beschriftet — sobald die Shell eine zweite, globale `<nav>` in denselben Header einhängt (Rahmen
Punkt 3), gibt es zwei unbeschriftete Navigationslandmarken auf jeder Seite.

Fokusstile: `:focus-visible { … }` global in `shared/tokens.css:344` + Dark-Override `:348` — sauber
zentral, gilt für alle Apps. `.tab-btn:focus-visible` hat einen Sonderfall (`outline-offset:-2px`,
Zeile 889) — bewusst, wegen Rahmenüberlappung in Pillenreitern.

Dialoge (`role="dialog"`/`aria-modal`): nur **4 von 6** Apps mit `.dialog-card`-Nutzung setzen es
korrekt — `tickets`, `customers`, `emergency`, `runbooks` haben `role="dialog"` **und**
`aria-modal="true"` in `public/app.js`. **doku** (`public/app.js:7258,7327` u. a., viele
`.dialog-card`-Templates über die 7436 Zeilen verteilt) und **status** (`public/app.js`) nutzen
`.dialog-card`/`#dialog-overlay`, aber **ohne** `role="dialog"` oder `aria-modal` — Screenreader
bekommen keinen Hinweis, dass der Rest der Seite gerade nicht erreichbar sein soll. Fokusfalle/
Rückgabe (`document.activeElement`-Merken vor dem Öffnen) ist in 8 Apps referenziert (tickets,
customers, runbooks, emergency, doku, know, pass, convert) — status hat auch dafür keinen Treffer,
also wahrscheinlich weder ARIA noch Fokus-Rückgabe für seine Dialoge.

Live-Regions (`aria-live`/`role="status"`/`role="alert"`) kommen in 13 der 16 `index.html` vor
(fehlen in emergency, customers, runbooks) — meist die Benachrichtigungs-Badge, nicht als
wiederverwendbarer Baustein (s. 1.2).

---

## 7. Responsive

Breakpoints in `shared/tokens.css`: nur **zwei**, `520px` und `640px` (Kopfzeile/Kontomenü-mobil).
App-eigene Breakpoints, alle unkoordiniert, kein gemeinsamer Skalen-Token:

| App | Breakpoints (px) |
|---|---|
| customers | 860 |
| doku | 640, 720, 760, 899, 900, 1000, 1200 |
| go | 480, 720 |
| know | 640 |
| labels | 560 |
| share | 480 |
| status | 640 |
| tickets | 800 |

`tickets` (8 Tabellenspalten + Auswahl-Checkbox = 9 Felder, `tickets/public/app.js:434`) hat nur einen
Breakpoint bei 800px und darunter keine Kartenansicht — bei 375px läuft die Tabelle über die Breite,
`.table-wrap { overflow-x:auto }` fängt es horizontal-scrollbar auf, aber alle 9 Spalten bleiben
nebeneinander (kein Spaltenausblenden, kein Kartenlayout). Gleiches Muster in `doku` (viele
Tabellenvarianten, `data-table`/`sortable-table`/`ci-users-table`/`ci-devices-table`) und `status`
(Monitor-, Vorfalls-, Eskalationstabellen).

`white-space:nowrap` kommt in 10 Apps vor (Spitzenreiter doku mit 13 Treffern, `min-width`-Werte bis
1200px in `doku/public/styles.css`) — jede dieser Stellen ist ein potenzieller Horizontal-Overflow bei
375px, wurde aber nicht einzeln gegen die volle Seite geprüft (kein Browser in dieser Phase).

---

## 8. Ladezustände

Skeletons (`grep -rn skeleton <app>/public/app.js`): **vorhanden** in customers (6), doku (5),
emergency (3), runbooks (3), share (3), sites-admin (2), speak (4), status (4), tickets (9,
höchster Wert). **Kein** Treffer (leeres `<main>` beim Start, keine Skeletons) in **convert, go, know,
labels, lookup, pass, profile** — 7 von 16 Apps zeigen beim ersten Laden nichts außer einem leeren
`<main>`, bis der erste Fetch zurückkommt.

Start-Fetch-Muster (`init()`): die meisten Apps laden `/api/me` + `/api/meta` parallel über
`Promise.all` (Beispiel `tickets/public/app.js` `init()`: `const [m, mt] = await Promise.all([api("/api/me"), api("/api/meta")])`,
ebenso `customers`). `status` lädt nur `/api/me` seriell (kein zweiter Aufruf im kritischen Pfad, daher
unkritisch). `know` hat 35 `await fetch`-Aufrufe im gesamten `app.js`, aber nur 1 `Promise.all` insgesamt
— die meisten View-Wechsel dürften seriell nachladen (nicht am kritischen Startpfad, aber pro
Ansichtswechsel spürbar, keine Einzelstellen in dieser Phase verifiziert).

---

## 9. Performance-Ist (statisch)

| App | Dateien (CSS+JS) | Summe KB |
|---|---:|---:|
| doku | 6 | **530** (davon `app.js` allein 7436 Zeilen, `styles.css` 1399 Zeilen — ein einziges unaufgeteiltes Bündel, kein Code-Splitting) |
| tickets | 6 | 198 |
| pass | 13 | 150 |
| convert | 15 | 105 |
| know | 5 | 93 |
| status | 4 | 82 |
| lookup | 2 | 79 |
| runbooks | 2 | 71 |
| emergency | 2 | 63 |
| go | 11 | 63 |
| customers | 2 | 54 |
| speak | 2 | 52 |
| labels | 2 | 48 |
| share | 4 | 40 |
| sites-admin | 2 | 14 |
| profile | 2 | 4 |

`<script>`-Reihenfolge stimmt mit Bauregel 5 überein: `brand.js`→`theme.js`→`links.js` liegen im
`<head>` **vor** `styles.css` (Beispiel `tickets/public/index.html:7–13`) — bewusst blockierend, um
Theme-/Marken-Flackern zu vermeiden, kein `defer`. `account-menu.js`/`tablist.js`/
`assistant-widget.js`/`app.js` liegen direkt vor `</body>` (Abstand nur 32–38 Zeichen in allen
geprüften Beispielen) — schon „am Ende", `defer` würde hier kaum noch etwas bringen.

`express.static` setzt bereits `{ maxAge: "5m" }` in jeder App (z. B. `doku/server.js:6377`) —
bewusst so gelöst, weil Caddys `header`-Direktive einen vom Upstream bereits gesetzten
Cache-Control-Header nicht ersetzt, sondern verdoppelt (Kommentar `caddy/Caddyfile:77–85` dokumentiert
den früher live aufgetretenen Doppelwert-Bug). Kompression ist bereits aktiv:
`caddy/Caddyfile:87` `encode zstd gzip` im `(perf)`-Snippet, gemessen 75–79 % Reduktion laut Kommentar.
`/shared/*` wird über einen eigenen statischen Caddy-Container ausgeliefert
(`shared/Caddyfile:12`: `header Cache-Control "public, max-age=300"`), ebenfalls 5 Minuten, ohne
Versions-Query.

**Mit vertretbarem Aufwand besser:**
- `shared/tokens.css` (1782 Zeilen) und `shared/*.js` werden von **jeder** der 16 Apps auf **jeder**
  Seite geladen, aber nur 5 Minuten gecacht — ein `?v=<kurzer-hash>`-Query-Parameter in jedem
  `<link>`/`<script src>` plus `max-age=31536000, immutable` am `shared`-Container würde
  Folgeaufrufe quasi kostenlos machen, ohne Rollout-Risiko (Query ändert sich nur bei echtem Update).
  Betrifft `shared/Caddyfile:12` + alle 16 `index.html`-Kopfzeilen.
- `doku/public/app.js` (7436 Zeilen, größte Einzeldatei im Stack) ist der einzige ernsthafte
  Perf-Ausreißer; Aufteilung nach Funktionsbereich (wie doku es für `documents-ui.js`/`assets-ui.js`
  bereits tut) wäre ein Umsetzungsthema, kein Analysepunkt dieser Runde.
- Kein `defer` auf den drei Head-Skripten wäre unkritisch nachrüstbar (sie sind klein), bringt aber
  wegen der bewussten Blockierung fürs Theme kaum Zugewinn — **keine Empfehlung**, Status quo lassen.

---

## Ergebnistabelle (P1/P2/P3)

| # | Prio | Befund | Betrifft | Beleg |
|---|---|---|---|---|
| 1 | **P1** | Kein Skip-Link in irgendeiner App | alle 16 | Abschnitt 6 |
| 2 | **P1** | `<main id>` fehlt in 7 Apps (customers, emergency, know, labels, profile, status, tickets) | 7 Apps | Abschnitt 6 |
| 3 | **P1** | Keine `<nav aria-label>` auf der Haupt-Kopfzeilennavigation (außer go-Subnav) — kollidiert mit geplanter zweiter Shell-Nav im selben `<header>` | alle 16 | Abschnitt 6, Rahmen Punkt 3 |
| 4 | **P1** | Kein `scope="col"/"row"`, keine `<caption>`/`aria-label` an irgendeiner der ~55 Tabellen | 11 Apps | Abschnitt 5 |
| 5 | **P1** | doku- und status-Dialoge ohne `role="dialog"`/`aria-modal` (im Gegensatz zu tickets/customers/emergency/runbooks) | doku, status | Abschnitt 6 |
| 6 | **P1** | Klickbare Tabellenzeile (tickets) ist `<tr tabindex>` statt Link — kein Linkziel, kein Mittelklick, keine Screenreader-Rolle | tickets | Abschnitt 5 |
| 7 | **P1** | Token-Lücke `--warning`/`--success`/`--accent-contrast`/`--surface-2` fehlt in tokens.css → doku-Fallback-Hex driftet sichtbar von den echten Marken-/Statusfarben ab (beide Themes) | doku | Abschnitt 1.3, 2 |
| 8 | P2 | Touch-Ziele unter 44px: `.chip` (~25px, shared, wirkt auf alle Apps), know `.tag-chip`/`.tag` (~20px), `.tab-btn` (40px), Brand-Links (~24px) | shared + know | Abschnitt 4 |
| 9 | P2 | Kein Kartenfallback für Tabellen auf Mobile, nur horizontales Scrollen (`table-wrap{overflow-x:auto}`) | alle Tabellen-Apps | Abschnitt 5, 7 |
| 10 | P2 | Globale `prefers-reduced-motion:reduce`-Regel killt auch kurze Statusrückmeldungen (Flash, Spinner, Dialog-Einblendung) | shared (alle Apps) | Abschnitt 3 |
| 11 | P2 | Fehlende Shared-Komponenten: Sidepanel, mobile Nav/Sheet, Filterleiste, Toast/Live-Region, Auto-Save-Anzeige, Teilfehler-/Offline-/Retry-Zustand, kritische Aktion, Hintergrundauftrag | shared | Abschnitt 1.2 |
| 12 | P2 | 7 Apps (convert, go, know, labels, lookup, pass, profile) zeigen leeres `<main>` ohne Skeleton beim ersten Laden | 7 Apps | Abschnitt 8 |
| 13 | P2 | Hart codierte Farben in go/know/profile/tickets (kein Token) | 4 Apps | Abschnitt 2 |
| 14 | P3 | Uneinheitliche Breakpoints (8 Apps, 8 verschiedene Werte, keine gemeinsame Skala) | 8 Apps | Abschnitt 7 |
| 15 | P3 | `/shared/*` nur 5 Minuten gecacht statt versioniert langfristig | shared | Abschnitt 9 |
| 16 | P3 | doku/public/app.js einzelne 7436-Zeilen-Datei ohne Splitting | doku | Abschnitt 9 |
| — | dokumentiert, keine Aktion | doku/know/lookup/pass `.btn-icon` 30×30px (bewusste Ausnahme), emergency/runbooks Print-Hex, pass QR-Weiß | — | Abschnitt 2, 4 |

---

## Vorschlag: neue Shared-Komponenten (Markup + CSS-Skizze, beide Themes)

### Toast / Live-Region

```html
<div id="toast-region" class="toast-region" role="status" aria-live="polite" aria-atomic="true"></div>
```
```js
function showToast(message, variant = "ok") {  // variant: ok|warn|danger
  const el = document.createElement("div");
  el.className = `toast toast-${variant}`;
  el.textContent = message;
  document.getElementById("toast-region").appendChild(el);
  setTimeout(() => el.remove(), 5000);
}
```
```css
.toast-region {
  position: fixed; bottom: var(--space-5); right: var(--space-5);
  display: flex; flex-direction: column; gap: var(--space-2);
  z-index: 80; max-width: min(360px, calc(100vw - 2 * var(--space-5)));
}
.toast {
  background: var(--surface-raised); border: 1px solid var(--border-default);
  border-left: 3px solid var(--status-ok); border-radius: var(--radius-md);
  box-shadow: var(--shadow-lg); padding: var(--space-3) var(--space-4);
  font-size: var(--fs-sm); color: var(--text-primary);
}
.toast-warn { border-left-color: var(--status-warn); }
.toast-danger { border-left-color: var(--status-danger); }
@media (prefers-reduced-motion: no-preference) {
  .toast { animation: view-in var(--dur-2) var(--ease-out); }
}
```
Funktioniert in beiden Themes ohne weitere Anpassung, da nur semantische Tokens verwendet werden
(`--surface-raised`/`--border-default`/`--status-*` aus der Alias-Schicht, Abschnitt 1.3).

### Teilfehler-/Offline-/Retry-Zustand (für `GET /api/console/attention`-Fan-out)

```html
<div class="degraded-banner" role="status">
  <span class="degraded-banner-icon" aria-hidden="true"><!-- Inline-SVG Warndreieck --></span>
  <span>3 von 5 Quellen nicht erreichbar — <button type="button" class="btn-ghost btn-sm" data-retry>erneut versuchen</button></span>
</div>
```
```css
.degraded-banner {
  display: flex; align-items: center; gap: var(--space-2);
  background: color-mix(in srgb, var(--status-warn) 12%, var(--surface));
  border: 1px solid var(--status-warn); border-radius: var(--radius-md);
  padding: var(--space-2) var(--space-3); font-size: var(--fs-sm); color: var(--text-primary);
}
```

### Filterleiste (Label + Chips + Reset, baut auf vorhandenem `.chips`/`.chip` auf)

```html
<div class="filterbar">
  <span class="filterbar-label">Filter</span>
  <div class="chips" role="group" aria-label="Filter">
    <button type="button" class="chip" aria-pressed="true">Offen<span class="chip-count">12</span></button>
    <button type="button" class="chip" aria-pressed="false">Kritisch</button>
  </div>
  <button type="button" class="btn-ghost btn-sm filterbar-reset">Zurücksetzen</button>
</div>
```
```css
.filterbar {
  display: flex; align-items: center; gap: var(--space-3); flex-wrap: wrap;
  padding: var(--space-2) 0; border-bottom: 1px solid var(--border-default);
}
.filterbar-label { font-size: var(--fs-xs); color: var(--text-secondary); }
```

### Sidepanel (Kunden-Cockpit / Command Palette)

```html
<div class="sidepanel-overlay hidden" id="sidepanel-overlay">
  <aside class="sidepanel" role="dialog" aria-modal="true" aria-label="Kunden-Detail">
    <header class="sidepanel-head"><h2>…</h2><button class="icon-btn" aria-label="Schließen">×</button></header>
    <div class="sidepanel-body">…</div>
  </aside>
</div>
```
```css
.sidepanel-overlay { position: fixed; inset: 0; background: rgba(0,0,0,.4); z-index: 70; }
.sidepanel {
  position: fixed; top: 0; right: 0; bottom: 0; width: min(420px, 100vw);
  background: var(--surface-raised); border-left: 1px solid var(--border-default);
  box-shadow: var(--shadow-elevated); display: flex; flex-direction: column;
}
.sidepanel-head { display: flex; align-items: center; justify-content: space-between; padding: var(--space-4); border-bottom: 1px solid var(--border-default); }
.sidepanel-body { padding: var(--space-4); overflow-y: auto; }
@media (max-width: 640px) { .sidepanel { width: 100vw; } }
@media (prefers-reduced-motion: no-preference) {
  .sidepanel { animation: sidepanel-in var(--dur-2) var(--ease-out); }
  @keyframes sidepanel-in { from { transform: translateX(16px); opacity: 0; } }
}
```

---

## Was die Shell an Markup je App braucht

| App | `<main id>` heute | Kopfzeile heute (`app-header`) | Nötige Änderung für Shell |
|---|---|---|---|
| convert | `id="view"` ✓ | Standard `.brand`/`nav`/Kontomenü | keine (nur `data-app` schon da) |
| customers | **fehlt** | Standard | `id="main"` auf `<main>` ergänzen |
| doku | `id="view"` ✓ | Standard | keine |
| emergency | **fehlt** | Standard, aber eigene Print-Overrides | `id="main"` ergänzen; Shell-Skript per `@media print`-Regel ausblenden wie `.app-header` schon (`emergency/public/styles.css:191`) |
| go | `id="view"` ✓ | Standard + eigene `.subnav[role=tablist]` unterhalb | keine; Shell-Nav darf `.subnav` nicht überlagern (separate Ebene) |
| know | **fehlt** | Standard | `id="main"` ergänzen |
| labels | **fehlt** | Standard | `id="main"` ergänzen |
| lookup | `id="view"` ✓ | Standard | keine |
| pass | `id="view"` ✓ | Standard | keine |
| profile | **fehlt** | Standard | `id="main"` ergänzen |
| runbooks | **fehlt** | Standard | `id="main"` ergänzen |
| share | `id="view"` ✓ | Standard | keine |
| sites-admin | `id="view"` ✓ | Standard | keine |
| speak | `id="view"` ✓ | Standard | keine |
| status | **fehlt** | Standard | `id="main"` ergänzen |
| tickets | **fehlt** | Standard, zusätzlich eigene `.notif-menu`/`aria-live`-Badge im Header | `id="main"` ergänzen; Shell-Nav muss neben `.notif-menu` Platz finden (Header wird enger) |

Zusätzlich **für alle 16 Apps** gleich: Skip-Link (`<a class="skip-link" href="#main">Zum
Hauptinhalt</a>` als erstes Element in `<body>`, vor `.app-header`) und ein `aria-label` auf der
Shell-`<nav>` (z. B. `aria-label="Hauptnavigation"`) sowie auf der bestehenden App-eigenen `<nav>`
(z. B. `aria-label="Kontoaktionen"`), damit zwei `<nav>`-Landmarken pro Seite unterscheidbar bleiben.
`shared/tokens.css` bekommt dafür eine `.skip-link`-Klasse (fehlt heute komplett):

```css
.skip-link {
  position: absolute; left: var(--space-3); top: -100%;
  background: var(--surface-raised); color: var(--text-primary);
  border: 1px solid var(--border-default); border-radius: var(--radius-sm);
  padding: var(--space-2) var(--space-3); z-index: 100;
  transition: top var(--dur-1) var(--ease-out);
}
.skip-link:focus { top: var(--space-3); }
```
