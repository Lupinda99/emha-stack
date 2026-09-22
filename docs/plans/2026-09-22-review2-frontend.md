# Review-Runde 2 — Reviewer E: Shell, Dashboard, Frontend, A11y

Branch `feat/ops-console`, Arbeitsbaum `C:\Users\User\emha-stack`. Basis der Korrekturen: `3d154c4`,
geprüfter Stand: `ff055aa` („Ops-Console Korrekturrunde 1"). Geprüfte Pfade: `shared/`,
`dashboard/`, alle 16 `<app>/public/`. Grundlage: `docs/plans/2026-09-22-review1-frontend.md`
(Befunde B1–B25) und die „Korrekturrunde 1"-Abschnitte in `docs/plans/2026-09-22-umsetzung-*.md`.
Nur gelesen, nichts geändert.

Methode: `git diff 3d154c4..HEAD` über alle Frontend-Pfade, dazu vier mechanische Durchläufe über
alle 17 `index.html` und alle 117 Dateien unter `shared/`, `dashboard/`, `*/public/`
(Kopf-Reihenfolge, Skip-Link/`main`-id/`nav aria-label`, Inline-Skripte und `on*=`-Attribute,
Emoji-Bereiche U+1F300–1FAFF / U+2600–27BF / U+FE0F, `innerHTML` mit Fremddaten).

---

## 1 · Die drei P1 aus Runde 1

| P1 | Status | Beleg |
|---|---|---|
| **B1** `.row-link`-Fläche ohne Bezugsrahmen | **behoben** | `shared/tokens.css:1792,1795,1800` — alle drei Regeln tragen jetzt dieselbe Bedingung `tr:has(> :is(td, th) > .row-link)`, und `::after` ist an diesen Kontext gebunden: `.data-table tbody tr:has(> :is(td, th) > .row-link) .row-link::after`. Ein `.row-link` außerhalb einer Tabellenzeile spannt keine Fläche mehr auf. `status/public/styles.css:138` setzt den Bezugsrahmen zusätzlich lokal (redundant, aber unschädlich) |
| **B2** `emergency` fehlt in der Shell-Navigation | **behoben, und die Ursache mit** | `shared/app-shell.js:78` (`{ slug: "emergency", label: "Notfallkarte", customerAware: true }`) plus `extraServerModules()` (Zeile 175–181): jedes Modul, das `nav.modules` kennt und die statische Liste nicht, erscheint von selbst im Werkzeugmenü, im Sheet (Zeile 1362) und in der Palette (`toolboxEntries()`, Zeile 549). Die Klasse Fehler ist damit geschlossen, nicht nur der Einzelfall |
| **B3** `go`/`speak` lesen `?customer=` nur aus dem Hash | **behoben** | `go/public/app.js:21-23` (`new URLSearchParams(window.location.search)`, Hash-Query gewinnt bei Überschneidung) + Wurzel-Umleitung nach `#/campaigns?customer=` (Zeile 30–37); `speak/public/app.js:160-170` (`searchCustomer` als Rückfall, Spiegelung in den Hash). `runbooks/public/app.js:187-192` wurde ungefragt mitgezogen (`parseHash()` merged `location.search` immer), `labels/public/app.js:940-956` liest `?customer=` jetzt überhaupt erst |

Kein P1 ist nur umbenannt oder wegkommentiert worden; in allen drei Fällen liegt die Korrektur an
der Stelle, an der der Fehler entstand, und B2 wurde strukturell statt punktuell gelöst.

---

## 2 · Befunde dieser Runde

### P2 — Fehlverhalten in Randfällen

#### E1 — `customerAware` für `lookup` und `sites` widerspricht sich jetzt andersherum als in B9

`shared/app-shell.js:79,86` · `customers/lib/console/modules.js:47,57`

```js
// Shell, Kommentar darüber: "Die customerAware-Werte hier sind an der Servertabelle ausgerichtet."
{ slug: "lookup", label: "Netzabfrage", customerAware: true },
{ slug: "sites",  label: "Websites",    customerAware: true },
```
```js
{ slug: "lookup", …, customerAware: false, … },
{ slug: "sites",  …, customerAware: false, … },
```

B9 wurde von zwei Seiten gleichzeitig „behoben": der Shell-Agent hat die Tabelle auf den damaligen
Serverwert `true` gezogen, der Customers-Agent hat den Server danach auf `false` gesetzt
(`docs/plans/2026-09-22-umsetzung-customers.md`, „lookup und sites sind `customerAware: false`
(Nachtrag des Koordinators)"). Ergebnis: Markup (`data-shell-customer="off"`) und Server stimmen
jetzt überein, die Shell-Tabelle als einzige nicht — und der Kommentar darüber behauptet das
Gegenteil. Mit laufender API gewinnt `moduleCustomerAware()` den Serverwert, der Fehler ist also
unsichtbar; **im statischen Modus** (API weg, 4xx/5xx, Sitzung frisch) hängt `withCustomer()` an
Netzabfrage und Websites ein `?customer=<uuid>`, das beide Apps ignorieren.

**Fix:** In `shared/app-shell.js` beide auf `customerAware: false` setzen. Dauerhaft: den Notvorrat
aus `modules.js` generieren statt ihn von Hand zu spiegeln — das ist der dritte Anlauf auf dieselbe
Doppelpflege.

#### E2 — B8 ist in `doku` nur zu zwei Dritteln angekommen: `.port.pending` fällt weiter auf 2,96:1

`doku/public/styles.css:397-400` · `shared/tokens.css:290-295`

```css
.port.pending {
  background: var(--accent);
  border-color: var(--accent);
  color: var(--accent-contrast);
```

`--accent-contrast` ist `#fff` und laut der neuen Tabelle in `tokens.css:279-283` ausdrücklich
**nur** für `--accent-solid` gedacht. Im dunklen Thema ist `--accent: #5b9bd5`; weiß darauf ergibt
nachgerechnet **2,96:1** — unter AA (4,5:1) und unter AA-groß (3:1). Die beiden anderen von B8
genannten Stellen sind korrigiert (`:350` und `:1188` benutzen jetzt `var(--on-accent)`, `:396`
`--accent-solid`), diese eine ist beim Umschreiben übersprungen worden. `.port.pending` ist kein
Randfall: es ist die Markierung „Port wird gerade zugewiesen" in der Patchfeld-Ansicht.

**Fix:** `color: var(--on-accent)` (ergibt im Dunkeln 6,07:1 gegen `--bg`, im Hellen unverändert
8,66:1). Gegenprobe: `know/public/styles.css:396,511,568` und `tickets/public/styles.css:185`
benutzen `--accent-contrast` durchweg auf `--accent-solid` bzw. `--danger` — dort stimmt es.

#### E3 — Ohne den Zeilen-Zuhörer öffnet die Auswahlzelle in `tickets` das Ticket

`tickets/public/app.js:650-656` (entfernt), `:636` · `shared/tokens.css:1795-1803`

```js
// vorher: if (e.target.closest(".select-cell, a, button, input, label, select")) return;
```
```html
<td class="select-cell"><label class="sr-only" …></label><input type="checkbox" …></td>
```

B20 verlangte das Entfernen des toten Zuhörers — richtig, sein Klickziel war bei einem Treffer auf
den Text immer schon der `<a>`. Die alte Wache hat aber zusätzlich `.select-cell` abgefangen, und
das war **nicht** tot: die Anhebung in tokens.css gilt nur für `:where(button, input, select,
a:not(.row-link))`, nicht für die `<td>` darum herum. Die 40 px breite Zelle enthält ein 24-px-Kästchen
plus Zellenpolster (`0.5rem 0.6rem`); alles daneben liegt jetzt unter der Zeilenfläche und navigiert
statt zu selektieren. Auf dem Telefon (`.data-table.is-cards`, `tickets/public/app.js:626`) wird die
Zelle zu einem eigenen Block — ein knapp danebengesetzter Finger öffnet das Ticket, statt es für die
Massenaktion auszuwählen.

**Fix:** `.select-cell` in die Anhebung aufnehmen:
`.data-table tbody tr:has(> :is(td, th) > .row-link) :where(.select-cell, button, input, select, a:not(.row-link)) { position: relative; z-index: 1; }`
in `shared/tokens.css:1800`. Deckt denselben Fall in jeder anderen Liste mit Auswahlspalte gleich mit ab.

#### E4 — Der Favoritenstern verliert beim Umschalten den Fokus — jetzt auch im Sheet

`shared/app-shell.js:618-620,552-554,1362-1373`

```js
prefs.favorites = favs;
renderToolbox();                       // toolboxMenu.textContent = ""  → der gedrückte Knopf ist weg
if (sheetEl && !sheetEl.classList.contains("hidden")) renderSheetBody();   // body.textContent = ""
```

`renderToolbox()` leert das Menü und baut es neu; der gerade betätigte `.shell-fav-btn` wird dabei
aus dem Dokument entfernt und der Fokus fällt auf `<body>`. Der Zustandswechsel `aria-pressed`
false→true wird deshalb nie angesagt, und der nächste Tabulatorschritt beginnt oben auf der Seite.
Das gab es im Werkzeugmenü schon vorher; **neu** ist, dass B13 denselben Mechanismus auf den
Sheet-Pfad gelegt hat — und der ist auf dem Telefon der einzige Weg zu den Favoriten. Der
Umsetzungsbericht nennt das Neubauen sogar als gewollt („Ein Stern im Sheet baut das Sheet neu,
damit der Zustand mitzieht"), ohne die Fokusfolge zu erwähnen.

**Fix:** Den Stern an Ort und Stelle aktualisieren statt neu zu bauen (`aria-pressed` setzen, Icon
tauschen), oder nach dem Neubau gezielt zurückfokussieren — dazu am Knopf ein `data-fav="<slug>"`
führen und nach `renderSheetBody()` `container.querySelector('[data-fav="'+slug+'"]')?.focus()`.

#### E5 — B18 (customers) und B16 (doku) sind weder behoben noch irgendwo begründet

`customers/public/app.js:134-142` · `doku/public/app.js:89-95`

```js
function adoptCustomerParam() {
  const params = new URLSearchParams(location.search);   // Hash-Query wird weiterhin nicht gelesen
```
```js
scope.querySelectorAll("table:not([data-a11y])").forEach((table) => {
  table.setAttribute("data-a11y", "1");                  // Marke weiterhin auf der <table>
```

Beide P2 stehen im Shell-Bericht als Wunsch 6 und 7 an die jeweiligen Dateihoheiten. In
`2026-09-22-umsetzung-customers.md` und `2026-09-22-umsetzung-doku-console.md` kommt weder `B16`
noch `B18` vor — sie sind nicht abgelehnt, sondern durchgefallen. Sachlich unverändert: `customers`
routet über den Hash, erfüllt den Vertrag „beide Formen lesen" also an der sichtbarsten Stelle
nicht; in `doku` bleibt jedes `<thead>`, das in einer bereits markierten Tabelle ersetzt wird
(Sortierung, Spaltenwahl, `doku/public/app.js:4465ff`), ohne `scope`, und der MutationObserver
(Zeile 108–114) findet es über `node.tagName === "TABLE" || node.querySelector?.("table")` nicht.

**Fix:** wie in Runde 1 beschrieben — `customers`: Hash-Query zusätzlich lesen (Muster
`status/public/app.js:1929-1938`); `doku`: Marke auf `thead:not([data-a11y])`, Beobachtung um
`node.closest?.("table")` erweitern.

#### E6 — Vierzehn Frontend-Korrekturen, null mechanische Absicherung

`scripts/ci.sh` · `shared/` (keine `*.test.js`) · `docs/plans/qa/shell/*.png`

Die CI führt `node --test` je App aus; `shared/`, `dashboard/` und die `public/`-Verzeichnisse
kommen darin nicht vor (geprüft: kein Treffer auf `index.html`, `public/`, `axe`, `pa11y`,
`playwright` in `scripts/ci.sh`). Der Nachweis der Runde sind CDP-Läufe, deren Treiber laut
Bericht „im Scratchpad" liegen, also nicht im Repository — dazu neun PNG. Genau der Bereich, in dem
diese Reviewrunde **drei** P1 gefunden hat, ist der einzige ohne Netz: B1 ist ein CSS-Selektor, der
beim nächsten Umbau lautlos wieder brechen kann, ohne dass irgendetwas rot wird.

**Fix:** Ein kleiner, schneller Wächter genügt und braucht keinen Browser — ein `node --test` über
die 17 `index.html` und `shared/`: Skip-Link als erstes `<body>`-Element, `<main>` mit id und
passendem Sprungziel, `nav aria-label`, Kopf-Reihenfolge, kein Inline-`<script>`, kein `on*=`,
keine Emoji-Codepunkte, und für B1 die Bedingung `:is(td, th)` in allen drei `.row-link`-Regeln.
Diese vier Durchläufe haben in diesem Review zusammen unter zwei Sekunden gebraucht.

### P3 — Stil, Konsistenz, Aufräumen

#### E7 — `speak` schreibt die Adresse auf `#/bibliothek` um, auch wenn ein anderer Abschnitt gemeint war

`speak/public/app.js:161,167-169`

```js
if (hashSection === "bibliothek" || (!hashSection && customerParam)) { section = "bibliothek"; … }
if (searchCustomer && !hashCustomer) {
  history.replaceState(null, "", `${location.pathname}#/bibliothek?customer=${…}`);
}
```

Die Spiegelung hängt nicht an derselben Bedingung wie der Abschnittswechsel. Bei
`…/?customer=X#/vorlagen` bleibt die Ansicht bei „Vorlagen", die Adresszeile sagt aber
`#/bibliothek?customer=X` — `replaceState` löst kein `hashchange` aus, also korrigiert sich nichts,
und ein Neuladen landet in einer anderen Ansicht als die, die man verlassen hat. Eng, weil die
Shell selbst nur die Wurzel-URL verlinkt, aber es ist eine Adresse, die lügt.

**Fix:** Die Spiegelung in denselben Zweig ziehen (`if (section === "bibliothek" && searchCustomer
&& !hashCustomer)`), oder den vorhandenen `hashSection` in die Ziel-URL übernehmen.

#### E8 — `runbooks` benutzt `.row-link` mit einer anderen Bedeutung als der geteilte Vertrag

`runbooks/public/app.js:338,352` · `runbooks/public/styles.css:62-63` · `shared/tokens.css:1793`

```js
(r) => `<tr class="row-link" data-id="${r.id}">
  <td><a class="row-title" href="#/runs/${r.id}">…</a>
```

Im Vertrag ist `.row-link` der `<a>` **in** der Zelle; runbooks setzt die Klasse auf die `<tr>` und
klickt sie per JS. Die geteilte Regel `.row-link { color: …; text-decoration: none; font-weight:
var(--fw-semibold) }` trifft damit die ganze Zeile — jede Durchlaufzeile ist halbfett. Kein neuer
Fehler dieser Runde (und durch die B1-Korrektur immerhin nicht mehr eine `::after`-Fläche im `<tr>`),
aber ein Name mit zwei Bedeutungen im selben Designsystem.

**Fix:** In runbooks auf das Vertragsmuster umstellen (`<td><a class="row-link" href="#/runs/:id">`),
dann entfallen `wireRowLinks()` und die beiden lokalen Regeln in `styles.css`.

#### E9 — B22 offen: die beiden Emojis in `doku` stehen unverändert da

`doku/public/app.js:249` (`🔒 kein Zugriff`) · `doku/public/documents-ui.js:613` (`{ cmd: "link", …, text: "🔗" }`)

Vollständiger Durchlauf über `shared/`, `dashboard/` und alle `*/public` (117 Dateien): das sind die
**einzigen zwei** echten Emoji im sichtbaren Frontend. Alles andere in den Suchbereichen sind
Schriftzeichen als Statuszeichen (`✓ ✕ ! – • › ◱ ▣ ⧗ ◧ ☑ §`) — genau das, was Bauregel 21 will — oder
Pfeile in Kommentaren. `💬 👍 👎 ⚠` stehen ausschließlich in Quelltextkommentaren
(`shared/assistant-widget.js:19`, `know/public/app.js:1590,1912`, `know/public/feedbackDisplay.js:1`)
und erreichen keine Oberfläche. Der Shell-Bericht führt B22 als Wunsch 10; niemand hat ihn
übernommen.

**Fix:** `🔒` durch das vorhandene Schloss-SVG-Muster ersetzen (EYE/COPY daneben sind schon SVG),
`🔗` durch ein Ketten-SVG im 24er-Raster.

---

## 3 · Haben die Korrekturen neue Fehler eingeführt?

Durchgesehen wurden alle 40 geänderten Frontend-Dateien. Neu entstanden sind **E3** (Auswahlzelle
in tickets) und **E4** (Fokusverlust im Sheet); **E1** ist eine im Gegentakt wieder aufgerissene
Naht zwischen zwei Agenten. Alles andere hält:

- **Keine Endlosschleife durch den neuen `ResizeObserver`** (`app-shell.js:858-867`). `fitNav()`
  schaltet `is-icons` um, was die Breite der Nav ändert — die Höhe der Kopfleiste aber nur unterhalb
  von 640 px (`tokens.css:1489-1491`, `height: auto`), und dort ist `.shell-nav` `display: none`,
  sodass `fitNav()` nach `measureHeader()` sofort zurückkehrt. `lastHeaderH` fängt Wiederholungen ab.
- **`measureHeader()` läuft vor dem frühen Rücksprung** — die Kundenzeile bekommt ihren Versatz also
  genau in dem Fall, für den sie gedacht ist (Telefon).
- **Kein doppeltes `dialog.js`.** `app-shell.js:1516` startet `init()` erst auf `DOMContentLoaded`;
  zu dem Zeitpunkt hat das eigene `<script src="/shared/dialog.js">` von `pass`, `doku`, `status`,
  `tickets` und `dashboard` längst gelaufen, `ensureDialog()` springt über `if (window.stackDialog)`
  heraus und legt kein zweites Tag an. Zwei Modulinstanzen mit je eigenem `active` können nicht
  entstehen.
- **Der Dialogstapel in `tickets`** (`app.js:277-334`) ist korrekt: `trap()` löst die obere Ebene
  ohne Fokusrückgabe ab, `overlay.remove` setzt erst den Fokus in die Ebene darunter und hängt
  dann die Falle wieder an — in dieser Reihenfolge, wie der Kommentar sagt. `closeAllDialogs()`
  ersetzt das frühere pauschale `.overlay`-Abräumen und lässt keine Falle an einem entfernten Panel
  zurück.
- **B5 hält auch gegen die verbliebenen Eigenbau-Fallen.** `know`, `customers`, `runbooks`,
  `emergency` hängen ihre Handler an das Overlay-Element, nicht an `document` — die Palette kann
  sie nicht ablösen, und `stackDialog.release()` gibt den Fokus dorthin zurück. Die Kombination ist
  unschön (E5/B10), aber nicht kaputt.
- **`safeUrl()` an beiden Enden** (`app-shell.js:387-396`, `dashboard/app.js:298-308`): greift vor
  jedem `href` (Schnellaktionen, Modul-Adressen, Objekt- und Aktionslink der Queue) und vor
  `location.assign()`; ein abgewiesenes Ziel wird **nicht** gerendert statt tot angezeigt. In
  `dashboard/app.js` wird bei fehlender URL sauber auf `<span>` statt `<a>` ausgewichen.
- **Tests, die nur die Implementierung nachbeten:** im Frontend nicht zu prüfen, weil es keine gibt
  — siehe E6.

Zur Prüffrage „`moduleAllowed` Vorgabe `true` — ist das sicher?": **ja, und die Korrektur war
nötig.** `listModules()` (`customers/lib/console/modules.js:115-125`) liefert **jedes** der 17
Module aus, jeweils mit `allowed: true|false`; ein verbotenes ist also enthalten und ausdrücklich
verneint, nicht abwesend. Abwesenheit heißt nur „kennt der Server nicht" und trifft genau einen
Slug: `dashboard` (der Apex hat keine eigene Policy). Mit der alten Vorgabe `false` verschwand
„Übersicht" aus der Leiste, sobald die API antwortete. `extraServerModules()` filtert zusätzlich
selbst auf `m.allowed !== false`. Ein zu viel angezeigter Link wäre ohnehin keine Rechteerteilung:
die Durchsetzung steht in der Authentik-Policy je Host, die Shell-Liste ist Bequemlichkeit.

---

## 4 · Offene P2 aus Runde 1 — tragen die Begründungen?

| Befund | Stand | Bewertung |
|---|---|---|
| **B10** Fokusfallen in `know`, `customers`, `runbooks`, `emergency` weiter lokal | offen, begründet | **trägt.** Runde 1 hat B10 selbst als Folgeticket freigegeben und nur B5 sofort verlangt; B5 ist behoben, `pass` und `tickets` sind zusätzlich migriert, `know` hat keine Fokusfalle mehr, die die Shell ablösen könnte (Handler am Overlay). Bleibt ein Folgeticket, kein Freigabehindernis |
| **B9** `customerAware` an einer Stelle festlegen | teilweise, Begründung **trägt nicht mehr** | Markup und Server stimmen jetzt, die Shell nicht — siehe E1. Die Doppelpflege war der eigentliche Befund und besteht unverändert |
| **B16** `data-a11y` auf der `<table>` | offen, **ohne Begründung** | siehe E5 |
| **B18** `customers` liest `?customer=` nur aus `location.search` | offen, **ohne Begründung** | siehe E5. Die Entschärfung aus Runde 1 („über die Shell kommt heute immer die Query-Form") gilt weiterhin, deshalb P2 und nicht mehr |
| **B22** zwei Emojis in doku | offen, ohne Begründung | siehe E9, reiner Altbestand, P3 |

---

## 5 · Geprüft und in Ordnung

- **Markup-Vertrag 2.5, alle 17 Seiten, mechanisch.** Skip-Link ist überall das erste Element im
  `<body>` (bei `doku` mit einem Kommentar davor), `<main>` hat überall eine id (`main` oder
  `view`), `nav aria-label="Kontoaktionen"` ist 17×vorhanden, `<html data-app="…">` bzw.
  `data-apex` gesetzt, Kopf-Reihenfolge `tokens.css → brand.css → favicon.svg → brand.js →
  theme.js → links.js → app-shell.css → app-shell.js → assistant-widget.js` in jeder Datei korrekt.
  Einziges Fehlen: `assistant-widget.js` in `know` — die vertragliche Ausnahme.
- **„← Dashboard" ist in allen 16 Apps weg**, an sechs Stellen mit einem Kommentar ersetzt, der
  sagt warum. Die verbliebenen `data-link="dashboard"` sind ausnahmslos das Wortmarken-Logo. Keine
  `nav` ist dadurch leer geworden: überall bleiben Theme-Schalter und Kontomenü.
- **Keine Inline-Skripte, keine `on*=`-Attribute** in den 21 HTML-Dateien unter `shared/`,
  `dashboard/`, `*/public/` — null Treffer. CSP `script-src 'self'` bleibt scharf.
- **`textContent` statt `innerHTML` für API-Texte.** In `shared/app-shell.js` ist der einzige
  `innerHTML`-Zugriff `el()` (Zeile 139, ausschließlich feste Zeichenketten dieser Datei), in
  `dashboard/app.js` ist jedes `innerHTML` ein `= ""` zum Leeren (Zeilen 105, 109, 409, 449, 486,
  530). Alle Fremdwerte laufen über `textContent`.
- **B4 Kundenzeile.** `--header-h: 56px` als Token (`tokens.css:203`), `.app-header { height:
  var(--header-h) }` (`:1401`), `.shell-customer-bar { top: var(--shell-header-h, var(--header-h)) }`
  (`app-shell.css:414`) und die echte Messung über `measureHeader()` + `ResizeObserver` für die
  umgebrochene Leiste unter 640 px. Rückfallwert greift, solange JS nicht gelaufen ist.
- **B5 Strg+K.** `paletteIsOpen()` zuerst (die eigene Palette schließt weiterhin), danach
  `if (window.stackDialog && window.stackDialog.isOpen()) return` — `isOpen()` war bis dahin
  ungenutzt und ist jetzt genau dafür da.
- **B6 Sprungziel.** `if (main && !main.hasAttribute("tabindex")) main.setAttribute("tabindex","-1")`
  steht außerhalb des Zweigs „Seite hat noch keinen Skip-Link" (`app-shell.js:414-420`) — der
  Zweig wurde, da alle 17 Seiten einen mitbringen, nie betreten.
- **B7/B17/B24 Dashboard.** Die lokalen `.attention-row*`-, `.degraded-banner*`- und
  `.skip-link`-Blöcke sind ersatzlos gestrichen, `buildAttentionRow()` baut auf den geteilten
  Klassen (`attention-severity`/`-sign`/`-main`/`-object`/`-problem`/`-meta`/`-action`, Schwere als
  `is-<severity>`), und alle sieben existieren in `tokens.css:1706-1749`. Die veralteten
  „liefert 404"/„bis der Shell-Agent liefert"-Kommentare sind durch einen aktuellen ersetzt. Lokal
  bleibt nur, was es wirklich nur hier gibt (`--page-max`, `.lede`, `.attention-summary`,
  `.attention-context`, `.quick-lists`).
- **B8 Tokens.** Zwei Token statt eines, mit einer nachgerechneten Kontrasttabelle im Kommentar
  (`tokens.css:271-295`). `--on-accent` ist in beiden Themen definiert (hell `#fff`, dunkel
  `var(--bg)`); nachgerechnet: 8,66:1 hell, 6,07:1 dunkel. Der Rest des Stacks benutzt
  `--accent-contrast` korrekt nur auf Volltonflächen. Einzige Ausnahme: E2.
- **B11 URL-Klemme**, **B12 Palette im Kundenmodus** (`renderGroups([], [])` + `renderNote(…)`, in
  dieser Reihenfolge — `renderNote` hängt an, `renderGroups` leert), **B13 Stern 44×44 und im
  Sheet**, **B14 Escape-Zuhörer einmalig in `buildChip()`**, **B21 `aria-haspopup` entfernt** (an
  beiden Knöpfen, `aria-expanded` bleibt), **B25 `navEl`** — alle am Code nachvollzogen.
- **B15 `design.html`.** Alle sechs Tabellen haben eine `<caption>`, kein einziges `<th>` ohne
  `scope`; das Gerätebeispiel führt `scope="row"` vor und der Fließtext (`design.html:612-614`)
  erklärt, dass die aufgespannte Fläche an `tr:has(> :is(td, th) > .row-link)` hängt. Wer ab jetzt
  abschreibt, schreibt das Richtige ab.
- **B19/B20/B23.** Zeilen-Zuhörer und `style="cursor:pointer"` sind in `status` und `tickets`
  entfernt, die Zeigerform kommt aus `tokens.css:1792` bzw. `status/public/styles.css:132`, jeweils
  mit Begründung im Kommentar. (Die eine Nebenwirkung: E3.)
- **`?customer=` in den Variante-B-Apps.** `go`, `speak`, `runbooks`, `labels` lesen es jetzt;
  `emergency` und `know` waren schon korrekt (`know` hat kein Hash-Routing, es gibt dort keine
  zweite Quelle). Offen nur `customers` (E5).
- **Kartenansicht und Zeilenkopf.** `.data-table.is-cards tbody :is(td, th)` an allen drei Stellen
  (`tokens.css:1837,1848,1861`) — ohne das wäre nach B1 ausgerechnet die Namensspalte aus der
  Telefonansicht gefallen. `.data-table tbody th` (`:1182`) gibt dem Zeilenkopf Lesegröße statt
  gedämpfter Kopfschrift, spezifischer als `.data-table th` und danach notiert.

---

## Freigabe

**Freigabe für main: ja**, weil alle drei P1 aus Runde 1 an der Ursache behoben sind (B2 sogar
strukturell, über `extraServerModules()`), der Markup- und CSP-Vertrag über alle 17 Seiten
mechanisch hält und die neun Befunde dieser Runde ausnahmslos P2/P3 sind — Randfälle, Kontrast an
einer Stelle und offene Altbefunde, von denen keiner einen Arbeitsweg blockiert. E1 (`lookup`/`sites`
in der Shell-Tabelle) und E2 (`.port.pending`) sind Einzeiler und sollten vor dem Merge mitgehen;
E3, E4, E5 und E6 gehören in ein Folgeticket, E6 davon als das wichtigste, weil der ganze
Frontend-Bereich bis heute ohne jede mechanische Absicherung in die Produktion geht.
