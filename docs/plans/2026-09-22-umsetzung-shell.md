# Umsetzung: App-Shell und Designsystem (`shared/`) — 2026-09-22

Auftrag: `docs/superpowers/plans/2026-09-22-auftrag-umsetzung-shell.md`.
Vertrag: `docs/superpowers/specs/2026-09-22-ops-console-design.md` (1.1, 2.1, 2.4, 2.5).
Dateihoheit eingehalten: geändert wurde **ausschließlich** `shared/*`. Keine App-Datei angefasst.

## 1. Was neu ist

| Datei | Zustand | Inhalt |
|---|---|---|
| `shared/app-shell.js` | **neu**, 1362 Z. | Kopfzeilen-Navigation, Werkzeugmenü, Kundenchip + Menü, Command Palette, mobiles Sheet, Skip-Link, Toast-Region, `window.stackShell` |
| `shared/app-shell.css` | **neu**, 421 Z. | Nur die Shell. Farben ausschließlich über die Alias-Namen → kein eigener Dark-Block nötig |
| `shared/dialog.js` | **neu**, 116 Z. | `window.stackDialog = { trap, release, getFocusable, isOpen }` nach dem know-Muster (`know/public/app.js:632-659`) |
| `shared/tokens.css` | erweitert, 1781 → 2282 Z. | Alias-Schicht, Reduced-Motion-Ersatz, `.skip-link`, Touch-Ziele, `.badge`-Kontrast, 10 neue Bausteine |
| `shared/assistant-widget.js` | erweitert | `/api/assistant/profile`, Beispiel-Chips, Risiko + betroffene Objekte, Tippschutz bei `critical`, Kundenkontext |
| `shared/design.html` | erweitert | Zwei neue Abschnitte `#konsole` und `#shell`, beide Themes |
| `shared/Caddyfile` | **unverändert** | Cache-Header bleiben 5 min (Versionierung ist Folgeticket) |

## 2. Einbindungsvertrag je App — zwei Zeilen, nicht drei

```html
<link rel="stylesheet" href="/shared/app-shell.css">   <!-- head, nach links.js -->
<script src="/shared/app-shell.js"></script>            <!-- vor assistant-widget.js -->
```

`shared/dialog.js` wird **nicht** eingebunden. Die Shell lädt es bei Bedarf selbst nach
(`document.createElement("script")`, same-origin `/shared/dialog.js`, CSP `script-src 'self'`
bleibt scharf) und startet den Ladevorgang schon beim Aufbau, damit das erste Strg+K nicht an
einem Netzweg hängt. Wer dialog.js für eigene Dialoge ohnehin per Tag lädt, ändert nichts — die
Shell findet es dann einfach vor. Fällt der Nachladeweg aus, greift eine eingebaute Notfalle
(Escape + Fokusrückgabe, ohne Tab-Kreis), damit kein Dialog zur Sackgasse wird.

Begründung für die Nachladelösung statt eines dritten Tags: ein Tag, das in sechzehn `index.html`
stehen muss, ist eine sechzehnfache Gelegenheit, es zu vergessen — und das Vergessen fällt erst
auf, wenn jemand in einem Dialog mit der Tastatur hängen bleibt.

Die Seite muss weiterhin bieten: `<html data-app="<slug>">`, `<header class="app-header">` mit
`.brand`, ein `<main>`. **Ohne `id` auf `<main>` setzt die Shell `id="main"` selbst**, ergänzt
`tabindex="-1"` (sonst nimmt `<main>` den Fokus nach dem Sprung nicht an) und hängt den Skip-Link
als erstes Body-Element ein. Eine `<nav>` in der Kopfzeile ohne `aria-label` bekommt
`aria-label="Kontoaktionen"`. `<html data-shell-customer="off">` markiert Werkzeuge ohne
Kundenbezug.

## 3. API der Shell (verbindlich: `window.stackShell`)

`links.js` friert `window.stack` ein (`Object.freeze`, `shared/links.js:99`). Verbindlich ist
deshalb `window.stackShell`; die Shell versucht zusätzlich `window.stack.shell` zu setzen, das
darf aber scheitern und ist reine Bequemlichkeit. **Apps lesen `window.stackShell.customer`,
nie `window.stack.customer`.**

```js
window.stackShell.openPalette()                     // auch openPalette({ mode: "customer" })
window.stackShell.setCustomer({id,name,number}|null) // schreibt Prefs + Recent, löst stack:customer aus
window.stackShell.toast(text, "ok"|"warn"|"danger")
window.stackShell.refreshNav()                      // holt /api/console/nav erneut
window.stackShell.customer                          // Getter: {id,name,number} | null (Kopie)

document.addEventListener("stack:customer", (ev) => ev.detail /* Kunde oder null */);
```

`window.stackDialog` (aus dialog.js): `trap(el, {onClose, returnFocusTo})`, `release()`,
`getFocusable(el)`, `isOpen()`. `returnFocusTo` ist neu gegenüber dem know-Muster und nötig,
sobald `trap()` asynchron gerufen wird — sonst merkt sich die Falle ein Element **im** Panel und
der Fokus fällt beim Schließen auf `<body>`.

## 4. Verhalten

