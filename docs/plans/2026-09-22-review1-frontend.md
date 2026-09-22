# Review-Runde 1 — Reviewer B: Shell, Design, Dashboard, A11y

Branch `feat/ops-console`, Basis `b1166ac`, Arbeitsbaum `C:\Users\User\emha-stack`.
Geprüfte Pfade: `shared/`, `dashboard/`, alle 16 `<app>/public/index.html`, dazu die geänderten
Stellen in `tickets/public/`, `status/public/`, `know/public/`, `runbooks/public/`, `doku/public/`,
`customers/public/`. Vertrag: `docs/superpowers/specs/2026-09-22-ops-console-design.md`, Abschnitt 2.5.
Nur gelesen, nichts geändert.

25 Befunde, priorisiert. Jeder mit Beleg aus dem Code.

---

## P1 — falsch / unsicher

### B1 — `.row-link`-Überlagerung ohne Bezugsrahmen legt die Monitorliste lahm

`shared/tokens.css:1743,1746` · `status/public/app.js:697`

```css
.data-table tbody tr:has(> td > .row-link) { position: relative; }
.row-link::after { content: ""; position: absolute; inset: 0; }
```

```js
<th scope="row" data-label="Name"><a class="row-link" href="#/monitors?monitor=${m.id}">…</a>
```

`position: relative` hängt an `tr:has(> td > .row-link)` — status setzt den Link aber in ein
`<th scope="row">`, nicht in ein `<td>`. Die Zeile wird also **nicht** zum Bezugsrahmen, während
`.row-link::after` unbedingt gilt. Die unsichtbare Fläche bemisst sich dann am nächsten
positionierten Vorfahren; weder `.table-wrap` (`overflow-x: auto` erzeugt keinen Bezugsrahmen) noch
`main`, `body` oder `.data-table` sind positioniert — bleibt der initiale Bezugsrahmen, also das
Ansichtsfenster. Jede Monitorzeile legt damit eine bildschirmgroße, unsichtbare Klickfläche über die
Seite; die letzte im DOM gewinnt. Ein Klick irgendwo in der Monitoransicht öffnet den zuletzt
gerenderten Monitor. Aus demselben Grund greift auch die Anhebung
`tr:has(> td > .row-link) :where(button, input, select, a:not(.row-link)) { z-index: 1 }` nicht —
Abzeichen und Schaltflächen der Zeile liegen unter der Fläche.

**Fix:** Selektor in `shared/tokens.css` auf `tr:has(> :is(td, th) > .row-link)` erweitern (beide
Regeln, Zeile 1743 und 1747). Zusätzlich `.row-link::after` auf denselben Kontext einschränken
(`.data-table tbody tr:has(> :is(td, th) > .row-link) .row-link::after`), damit ein `.row-link`
außerhalb einer Tabelle nie wieder eine freie Fläche aufspannt.

### B2 — `emergency` fehlt in der Shell-Navigation, obwohl der Server es ausliefert

`shared/app-shell.js:58-78` · `customers/lib/console/modules.js:30`

```js
const TOOLBOX = [
  { slug: "lookup", … }, { slug: "pass", … }, { slug: "share", … }, { slug: "speak", … },
  { slug: "convert", … }, { slug: "labels", … }, { slug: "go", … }, { slug: "sites", … },
  { slug: "profile", … },
];
```

```js
{ slug: "emergency", label: "Notfallkarte", group: "service", …, customerAware: true, … }
```

`renderNavLinks()`, `toolboxEntries()`, `renderSheetBody()` und `staticModuleOptions()` iterieren
ausschließlich über die fest verdrahteten `CORE`/`TOOLBOX`-Listen; `nav.modules` vom Server dient nur
als Filter und Beschriftungsquelle (`moduleAllowed`/`moduleLabel`). Ein Slug, der in beiden Arrays
fehlt, wird nirgends gerendert — nicht in der Leiste, nicht im Werkzeugmenü, nicht im Mobil-Sheet,
nicht in der Palette. Die Notfallkarte ist damit auf allen 17 Seiten aus der neuen Oberfläche
verschwunden, obwohl `emergency/public/index.html` die Shell selbst einbindet und die Console-API sie
als berechtigtes Modul meldet. Genau die App, die man im Notfall in Sekunden braucht.

**Fix:** `{ slug: "emergency", label: "Notfallkarte", customerAware: true }` in `TOOLBOX` aufnehmen
(oder in `CORE`, falls sie zum Kernbereich zählen soll). Dauerhaft besser: die Liste aus
`nav.modules` aufbauen, sobald sie da ist, und `CORE`/`TOOLBOX` nur als statischen Notvorrat
behalten — dann kann ein neues Modul nicht mehr an zwei Stellen gepflegt werden müssen.

### B3 — `go` und `speak` lesen `?customer=` nur aus dem Hash, die Shell schreibt es in die Query

`shared/app-shell.js:180-189` · `go/public/app.js:19-21` · `speak/public/app.js:153-158`

```js
function withCustomer(href, aware) {
  const u = new URL(href, location.href);
  u.searchParams.set("customer", customer.id);   // → https://go.<domain>/?customer=<uuid>
```

```js
const [hashPath, hashQuery] = hash.split("?");
const params = new URLSearchParams(hashQuery || "");   // location.search wird nie gelesen
```

```js
const m = /^#\/(\w+)(?:\?(.*))?$/.exec(location.hash || "");
const customerParam = new URLSearchParams(m[2] || "").get("customer");
```