**Zwei Betriebsarten.** Statisch (ohne Netz): Navigation und Werkzeugmenü aus
`window.stack.url()`, Palette zeigt Module und Aktionen, kein Kundenkontext außer `?customer=` in
der Adresse. Angereichert: `GET /api/console/nav` liefert Rechte (`allowed:false` → Modul wird
nicht gezeigt), Favoriten, Zuletzt, aktiven Kunden. **Jede Antwort außer 200 (401/403/404/Timeout/
kein Netz) führt kommentarlos in den statischen Modus** — kein roter Kasten über einer App, die
funktioniert.

**Sitzungsablauf** (Befund des Einbindungs-Agenten, behoben): `fetch` läuft mit
`redirect: "manual"`; als abgelaufen gilt nur `res.type === "opaqueredirect"`. `res.redirected`
allein ist untauglich — mit automatischem Folgen ist es auch dann wahr, wenn ein Dev-Proxy
umleitet und am Ende ein 404 steht, und genau das hat zweimal ein ungewolltes Neuladen ausgelöst.
4xx/5xx/Netzfehler lösen **nie** ein Neuladen aus. Höchstens ein Neuladen je 30 s, Marke im
`sessionStorage` (eine Modulvariable überlebt das Neuladen nicht — eine Shell in der Ladeschleife
wäre schlimmer als gar keine). Kein `location.assign` auf eine fremde Herkunft im Fehlerpfad;
Navigation gibt es nur, wenn jemand ein Palettenergebnis öffnet.

**Kundenkontext.** Quelle sind die Prefs; `sessionStorage` (per Herkunft) nur für den
Sofort-Render. Steht `?customer=<uuid>` in der Adresse (auch im Hash-Query) und weicht vom aktiven
Kunden ab, **gewinnt die Adresse, die Prefs werden nicht überschrieben** — ein geteilter Link
stellt sonst den Arbeitskontext eines Kollegen dauerhaft um. Der Name wird über
`/api/console/customers/:id/quick` nachgeholt. Nav-Links zu Modulen mit `customerAware` bekommen
`?customer=<id>` **vor** einem etwaigen Hash (via `URL`/`searchParams`).

**Command Palette.** `role="dialog" aria-modal="true" aria-label="Suche und Befehle"`, Eingabe als
`combobox` mit `aria-activedescendant`, Ergebnisse in `role="group"`/`role="option"`, Gruppen in
fester Reihenfolge (Kunden, Tickets, Geräte, Doku, Runbooks, Wissen, Monitore, Aktionen, Module),
↑↓/Home/End/Enter/Escape, Debounce 250 ms, Suche ab 2 Zeichen, `.skeleton-line` beim Laden,
`degraded` als gedämpfte Zeile „<Modul> nicht erreichbar", Kundenmodus, Hinweiszeile
„Nur <Kunde> — alle Kunden durchsuchen". **Alle Ergebnistexte per `textContent`**; Enter
navigiert, führt nichts aus. Strg/Cmd+K global, `/` bleibt den Apps.

**Mobil (< 640 px).** Hamburger → Sheet von unten (Fokusfalle, Escape, Scroll-Sperre) mit
„Suchen …", Bereichen, Werkzeugen, Zuletzt. Der Kundenchip liegt **außerhalb** des Sheets in einer
eigenen Zeile unter der Kopfleiste; das Skript hängt ihn per `matchMedia` um (CSS kann ein Element
nicht umhängen, zwei Kopien wären zwei Zustände).

## 5. Abweichungen vom Auftrag (bewusst, mit Grund)

1. **Wörter/Zeichen wird gemessen, nicht per Breakpoint entschieden.** Der Auftrag nennt
   640–880 px als Zeichenbereich. Live zeigte sich: mit Kundenchip, Suche, Marke, Kontomenü und
   den app-eigenen Knöpfen (tickets: `.notif-menu` + „← Dashboard") passen sieben ausgeschriebene
   Bereiche auf einem 1366er Laptop nicht — „Runbooks" schob sich über „Werkzeuge" (in `status`
   live gesehen, Screenshot im ersten Durchlauf). `fitNav()` vergleicht jetzt Inhalts- und
   Kastenbreite der Bereichsreihe und schaltet auf Zeichen um. Die 880-px-Medienregel bleibt als
   Netz. Gemessen wird erst, wenn `document.fonts.status === "loaded"` ist, und die Shell startet
   im Zeichenmodus — beides, damit es nie einen Moment mit übereinanderliegenden Wörtern gibt.
2. **`aria-label` und `title` stehen immer an den Bereichslinks**, nicht nur unter 880 px: die
   Beschriftung verschwindet per CSS, und ein Attribut, das nur in einem Breitenbereich gesetzt
   wäre, müsste beim Ändern der Fenstergröße nachgezogen werden.
3. **Passt selbst die Zeichenreihe nicht** (768 px mit app-eigenen Knöpfen), schiebt sie
   waagerecht (`overflow-x: auto`, Rollleiste ausgeblendet) statt das letzte Zeichen unter das
   Werkzeugmenü zu schieben. Die Seite selbst scrollt weiterhin nicht zur Seite.
4. **`.skip-link` liegt nur in `tokens.css`**, nicht zusätzlich in `app-shell.css` — eine Stelle,
   wie gewünscht. Grund für tokens.css und nicht app-shell.css: der Skip-Link gehört laut Vertrag
   2.5 ins Seiten-Markup und muss auch dort wirken, wo die Shell (noch) nicht geladen ist.
5. **Der Kundenchip verschwindet auf `data-shell-customer="off"`-Seiten, wenn kein Kunde aktiv
   ist.** Ein nicht bedienbarer „Kunde wählen"-Chip wäre dort eine tote Taste. Ist ein Kunde
   aktiv, steht er gedämpft (`opacity .6`, `title`, als `<span>` statt `<button>`, nicht im
   Fokuszug) — er verschwindet nicht, weil ein wortlos verschwundener Kontext verloren wirkt.

## 6. Prüfergebnisse

Geprüft mit Playwright gegen einen lokalen Prüfstand (Scratchpad `shell-harness.js`, Port 8600
statisch / 8601 mit vollständiger Console-API-Attrappe: `nav`, `search`, `prefs`, `recent`,
`customers/:id/quick`, `assistant/profile`). Die Seite baut die tickets-Kopfzeile nach,
**einschließlich `.notif-menu` und „← Dashboard"**, und lädt `app-shell.js` **ohne** dialog.js-Tag.

| Prüfung | Ergebnis |
|---|---|
| Kein waagerechter Überlauf | 320/375/390/768/1366/1920 px: `scrollWidth === innerWidth` |
| Kopfzeile überlagert nichts | 1366 px: brand 24–133, shell-nav 145–477, Chip/Suche 657–1031, Konto-nav 1043–1342 — keine Überschneidung; Höhe bleibt 56 px. 768 px ebenso. 390 px: Umbruch auf 113 px (app-eigene Knöpfe), kein Überlauf |
| Bereichslinks überlappen nicht | 1366/1920/768: keine Überschneidung benachbarter Links |
| Touch-Ziele ≥ 44 px | `.tab-btn` 44, `.chip` 33 sichtbar + `::before` = 45,4, `.brand a` 46, `.shell-link` 44×44, `.shell-search` 44, `.sheet-item` 44, `.shell-palette-opt` 44 |
| Skip-Link | erstes Body-Element, `href="#main"`, `<main>` bekam `id` + `tabindex="-1"` |
| Landmarken | `.shell-nav` = „Hauptnavigation", bestehende nav = „Kontoaktionen" |
| Tastatur Palette | Strg+K öffnet, Fokus im Feld, ↑↓ bewegt `aria-activedescendant`, Tab bleibt im Dialog (2× Tab → wieder Eingabefeld), Escape schließt, Fokus zurück auf `.shell-search` |
| Tastatur Sheet | Burger öffnet, Fokus auf Schließen, Escape schließt, Fokus zurück auf den Burger |
| Scroll-Sperre | `body.style.overflow` = `hidden` beim Öffnen, leer nach dem Schließen |
| dialog.js-Nachladen | ohne Tag: `script[data-stack-dialog]` eingefügt, `window.stackDialog` vorhanden, Falle aktiv |
| Rechte | `allowed:false` (know, go) erschienen weder in Nav noch Werkzeugmenü noch Sheet |
| `?customer=` | nur an `customerAware`-Ziele angehängt, vor dem Hash; „Übersicht" ohne |
| URL gewinnt | `?customer=<andere uuid>` → Chip zeigt sie, Prefs bleiben, „Kunde entfernen" wird nicht angeboten |
| Statischer Modus | API 404 → Navigation, Werkzeugmenü, Palette (Module) da; keine Fehlermeldung; keine Sterne (Favoriten brauchen Prefs) |
| Palette mit API | Gruppen in Reihenfolge, `degraded` als „Wissen nicht erreichbar", Kundenmodus zeigt nur Kunden |
| Kein HTML aus Antworten | Suchtreffer `<img src=x onerror=…>` erschien als Text, `window.__pwned` blieb `undefined`, 0 `<img>` in der Liste |
| Chipmenü | Schnellaktionen aus `/quick`, Trennlinie, „Kunde wechseln", „Kunde entfernen" |
| Konsolenfehler | keine JS-Fehler; der einzige Eintrag im statischen Modus ist das erwartete 404 des Browsers auf `/api/console/nav` |
| Beide Themes | 1366 und 390 px in hell und dunkel geprüft (Screenshots) |
| `design.html` | 17 Abschnitte, Inhaltsverzeichnis vollständig, `#konsole`/`#shell` rendern |
| `.badge`-Kontrast | alle `.badge` in `design.html`, hell und dunkel: kein Wert unter 4,5:1 |

Screenshots: `docs/plans/qa/shell/` — `shell-1366-hell.png`, `shell-1366-dunkel.png`,
`shell-768-hell.png`, `shell-390-hell.png`, `shell-390-dunkel.png`, `sheet-390-hell.png`,
`sheet-390-dunkel.png`, `palette-1366-dunkel.png`.

**Nicht geprüft:** end-to-end gegen die echte Console-API in `customers` hinter dem Dev-Proxy mit
`CONSOLE_PROXY_SECRET`. Der Hinweis des Orchestrators kam, als der Prüfstand bereits alle sechs
Endpunkte in Vertragsform bediente; die Shell unterscheidet Attrappe und Echtdienst nicht. Der
echte Durchstich gehört in den Staging-Lauf. Ebenfalls nicht geprüft: Authentik-Sitzungsablauf
(braucht eine echte Sitzung) — die Erkennung ist auf `opaqueredirect` reduziert und damit
konservativ.

## 6a. Gemeldete Befunde anderer Agenten — Stand

| Befund | Melder | Stand |
|---|---|---|
| `.shell-bar` läuft bei 390 px waagerecht über | Einbindung | **behoben.** Ursache: `.app-header nav` in tokens.css (0,1,1) schlug `.shell-nav` (0,1,0) — die Nav ließ sich auf dem Telefon gar nicht ausblenden. Shell-Regeln jetzt unter `.app-header` gehängt; 320/375/390 px geprüft |
| Redirect-Erkennung löst bei 404 ein Neuladen aus | Einbindung | **behoben.** `redirect: "manual"`, nur `opaqueredirect`, höchstens 1× je 30 s über `sessionStorage`, nie bei 4xx/5xx/Netzfehler (Abschnitt 4) |
| `dialog.js` muss ohne eigenes `<script>`-Tag gehen | Dashboard | **behoben.** Nachladen per `createElement`, Vorabladen beim Start, Notfalle als Rückfall (Abschnitt 2) |
| Shell-Nav überlagert die bestehende Kopfzeilen-nav | Customers | **behoben und gemessen** mit nachgebauter tickets-Kopfzeile inkl. `.notif-menu` und „← Dashboard": 1366 px brand 24–133 / shell-nav 145–477 / Chip+Suche 657–1031 / Konto-nav 1043–1342, keine Überschneidung, Höhe 56 px |
| `.skip-link` nur an einer Stelle | Customers | **erledigt** — nur `tokens.css`, nicht in `app-shell.css` |
| axe `target-size` am Nav-Eintrag „Wissen", Überlappung bei 1366 px | Status | **behoben** (der Bericht traf eine frühere Fassung): Zeichen sind 44×44 mit `min-width`, `flex-shrink: 0` verhindert das Stauchen, `fitNav()` schaltet vor dem Überlauf auf Zeichen um, und passt selbst die Zeichenreihe nicht, schiebt sie waagerecht statt zu überlappen. 1366/1920/768 px ohne Überschneidung benachbarter Links geprüft |
| `.badge` unter 4,5:1 im hellen Thema | Status | **behoben**, s. u. |
| `.attention-row`/`.degraded-banner` lokal überbrückt | Dashboard | **geliefert** in `tokens.css`, Markup in `design.html#konsole` — lokale Kopie kann entfallen |
| Apps nutzen `window.stackShell` | Dashboard, Werkzeuge | **bestätigt als verbindliche API** (Abschnitt 3) |

**`.badge`-Kontrast.** Die Zustandsfarben sind gegen `--card` als Vollfläche geprüft; im Etikett
stehen sie aber als *Schrift* auf einer nur 10 % getönten Auflage derselben Farbe. Gemessen (auf
`--card` / auf `--bg`): danger 3,90/3,47, ok 4,11/3,66, warn 4,43/3,98. Der Vorschlag aus dem
Statusbericht ist übernommen — `color: color-mix(in srgb, var(--state) 78%, var(--text))`, im
dunklen Thema unverändert `var(--state)`. Nachgerechnet für **beide** Untergründe (der Bericht
nannte nur `--card`): danger 5,38/4,79, ok 5,50/4,89, warn 5,82/5,22, muted 6,50/5,79, accent
8,24/7,33 — alles über 4,5:1. Dunkles Thema unverändert bei 4,83–6,79. `.badge-solid` behält seine
eigene Schriftfarbe (steht später in der Datei, gleiche Spezifität) und ist nicht betroffen.
Gegengeprüft im Browser über alle `.badge`-Vorkommen in `design.html`, beide Themes: kein Wert
unter 4,5:1.

## 7. Neue Bausteine in `tokens.css` (für `design.html#konsole`)

Alias-Schicht (`--surface*`, `--text-*`, `--border-*`, `--status-*`, `--focus-ring`,
`--action-primary*`) plus vier **echte** neue Werte, die Lücken schließen, gegen die drei Apps
heute mit hartem Hex-Fallback anschreiben: `--border-strong`, `--surface-2`, `--success`,
`--warning`, dazu `--accent-contrast: #fff` und `--shadow-2` → `--shadow-lg`. Damit greifen die
Fallbacks in `doku/public/styles.css:1188,1199,1200,1202,1207` und
`tickets/public/styles.css:199,303` **nie mehr** — ohne einen Diff in jenen Apps.

Bausteine: `.toast-region`/`.toast`, `.degraded-banner`, `.filterbar`, `.sidepanel*`, `.sheet*`,
`.attention-row` (Zeichen **und** Wort: ● kritisch, ! Warnung, i Info), `.autosave-status`
(„Speichert …/Gespeichert ✓/Speichern fehlgeschlagen ✕"), `.data-table.is-compact`, `.row-link`,
`.card-list` + `.data-table.is-cards` (< 640 px Karten, `data-label` je Zelle Pflicht),
`.skip-link`. `.section-label` war bereits vorhanden (Z. 365) und blieb unverändert.

**An das Dashboard:** `.attention-row` und `.degraded-banner` liegen jetzt in `tokens.css` — die
lokale Überbrückung in `dashboard/` kann entfallen. Markup siehe `design.html#konsole`.

Reduced Motion: der `*, *::before, *::after`-Blanket-Kill ist ersetzt. Jetzt fallen nur
layoutbewegte und dekorative Keyframes weg (`main`, `.dialog-card`, `.overlay`,
`.account-dropdown`, `.menu`, `.sheet`, `.sidepanel`, `.toast`, Skelette, `*[class*="parallax"]`);
Farb- und Fokusübergänge behalten ihre Dauer, Opazitäts-Rückmeldungen laufen auf 120 ms.

## 8. Assistent (`assistant-widget.js`)

`GET /api/assistant/profile` liefert Titel, Intro, Platzhalter, Beispiele, `capabilities`. Ohne
Profil generische Texte und der Platzhalter „Frage oder Auftrag, z. B. ‚Zeige offene Punkte von
Kunde …'" — **das doku-Port-Beispiel ist weg**. Beispiele erscheinen als `.chip`-Pillen, ein Klick
füllt die Eingabe. Die Vorschlagskarte zeigt das Risiko als Zeichen **und** Wort („Nur lesend" /
„Verändert Daten" / „Kritisch — schwer rückgängig zu machen"), abgeleitet aus `data.risk`, sonst
aus `capabilities[key].risk`, sonst aus der Methode (**DELETE ohne Angabe = kritisch**, im Zweifel
nach oben). Betroffene Objekte (`affected`/`objects`) stehen als Liste darüber. Bei `critical` ist
„Ausführen" gesperrt, bis „AUSFÜHREN" eingetippt ist. Der aktive Kunde reist als
`context.customer` mit (`pageContext` bleibt für Bestandsbackends erhalten). Fokusverhalten und
Freigabeliste unverändert.

## 9. Wünsche an andere Bereiche

1. **`data-shell-customer="off"`** steht bereits auf lookup, pass, share, convert, profile,
   sites-admin. **Fehlt noch auf `labels` und `speak`** (`labels/public/index.html:2`,
   `speak/public/index.html:2`) — beide haben heute keinen Kundenbezug in der Oberfläche. Falls
   labels/speak Kundenbezug bekommen sollen, stattdessen `?customer=` auswerten.
2. **Eigenen „← Dashboard"-Knopf aus der Kopfzeile entfernen** (tickets, status, u. a.,
   z. B. `tickets/public/index.html:19`): die Shell hat „Übersicht" an derselben Stelle. Der Knopf
   ist jetzt doppelt, kostet rund 150 px und zwingt die Bereiche früher in den Zeichenmodus; auf
   390 px wächst die Kopfzeile dadurch auf 113 px.
3. **`<main id>` ergänzen** in customers, emergency, know, labels, profile, runbooks, status,
   tickets. Die Shell setzt `id="main"` zur Not selbst, aber eine bestehende id ist stabiler
   (Deep-Links, Tests).
4. **`aria-label` an der bestehenden Kopfzeilen-`<nav>`** fest ins Markup (`"Kontoaktionen"`). Die
   Shell setzt es nach, das Markup sollte es trotzdem tragen.
5. **Apps parsen `?customer=` aus `location.search` UND aus dem Hash-Query** (Vertrag 1.4). Die
   Shell schreibt ab sofort in `location.search` (vor dem Hash).
6. **Bestandsdialoge auf `window.stackDialog` umstellen** — vor allem `status` und `doku`, die
   laut Frontend-Befund (Abschnitt 6) weder `aria-modal` noch Fokusrückgabe haben. know, tickets,
   customers, runbooks, emergency können ihre lokalen Kopien ersetzen.
7. **`know`: `.tag-chip`/`.tag`** (`know/public/styles.css:88-97,239-247`) sind 18–21 px hoch. Das
   Muster steht jetzt in `tokens.css` bei `.chip`: `position: relative` + `::before {
   inset-block: -6px; inset-inline: 0 }` — nur senkrecht vergrößern, sonst überdeckt die
   unsichtbare Fläche die Nachbarpille.
8. **Tabellen**: `.data-table.is-cards` braucht `data-label="Spaltenname"` an **jeder** `<td>`,
   sonst steht der Wert unter 640 px ohne Beschriftung da. Dazu `scope="col"` an den `<th>` —
   laut Befund hat das heute keine einzige der ~55 Tabellen.
9. **Caddy/Orchestrator**: `/shared/*` ist weiterhin 5 min gecacht (`shared/Caddyfile:11`).
   `app-shell.js` ist 59 KB und liegt ab jetzt auf jeder Seite — die versionierte Auslieferung
   (Befund P3-15) wird dadurch dringlicher, ist aber wie beauftragt nicht Teil dieser Runde.
10. **Assistent-Backends** (doku, tickets, know): `GET /api/assistant/profile` liefern und in der
    Vorschlagsantwort `risk` sowie `affected: [{type,label}]` mitsenden. Ohne `risk` leitet das
    Widget aus der Methode ab — für DELETE also „kritisch" samt Tippschutz.

---

# Korrekturrunde 1 (2026-09-22)

Befunde aus `docs/plans/2026-09-22-review1-frontend.md` (Reviewer B) und
`docs/plans/2026-09-22-review1-sicherheit.md` (Reviewer A). Behoben wurde alles mit `shared/`-Pfad;
der Rest steht unter „Wünsche“ weiter unten. Geprüft wurde erneut, diesmal über CDP direkt gegen
das Playwright-Chromium (der Playwright-MCP war ausgefallen) — Treiber und Messskripte liegen im
Scratchpad, die Zahlen unten sind Ausgaben dieser Läufe.

## Behoben in `shared/`

| Nr. | Befund | Korrektur |
|---|---|---|
| **B1** (P1) | `.row-link`-Fläche ohne Bezugsrahmen legt die Monitorliste lahm | Beide Regeln auf `tr:has(> :is(td, th) > .row-link)`; `::after` ist jetzt **an denselben Kontext gebunden** (`… tr:has(…) .row-link::after`), spannt außerhalb einer Tabellenzeile also gar keine Fläche mehr auf. Dazu `cursor: pointer` auf der Zeile (macht B20 in den Apps überflüssig) |
| **B2** (P1) | `emergency` fehlt in der Shell-Navigation | `{ slug: "emergency", label: "Notfallkarte", customerAware: true }` im Werkzeugmenü **plus** `extraServerModules()`: Module, die `nav.modules` kennt und die statische Liste nicht, erscheinen von selbst. Eine neue App kann so nicht mehr unsichtbar bleiben |
| **(neu)** | `moduleAllowed()` versteckte **jedes** Modul, das der Server nicht kennt | `dashboard` steht nicht in `customers/lib/console/modules.js` (der Apex hat keine Policy) — „Übersicht“ verschwand deshalb aus der Navigation, sobald die API antwortete. Fehlen ≠ verboten: der Server liefert jedes Modul mit `allowed: true|false`, Abwesenheit ist keine Rechteentscheidung. Voreinstellung jetzt `true`. Im statischen Modus war der Fehler unsichtbar, darum fiel er in Runde 1 nicht auf |
| **B4** (P2) | Kundenzeile verschwindet beim Scrollen hinter der Kopfleiste | Neues Token `--header-h: 56px`, `.app-header { height: var(--header-h) }`. Der feste Wert genügt aber nicht: unter 640 px darf die Leiste umbrechen und wird mit den app-eigenen Knöpfen **113 px** hoch. Deshalb misst `measureHeader()` die echte Höhe in `--shell-header-h` (ResizeObserver + resize), `.shell-customer-bar { top: var(--shell-header-h, var(--header-h)) }` |
| **B5** (P2) | Strg+K kapert eine offene Fokusfalle der App | Der Handler prüft `window.stackDialog.isOpen()` und tut nichts, solange eine fremde modale Ebene offen ist. Ist die Palette selbst offen, schließt Strg+K sie weiterhin |
| **B6** (P2) | Skip-Link-Ziel bekommt nie `tabindex="-1"` | Die Zeile steht nicht mehr im Zweig „Seite hat noch keinen Skip-Link“ — alle 17 Seiten bringen einen mit, der Zweig wurde also nie betreten |
| **B8** (P2) | `--accent-contrast` auf `--accent` = 2,96:1 im dunklen Thema | Zwei Token statt eines, weil **keine** Farbe auf beiden Flächen trägt: `--accent-contrast` (`#fff`, nur auf `--accent-solid`) und neu `--on-accent` (hell `#fff`, dunkel `var(--bg)`, nur auf `--accent`). Am Namen steht jetzt, wozu er gehört |
| **B11** (P2) | Ziel-URLs aus der API ohne Schema-Prüfung | `safeUrl()` vor jedem `href` und jedem `location.assign()` (Schnellaktionen, Suchtreffer, Modul-Adressen): nur `http:`/`https:`, sonst wird der Eintrag **nicht gerendert**. Der Server filtert bereits — die Klemme steht hier, weil an dieser Stelle fünfzehn Quellen zusammenlaufen |
| **B12** (P2) | Palette im Kundenmodus ohne API zeigt Treffer, deren Klick nichts tut | Der `!apiAvailable`-Zweig gilt nur noch außerhalb des Kundenmodus; dort steht jetzt „Kundensuche auf dieser Seite nicht verfügbar.“ |
| **B13** (P2) | Favoriten auf dem Telefon nicht erreichbar, Stern 32 px | `favButton()` herausgezogen und auch im Sheet je Werkzeug gerendert; `.shell-fav-btn` auf 44×44 (Zeichen bleibt 16 px). Ein Stern im Sheet baut das Sheet neu, damit der Zustand mitzieht |
| **B14** (P2) | `renderChip()` hängt bei jedem Aufruf einen weiteren Escape-Zuhörer an | Zuhörer einmalig in `buildChip()`, arbeitet über die Modulvariablen `chipMenu`/`chipBtn` |
| **B15** (P3) | Die normative Referenz zeigt Tabellen ohne `scope` | Alle **6** Tabellen in `design.html` haben jetzt `<caption class="sr-only">`, alle Köpfe `scope="col"`, das Gerätebeispiel zusätzlich `<th scope="row">`; daneben ein Absatz, dass beides zur Komponente gehört. Neu in `tokens.css`: `.data-table tbody th` (Lesegröße statt gedämpfter Kopfschrift — ein Zeilenkopf ist der wichtigste Wert der Zeile, kein Spaltenkopf) und `:is(td, th)` in den `.is-cards`-Regeln, damit die Namensspalte nicht aus der Kartenansicht fällt |
| **B21** (P3) | `aria-haspopup="true"` ohne Menürollen | Attribut an Werkzeugknopf und Kundenchip entfernt; `aria-expanded` beschreibt das Auf- und Zuklappen korrekt |
| **B25** (P3) | `fitNav()` verdeckt die Modulvariable `nav` | lokale Bindung heißt `navEl` |

Aus dem Sicherheitsbericht ergab sich für `shared/` nichts zu beheben — der Abschnitt „Geprüft und
in Ordnung“ bestätigt XSS-Sauberkeit (`textContent`, Icon-Nachschlagetabelle) und die
CSP-Konformität des Nachladens von `dialog.js`. B11 ist trotzdem umgesetzt, weil Reviewer B die
Klemme ausdrücklich auch am Client verlangt.

## Prüfergebnisse der Korrekturrunde

Alle Zahlen aus CDP-Läufen gegen den Prüfstand (Attrappe der Console-API, jetzt zusätzlich mit
`emergency`, einem der Shell **unbekannten** Modul `zukunft` und einer vergifteten Schnellaktion
`javascript:window.__pwned=1`).

| Prüfung | Ergebnis |
|---|---|
| B1, Zeilen-Link in `<th scope="row">` | Zeile ist `position: relative`, `cursor: pointer`, Fläche 928 px (= Zeilenbreite, nicht 1366). Klick 250 px unterhalb der Tabelle trifft `HTML`, **nicht** den Link |
| B2 | Werkzeugmenü: „Notfallkarte“ da, unbekanntes Servermodul „Neues Modul“ da. Statischer Modus: „Notfallkarte“ ebenfalls da |
| Übersicht bleibt | Nav-Bereiche mit API: `dashboard, customers, tickets, doku, status, runbooks` + Werkzeuge (`know` fehlt korrekt — `allowed:false` in der Attrappe) |
| B4, 1366 px | Kopf 56 px, `--shell-header-h: 56px` |
| B4, 390 px | Kopf **113 px** (umgebrochen), `--shell-header-h: 113px`, `top: 113px`; nach 400 px Scrollen: Kopf 0–113, Zeile 113–174, also **unter** dem Kopf und sichtbar |
| B5 | Mit fremder Falle: Palette bleibt zu, fremde Falle bleibt aktiv. Ohne: Strg+K öffnet |
| B6 | `main#main[tabindex="-1"]`, obwohl die Seite ihren Skip-Link selbst mitbringt |
| B8 hell | `--on-accent` auf `--accent` 8,66:1 · `--accent-contrast` auf `--accent-solid` 8,66:1 |
| B8 dunkel | `--on-accent` auf `--accent` **6,07:1** (vorher mit `--accent-contrast`: 2,96:1, im selben Lauf gegengemessen) · `--accent-contrast` auf `--accent-solid` 5,24:1 |
| B11 | Die `javascript:`-Schnellaktion erscheint **nicht** im Chipmenü; kein `javascript:`-href im Dokument; `window.__pwned` bleibt `undefined` |
| B12 | Statisch + Kundenmodus: 0 Treffer, Hinweis „Kundensuche auf dieser Seite nicht verfügbar.“ |
| B13 | Stern im Werkzeugmenü 44×44; im Sheet 10 Sterne, alle 44×44, beschriftet, Umschalten `false → true` mit neu gebautem Sheet |
| B21 | `aria-haspopup` an beiden Knöpfen `null`, `aria-expanded` gesetzt |
| Kopfzeile | 1366 und 768 px: keine Überlappung der Bereichslinks, `.shell-tools` überlappt die Konto-nav nicht |
| Kein Überlauf | 390/768/1366 px, auch mit offenem Sheet: `scrollWidth === innerWidth` |
| Touch-Ziele | keine Fundstelle unter 44 px (Chip mit `::before`-Trefferfläche gerechnet) |
| Konsolenfehler | nur das erwartete 404 auf `/api/console/nav` im statischen Modus |

Screenshots neu aufgenommen (die alten zeigten den Stand vor diesen Korrekturen):
`shell-1366-hell/-dunkel`, `shell-768-hell`, `shell-390-hell/-dunkel`, `sheet-390-hell/-dunkel`,
`palette-1366-dunkel`, `design-konsole-hell` — alle in `docs/plans/qa/shell/`.

**Nicht geprüft, weil außerhalb `shared/`:** ob `dashboard` seine lokalen `.attention-row`-,
`.degraded-banner`- und `.skip-link`-Blöcke entfernt hat (B7/B17/B24), und der Durchstich gegen die
echte Console-API hinter dem Dev-Proxy.

## Wünsche aus dieser Runde (fremde Dateihoheit)

1. **B3** — `go` und `speak` lesen `?customer=` nur aus dem Hash, die Shell schreibt es in die
   Query. Muster aus `emergency/public/app.js:957-966` oder `status/public/app.js:1929-1938`
   übernehmen. Ohne das geht der Kundenkontext beim Klick auf „Kampagnen“/„Ansagen“ verloren,
   während der Chip ihn weiter anzeigt.
2. **B7/B17/B24** — `dashboard/index.html`: lokale `.attention-row`-, `.degraded-banner`- und
   `.skip-link`-Blöcke ersatzlos streichen, Markup in `dashboard/app.js` auf die geteilten Klassen
   (`.attention-severity`/`.attention-main`/`.attention-object`, `is-<severity>`) umstellen, die
   beiden veralteten Kommentare auflösen. Die geteilten Fassungen stehen seit dieser Runde bereit.
3. **B8, doku-Teil** — `doku/public/styles.css:350,396,399` benutzt `--accent-contrast` auf
   `var(--accent)`. Entweder auf `var(--on-accent)` (neues Token) oder den Hintergrund auf
   `var(--accent-solid)` umstellen. Beides ist jetzt korrekt belegt.
4. **B9** — `customerAware` widerspricht sich zwischen Server, Shell und Markup. Die Shell-Tabelle
   ist an `customers/lib/console/modules.js` angeglichen (lookup und sites jetzt `true`), und der
   Serverwert gewinnt ohnehin. Offen bleibt das Markup: `lookup` und `sites-admin` tragen
   `data-shell-customer="off"`, obwohl der Server sie als kundenbezogen meldet — und `labels` ist
   in beiden Tabellen kundenbezogen, wertet `?customer=` aber nicht aus. Eine Entscheidung je
   Modul, dann alle drei Stellen gleichziehen.
5. **B10** — `know`, `pass`, `customers`, `tickets`, `runbooks`, `emergency` haben weiter eigene
   Fokusfallen; `know` lädt `shared/dialog.js` gar nicht. Solange zwei Mechanismen nebeneinander
   laufen, kann die Shell nur ihre eigene Ebene sauber behandeln (B5 ist deshalb nur die halbe
   Miete). Umstellung auf `window.stackDialog.trap(el, { onClose, returnFocusTo })`.
6. **B16** — `doku/public/app.js:89-95`: `data-a11y` gehört auf das `<thead>`, nicht auf die
   `<table>`; sonst bleiben ausgetauschte Köpfe ohne `scope`.
7. **B18** — `customers/public/app.js:136-145` liest `?customer=` nur aus `location.search`,
   routet aber über den Hash.
8. **B19** — „← Dashboard“ in allen 16 `index.html` entfernen. Messbarer Effekt: der Knopf kostet
   rund 150 px; ohne ihn passen die Bereichsnamen auf 1366 px wieder als Wörter statt als Zeichen.
9. **B20/B23** — nach B1 sind die Zeilenklick-Zuhörer in `tickets` und `status` toter Code, und
   `style="cursor:pointer"` im gerenderten Markup ist überflüssig: `tokens.css` setzt die
   Zeigerform jetzt selbst auf `tr:has(> :is(td, th) > .row-link)`.
10. **B22** — die beiden verbliebenen Emojis als Zeichen in `doku` (`app.js:249`,
    `documents-ui.js:613`) durch Inline-SVG ersetzen.


---

# Korrektur-Nachlauf (Review 2, 2026-09-22)

**E4 — Favoritenstern verliert beim Umschalten den Fokus** (`shared/app-shell.js`). `renderToolbox()`
und `renderSheetBody()` leeren ihren Container; der gerade gedrückte Knopf flog dabei aus dem
Dokument, der Fokus fiel auf `<body>`, der Wechsel `aria-pressed` wurde nie angesagt und der nächste
Tabulatorschritt begann oben auf der Seite. Auf dem Telefon ist das Sheet der einzige Weg zu den
Favoriten, dort wog es am schwersten.

Korrektur: jeder Stern trägt `data-fav="<slug>"`; `toggleFavorite()` merkt sich vor dem Neuaufbau,
ob der Fokus auf diesem Stern stand und ob er im Sheet oder im Menü lag, und fokussiert danach
gezielt das neue Exemplar im selben Container. (Nicht „an Ort und Stelle aktualisieren": Menü und
Sheet sortieren Favoriten in einen eigenen Abschnitt um, die Zeile wechselt also ohnehin ihren
Platz.)

Geprüft (CDP, Prüfstand mit Console-API-Attrappe):

| Pfad | Vorher | Nachher | Fokus gehalten |
|---|---|---|---|
| Werkzeugmenü, 1366 px | `pass`, `aria-pressed="true"` | `pass`, `aria-pressed="false"` | ja, auf demselben Stern |
| Sheet, 390 px | `convert`, `aria-pressed="false"` | `convert`, `aria-pressed="true"` | ja, im Sheet; Fokusfalle bleibt aktiv |

Alle Sterne tragen die Marke (`alleSterneMarkiert: true`).

**E1 — `customerAware` für `lookup` und `sites`**: vom Orchestrator in `shared/app-shell.js` bereits
auf `false` gesetzt; hier nur nachgezogen, dass der Kommentar über der Liste die Abweichung von der
Servertabelle jetzt benennt statt Gleichstand zu behaupten. Der Server meldet beide weiterhin als
kundenbezogen und gewinnt im angereicherten Modus — die Angleichung dort bleibt offen (Review 1, B9,
Wunsch 4).