`withCustomer` hängt den Kunden an die **Query** der Modul-URL, weil die Ziel-URL keinen Hash hat.
`go` und `speak` parsen ausschließlich die Hash-Query. Wer mit gesetztem Kundenchip auf „Kampagnen"
oder „Ansagen" klickt, landet ungefiltert in der Gesamtliste — ohne Hinweis, dass der Kontext verloren
ging, während der Chip in der Leiste weiterhin den Kunden anzeigt. Das ist genau der verpflichtende
Teil von Vertrag 2.5 („verpflichtend nur beim Laden via `?customer=`"). `emergency` löst dasselbe
Problem korrekt (`emergency/public/app.js:957-966`: Wurzel-Deep-Link wird vor `route()` in die
Hash-Form übersetzt) — dieses Muster fehlt in `go` und `speak`.

**Fix:** In beiden Apps vor dem ersten `route()` denselben Umschreiber wie in `emergency` einsetzen,
oder `params` als Verschmelzung bauen, wie `status/public/app.js:1929-1938` (`deepLinkParams()`) es
vormacht. `go` zusätzlich für `#/campaigns` und `#/links`, `speak` für `#/bibliothek`.

---

## P2 — Fehlverhalten in Randfällen

### B4 — Kundenzeile auf dem Telefon verschwindet beim Scrollen unter der Kopfleiste

`shared/app-shell.css:398-406` · `shared/tokens.css:1351-1354`

```css
.shell-customer-bar { display: block; position: sticky; top: 0; z-index: 79; … }
```
```css
.app-header { position: sticky; top: 0; z-index: 80; … height: 56px; }
```

Beide kleben bei `top: 0`. Die Kopfleiste ist 56 px hoch und liegt mit `z-index: 80` darüber, die
Kundenzeile ist ihr Geschwister mit `z-index: 79`. Sobald die Seite scrollt, rutscht die Kundenzeile
exakt unter die Kopfleiste und ist unsichtbar — das Gegenteil dessen, was der Kommentar in
`app-shell.css:13-17` verspricht („Der Kundenchip bleibt sichtbar … weil er sagt, WORAN man gerade
arbeitet").

**Fix:** `top: 56px` (Höhe der `.app-header` aus tokens.css) statt `top: 0`. Sauberer: die Höhe als
Token `--header-h: 56px` in `tokens.css` anlegen, `.app-header { height: var(--header-h) }` und
`.shell-customer-bar { top: var(--header-h) }`.

### B5 — Strg+K kapert eine bereits offene Fokusfalle der App

`shared/app-shell.js:1139-1145` · `shared/dialog.js` (`trap`, `isOpen`)

```js
document.addEventListener("keydown", (ev) => {
  if ((ev.ctrlKey || ev.metaKey) && !ev.altKey && (ev.key === "k" || ev.key === "K")) {
    ev.preventDefault();
    … else openPalette();
```
```js
function trap(container, options) {
  if (active) release({ restoreFocus: false });   // die erste Ebene wird stillschweigend gelöst
```

Ist ein App-Dialog offen (doku und status nutzen `stackDialog.trap`), löst `openPalette()` dessen
Falle ab. Nach dem Schließen der Palette steht der App-Dialog weiterhin offen — aber ohne Tab-Kreis
und ohne Escape-Behandlung, weil `closePalette()` nur `releaseTrap()` ruft und die alte Falle nicht
wiederherstellt. Der Tastaturnutzer sitzt dann in einem Dialog, aus dem Escape nicht mehr
herausführt. `shared/dialog.js` stellt `isOpen()` bereit, genau dafür — es wird nirgends aufgerufen.

**Fix:** Im Strg+K-Handler vor `openPalette()` abbrechen, wenn eine fremde Ebene offen ist:
`if (window.stackDialog && window.stackDialog.isOpen() && !(paletteOverlay && !paletteOverlay.classList.contains("hidden"))) return;`
Dasselbe für den `.shell-search`-Klick nicht nötig (er ist hinter dem Dialog nicht erreichbar).

### B6 — Skip-Link-Ziel bekommt nie `tabindex="-1"`

`shared/app-shell.js:350-362` · alle 16 `index.html` + `dashboard/index.html`

```js
if (target && !document.querySelector("a.skip-link")) {
  …
  if (main && !main.hasAttribute("tabindex")) main.setAttribute("tabindex", "-1");
  document.body.insertBefore(a, document.body.firstChild);
}
```

Die `tabindex`-Zeile steht **innerhalb** des Zweigs, der nur läuft, wenn die Seite noch keinen
Skip-Link hat. Alle 17 Seiten liefern einen (geprüft: jede `index.html` hat
`<a class="skip-link" …>` als erstes Element im `<body>`), also wird der Zweig nie betreten und kein
`<main>` bekommt `tabindex="-1"` — geprüft, keine Markup-Datei setzt es selbst, und weder
`tokens.css` noch `app-shell.css` haben eine `main:focus`- oder `:target`-Regel. Der Kommentar
darüber („Ein Sprungziel muss den Fokus auch wirklich annehmen können") beschreibt genau den Fall,
den der Code dann nicht abdeckt.

**Fix:** Die `tabindex`-Zeile aus dem `if`-Block herausziehen, direkt hinter `if (main && !main.id) main.id = "main";`.

### B7 — Dashboard-lokale `.attention-row` kollidiert mit der geteilten Regel

`dashboard/index.html:120-129` · `shared/tokens.css:1669-1679`

```css
/* tokens.css */ .attention-row { display: flex; align-items: flex-start; flex-wrap: wrap; … }
/* dashboard inline <style>, später in der Kaskade, gleiche Spezifität */
.attention-row { display: flex; flex-direction: column; gap: var(--space-2); … }
```

Das lokale Duplikat überschreibt `display`, `background`, `border`, `border-radius`, `padding` — aber
**nicht** `align-items: flex-start` und `flex-wrap: wrap`. In einem Spalten-Flexcontainer ist die
Querachse waagerecht: die Kinder bekommen damit Inhaltsbreite statt voller Zeilenbreite. Folge:
`.attention-row-top .attention-age { margin-left: auto }` (`dashboard/index.html:135`) und
`.attention-row-action { justify-content: flex-end }` (Zeile 141) erreichen den rechten Rand nicht
mehr — Alterstempel und Aktionsknopf kleben am Text statt rechts zu stehen. Zweite Abweichung: die
geteilte Regel steuert die Schwere über `.is-critical`, das Dashboard über
`[data-severity="critical"]`; die Zeilen sehen auf dem Dashboard anders aus als überall sonst
(`border-radius: 0 … 0` gegen `var(--radius-md)`).

**Fix:** Die drei lokalen Blöcke (`.attention-row*`, `.degraded-banner*`, `.skip-link`) aus
`dashboard/index.html` entfernen und das Markup in `dashboard/app.js:318-375` auf die geteilten
Klassen umstellen (`.attention-severity`/`.attention-main`/`.attention-object`, Schwere als
`row.classList.add("is-" + item.severity)`). Der Kommentar bei `dashboard/index.html:25-30` sagt
selbst, dass die lokalen Kopien nur gelten sollten, „bis der Shell/Design-Agent sie liefert" — er hat
geliefert.

### B8 — `--accent-contrast` ist für `--accent-solid` berechnet, doku benutzt es auf `--accent`

`shared/tokens.css:267` · `doku/public/styles.css:350,396,399`

```css
--accent-contrast: #fff;       /* themenunabhängig, s. Kommentar --accent-solid */
```
```css
.device-know-link:hover { background: var(--accent); color: var(--accent-contrast); }
.port.pending { background: var(--accent); color: var(--accent-contrast); … }
```

Im dunklen Thema ist `--accent: #5b9bd5` (tokens.css:208) — Weiß darauf ergibt rund **2,96:1** und
fällt damit unter AA (4,5:1) und sogar unter AA-groß (3:1). `--accent-solid` ist im Dunkeln
`#2f6fae` (5,3:1) und wäre der richtige Partner. Kein Rückschritt gegenüber `main` (dort stand
hartes `#fff`), aber die Umstellung auf das Alias-Token zementiert den Fehler, und der Kommentar
behauptet Themenunabhängigkeit, die nur gegen `--accent-solid` gilt.

**Fix:** In `doku/public/styles.css` `background: var(--accent)` an diesen drei Stellen auf
`var(--accent-solid)` ändern. Alternativ in `tokens.css` zwei Token führen
(`--on-accent-solid` / `--on-accent`) und den Kommentar auf den zulässigen Hintergrund einschränken.

### B9 — `data-shell-customer` widerspricht der Modulliste des Servers

`lookup/public/index.html:2`, `sites-admin/public/index.html:2` · `shared/app-shell.js:69,76` ·
`customers/lib/console/modules.js:34,41` · `labels/public/index.html`

```html
<html lang="de" data-app="lookup" data-shell-customer="off">
```
```js
{ slug: "lookup", label: "Netzabfrage", customerAware: false },   // Shell
{ slug: "lookup", label: "Netzwerkanalyse", …, customerAware: true, … }   // Server
```

Drei Quellen, drei Antworten. Für `lookup` und `sites` sagt der Server „kundenbezogen", die
Shell-Tabelle „nicht", das Markup „ganz aus". Da `withCustomer()` über `moduleCustomerAware()` den
Serverwert bevorzugt, hängt die Shell an diese Links doch ein `?customer=<uuid>` — das die Seite dann
ignoriert und auf der der Chip als tote, ausgegraute Anzeige erscheint. Umgekehrt bei `labels`:
kundenbezogen in Shell **und** Server, kein `data-shell-customer="off"`, aber
`labels/public/app.js` liest `?customer=` nirgends (geprüft, kein Treffer im ganzen Verzeichnis) —
der Chip verspricht dort einen Kontext, den die App nicht kennt.

**Fix:** `customerAware` je Modul an **einer** Stelle festlegen (`customers/lib/console/modules.js`)
und in `shared/app-shell.js` nur noch als Notvorrat spiegeln; die drei Werte abgleichen. `labels`
entweder `?customer=` auswerten lassen oder auf `customerAware: false` +
`data-shell-customer="off"` setzen.

### B10 — Fokusfallen bleiben uneinheitlich, `shared/dialog.js` löst die Kopien nicht ab

`know/public/app.js:1036-1051` (+ 10 Aufrufstellen) · `pass/public/app.js:72-90` ·
`customers/`, `tickets/`, `runbooks/`, `emergency/` · gegen `doku/public/app.js:484-487`,
`status/public/app.js:902`

```js
function makeDialogKeydownHandler(container, onEscape) { … }
detailKeydownHandler = makeDialogKeydownHandler(overlay, closeDetailOverlay);
```

Der Kopfkommentar von `shared/dialog.js` nennt die sieben abgeschriebenen Kopien als Grund für die
Datei. Übernommen haben sie nur `doku` und `status` (und auch `doku` behält daneben sein eigenes
`getFocusable`, `doku/public/app.js:451,496`). `know` lädt `/shared/dialog.js` gar nicht
(`know/public/index.html:215-225`) und hat zehn eigene Fallen. Praktische Folge in Kombination mit
B5: zwei Fallenmechanismen nebeneinander, die voneinander nichts wissen — die Shell kann die
`stackDialog`-Ebene lösen, know's eigener Handler bleibt hängen.

**Fix:** know, pass, customers, tickets, runbooks, emergency auf `window.stackDialog.trap/release`
umstellen (Signatur `trap(el, { onClose, returnFocusTo })`, `release()` beim Schließen), die lokalen
`getFocusable`/`makeDialogKeydownHandler` entfernen, `<script src="/shared/dialog.js">` ergänzen.
Falls das den Rahmen dieser Runde sprengt: als Folgeticket festhalten, aber B5 sofort beheben.

### B11 — Ziel-URLs aus der API werden ohne Schema-Prüfung übernommen

`shared/app-shell.js:692,1046` · `dashboard/app.js:341,368`

```js
a.setAttribute("href", act.url);          // Schnellaktionen aus /api/console/customers/:id/quick
location.assign(entry.url);               // Treffer aus /api/console/search
objLink.href = item.object.url;           // Attention-Queue
```

Die Werte stammen aus dem Fan-out über die Modul-Endpunkte. Ein `javascript:`-URL aus einem der
fünfzehn Module wird hier ungeprüft zu `href` bzw. an `location.assign()` gereicht; beides führt im
Browser zur Ausführung im Kontext der aufrufenden Seite. Die CSP `script-src 'self'` hält das nicht
auf. Die Texte sind vorbildlich über `textContent` gesetzt (geprüft, kein `innerHTML` mit API-Daten
in `app-shell.js` und `dashboard/app.js`) — nur die URLs nicht.

**Fix:** Eine gemeinsame Prüfung, bevor eine URL gesetzt oder angesprungen wird:
`const u = new URL(raw, location.origin); if (u.protocol !== "https:" && u.protocol !== "http:") return;`
— und den normalisierten `u.href` verwenden. Reviewer A prüft die Serverseite; die Klemme gehört
trotzdem auch an den Client, weil hier fünfzehn Quellen zusammenlaufen.

### B12 — Palette im Kundenmodus ohne API zeigt Treffer, deren Klick nichts tut

`shared/app-shell.js:1057-1063` gegen `1027-1032`

```js
if (!apiAvailable) {
  renderGroups([{ key: "modules", label: GROUP_LABELS.modules, results: staticModuleOptions(q) }], []);
```
```js
if (paletteMode === "customer" || (entry.kind === "customers" && entry.customer)) {
  const c = entry.customer || null;
  closePalette();
  if (c && c.id) setCustomer(c);
  return;
}
```

Im statischen Modus („Kunde wählen" am Chip, danach tippen) füllt `onPaletteInput` die Liste mit
Modultreffern, obwohl `paletteMode === "customer"` ist. `activate()` nimmt für diesen Modus immer den
ersten Zweig, findet kein `entry.customer` und schließt nur die Palette. Die Eingabetaste tut also
sichtbar nichts — der klassische „kaputt oder ich zu dumm?"-Moment.

**Fix:** In `onPaletteInput` den `!apiAvailable`-Zweig auf `paletteMode !== "customer"`
einschränken und im Kundenmodus stattdessen
`renderNote("Kundensuche auf dieser Seite nicht verfügbar.")` zeigen.

### B13 — Favoriten sind auf dem Telefon nicht erreichbar, der Stern ist 32 px

`shared/app-shell.css:390,156-159` · `shared/app-shell.js:1196-1239`

```css
@media (max-width: 640px) { .app-header .shell-nav { display: none; } }
.shell-fav-btn { width: 32px; height: 32px; … }
```

Das Werkzeugmenü samt Sternen sitzt **innerhalb** von `.shell-nav` (`app-shell.js:415-421`) und
verschwindet unter 640 px mit ihr. `renderSheetBody()` baut Suche, Bereiche, Werkzeuge und Zuletzt —
keine Favoritenschalter. Auf dem Telefon lässt sich also kein Favorit setzen oder entfernen. Der
Stern selbst bleibt zudem mit 32 × 32 px unter dem 44-px-Ziel, das die Shell an allen anderen
Stellen konsequent einhält (`.shell-link`, `.shell-search`, `.shell-customer-btn`,
`.shell-palette-opt` haben alle `min-height: 44px`).

**Fix:** Im Sheet je Werkzeugzeile denselben `shell-fav-btn` anbieten (`sheetLink` um einen
optionalen Stern erweitern, wie `toolboxRow` ihn baut) und `.shell-fav-btn` auf `width/height: 44px`
setzen; das Zeichen darf bei 16 px bleiben.

### B14 — `renderChip()` hängt bei jedem Aufruf einen weiteren Escape-Zuhörer an

`shared/app-shell.js:558-561,621-627`

```js
function buildChip() { chipWrap = el('<div class="shell-customer is-empty"></div>'); renderChip(); }
…
chipWrap.addEventListener("keydown", (ev) => { if (ev.key === "Escape" && …) { … } });
```

`chipWrap` wird einmal erzeugt und danach nur noch geleert (`chipWrap.textContent = ""`, Zeile 565).
Der `keydown`-Zuhörer hängt aber am `chipWrap` und wird bei **jedem** `renderChip()` neu registriert
— und `renderChip()` läuft aus `setCustomer`, `refreshNav` und `resolveUrlCustomer`, bei jedem
Kundenwechsel also erneut. Die Handler sammeln sich über die Sitzung an und schließen über veraltete
`chipMenu`/`b`-Referenzen, die nicht mehr im Dokument hängen. Wirkung heute gering (die alten
Handler finden ein verstecktes Menü und kehren um), aber es ist ein wachsender Zuhörerstapel auf
einer Seite, die stundenlang offen bleibt.

**Fix:** Den `keydown`-Zuhörer einmalig in `buildChip()` registrieren und darin über die
Modulvariablen `chipMenu`/`chipBtn` arbeiten statt über die Closure-Kopien.

### B15 — Die normative Referenz `shared/design.html` zeigt Tabellen ohne `scope`

`shared/design.html:213,404`

```html
<thead><tr><th>Variable</th><th>Wofür</th></tr></thead>
<thead><tr><th>Gerät</th><th>IP</th><th class="num">Ports</th><th>Zustand</th></tr></thead>
```

Bauregel 5 verlangt, vor jeder neuen Ansicht `design.html` anzusehen und die Komponenten von dort zu
übernehmen. Die Tabellenbeispiele dort haben weder `scope="col"` noch eine `<caption>` — während
alle Apps es inzwischen richtig machen (mechanisch geprüft: kein einziges `scope` auf einem `<td>`,
`tickets` 80×, `status` 67×, `runbooks` 39× korrekt gesetzt). Wer aus der Vorlage abschreibt,
reproduziert genau den Mangel, den diese Runde stackweit behoben hat.

**Fix:** In beiden Beispielen `scope="col"` ergänzen und je eine `<caption class="sr-only">`
hinzufügen; im Fließtext daneben einen Satz, dass beides zur Komponente gehört.

### B16 — `enhanceTables` markiert die Tabelle, nicht den Kopf — neu gerenderte `<thead>` bleiben ohne `scope`

`doku/public/app.js:89-95`

```js
scope.querySelectorAll("table:not([data-a11y])").forEach((table) => {
  table.setAttribute("data-a11y", "1");
  table.querySelectorAll("thead th:not([scope])").forEach((th) => { … });
```

Die Sperre `data-a11y` sitzt auf der `<table>`. doku tauscht an mehreren Stellen nur den Inhalt einer
bestehenden Tabelle (Sortierung, Spaltenwahl im Datensatz-Raster,
`doku/public/app.js:4465-4472` baut `<th>` neu). Ein `thead`, das in einer bereits markierten
Tabelle ersetzt wird, läuft nie wieder durch die Ergänzung. Der MutationObserver feuert zwar, findet
über `node.tagName === "TABLE" || node.querySelector?.("table")` aber keine Tabelle, weil das
eingefügte Element ein `<tr>`/`<th>` ist.

**Fix:** Die Marke auf den Kopf setzen statt auf die Tabelle
(`thead:not([data-a11y])`), die Beobachtung um `node.closest?.("table")` erweitern und
`enhanceTables` dann mit dieser Tabelle aufrufen.

### B17 — Dashboard-eigener Skip-Link und `.degraded-banner` weichen von der geteilten Fassung ab

`dashboard/index.html:39-52,96-108` · `shared/tokens.css:442-457,1523-1535`

```css
/* dashboard, später in der Kaskade */
.skip-link { … background: var(--accent-solid); color: #fff; padding: var(--space-2) var(--space-4); … }
.degraded-banner { … background: color-mix(in srgb, var(--warn) 12%, var(--card)); border-radius: var(--radius-sm); }
```
```css
/* tokens.css */
.skip-link { … background: var(--surface-raised); color: var(--text-primary); border: 1px solid var(--border-default); box-shadow: var(--shadow-lg); }
.degraded-banner { … background: color-mix(in srgb, var(--status-warn) 12%, var(--surface)); border-radius: var(--radius-md); color: var(--text-primary); }
```

Die Inline-`<style>` steht nach `app-shell.css` und `tokens.css` und gewinnt bei gleicher
Spezifität. Der Skip-Link sieht auf der Startseite anders aus als auf den sechzehn anderen Seiten
(gefüllt blau mit hartem `#fff` statt Karte mit Rahmen), der Teilfehler-Streifen hat einen anderen
Radius. `color: var(--text-primary)` aus tokens.css bleibt dabei stehen, weil das Dashboard es nicht
wiederholt — das Ergebnis ist eine Mischung aus beiden Regeln, kein bewusster Entwurf.

**Fix:** Zusammen mit B7 erledigen: beide lokalen Blöcke ersatzlos streichen. Kein Dashboard-Detail
geht dabei verloren; `--page-max`, `.lede`, `.attention-summary`, `.attention-context`,
`.quick-lists` bleiben zu Recht lokal.

### B18 — `customers` adoptiert `?customer=` nur aus `location.search`

`customers/public/app.js:136-145`

```js
function adoptCustomerParam() {
  const params = new URLSearchParams(location.search);
  const id = params.get("customer");
```

customers routet über den Hash (`parseHash()`, Zeile 127). Der Vertrag verlangt ausdrücklich, dass
jede App **beide** Formen liest („weil ältere Deep-Links noch in Umlauf sind", so auch der Kommentar
in `shared/app-shell.js:176-179`). Ein `#/kunden?customer=<uuid>` aus einer Timeline oder aus einem
älteren Link landet hier ungenutzt. Über die Shell kommt heute immer die Query-Form, der Fall ist
also nicht akut — aber der Vertrag ist damit an einer der sichtbarsten Stellen nicht erfüllt.

**Fix:** Denselben Zweizeiler wie `status/public/app.js:1929-1938` oder
`doku/public/deep-link.js:43-50` verwenden: Hash-Query zusätzlich lesen, Hash gewinnt.

---

## P3 — Stil und Vereinfachung

### B19 — „← Dashboard" steht in allen 16 Apps neben der neuen „Übersicht"

`tickets/public/index.html:22`, `know/public/index.html:24`, `go/public/index.html:21`, … (16×)

```html
<a href="#" data-link="dashboard" class="btn btn-ghost">← Dashboard</a>
```

Die Shell bringt „Übersicht" als ersten Bereich mit `aria-current`-Zustand. Der alte Knopf bleibt
daneben in der Kontoaktionen-nav stehen: zwei Wege zum selben Ziel, und er kostet genau den Platz in
der 56-px-Leiste, um den `fitNav()` (`app-shell.js:709-738`) dann kämpft und für den es die Wörter
gegen Zeichen tauscht. Der Kommentar in `app-shell.js:5-8` beschreibt diesen Knopf ausdrücklich als
das, was die Shell ersetzt.

**Fix:** Den Knopf in allen 16 `index.html` entfernen. Danach passen die Bereichsnamen auf 1366 px
wieder als Wörter, und `fitNav` greift seltener.

### B20 — Zeilenklick-Zuhörer neben dem gespannten Link ist toter Code

`tickets/public/app.js:611-618` · `status/public/app.js:711-716`

```js
row.addEventListener("click", (e) => {
  if (e.target.closest(".select-cell, a, button, input, label, select")) return;
  row.querySelector(".row-link")?.click();
});
```

Sobald `.row-link::after` die Zeile überspannt (in tickets korrekt, siehe B1), ist das Klickziel
immer der `<a>` selbst — die Wache greift, der Rest läuft nie. Kein Fehler, aber zwei Mechanismen für
eine Sache, und der zweite verdeckt beim Lesen, dass der erste schon alles erledigt.

**Fix:** Nach der Korrektur von B1 die beiden Zuhörer samt `cursor:pointer`-Behelfen entfernen;
`.data-table tr:has(> :is(td,th) > .row-link) { cursor: pointer }` in tokens.css deckt die
Zeigerform ab.

### B21 — Werkzeugmenü meldet `aria-haspopup="true"`, enthält aber keine Menürollen

`shared/app-shell.js:417-420`

```js
'<button type="button" class="shell-link shell-toolbox-btn" aria-haspopup="true" aria-expanded="false" …'
'<div class="account-dropdown shell-toolbox-menu hidden"></div>'
```

`aria-haspopup="true"` bedeutet für eine Vorlesehilfe „öffnet ein Menü"; das Aufgeklappte enthält
aber normale Links (`.account-item`) und Schaltflächen ohne `role="menu"`/`role="menuitem"`, und es
gibt keine Pfeiltastensteuerung. Der angekündigte Interaktionsvertrag wird nicht eingelöst. Escape
und `aria-expanded` sind korrekt.

**Fix:** `aria-haspopup="true"` durch `aria-haspopup="menu"` + echte Menürollen und
Pfeiltastennavigation ersetzen — oder das Attribut weglassen und es bei der Aufklappliste belassen.
Das Zweite ist hier ehrlicher und entspricht dem, was das bestehende `.account-menu` tut.

### B22 — Emojis als Zeichen in doku (Altbestand, nicht in diesem Diff)

`doku/public/app.js:249` · `doku/public/documents-ui.js:613`

```js
return `<span class="sensitive-wrap sensitive-locked" …>
      🔒 kein Zugriff
```
```js
{ cmd: "link", label: "Link", key: "", text: "🔗" },
```

Vollständiger Durchlauf über `shared/`, `dashboard/` und alle `*/public` (Bereiche
U+1F300–1FAFF, U+2600–27BF, U+FE0F): das sind die zwei verbliebenen Stellen mit Emoji als Zeichen,
beide aus dem Bestand, keine aus dieser Runde. Bauregel 21 verlangt Inline-SVG. Alles Neue hält sich
daran — `shared/app-shell.js:97-112` liefert zwölf Zeichen im 24er-Raster.

**Fix:** `🔒` durch das vorhandene Schloss-SVG-Muster ersetzen (das `EYE_ICON`/`COPY_ICON` daneben
sind bereits SVG), `🔗` durch ein Ketten-SVG im selben Stil.

### B23 — Inline-`style` im gerenderten Markup

`status/public/app.js:696` · `emergency/public/app.js:754`

```js
(m) => `<tr data-id="${m.id}" class="monitor-row" style="cursor:pointer;">
```

Kein CSP-Problem (`script-src`, nicht `style-src`), aber ein Stil, der in keiner Stilvorlage steht
und beim Umbau übersehen wird — im Fall von `.monitor-row` sogar das sichtbare Versprechen einer
Klickfläche, die nach B1 falsch sitzt.

**Fix:** `.monitor-row { cursor: pointer }` nach `status/public/styles.css`, das Attribut löschen.

### B24 — Veralteter Kommentar im Dashboard-Kopf

`dashboard/index.html:16-18`

```html
<!-- app-shell.css liefert die Shell/Design-Runde … Bis dahin liefert das Verzeichnis 404 auf die
     Datei — harmlos, kein Skript haengt daran. -->
```

`shared/app-shell.css` existiert seit dieser Runde (421 Zeilen). Derselbe Kommentarstand steht bei
`dashboard/index.html:25-30` („Bis der Shell/Design-Agent sie liefert, stehen sie hier lokal") — das
ist der Grund, warum die Duplikate aus B7/B17 noch da sind.

**Fix:** Beide Kommentare mit den Korrekturen aus B7/B17 zusammen auflösen.

### B25 — `fitNav()` verdeckt die Modulvariable `nav`

`shared/app-shell.js:141,709-712`

```js
let nav = null; // Antwort von /api/console/nav, solange sie kam
…
function fitNav() {
  const nav = header && header.querySelector(".shell-nav");
```

Funktional korrekt (die lokale Bindung ist gewollt), aber derselbe Name trägt in dieser Datei einmal
die API-Antwort und einmal ein DOM-Element. Beim nächsten Eingriff in `fitNav` ist das eine
Stolperstelle: `moduleAllowed(…)` innerhalb der Funktion würde plötzlich auf ein `<nav>` zugreifen.

**Fix:** Die lokale Variable in `navEl` umbenennen.

---

## Geprüft und in Ordnung

Diese Punkte sind mechanisch bzw. am Code durchgegangen und brauchen keine Korrektur:

- **Markup-Vertrag 2.5, alle 17 Seiten.** Skip-Link ist in jeder Datei das erste Element im `<body>`
  (`convert`, `customers`, `doku`, `emergency`, `go`, `know`, `labels`, `lookup`, `pass`, `profile`,
  `runbooks`, `share`, `sites-admin`, `speak`, `status`, `tickets`, `dashboard`), `<main>` hat
  überall eine id (`view` oder `main`), das Sprungziel stimmt mit ihr überein, `app-shell.css` steht
  im Head nach `links.js`, `app-shell.js` steht vor `assistant-widget.js`, `<html data-app="…">` ist
  gesetzt. `know` ohne Assistant-Widget ist die vertragliche Ausnahme.
- **Keine Inline-Skripte, keine `on*`-Attribute** in `shared/`, `dashboard/` und allen
  `*/public/index.html` — Durchlauf über alle `<script>`-Tags ohne `src` und über
  `on(click|change|input|submit|load|error)=` ergab null Treffer. CSP `script-src 'self'` bleibt
  scharf; `ensureDialog()` (`app-shell.js:249-265`) lädt `dialog.js` korrekt über `createElement`.
- **`nav aria-label="Kontoaktionen"`** in allen 17 Dateien vorhanden, dazu die Nachrüstung in
  `ensureSkipLinkAndLandmarks()` (`app-shell.js:365-370`) für Seiten, die es vergessen.
- **Keine Emojis als Zeichen in neuem Code.** Zwölf Inline-SVG im 24er-Raster mit `stroke-width: 1.8`
  und `currentColor` (`app-shell.js:97-112`), `aria-hidden` gesetzt.
- **Status nie nur über Farbe.** `.shell-link[aria-current="page"]` trägt zusätzlich
  `font-weight: var(--fw-semibold)` und einen Rahmen (`app-shell.css:123-128`); Dashboard-Abzeichen
  tragen „● kritisch / ! warnung / i info" als Text (`dashboard/app.js:300`); `.attention-severity`
  in tokens.css gleichfalls mit Zeichen und Wort.
- **Reduced Motion gezielt statt pauschal** (`shared/tokens.css:1869-1884`): nur die
  layoutbewegten Keyframes aus, Skelett-Schimmern durch ruhige Fläche ersetzt, Farb- und
  Fokusübergänge unangetastet. `.shell-palette` animiert korrekt nur unter
  `prefers-reduced-motion: no-preference` (`app-shell.css:290-292`).
- **Alias-Token in beiden Themen.** `--surface`, `--surface-raised`, `--text-primary`,
  `--text-secondary`, `--border-default`, `--action-primary`, `--focus-ring`, `--status-*`,
  `--success`, `--warning`, `--surface-2`, `--border-strong` sind sämtlich über theme-abhängige
  Basistoken bzw. `color-mix` definiert (`tokens.css:244-268`); keine Dark-Wiederholung nötig, keine
  fehlende Definition. Die in doku entfernten Hex-Rückfallwerte haben alle ein echtes Token
  (`--warning`, `--success`, `--surface-2`, `--accent-contrast`, `--text-muted` geprüft). Einzige
  Ausnahme: B8.
- **Tabellen mechanisch korrekt.** Kein `scope` auf einem `<td>` im ganzen Frontend;
  `scope="col"`/`scope="row"` sauber getrennt; `<caption class="sr-only">` in customers, emergency,
  go, lookup, runbooks, sites-admin, status, tickets, doku (dort zusätzlich mechanisch nachgerüstet).
  Einzige `<th>` ohne `scope` außerhalb von `design.html`: `convert/public/tools/*` und drei
  Druckvorlagen in doku — alle nicht Teil dieser Runde.
- **`textContent` statt `innerHTML` für API-Texte.** In `shared/app-shell.js` gibt es keinen einzigen
  `innerHTML`-Zugriff mit Fremddaten (`el()` baut ausschließlich aus festen Zeichenketten der Datei);
  in `dashboard/app.js` ist jedes `innerHTML` ein `= ""` zum Leeren, alle Werte laufen über
  `textContent` (`buildAttentionRow`, `labeled`, `renderDegraded`, `renderSummary`).
- **Palette-Tastatur vollständig:** ↑ ↓ Home End Enter (`app-shell.js:1116-1134`), Escape über
  `dialog.js` im Capture, `role="combobox"` + `aria-controls` + `aria-activedescendant` +
  `role="listbox"`/`role="option"` mit gepflegtem `aria-selected` (`moveCursor`, Zeile 1014-1023),
  `aria-expanded` am Aufklapper, sichtbarer Fußtext mit den Tasten. Keine Auswahl per `:hover`.
- **Fokusrückgabe im Regelfall:** `trapIn()` merkt den Öffner **synchron** vor dem `await`
  (`app-shell.js:280-289`) — genau die Falle, an der der asynchrone Nachlader sonst scheitert —,
  `dialog.js` stellt ihn in `release()` wieder her, und der Notbehelf ohne `dialog.js` deckt
  Escape und Rückgabe ab.
- **Sitzungsablauf:** `redirect: "manual"` + `opaqueredirect`-Erkennung (`sessionExpired`,
  Zeile 206-208) statt `res.redirected`, ein Neuladen je 30 s über `sessionStorage`
  (`reloadOnce`, 214-227), 4xx/5xx/Netzfehler führen stumm in den statischen Modus. Kein roter
  Kasten über einer funktionierenden App.
- **Deep-Link beidseitig in `shared`, `status`, `tickets`, `doku`:** `customerFromUrl()`
  (`app-shell.js:322-332`), `deepLinkParams()` (`status:1929`), `customerParamRaw()`
  (`tickets:387`), `readCustomerParam()` (`doku/public/deep-link.js:43`) lesen jeweils
  `location.search` **und** die Hash-Query, mit uuid-Prüfung.
- **`stack:customer`** wird von `dashboard`, `status` und `tickets` gehört; `emergency` übersetzt den
  Wurzel-Deep-Link korrekt in seine Hash-Route.
- **know-Composer** bleibt beim Tippen offen: reines Panel-Umschalten über `.hidden` +
  `aria-expanded`, kein `<details>` (`know/public/app.js:99,116-140`), Entwurf im `sessionStorage`,
  Rückfrage vor dem Verwerfen.
- **runbooks-Arbeitsmodus:** Enter/←/→ mit korrekter Wache gegen `INPUT`/`TEXTAREA`/`SELECT`
  (`runbooks/public/app.js:699-715`), Zuhörer wird vor jedem Rendern gelöst
  (`detachWorkModeKeys()`), mobil (< 640 px) ist er der Standardeinstieg in einen laufenden
  Durchlauf (Zeile 266), `.work-mode` mit `max-width: 640px` und `.no-print`.
- **Druck:** `.app-header`, `.shell-nav`, `.shell-customer-bar`, Palette, Sheet, Toasts und
  Skip-Link sind im `@media print`-Block zentral ausgeblendet (`tokens.css:1886-1896`) — emergency
  und runbooks müssen das nicht mehr selbst tun.
- **Kein waagerechter Seitenscroll:** `.shell-bar`/`.shell-nav`/`.shell-links` durchgehend
  `min-width: 0`, Überlauf wandert in `.shell-links` (`overflow-x: auto`, Rollleiste ausgeblendet);
  `.app-header .shell-nav` steht bewusst eine Spezifitätsstufe höher als
  `tokens.css .app-header nav`, mit Begründung im Kommentar (`app-shell.css:41-54`).
- **Touch-Ziele ≥ 44 px** bei `.shell-link` (auch im Zeichenmodus über `min-width: 44px`),
  `.shell-search`, `.shell-customer-btn`, `.shell-palette-opt`, `.sheet-item`. Einzige Ausnahme:
  B13.
- **`data-shell-customer="off"`** korrekt gesetzt bei `convert`, `pass`, `share`, `profile`
  (echte Werkzeuge ohne Kundenbezug); der gedämpfte, nicht bedienbare Chip dort ist eine bewusste
  Entscheidung mit Begründung im Code. Zu `lookup`/`sites` siehe B9.
- **Kopfzeilen-Kollisionen** mit den app-eigenen Elementen geprüft: `tickets .notif-menu` und
  `go`-Subnav liegen in der Kontoaktionen-nav bzw. unterhalb der Leiste, die Shell schiebt sich über
  `brand.after(bar)` dazwischen, `.shell-tools { margin-left: auto }` hält die Konto-nav rechts.
  Bei `doku` rutscht die `.header-search` dabei nach rechts neben das Kontomenü — eng, aber ohne
  Überlappung, weil `.shell-bar` schrumpfen darf. Kein Befund.
- **Dashboard-Zustände** vollständig: Skelett (`renderSkeleton`), Leerzustand mit zwei Varianten
  („Meine Arbeit" vs. alles), „nicht verfügbar", Teilfehler-Streifen je Modul mit „erneut
  versuchen", Live-Ansage über `announce()`. Auto-Aktualisierung nur bei sichtbarem Tab.
- **z-index-Ordnung** stimmig: Assistent-Knopf 90 über der Kopfleiste 80, Palette/Sheet 200/201
  darüber, Toasts 210 ganz oben. Einzige Ausnahme: B4.
