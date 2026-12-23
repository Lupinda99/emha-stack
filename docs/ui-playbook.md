# UI-Playbook — wie wir Oberflächen bauen

Stand 2026-09-29. Gilt für jede App im Stack. Die Bausteine selbst stehen in `shared/tokens.css`
und sind in `shared/design.html` (auf jedem Host unter `/shared/design.html`) mit Beispiel zu sehen.
Dieses Dokument sagt, **welchen Baustein man wann nimmt** — damit jede App gleich funktioniert und
niemand ein Problem zum zweiten Mal löst.

## 1. Aufbau jeder Ansicht

1. `.view-header` — in JEDER App, auch in einfachen Werkzeugen (H1 und Einleitung stehen darin,
   nicht in der ersten Karte): Brotkrume, H1, höchstens zwei Knöpfe, dazu genau ein „Mehr"-Menü
   (`shared/more-menu.js`) für Seltenes (Import/Export, Papierkorb …). Die Knöpfe stehen rechts im
   **Aktionen-Slot** `<div class="view-header-actions">` (siehe 1b).
   **Titelgröße** (seit Welle 3, ID-02): eine Stufe für alle App-Ansichten, `--fs-xl` (24 px), ohne `clamp()`
   und ohne Sonder-Laufweite. Ausnahme bleibt nur die Startseite des Dashboards (`.view-header.is-home`, `--fs-2xl` = 32 px, Welle 3);
   der kompakte Kopf der Arbeitsfläche bleibt `--fs-lg` (1d). Titelleiter insgesamt: 24 / 20 / 17 / 15 / 14 / 12 px
   (h1 bis h5, Meta), `--fs-2xl` ist die große Zahl und der Titel der Startseite. Keine eigene `font-size` am Titel in der App-CSS.
2. Darunter höchstens fünf Reiter (`.tabs`) für Tägliches — **immer direkt unter dem
   `.view-header`** (Geschwister, kein Zwischenelement), **nie in einer `.card`**. Reiter wechseln
   die Ansicht; in einer Karte sähen sie aus wie ein Teil dieser Karte.
3. Dann Werkzeugleiste (`.toolbar`/`.filter-bar`): Suche und Filter **linksbündig in einer Reihe**,
   Zähler rechts. Keine zweite, rechts abgesetzte Leiste.
4. Inhalt als Karten (`section.card`). Oben steht, was man zuerst wissen muss (Überblick,
   Kennzahlen, Risiken) — als **eine** Karte, nicht als lose Kacheln.

## 1a. Layoutbreiten (seit 2026-09-28)

Es gibt genau zwei Breiten für den Hauptcontainer, gewählt über eine Klasse am `<main>` in der
`index.html` — nie über eine eigene `main`-/`max-width`-Regel oder `--page-max` in der App-CSS:

| Klasse | Breite | Für | Apps |
|---|---|---|---|
| `<main class="page-narrow">` | `--w-narrow` 720 px | Einzelwerkzeug auf einer Karte | pass, share, convert, lookup, speak, labels, profile |
| `<main class="page-wide">` | `--w-page` 1280 px | Arbeitsbereich mit Listen, Tabellen, Board | alle übrigen (customers, doku, status, runbooks, emergency, know, go, settings, sites) |
| `<main class="page-full">` | `--w-full` 1760 px | Ausnahme: Hauptansicht ist eine sehr breite Tabelle/ein Board | nur tickets (Ticketliste mit allen Spalten ≈ 1450 px) |
| `<main class="page-work">` | keine Grenze | Arbeitsfläche: volle Breite neben einer Seitenleiste, Spalten scrollen einzeln (siehe 1d) | doku (`#/rmm…`, `#/kunden/:id…`, `#/schrank/:id`, `#/raum/:id`) und tickets (Liste, Akte, Board, Planung); `shared/work-shell.js` setzt sie je Adresse |

**customers** bleibt im eigenen Seitengerüst (`page-wide`, großer `.view-header`) und wird nur angeglichen (Entscheidung 12-18, TK-11): Titelleiter
der anderen Apps (h1 = `--fs-xl`, keine eigene Größe), Aktionen im Slot `.view-header-actions`, Kennungen als `.ident`. Keine Arbeitsfläche.

Innerhalb einer App haben **alle Reiter dieselbe Breite** — H1 und Knöpfe im Kopf dürfen beim
Reiterwechsel nicht springen. Kein Umschalten der Breite per Skript (tickets schaltete bis
2026-09-28 Liste/Board/Planung auf 1760 px, Übersicht blieb bei 1280 px).
Ohne Klasse gilt die breite Fassung. Öffentliche Einzelseiten ohne Shell (Meldeformular, Statusseite,
Portal) dürfen einen festen schmaleren Wert setzen.

## 1d. Arbeitsfläche (seit 2026-09-30, Ninja-Rahmen)

Für Bereiche, in denen man den ganzen Tag zwischen vielen Objekten wechselt (doku: RMM, Kundenseite,
Geräteseite). Alles zum Anschalten, Bausteine in `tokens.css` Abschnitt 11, Beispiele in
`/shared/design.html#arbeitsflaeche`:

- **Rahmen** `.work-shell` = Seitenleiste `.work-side` (Dashboard · Geräte · Alarme mit Zahl · Kunden ·
  Konfiguration · Favoriten · Zuletzt besucht · Änderungsverlauf · Dokumentations-Einstellungen; einklappbar, unter 900 px Schublade) +
  `main.page-work`. Das Fenster bleibt der Scroll-Container.
- **Kopf** `.view-header.page-head` (kompakte Form, Konvention „jede Ansicht hat einen .view-header"
  bleibt): Pfad, Titel mit Symbol/Stern/Schnellsymbolen, Aktionen rechts, Statuszeile, darunter `.tabs`.
  Die Trennstriche der Statuszeile `.page-status` stehen nur zwischen Angaben einer Zeile (bricht sie um, schneidet
  `clip-path` den Strich am Zeilenanfang ab; seit W3-Nachzug).
  **Jedes** Ziel der Seitenleiste nutzt diesen Kopf mit `nav.page-crumbs` — auch Einstellungen, Fristen und
  Verwaltung; der große `.view-header` ist Apps ohne Seitenleiste vorbehalten (DK-02, Zähler `kopf-arbeitsflaeche`).
- **Körper** `.work-body` (+ `.is-fit`: ab 1181 px feste Höhe, Spalten `.work-col.is-scroll` scrollen
  einzeln), `.work-cols.cols-3|cols-121`, `.card.is-fill` + `.card-scroll`. Karten im Körper sind dichter.
- **Bausteine**: `.stripe-list`/`.stripe-row`, `.health-bar[role=img]` + `.health-legend` (Anteil per
  `data-w`, nie `style=""`), `.problem-list`/`.problem-row`, `.kv-list`, `.feed-list`, `.hint-bar`,
  `.data-table.is-dense` mit `td.st-cell`, `.fav-star[data-fav]` (verdrahtet die App zentral).
- **Zustand** über `.st-ok|.st-warn|.st-crit|.st-off|.st-none` (setzen `--st`/`--st-text`); Zeichen und
  Wort stehen immer im Markup, die Farbe kommt dazu.
- Unternavigation innerhalb einer Ansicht bleibt die `.side-nav` aus „Reiter und Filter".
- **Kundenliste mit Zahlen-Links**: `.stripe-row` als `<div>`, der Name ist der `.row-link` (spannt die Fläche auf), die Zahlen
  `✕ ! ○` in `.stripe-row-counts` bleiben eigene Links (keine verschachtelten `<a>`). `.kv-list.is-spread`: Beschriftung
  links über die volle Breite, Zahl rechts. Spalten, die einzeln scrollen, sind `position: relative` — sonst verlängert
  `.sr-only` (absolut) am Ende einer langen Spalte die ganze Seite.

## 1b. Anlegen-Button (Primäraktion)

Die Aktion, mit der man in einer Liste ein neues Objekt anlegt, sieht überall gleich aus und steht
überall an derselben Stelle:

- **Ort:** rechts im `.view-header`, im Aktionen-Slot `.view-header-actions`, als letzter Knopf vor
  dem Mehr-Menü. Nicht in einer Werkzeugleiste, nicht über der Tabelle, nicht in einer Karte.
  (Ältere Namen derselben Stelle — `.view-actions`, `.actions`, `.toolbar` — verhalten sich gleich;
  neuer Code nimmt `.view-header-actions`.)
- **Aussehen:** `.btn.btn-primary`, davor das Plus-Zeichen als Inline-SVG (16 px,
  `stroke="currentColor"`), Text **„<Objekt> anlegen"** („Kunde anlegen", „Ticket anlegen",
  „Monitor anlegen"). Nicht „Neu", „Neuer …", „Erstellen" oder „Hinzufügen".
- Pro Ansicht höchstens **ein** Primärknopf. Ein leerer Zustand (`.empty-state`) wiederholt die
  Aktion („Ersten Kunden anlegen") — als **Sekundärknopf** (`.btn-secondary`), wenn der Kopf den
  Anlegen-Knopf schon trägt; primär nur, wenn sonst keiner auf der Seite steht (seit 2026-12-17,
  Design-Audit WB-13, Katalog `#leer-mit-kopf`).
- Vier Knopfstufen, mehr nicht: `.btn-primary`, `.btn-secondary`, `.btn-ghost` (rahmenlos, auch für
  alles, was früher ein Link-Knopf war — `.link-btn`, `.text-button`, `.ghost-link` gibt es nicht mehr),
  `.btn-danger` (gefüllt `.btn-danger-solid` nur in der Rückfrage). Schrift auf Akzent ist
  `--accent-contrast`, nie `#fff` (SY-06).

```html
<div class="view-header">
  <div><h1>Kunden</h1><p>Alle Kunden mit Ansprechpartner und Status.</p></div>
  <div class="view-header-actions">
    <button type="button" class="btn btn-primary" id="customer-new">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
           stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>
      Kunde anlegen
    </button>
  </div>
</div>
<div class="tabs" role="tablist">…</div>
```

## 1c. Glossar (verbindlich)

Gleiche Dinge heißen in jeder App gleich. Code-Bezeichner bleiben, wie sie sind — das Glossar gilt
für alles, was auf dem Bildschirm, in Meldungen, Mails und im Handbuch steht.

| So | Nicht so |
|---|---|
| **Alarm** | Alert |
| **Benutzer** | Nutzer, User |
| **Kunde** | Client, Mandant |
| **Notfallhandbuch** | Notfall-Handbuch, Emergency |
| **Ticket** | Issue |
| **Monitor** | Check (für das überwachte Objekt) |
| **Runbook** (Vorlage) / **Durchlauf** (eine Ausführung) | Playbook, Run |
| **Gerät** | Device |
| **anlegen** (Primäraktion, siehe 1b) | Neu, Erstellen, Hinzufügen |
| **App** / **Apps** (die Anwendungen des Stacks, auch als Sammelwort) | Modul, Module, Werkzeuge (für dasselbe) |
| **Lösen** → Status **Gelöst** (Melder wird benachrichtigt) | Abschließen, Erledigen (für diesen Schritt) |
| **Schließen** → Status **Geschlossen** | Abschließen |
| **in den Papierkorb gelegt** · **wiederhergestellt** · **endgültig gelöscht** | „gelöscht“ für etwas, das im Papierkorb liegt |

- **Status-Verben** (TX-02): ein Wort je Zustand — der Knopf heißt wie der Schritt, der Status wie sein
  Ergebnis: „Lösen“ → „Gelöst“, „Schließen“ → „Geschlossen“, „Wieder öffnen“ → „Offen“. „Abschließen“
  entfällt; Dialogtitel und Knopf sagen dasselbe Verb („Ticket lösen?“ / „Lösen“).
- **Apps** (TX-11): „Apps“ ist das Wort für die Anwendungen des Stacks, auch in Sätzen („in allen Apps“).
  Im Text steht der Anzeigename der App („Service Desk“, „Dokumentation“), nie das interne Kürzel
  („in tickets“, „in doku“) — `stack.appName(slug)` im Browser, `appName(slug)` aus `@emha/stack-core/app-names`
  auf dem Server (Zähler `app-kuerzel`, Abschnitt 8).
- **Papierkorb** (TX-12): Was wiederherstellbar ist, wurde „in den Papierkorb gelegt“ (Verlauf, Meldung,
  Protokoll), nicht „gelöscht“; zurück heißt „wiederhergestellt“; „endgültig gelöscht“ nur für das
  unwiderrufliche Löschen aus dem Papierkorb.
- **Status-Wörter** groß und immer mit Zeichen: „✓ Aktiv", „✕ Fehler", „! Überfällig", „– Offen"
  (siehe 5).
- **Umlaute immer echt** (ä, ö, ü, ß) — nie „ae/oe/ue/ss" als Ersatz, auch nicht in Meldungen,
  Dateinamen-Vorschlägen oder Mails.
- **Datum** `24.09.2026`, **Datum mit Zeit** `24.09.2026, 20:37`. Sekunden nur in Protokollen und
  Monitoring-Logs (`24.09.2026, 20:37:05`).
- **Zahlen und Prozent** nach de-DE: `1.234`, `99,9 %` (geschütztes Leerzeichen vor %, wie `Intl.NumberFormat("de-DE")` es setzt).
- Umgesetzt über **`shared/format.js`** — Datum, Zeit, Zahl und Prozent nie von Hand mit
  `toLocaleString`/Verkettung zusammensetzen.
- **Dauern** aus Minuten nie roh („4320 min“): `stackText.duration(min)` aus `shared/dialog.js` →
  „45 Min.“, „1 Std. 30 Min.“, „3 Tage“, „1 Tag 1 Std.“ (leer bei fehlendem Wert oder ≤ 0).

## 2. Ein- und Ausklappen (überall)

- Jede größere Karte einer Detailansicht ist einklappbar: `section.card[data-fold="key"]` +
  `stackFold.wire(view, { storageKey: "<app>.folds" })` aus `shared/fold.js`. Zustand je Browser.
- Selten Gebrauchtes startet eingeklappt: `data-fold-default="closed"` (z. B. WLAN in der Doku,
  Protokolle). Ausnahme seit Welle 5: Die Kommunikation in der Ticketakte steht offen unter der Beschreibung,
  mit dem Umschalter „Antwort an Kunde / Interne Notiz“ – das Knopfwort folgt der Wahl.
- Kleine Unterabschnitte in einer Karte („Erweitert", Checkliste): `<details class="fold">`.
  Schlichte Hinweise im Textfluss („Tipps für gute Ergebnisse“): `<details class="fold is-plain">`
  (ohne Rahmen, Akzentzeile, SY-10). Jedes `<details>` ist eines von beiden — die CI zählt die übrigen.
- Nichts in einer Karte scrollt innen senkrecht. Wird der Inhalt länger, wird die Seite länger.
  Nur breite Tabellen dürfen auf schmalen Bildschirmen waagerecht scrollen.

## 3. Auswahl — welcher Baustein wofür

| Fall | Baustein |
|---|---|
| Ein Wert aus einer festen Liste (Status, Priorität, Zeitart, Zuständig) | `<select>` — zentral gestaltet, auch die aufgeklappte Liste |
| Ein Wert aus einer langen Liste (Kunde, Zuständig, Gerät, Vertrag) | `<select data-search>` oder `data-search-selects` am Formular — Suchfeld oben in der aufgeklappten Liste (`shared/select-search.js`, Touch-Geräte behalten die Systemliste) |
| Freitext mit Vorschlägen (Branche, Kategorie, Rolle) | `<input list>` + `<datalist>` — die Liste zeichnet `shared/combobox.js` |
| Mehrere Tags/Schlagworte (seit 2026-09-29) | `<input data-tag-input [list] [data-tag-suggestions] [data-tag-max]>` — Chips mit „×", Vorschläge als An/Aus-Chips (zweiter Klick wählt ab); `shared/tag-input.js`, lädt die Shell. Das Feld trägt weiter „a, b, c". Nie ein Komma-Textfeld, nie eigene Chips |
| Dateien hochladen, auch mehrere (seit 2026-09-29) | `<label class="drop-zone">` um `<input type="file" class="sr-only" multiple>`, beim Ziehen `.drag-over`; Liste darunter `ul.file-queue` mit Status-Etikett (Zeichen + Wort). Ist die Ablage die einzige Eingabe eines Werkzeugs (convert): `.drop-zone.drop-zone-lg` mit Titel `.drop-zone-title` (WZ-05). Keine app-eigene `.dropzone` |
| 2–3 Werte, die man ständig umschaltet (Ansicht, Zeitraum) | Segmentknöpfe `.tabs.is-pills` |
| Unterseiten eines Reiters (tickets › Einstellungen: Bereich → Unterseite) | leise Unterebene `.tabs.is-pills.is-sub` direkt unter der Reiterleiste: klein, rahmenlos, aktiv gefüllt + fett (seit Welle 3, TK-08); am Handy wie `.tabs` eine Zeile zum Wischen mit Rand-Verlauf. Nie gerahmte Pillen unter Unterstrich-Reitern; Katalog `#unterreiter` |
| Filter mit Mehrfachauswahl (Status, Gruppen) | Chips `.chip[aria-pressed]` |
| Tags nur anzeigen (Schlagworte an einem Eintrag) | `<span class="tags"><span class="tag">…</span></span>` — neutral, Sans, nicht anklickbar (SY-05). Kann man danach filtern, ist es ein `.chip[aria-pressed]`. Keine `.tag-chip`/`.tag-badge`; know behält seine Kabel-Optik |
| Inaktive/Archivierte einblenden | `<label class="switch-line"><input type="checkbox" role="switch"> Inaktive anzeigen (n)</label>` als letztes Element der Filterreihe (`.list-toolbar`/`.toolbar`/`.filter-bar`) — rückt von selbst nach rechts (WB-10). Nie ein eigener Knopf „Archiv“ oder ein Reiter dafür |
| Feld mit Knöpfen (Aufdecken, Kopieren, Erzeugen) | `<div class="input-with-actions"><input>…<button class="btn-icon" aria-label="…">` — die Knöpfe tragen den Feldrand (WZ-05); Verhalten aus `shared/copy.js` (`stackReveal`, `stackCopy`; die Marke „✓ Kopiert“ setzt sich dorthin, wo sie keinen Nachbarknopf verdeckt, sonst nur Häkchen + Ansage – seit Welle 3). Keine `.pw-field`/`.icon-btn-sm` |
| Geheimnis an eine andere App übergeben (Zugang → Einmal-Link) | nur `stackHandover` aus `shared/handover.js` (Fenster zu Fenster per `postMessage`, Abruf erst nach „bereit“), nie über die Adresse, Storage oder Zwischenablage. Heute nur doku → pass; eine neue Herkunft braucht ein eigenes Sicherheitsreview (Katalog „Übergabe an Passwörter“, `docs/module/pass.md`) |
| Ja/Nein | Ankreuzfeld `<label class="check"><input type="checkbox"> Text</label>` (zentral gestaltet, grau/Akzent + Haken) |
| An/Aus mit sofortiger Wirkung (Schalter) | `<label class="switch-line"><input type="checkbox" role="switch"> Text</label>` |

Was man auswählen kann, muss man auch wieder abwählen können (Nutzerwunsch 2026-09-29): Chips
mit `aria-pressed` schalten beim zweiten Klick ab, gewählte Tags tragen ein „×", ein `<select>`
hat eine Leer-Option („Alle …").

Nie: eigene Dropdown-Komponenten, eigene `select`-Farben, Segmentleisten über die ganze Breite
für vier und mehr Werte (die gehören in ein `<select>`).

## 3a. Ankreuzfelder und Schalter

- Immer das echte `<input type="checkbox">` (bzw. `radio`) in einer Beschriftung — Aussehen,
  Haken, Zustände (`:checked`, `:indeterminate`, `:hover`, `:disabled`) und Größe kommen
  ausschließlich aus `shared/tokens.css`.
- App-CSS setzt an Ankreuzfeldern **nie** `width`, `height`, `min-/max-*`, `appearance`,
  `background`, `border`, `accent-color` oder `flex`. Eine andere Größe (große Abhakfelder in
  Checklisten, Tabellenauswahl) nur über `--check-size: 24px` am Feld oder Eltern-Element.
- Warum so streng: die Grundregel hat bewusst Attributgewicht, damit `input { width: 100% }`
  der Apps sie nicht aushebelt. Zustandsregeln mit weniger Gewicht verloren (angekreuzte Felder
  sahen leer aus), App-Regeln mit gleichem Gewicht machten Kästchen zu Balken (2026-09-24).
  Deshalb sind Breite/Höhe zentral festgenagelt und Zustände tragen dasselbe Gewicht plus
  Pseudoklasse.
- Schalter `.switch-line` ist ein zentrales Bauteil (kein Haken, wandernder Knopf); der Zustand
  steht zusätzlich im Text bzw. `aria-checked`.

## 3b. Rückfragen, Eingaben und Meldungen

Nie `alert()`, `confirm()` oder `prompt()` — sie blockieren die ganze Seite (auch
Browser-Automatisierung), sehen fremd aus und lassen sich nicht gestalten. Stattdessen
`shared/dialog.js` (auf jeder Seite vor `app-shell.js` geladen):

```js
if (!(await stackDialog.confirm(`Gerät „${name}" löschen?`))) return;       // true/false
const name = await stackDialog.prompt("Name des Ordners:", { title: "Neuer Ordner", value: "", confirmLabel: "Anlegen" });  // string oder null
stackDialog.error(err.message);     // Toast „✕ …", bleibt bis zum Schließen (role="alert")
stackDialog.warn("Keine Updates ausgewählt.");   // „! …", 6 s, hält unter Zeiger/Fokus an
stackDialog.notice("3 Datensätze übernommen.");
stackDialog.toast("Gespeichert.", "ok");          // ok|info|warn|danger — stackShell.toast leitet hierher
```

- `confirm` leitet Knopfwort und Gefahr aus dem Text ab („… löschen?" → roter Knopf „Löschen",
  Fokus auf „Abbrechen"); ausdrücklich über `{ title, confirmLabel, cancelLabel, danger }`. Der Fragetext ist
  über `aria-describedby` mit dem Dialog verbunden — Vorlesehilfen hören die Frage, nicht nur den Titel.
- Bestätigen und Abbruch heißen nie gleich (seit 2026-12-16, Design-Audit TX-01): wer etwas *abbricht*
  (Befehl, Lauf), schreibt `confirmLabel: "Befehl abbrechen", cancelLabel: "Weiterlaufen lassen"`. Beginnt
  `confirmLabel` mit „Abbrechen" ohne `cancelLabel`, nennt dialog.js den Abbruch „Zurück" und die CI meldet die
  Stelle.
- **Eine** Toast-Funktion (AX-08): `stackDialog.toast/notice/warn/error`, `stackShell.toast` leitet weiter. Jeder
  Toast hat einen Schließen-Knopf; Fehler bleiben stehen, bis man sie schließt, und werden sofort angesagt; die
  übrigen verschwinden nach 6 s und halten unter dem Zeiger oder mit dem Fokus an. Keine eigene Toast-Fassung in
  einer App.
- Die Frage nennt das Objekt und die Folge („… in den Papierkorb legen? Lässt sich 30 Tage
  wiederherstellen."), nicht nur „Sind Sie sicher?".
- Aufrufende Funktion muss `async` sein. Liegt schon ein App-Dialog offen, bekommt er danach
  seine Fokusfalle zurück.
- **Panel ohne Sperre** (AX-06, seit Design-Welle 3): soll die Seite daneben bedienbar bleiben (Detail neben der
  Liste, Assistent), `stackDialog.open(inhalt, { drawer: true })` — `aside.sidepanel.is-drawer`, `role="dialog"` ohne
  `aria-modal`, keine Fokusfalle, kein Hintergrund; Esc im Panel schließt, Fokus zurück an den Öffner nur, wenn er im
  Panel stand. Vorhandenes Element (Inhalt bleibt stehen): `{ drawer: true, inPlace: true }`. Optionen sonst wie
  beim Dialog (`beforeClose`, `onClose`, `initialFocus`, `label`, `title`). Katalog `#drawer`.
- **Feldmeldungen** nennen den Grund (seit Design-Welle 3): kleinster/größter Wert, Schrittweite, Länge, Format —
  aus `min`/`max`/`step`/`minlength`/`maxlength`/`type`/`title` des Feldes (`stackDialog.invalidMessage`). Ein Muster
  (`pattern`) beschreibt seine Form im `title`.

## 4. Formularfelder

- Immer `.field` (Beschriftung, Feld, `.hint`, `.field-error`). Mehrere nebeneinander: `.field-row`.
- **Keine schmalen, langen Listen — breite Formulare im Raster sind Standard überall** (seit
  2026-09-29): Dialoge, Seitenpanels und Seitenformulare. Jedes `<form>` mit fünf oder mehr
  Feldern steht von selbst im Raster: `shared/form-layout.js` gibt ihm `.form-grid`, Dialoge werden
  bis 960 px breit, `.sidepanel` bis 760 px, Felder stehen nebeneinander (je mindestens 240 px,
  in schmalen Spalten und auf dem Handy eine Spalte), Textbereiche/Tags/Tabellen/Gruppen über die
  volle Breite, `.field-row` löst sich im Raster auf. Nackte `<label for>`+Feld-Folgen und
  `<label>Text <input></label>` fasst das Skript zu `.field` zusammen — neuer Code schreibt
  trotzdem `.field`. Außerhalb von Dialogen zählen nur Felder direkt im Formular, in `.field-row`
  oder `<fieldset>`; wer sein Formular in eigene Bereiche gliedert (`section.card`,
  `<form class="form-sections">`), setzt `.form-grid` an die Bereiche selbst. Such-, Filter- und
  Werkzeugleisten (`role="search"`, `.toolbar`, `.filter-bar`, `.inline-form`) bleiben einzeilig.
  Abschalten nur begründet: `<form data-form-layout="off">`. Keine app-eigene Formular- oder
  Dialogbreite (`max-width` an Formularen, `style.maxWidth`, `.edit-panel` o. Ä.), kein eigenes
  Overlay — `.overlay > .dialog-card`.
- **Feldrand und Platzhalter (seit 2026-12-16, Design-Audit AX-01/AX-02):** jedes Feld trägt den Rand
  `--control-border` (3:1 gegen Feldfläche und Karte), Karten- und Tabellenlinien bleiben `--border`; Apps setzen an
  Feldern keinen eigenen Rand. Ein **Platzhalter trägt nie Information** — er ist ein Beispiel („z. B. 0:30"), mehr
  nicht. Was man wissen muss („nichts hinterlegt", „erscheint im Leistungsnachweis"), steht als `.hint` unter dem
  Feld und ist über `aria-describedby` mit ihm verbunden.
- Der Fokusrahmen liegt direkt am Feld; Hinweise halten Abstand. Keine app-eigenen `margin`-Regeln,
  die das wieder zusammenziehen.
- Passwort-/Zugangsfelder: maskiert, Auge zum Aufdecken, Kopieren-Knopf.
- Validierung ist ein eigener, ablehnender Schritt vor dem Speichern.
- **Speichern (seit 2026-11-13): ein Muster.** Formulare speichern über die schwebende Leiste
  „Ungespeicherte Änderungen · Verwerfen · Speichern" (`shared/save-bar.js`, Katalog „Speichern-Leiste" in
  `shared/design.html`): `stackSaveBar.attach(form, { onSave, onDiscard })`, kein eigener Speichern-Knopf am
  Seitenende oder mitten im Formular. `onSave` wirft bei Fehler, dann bleibt die Leiste offen. Schalter und
  Listen, die sofort wirken (Vorgabetabellen, Tags, Upload), speichern selbst und melden es mit einem Hinweis.

## 4a. Scrollposition (seit 2026-09-29)

Nach einem Klick in einer Liste springt nichts nach oben. `shared/scroll-memory.js` (lädt die
Shell) hält beim Neuaufbau einer Ansicht die Seitenhöhe, bis der Inhalt steht (kein Ladezustand
mehr); Zurück/Vorwärts stellt die gemerkte Position her, eine neue Adresse in derselben Ansicht
(`#/kunden/1/geraete/5` → `/7`, anderer Filter) hält sie, eine andere Ansicht beginnt oben. Apps
scrollen nicht selbst nach oben und bauen keine eigene Fassung; wer das Ende des Aufbaus genau
kennt, darf `window.stackScroll.settled()` rufen.

## 5. Status und Ausrichtung

- Status nie nur über Farbe: `.badge` mit Zeichen + Wort (`✓ erfüllt`, `! Überfällig`, `– Offen`).
- **Ein Fehlerzeichen** (ID-05, Design-Welle 3): „✕“ — nie „✗“ oder „✘“ (Zähler `fehlerzeichen`). In Prüflisten
  (Reifegrad, Einrichtung, Regel-Test) ist ein **offener Punkt keine Störung**: `<span class="st-text st-none">○ offen</span>`
  in `--muted`, ein erfüllter `<span class="st-text st-ok">✓</span>`; „✕“ und `.st-crit` nur für echte Fehler
  (Prüfung fehlgeschlagen, Dienst aus). Zehn offene Punkte eines neuen Kunden sind kein roter Alarm; das
  Gesamturteil („lückenhaft“) trägt höchstens `.st-warn`.
- **ok ist leise** (Design-Welle 3, ID-04/ID-03): wo Abweichungen auffallen sollen (Monitore, Dienste, Agenten,
  Prüfpunkte), steht der gesunde Zustand als gedämpfter Text `<span class="st-text st-ok is-quiet">✓ ok</span>` —
  ohne Pille, ohne Farbe; `.badge` und Farbe nur für Abweichungen. Eine Kennzahl mit Wert 0 ist `.kpi.is-quiet`
  (graue Zahl, kein Streifen, kein Zeichen) statt `.st-ok`: **0 ist nie grün**, Farbe erst bei Wert > 0. Nicht
  `.is-muted` — das ist der alte Name für `.st-none` (unbekannt) und wird gezählt. Katalog `#ok-leise`.
- **Zustandsleiter** (seit 2026-12-17, SY-04): fünf Stufen `.st-ok`, `.st-warn`, `.st-crit`, `.st-off`
  (bewusst aus/pausiert), `.st-none` (unbekannt/keine Daten). Dieselbe Klasse an jedem Baustein:
  `.badge.st-*`, `.st-text.st-*` (Zustand als Text), `.dot.st-*`, `.stripe-row.st-*`, `tr.st-*`,
  `.kpi.st-*`, `.hint-bar.st-*`, `.attention-row.st-*`, `.run-strip-cell.st-*`. Alte Namen
  (`.badge-ok/-warn/-danger`, `.status-ok/-warn/-fail/-unknown`, `.is-ok/-warn/-fail` an Punkt/Laufleiste/
  Kennzahl/Hinweisleiste, `.is-danger`/`.is-muted` an `.kpi`, `.is-danger` an `.hint-bar`, `.is-critical/-warning`
  an `.attention-row`) wirken seit 2026-12-19 nicht mehr (SY-11, Alias-Regeln gelöscht); die CI zählt sie je App. `.is-danger` an Knöpfen und
  Menüeinträgen (`.btn-icon`, `.menu-item`, `.account-item`) ist keine Stufe und bleibt. Keine Stufen: `.badge-info`, `.is-running`, `.is-stale`/`.is-never` am Punkt.
- Mehrere Badges in einer Zelle: in einer Hülle mit `display:flex; flex-wrap:wrap; gap` (`.cluster`)
  — sie dürfen sich nie berühren.
- Kennzahlen/Werte in Listen: Bezeichnung links, Zahl rechtsbündig mit `tabular-nums`, oben
  ausgerichtet. Keine rohen Schlüssel (`minutesUsed: 165`) in der Oberfläche — immer übersetzen.
- Telefonnummern, die man anrufen soll, sind `<a class="tel-link" href="tel:+49…">` mit bereinigter Nummer im
  `href` (seit 2026-12-16, Design-Audit WB-02): bricht nicht um, tabellarische Ziffern, als Link erkennbar. Keine
  app-eigene Regel dafür.

## 6. Einstellungen gehören zentral

Einstellungen, die ein Administrator einmal setzt, stehen in der App **Einstellungen**
(`settings`). Seit 2026-11-13 hat sie eine Seitennavigation mit Gruppen (Firma · Kommunikation · Zugänge ·
Integrationen · Apps · System); Gruppen, Titel und Einleitungen stehen in `shared/settings-index.js`, derselben
Datenquelle wie das Verzeichnis „Apps" und die Suche in der Befehlspalette (Strg+K). **Neue Einstellungsseite
einer App = dort eintragen**, sonst ist sie weder im Verzeichnis noch per Suche zu finden. Persönliches
(Name, Passwort, Benachrichtigungen) gehört ins Profil, nicht in settings. Erreichbar über das Kontomenü
(„Einstellungen"); Profil und Einstellungen sind keine Werkzeuge und stehen weder im Werkzeugmenü noch als
App-Kachel im Dashboard. In beiden markiert die Kopfleiste den Konto-Knopf als aktuellen Ort (`aria-current`, Ring),
nicht „Werkzeuge" (seit 2026-12-16, Design-Audit RA-02).

## 7. Kopfleiste

Die Kopfleiste ist in jeder App gleich hoch und gleich angeordnet (seit 2026-09-28 feste Stufen
statt einer Messung je Seite — vorher war sie mit Kundenchip 93 px, ohne 64 px hoch, und der Inhalt
sprang beim App-Wechsel):

| Breite | Kopfleiste |
|---|---|
| ab 1600 px | eine Zeile, 64 px; Bereiche als Wort, „Suche" mit Tastenkürzel |
| 1280–1599 px | eine Zeile, 64 px; Suche nur als Zeichen, Kundenchip 9rem bei 1280 px, ab dort 1,5 px je Pixel Mehrbreite bis höchstens 22rem (Name mit „…") |
| 641–1279 px | zwei Zeilen, immer: die Bereiche stehen in der zweiten Zeile |
| bis 640 px | eine Zeile mit Menü (Hamburger), siehe unten |

Die Bereiche (Übersicht, Kunden, Service Desk …) stehen immer ausgeschrieben, oberhalb 640 px ohne
Zeichen davor — nie Zeichen ohne Wort. Der aktive Bereich (`aria-current="page"`) steht halbfett mit 2-px-Akzentkante an der Unterkante —
kein Kasten, kein Rahmen, keine Fläche (ID-09, Welle 5). Wer der Kopfleiste etwas Breites hinzufügt (ein neuer
Bereich, ein Knopf in der Konto-nav), misst bei 1280 px nach: der Platzplan steht im Kopfkommentar
von `shared/app-shell.css`. Unter 640 px übernimmt das Menü (Hamburger):
die Leiste ist dann eine Zeile (App-Name, Konto-Knöpfe, Suche, Menü ganz rechts), „emha /" steht im Menü. `.shell-bar` (Suche, Glocke, Menü) wächst/schrumpft dort NICHT
(Re-Audit R4: mit der Glocke reichte „darf schrumpfen" nicht mehr, der Menüknopf lief bei sehr
schmalen Screens aus dem Bild) — allein der App-Name kürzt mit „…". Eine Brotkrume (`.crumb`)
kürzt unter 640 px ebenfalls einzeilig, aber von VORNE („… letzte Ebene") statt vom Rand
abgeschnitten zu werden — nur die letzte Ebene bleibt sichtbar und anklickbar.

**Hell/Dunkel** ist ein Schalter „Dunkles Design" im Kontomenü (neben „Kompakte Tabellen"), in jeder Breite
(RA-14, Welle 5): kein eigener Kopfleisten-Knopf mehr. `account-menu.js` legt ihn selbst an und entfernt einen noch
vorhandenen `#theme-toggle`; gesetzt wird das Thema nur über `window.stackTheme.get/set/toggle` (`theme.js`,
Ereignis `stack:theme`). Der Knopf `#theme-toggle` bleibt nur auf Seiten ohne Kontomenü (Portal, öffentliche Status-
und Formularseiten, Katalog).

**Vorschau „kabelblaue Kopfleiste“** (ID-R3, keine Vorgabe): `?chrome=cable` an einer beliebigen Adresse setzt das Cookie
`stack_chrome`, `theme.js` setzt daraus `<html data-chrome="cable">`, `app-shell.css` färbt die Kopfleiste in beiden Themen tiefblau
mit heller Schrift (Token `--chrome-*`). `?chrome=off` schaltet es ab. Ohne Attribut ändert sich nichts; die Entscheidung
steht aus.

Die **Glocke** („Heute" und Posteingang, `shared/bell.js`) setzt die Shell selbst neben die Suche,
sobald die Console-API antwortet — keine App baut eine eigene. Sie zeigt eine Zahl (aria-hidden,
Inhalt im aria-label): **Rot nur für Fälliges** (überfällig oder heute fällig, Kritisch/Warnung), bei
Überfälligem mit „!" davor, nie nur Rot; ohne Fälliges zählt sie das Ungelesene in neutralem Grau, und
Ungelesenes neben einer roten Zahl zeigt ein grauer Punkt — nie eine gemischte rote Summe (seit 2026-12-16,
Design-Audit RA-04). Schrift auf gefüllten Flächen: `--accent-contrast` nur auf `--accent-solid`,
`--on-accent` nur auf `--accent` (AX-03).

**Befehlspalette und Tastenkürzel** (seit Design-Runde 3, 2026-09-28, alles in `shared/app-shell.js`):
- Leerzustand: „Zuletzt geöffnet" (Kunden aus den Console-prefs), „Aktionen", „Module" (rechts die
  Kategorie wie im Dashboard-Katalog, nie der technische Kurzname). Kundentreffer werden nach Name
  zusammengefasst (Kundenstamm und Dokumentation liefern denselben Kunden); nennt das Beiwerk eines
  Treffers den Kunden schon, wird er nicht noch einmal angehängt.
- **Aktionsregister** `ACTIONS` in app-shell.js: eine Zeile je Aktion (App, Beschriftung, Suchwörter,
  Deep-Link). Nur Routen eintragen, die die Ziel-App heute versteht; gefiltert wird wie die Modulliste
  über `moduleAllowed()`. `?neu=1` (vor dem # oder in der Hash-Abfrage) löst nach dem Laden einmal den
  Anlegen-Knopf `.view-header [data-shortcut="new"]` aus und verschwindet dann aus der Adresse — der Knopf nach
  Abschnitt 1b braucht dafür nur das Attribut `data-shortcut="new"` — NUR an reinen Anlegen-Knöpfen,
  nie an „Ausführen", „Freigeben", „Drucken" (ein präparierter Link darf nichts auslösen).
- Kürzel: `/` fokussiert die Listensuche (`.list-toolbar-search input`, sonst `[data-page-search]`,
  sonst das erste `input[type=search]` im `<main>`), `n` klickt den sichtbaren
  `[data-shortcut="new"]` im `.view-header`, `?` öffnet die Kürzel-Übersicht (auch im Kontomenü). Nie in Eingabefeldern/Editoren,
  nie mit Strg/Alt/Meta, nie bei offenem Dialog. Eigene Tastenhandler einer App hängen an `document`
  und rufen `preventDefault()` — die Shell hört am `window` und beachtet `defaultPrevented`.

## 7a. Listenzeilen: Klicken, Rechtsklick, Querverweise (seit 2026-09-25)

Nutzerwunsch: in allen Apps dasselbe Klickverhalten. Deshalb gilt für jede Liste, deren Zeilen
Objekte sind (Kunde, Ticket, Gerät, Zugang …):

1. **Die ganze Zeile öffnet das Objekt.** Dafür steht im Namen ein `.row-link`: ein echter
   `<a href>`, wenn das Objekt eine eigene Seite hat (Strg-Klick, Mittelklick und „Link in neuem
   Tab" gehen dann von selbst), ein `<button class="row-link">`, wenn es im Dialog öffnet. Nie ein
   Klick-Zuhörer auf `<tr>` und kein `tabindex` auf der Zeile. Karten außerhalb einer Tabelle
   (Board-Karte) tragen `data-row-menu` und einen `.row-link`, dann gilt dieselbe Fläche.
2. **Rechtsklick und „⋯" öffnen dasselbe Zeilenmenü** (`shared/row-menu.js`). Reihenfolge fest:
   Öffnen · In neuem Tab öffnen · Link kopieren — Einträge der App (`stackRowMenu.define`) —
   Gefährliches zuletzt (Papierkorb, Deaktivieren). Der „⋯"-Knopf steht als letzte Spalte
   (`td.row-menu-cell`, `stackRowMenu.buttonHtml(label)`). Für Verwaltungslisten reicht es, die
   bisherigen Knöpfe in `<div data-row-actions hidden>` zu legen (Zeile mit `data-row-menu=""`):
   das Menü macht daraus Einträge, `.btn-danger` landet unten, ein deaktivierter Knopf nennt
   seinen `title` als Grund. Keine weiteren Einzelknöpfe
   (Stift, ×, „Öffnen") in der Zeile — Ausnahme sind Schnellaktionen, die man in der Liste
   ständig braucht (Zeit erfassen in tickets). Umschalt+Rechtsklick, Rechtsklick in Felder, auf
   andere Links und auf markierten Text geben weiter das Browsermenü.
3. **Querverweise im selben Tab.** Links in ein anderes Modul (Kundenakte, Tickets, Geräteakte,
   Wissen …) öffnen im selben Tab; wer einen neuen will, nimmt Strg-Klick oder das Zeilenmenü.
   Neuer Tab nur für Adressen nach außen (Kunden-Website, frei eingetragene URL), für Ausgaben
   zum Drucken (Notfallblatt) und für Links aus einem offenen Dialog heraus (sonst ginge die
   Eingabe verloren).
4. **Jede Kundenansicht führt in die anderen Module:** Kundenakte, IT-Dokumentation, Tickets
   dieses Kunden, Neues Ticket — im Mehr-Menü der Kopfzeile und im Zeilenmenü der Kundenliste.

## 7b. Handy (seit 2026-09-25)

Die Handy-Grenze ist **640 px**. Alles, was nur auf dem Telefon gilt, steht in
`@media (max-width: 640px)` — gemeinsames in `tokens.css` Abschnitt 7c, App-eigenes am Ende der
App-CSS. Regeln oberhalb der Grenze fasst eine Handy-Änderung nicht an; Skriptverhalten nur hinter
`matchMedia("(max-width: 640px)")`. Damit bleibt die Desktop-Ansicht pixelgleich.

Eingabefelder haben auf dem Handy mindestens **16 px** Schrift (sonst zoomt iOS beim Antippen):
zentral in `tokens.css` 7c für `input`, `textarea`, `select` und `[contenteditable]` — keine App setzt
darunter eine kleinere Feldschrift (nachgemessen 2026-12-17, alle Apps).

1. **Tabellen** werden auf dem Handy von selbst zu Karten, wenn sie nicht passen
   (`shared/mobile.js` setzt `.is-cards` und `data-label` aus dem Tabellenkopf). Die Zelle mit
   dem `.row-link` ist der Kartentitel, „⋯" sitzt oben rechts. Eine Tabelle, die Tabelle bleiben
   muss (Matrix, Kalender), trägt `.no-cards` und steht in einem `.table-wrap`. Keine
   `min-width` auf `.data-table` für das Handy.
2. **Reiter** (`.tabs`, auch die leise Unterebene `.tabs.is-pills.is-sub`) und Chip-Reihen mit `.scroll-row` sind eine Zeile zum Wischen; der
   aktive Eintrag kommt ins Bild. Lange Filterleisten auf diese Weise flach halten. Liegt links oder
   rechts noch etwas außerhalb, zeigt ein **Rand-Verlauf** das an (seit Welle 3, RA-12): `shared/mobile.js`
   setzt `data-scroll-more="start|end"`, tokens.css 7c legt den Verlauf in `--scroll-fade` (Seite `--bg`, Karte
   `--card`) darüber — auch an einer `.segmented`, die die App waagerecht scrollen lässt (dashboard Apps-Filter).
   Keine eigene Blende, keine Maske.
   Eine Werkzeugleiste mit **mehreren Filtern** bekommt `data-filter-fold` (seit 2026-12-23, doku): `mobile.js` legt
   Auswahlfelder, Kästchen und Chips hinter einen Knopf „Filter 2“ neben der Suche, der die gesetzten Filter zählt; er bleibt
   offen, wenn die Ansicht sich nach einer Auswahl neu zeichnet. Umschalter (`.segmented`) bleiben stehen und wischen in einer
   Zeile, außerhalb der Leiste mit `.segmented.is-scroll`. Steht ein Auswahlfeld ab Werk nicht auf seinem ersten Eintrag, nennt
   `data-default="…"` die Vorgabe, sonst zählt sie als gesetzter Filter.
3. **Eingabefelder** haben auf dem Handy 16 px Schrift (sonst zoomt iOS beim Antippen),
   Ankreuzfelder 20 px, Beschriftungen als Klickfläche 44 px hoch — zentral, nicht je App.
4. **Der Assistent sitzt in der Kopfleiste** (Symbolknopf „Sprechblase“ neben der Suche, seit Welle 5, ID-10): er
   schwebt nicht mehr über dem Inhalt, `main` und feste Leisten unten brauchen keine Luft für ihn. Nur sein Panel
   schwebt bei geöffnetem Assistenten unten rechts. Das CSS steht in tokens.css („Assistent“), nicht im Skript;
   eine Seite ohne Shell-Leiste bekommt den schwebenden Knopf `.ops-assistant-fab` als Rückfall (know hat seinen
   eigenen Assistenten und bleibt Ausnahme).
5. Prüfen bei 375 px hell und dunkel; Desktop vorher/nachher vergleichen (Werkzeug
   `emha-visual`: `desktop-check.sh`).
6. **Trefferfläche** (seit Welle 3, AX-12): kleine Ziele bekommen zentral eine unsichtbare Fläche bis
   `--hit-min` — mit Maus 24 px, unter 640 px bzw. `pointer: coarse` 44 px —, ohne dass sich Bild oder
   Zeilenhöhe ändern (`tokens.css`, „Trefferfläche ohne Layout"; Katalog `#trefferflaeche`). Zentral für
   `summary`, `.card-head a` und `.crumb a`; ein `.row-link` hat die Zeile als Fläche (außerhalb einer Zeile
   `.hit-area`). Eigene kleine Links einer App tragen `.hit-area` (sites: Link-Spalte) — keine eigene `min-height`/Polster-Regel.
   Pfad-Links: `.view-header .crumb` und `.page-crumbs` kürzen unter 640 px mit `overflow: hidden` (Ellipse von vorn).
   Dort weiten 13 px Polster oben und unten (mit gleich großem negativem Rand, Zeile und Abstände bleiben) den
   Schneiderand, sodass die 44-px-Fläche der Links ganz trifft (seit W3-Nachzug; vorher 15–19 px). `.page-crumbs a`
   bekommt das `::after` nur am Handy (auf dem Desktop kostete es die Subpixel-Glättung). Keine eigene Polster-Regel je App.
   Ebenso endet die Fläche am Rand einer `.table-wrap` (`overflow-x: auto`): Zeichenknöpfe am Tabellenrand bekommen
   `.is-touch` oder Zeilenpolster.
7. **Tippziele** (seit Welle 3): unter 640 px bzw. mit Finger bekommen auch Zeichenknöpfe (`.btn-icon`, `.fav-star`,
   `.fold-toggle`) und kleine Textknöpfe (`.btn-sm`, Kopf-Aktionen `.page-actions .btn`) diese Fläche bis 44 px;
   Segmentknöpfe (`.seg-btn`, auch in der dichten Leiste) werden selbst 44 px hoch, weil `.segmented` abschneidet.
   Desktop mit Maus unverändert. Was sitzt, wo eine Fläche abgeschnitten wird (`overflow: hidden`), macht die App
   selbst groß (z. B. `.btn-icon.is-touch`).

## 7c. Rechte in der Oberfläche (seit 2026-09-26)

Der Server prüft jede Aktion selbst (`lib/permissions.js` + `lib/stack-perms.js` je App, Katalog in
`settings/client/stack-perms.js`). Die Oberfläche soll nur verhindern, dass jemand auf einen Knopf
drückt, der ohnehin abgelehnt würde:

1. `/shared/perms-ui.js` direkt nach `dialog.js` laden; nach `/api/me` einmal
   `stackPerms.init(me)` (die App liefert dort `permissions` und `permsLocked`).
2. Knöpfe und Felder bekommen `data-perm="<schlüssel>"` (mehrere durch Leerzeichen, alle nötig).
   Ohne Recht werden sie **deaktiviert** und tragen den Grund als Hinweis; Links und Elemente mit
   `data-perm-mode="hide"` werden ausgeblendet. Später gerenderte Elemente erfasst das Skript
   selbst. Ist auf der Seite etwas ausgegraut, steht unter dem Seitenkopf eine Zeile mit dem Grund
   (`#perms-disabled-note`) — der Tooltip allein erreicht weder Tastatur noch Handy.
3. Ganze Bereiche, die ohne Recht keinen Sinn ergeben (Löschen im Detail, Protokoll-Karte), rendert
   die App gar nicht erst: `stackPerms.can("<schlüssel>")`.
4. Ist die Rechteverwaltung nicht erreichbar, blendet das Skript unter dem Seitenkopf einen
   `.callout-warn` ein — kein eigener Banner je App.

## 7d. Arbeitslisten: Kennzahlen, Werkzeugleiste, Dichte, Handy-Karten (seit 2026-09-28)

Eine Liste, in der gearbeitet wird (Tickets, Kunden, Durchläufe, Alarme), hat genau diesen Aufbau.
Katalog mit Beispielen: `/shared/design.html#arbeitslisten`.

1. **Kennzahlen** über der Liste: `<div class="kpi-grid">` (oder `<ul>` mit `<li>`), darin
   `<a class="kpi [st-crit|st-warn|st-ok|st-none|is-info|is-quiet]">` mit `.kpi-value` (Zahl, zuerst),
   `.kpi-label` (Wort) und optional `.kpi-meta`. Eine Kachel, die zählt, ist ein Link auf genau den
   Filter, den sie zählt. Das Zeichen vor dem Wort (✕ / !) setzt tokens.css — nicht ins Markup
   schreiben. Ein Ton nur, wenn er stimmt („Überfällig 0" ist kein Warnton, sondern `.is-quiet`).
   Eine Abweichung tritt hervor: bei `st-crit`/`st-warn` ist die Zahl eine Stufe größer (`--fs-2xl`) und fett, in
   derselben Zeilenhöhe wie die ruhige Zahl — Kacheln einer Reihe bleiben gleich hoch (seit W3-Nachzug, ID-03).
2. **Eine Werkzeugleiste** statt mehrerer Filterreihen: `<form class="list-toolbar" role="search">`
   mit `.list-toolbar-filters` (Selects, `.segmented`, Chips), `.list-toolbar-search`
   (`<input type="search">`) und `.list-toolbar-actions` (Weitere Filter, Zurücksetzen nur bei
   aktivem Filter, ⋯). Gespeicherte Ansichten und Zuständigkeit gehören in EIN Select „Ansicht",
   seltene Filter und die Sortierung in „Weitere Filter" (die Spaltenköpfe sortieren ohnehin).
3. **Dichte** wählt die Person, nicht die App: Kontomenü „Kompakte Tabellen" →
   `html[data-density="compact"]` (Cookie `stack_density`, theme.js). Keine eigenen Zellpolster in
   App-CSS; `.is-compact` nur für eine Tabelle, die immer dicht sein muss.
4. **Spalten**: bei 1280 px kein waagerechtes Scrollen. Mittel: Spalten, die auf der Seite für keine
   Zeile einen Wert haben, weglassen; Datum ohne Uhrzeit (Uhrzeit im `title`); Zeilenaktionen ins
   Zeilenmenü „⋯" statt als Knöpfe in jeder Zeile; die Titelspalte nimmt den Rest
   (`width: 100%; max-width: 0` + Ellipse).
5. **Handy-Karten** mit Rollen: `data-card="title"` (Überschrift), `"status"` (Etikett rechts),
   `"meta"` (eine Zeile mit „·"), `"hide"` (nur Desktop). Ziel ≤ 100 px je Eintrag. Wirklich leere Zellen
   (`:empty`) blendet tokens.css auf der Karte aus; „—“ ist ein Wert und bekommt `data-card="hide"`. Offen: bricht die
   Metazeile um, beginnt die neue Zeile mit „·“ (jede Metazelle ist ein eigenes Flex-Kind; ohne gemeinsame Hülle lässt
   sich der Strich am Zeilenanfang nicht abschneiden, vgl. `.page-status`). Tabellen mit
   Rollen werden auf dem Handy immer zu Karten (mobile.js). Die Titelzelle darf Name plus Erklärung tragen
   (`<div class="text-xs fw-normal muted">` darunter, wie die Richtlinien-Tabellen) und füllt die Zeile, auch
   wenn kein `status` daneben steht. Eine Zelle ohne Rolle, die Text und ein Element nebeneinander enthält,
   wird auf dem Handy zu mehreren Flex-Spalten (Buchstabe für Buchstabe) — Name und Erklärung gehören in die
   Titelzelle, gemischter Inhalt einer Wertzelle („geerbt von: <a>…</a>“, eine Kurzfassung mit `<strong>`, ein Wert mit
   Zusatzzeile) in EIN Hüllelement (`<div>`, doku `cardCellHtml`); oberhalb von 640 px ändert die Hülle nichts.
   Messen statt schätzen: auf dem Handy (390 px) Textknoten mit höchstens fünf Zeichen je Zeile suchen; den Wächter
   `doku/test/card-cells.test.js` (rendert die Tabellenbauer und zählt die Knoten je Zelle) um jeden neuen Bauer ergänzen.
6. **Paginierung** nur, wenn es mehr als eine Seite gibt.

Die CI (`ui-conventions.test.js`) meldet app-eigene Regeln für `.kpi*`, `.list-toolbar*`,
`.segmented` und `.seg-btn`.

## 7e. Einzelwerkzeug: Eingabe → Ergebnis (seit 2026-09-28)

Ein Werkzeug auf einer Karte (`main.page-narrow`: pass, lookup, labels, speak, convert, share,
profile) hat genau diesen Aufbau. Katalog mit Beispielen: `/shared/design.html#werkzeug-muster`.

1. **Eingabe**: `<div class="tool-input">` — Hauptfeld(er) (`.field`) und der Primärknopf
   (`.btn.btn-primary`) stehen in einer Zeile, brechen auf dem Handy untereinander um.
2. **Ergebnis direkt darunter**: `<section class="tool-result">` mit `.tool-result-head`
   (Überschrift + `.tool-result-actions` rechts: Kopieren/Herunterladen als `.btn-icon`) und
   `.tool-result-body`. Ein Werkzeug ohne Ergebnis (reines Formular) lässt es weg. Soll das
   Ergebnis sofort sichtbar sein (z. B. ein erzeugtes Passwort), steht es vor den Optionen, nicht
   danach.
3. **Seltene Optionen** in `<details class="fold">` „Erweitert" (Abschnitt 2) — keine app-eigene
   Aufklapp-Kopie (`.card-section` o. Ä.).
4. **Verlauf/Vorlagen ganz unten**, nach den Optionen — ebenfalls als `.fold` oder in
   `<div class="tool-history">`.
5. **Range-Regler** (`input[type="range"]`) sind zentral gestaltet (Griff in `--accent-solid`,
   nie Browser-Blau) — App-CSS setzt daran nichts eigenes. Ein Wert daneben:
   `<div class="range-row"><input type="range">…<output>…</output></div>`.
6. **Mehrere Werkzeuge oder Betriebsarten in einer App** (z. B. convert: eine Reiterzeile je
   Werkzeugseite für dessen Aktionen/Presets; pass: „Generator/Prüfer/…“ oben, darunter je
   Werkzeug ggf. eine zweite Reiterzeile für die Art; lookup: Diagnoseart; share: Art der
   Freigabe bzw. Freigaben-Filter; speak: Bereich) folgen **derselben Reiter-Regel wie jede
   andere Ansicht** (Abschnitt 1, Punkt 2): die Reiter stehen als Geschwister ÜBER der Karte,
   nie in ihr — auch wenn die Karte selbst das einzige Element auf der Seite ist. Kachel-Raster
   nur, wenn es keine Reiterzeile sein kann (viele, kaum wechselnde Werkzeuge). Beispiel im
   Katalog: `/shared/design.html#werkzeug-muster` („Reiter über mehreren Werkzeugen/Betriebsarten“).
7. **Viele Pillen in Fachgruppen** (lookup: Diagnosearten) stehen im Gruppen-Layout (WZ-06):
   `.tabs.is-pills[role=tablist]` > `.tab-group[role=none]` > `.tab-group-label` + `.tab-group-tabs[role=none]`.
   Ab 641 px Beschriftung links in fester Spalte, darunter über der Reihe. Eine Leiste, eine
   Pfeiltasten-Reihenfolge. Zwei, drei Betriebsarten sind Unterstrich-Reiter, keine Pillen.
   Katalog: `/shared/design.html#reiter`.
8. **Ergebnis hat Form (WZ-02, seit Design-Welle 4).** Jedes Werkzeug zeigt sein Ergebnis in einem
   `<section class="tool-result">` mit `.tool-result-head` — auch wenn es nur eine Datei oder einen
   Player gibt:
   - **Dateiname/Zähler** stehen im Ergebniskopf: `.tool-result-title` (Überschrift) mit
     `.tool-result-sub` („ansage.wav · 14 s“), nie in der H1.
   - **Player**: `<audio class="tool-player" controls>` im `.tool-result-body`, volle Breite.
   - **Dateiliste**: `<ul class="tool-files">` > `li.tool-file` mit `.tool-file-name`,
     `.tool-file-meta`, `.tool-file-actions` (`.btn-icon.is-outlined.is-touch`); ein Fehler an einer Datei
     trägt `.st-crit` UND das Wort („✕ Format nicht lesbar“).
   - **Herunterladen als Hauptaktion**: ist das Ergebnis eine Datei, steht „Herunterladen“ als
     `.btn.btn-primary` in `.tool-result-actions`. Der Eingabeknopf (`.tool-input > .btn-primary`) sieht dann
     von selbst wie `.btn-secondary` aus, solange das Ergebnis da ist (nur CSS) — je Ansicht bleibt ein
     Primärknopf sichtbar betont. Ein leeres Ergebnis wird nicht gerendert oder ist `[hidden]`.
   - Zähler `werkzeug-ohne-ergebnis` (Abschnitt 8): eine Werkzeug-App ohne `class="tool-result"` im
     Markup zählt 1; Ziel der App-Pakete ist 0.
9. **Meta-Liste** (`.meta-list`, Handy-Karten `data-card="meta"`): mehrere gedämpfte Werte mit „·“ dazwischen. Der
   Punkt steht nur ZWISCHEN vorhandenen Werten, nie vorn — die App baut ihn nicht selbst (kein `join(" · ")`).
10. **Import-Dialoge** mit Vorschau-Tabelle: `stackDialog.open(html, { size: "xl" })` (880 px) statt eigener
    Breite. Esc bei offenem Mehr-/Zeilenmenü im Dialog schließt zuerst das Menü.
11. **Toast auf dem Handy** geht bei Werkzeug-Ansichten (`.tool-input` auf der Seite) nach oben unter die
    Kopfleiste — er verdeckt den Eingabeknopf nicht. Nichts in der App zu tun.
12. **Kundenchip (WZ-07, seit Design-Welle 5).** Ein Werkzeug mit Kundenfeld zeigt den Kundenchip der Kopfzeile und
    sein Feld folgt ihm sofort, ohne Neuladen: auf `stack:customer` hören und beim Start `window.stackShell.customer`
    übernehmen (gesetzt erst nach `DOMContentLoaded` — das Feld deshalb im Handler selbst nachschlagen, keine
    weiter unten deklarierte `const` benutzen). Eine Vorbelegung aus Übergabe oder Adresse geht vor; wird der Chip
    geleert, räumt die App nur ein Feld, das sie selbst aus dem Chip gefüllt hat. Ein Werkzeug ohne Kundenfeld
    (pass, convert, sites) trägt `<html data-shell-customer="off">` — kein Chip. Ob ein `?customer=` in den
    Navigationslinks mitläuft (`customerAware`), ist davon getrennt: nur wenn die App die Adresse als Kontext
    liest, nicht als Listenfilter (share bleibt deshalb `false`).
13. **Vorlage lädt beim Auswählen (seit Design-Welle 5).** Eine Vorlagen-Auswahl lädt bei `change`; kein eigener
    „Laden“-Knopf. Stehen schon getippte Eingaben im Formular, fragt die App vorher
    (`stackDialog.confirm`, „Vorlage laden“ / „Eingaben behalten“); bei Abbruch springt die Auswahl auf die
    geladene Vorlage zurück. Beispiel: labels.

## 7f. Endkunden-Seiten: Ausweg, „Gibt es nicht“, Titel (seit Design-Welle 4)

**Gerüst und Thema (Welle 5, WZ-14).** Serverseitig gerenderte Endkunden-Seiten (share, pass, weitere) bauen ihr Gerüst mit
`publicPageHtml()` aus `@emha/stack-core/public-page`: Wortmarke ÜBER der Karte (`.public-brand`), eine gemeinsame Karte
(`.public-card`, 380 px, `.is-wide` 480 px, Radius und Schatten der normalen `.card`), Fuß `.public-foot` — keine Inline-Kopie
mit eigenem Radius, kein Inline-`<style>`. Endkunden-Seiten tragen `<html data-theme-auto>`: `theme.js` folgt dann ohne
gespeicherte Wahl der Systemeinstellung (`prefers-color-scheme`, auch bei späterem Wechsel); die Systemvorgabe wird nie als Wahl
gespeichert, ein Klick auf einen Schalter oder das Cookie der Basisdomain gilt dauerhaft. Das Portal setzt es auf jeder Seite, die
404-Seite für Endkunden (`sendNotFoundPage({ customer: true })`) ebenfalls. Seiten mit Konto (Kontomenü) haben den Schalter
„Dunkles Design“ im Menü (Abschnitt 7), Endkunden-Seiten brauchen keinen.

Öffentliche Seiten (Portal, status, share-Empfängerseite, pass-Landung) tragen `<html data-formal>`
(Siezen) und haben `.view-header` mit H1. Drei Regeln, damit ein Endkunde nie in eine Sackgasse läuft:

1. **Ausweg unter „Link nicht mehr gültig“ (TX-10).** Wer einen abgelaufenen oder ungültigen Link öffnet,
   bekommt nicht nur den Satz, sondern einen Weg weiter: Ansprechpartner (Name, Telefon, E-Mail der
   Firma) und, wenn das Kundenportal angebunden ist, „Zum Kundenportal“. Server-Baustein
   `createCustomerExit` aus `@emha/stack-core/customer-exit` (share, pass): holt die öffentlichen
   Firmendaten per `serviceFetch("settings", "/api/internal/company/portal-public")`, fail-soft
   (Zeitgrenze 1,5 s, Cache 5 min, bei Fehler nur der Satz), alles escaped, nichts davon im Log.
   Markup `.exit-help` (Katalog: `#endkunden`). Der Link-Satz selbst bleibt in der App.
2. **„Gibt es nicht“ für öffentliche Pfade ohne gültigen Token (404).** Ein Pfad, der nur mit gültigem
   Token existiert, antwortet bei falschem Token mit derselben Seite wie bei unbekanntem Pfad:
   `sendNotFoundPage(res, { customer, brandName })` aus `@emha/stack-core/http` — Status 404, kein
   Hinweis, ob der Token existierte, `noindex`, `no-store`, Marke aus der Umgebung.
3. **Seitentitel „<Seitentitel> · <Marke>“.** Browser: `stack.pageTitle(titel)` / `stack.setPageTitle(titel)`
   (`shared/links.js`); Server-Seiten: `pageTitle(titel, brandNameOf(env))` aus `@emha/stack-core/http`.
   Ohne Titel nur die Marke, nie doppelt. Seiten mit eigenem Titel setzen `<html data-no-title>`, dann
   überschreibt `links.js` ihn nicht. Die Marke kommt aus `BRAND_NAME`, nie aus dem Code.

## 8. Automatisch geprüft

`scripts/test/ui-conventions.test.js` läuft in jeder CI (Abschnitt „Modulübergreifend") und
lehnt ab: `alert/confirm/prompt` in Browser-Code, App-Seiten ohne `shared/dialog.js` vor
`app-shell.js`, Apps mit Shell ohne `.view-header`, Ankreuzfeld-Gestaltung in App-CSS,
App-Seiten ohne `shared/row-menu.js`, klickbare Tabellenzeilen per `tabindex`/Klick-Zuhörer statt
`.row-link` (7a), Regeln außerhalb der Handy-Media-Abfrage in `tokens.css` Abschnitt 7c (7b), Rückfragen mit
Bestätigen-Knopf „Abbrechen …" ohne `cancelLabel` oder mit zwei gleichen Beschriftungen (3b).
Seit Re-Audit R4 (Paket `shell-ux`, D4) zusätzlich je einzelner Ansicht statt nur „irgendwo in der
App": `<h1>` als erstes Element direkt in einer `.card` (gehört ins `.view-header` darüber, siehe
Abschnitt 1) und zentrale Bausteine (`.badge`/`.icon-btn`/`.data-table`/`.chip`/`.view-header`/
`.empty-state`) als blanke Basisregel in App-CSS (Allowlist im Test für begründete Druck-/
Handy-Ausnahmen ohne Optikänderung). Seit Design-Runde 2 auch app-eigene Regeln für Kennzahlen,
Listen-Werkzeugleiste und Segmente (7d). Schlägt die Prüfung fehl, wird der Code angepasst, nicht die
Prüfung.

Seit Design-Runde 3 vier **Drift-Zähler** mit Zähler-Allowlist je Datei (die Zahl darf nur sinken;
wer eine Stelle bereinigt, senkt den Eintrag im selben Commit): Hex-/`rgb()`-Farben in App-CSS
(Farben kommen als Variable aus `tokens.css`), `style=""` mit Farbe/Größe/Abstand in
`*/public/*.{html,js}` (stattdessen die Hilfsklassen aus `tokens.css` Abschnitt 10 — `m-0`, `mt-1…6`,
`mb-0…5`, `text-xs/sm/base`, `fw-normal`, `measure`, `justify-*`, `items-*`, `gap-1…4`,
`list-plain`, `fieldset-plain` — oder eine App-Klasse; reine `display:none`-Umschalter zählen nicht,
besser ist trotzdem `hidden`), `<table>` ohne `data-table` und Reiter (`.tabs`/`role=tablist`)
innerhalb einer `.card`.

Seit Design-Welle 2 (2026-12-17) **Sperrklinken-Zähler je App** in `scripts/test/ui-ratchet.test.js`,
erlaubter Stand in `scripts/test/fixtures/ui-ratchet/<app>.json` (Zahl darf nur sinken; wer bereinigt,
senkt den Wert im selben Commit, der Test meldet gesunkene Werte als Hinweis):

| Zähler | zählt |
|---|---|
| `role-dialog` | `role="dialog"`/`alertdialog` außerhalb von shared — Dialoge über `stackDialog.open`, Seitenpanels ohne Sperre über `stackDialog.open(…, { drawer: true })` |
| `clipboard` | direkte `navigator.clipboard`-Aufrufe — `stackCopy` aus `shared/copy.js` |
| `btn-icon-ohne-label` | `.btn-icon`/`.icon-btn` ohne `aria-label`/`aria-labelledby` |
| `fehler-nackt` | Meldungen, die nur „Fehler“ (ggf. mit Code) sagen — `friendlyFetchError`. Zählt „Fehler (Code)“ immer, das blanke Wort nur als Meldung (`new Error(`, `throw`, `\|\|`, `.json(`, `textContent =` …); Stufenwörter in Tabellen (`error: "Fehler"`) nicht |
| `ladetext` | eigene Ladetexte („Lädt...“, „Wird geladen“, „Laden…“) — `stackText.LOADING` / `stackText.loading()`. Eigener Wortlaut nur in der Form der Konstante: „Lädt Geräte …“. Gezählt werden auch „Lade Geräte …“, „Geräte laden …“, „Cockpit lädt …“, „Standorte werden geladen“ und „Lädt Geräte...“ (drei Punkte) |
| `zustand-alt` | alte Zustandsnamen statt `.st-*` (Abschnitt 5) |
| `klassen-alt` | `.dropzone`, `.pw-field`, `.icon-btn-sm`, `.link-btn`, `.text-button`, `.ghost-link` |
| `style-roh` | `createElement("style")` und Regeln auf rohe Elemente (`table {…}`) außerhalb von tokens.css |
| `details-ohne-fold` | `<details>` ohne `.fold` |
| `stroke-width` | Strich ungleich 1.5 an Zeichen: SVG mit `viewBox="0 0 24 24"` (auch data:-URI) und CSS an `svg` — Zeichen aus `stackIcon()`. Diagramme (Netzplan, Sparkline) zählen nicht |
| `fehlerzeichen` | „✗“/„✘“ statt des einen Fehlerzeichens „✕“ (Abschnitt 5, seit Design-Welle 3) |
| `app-kuerzel` | internes App-Kürzel nach einer Präposition in Text für Menschen („Vertrag in tickets anlegen“, „Aus doku übernehmen“) — Anzeigename über `stack.appName(slug)` (Browser, `shared/links.js`) bzw. `appName(slug)` aus `@emha/stack-core/app-names` (Server). Gezählt nur im Inhalt von Zeichenketten und im HTML-Text; Pfade, Dateinamen, Code (`key in status`), Kommentare, Protokollzeilen (`console.*`) und `seed-demo*.js` nicht |
| `platzhalter-bedeutung` | Platzhalter mit Bedeutung („leer = alle“) — die Bedeutung gehört in `<span class="hint" id="…-hint">` mit `aria-describedby`, im Platzhalter höchstens ein Beispiel (AX-02; bis Welle 2 eine Allowlist je Datei in ui-conventions.test.js) |
| `kopf-arbeitsflaeche` | in Apps mit `shared/work-shell.js` (doku, tickets): jeder Kopf `.view-header` ohne `page-head` oder ohne `nav.page-crumbs` — gezählt in der index.html und den Skripten, die sie lädt; ein fester Kopf mit id, den ein Skript mit Pfad füllt (tickets `#view-head`), zählt nicht (1d, DK-02) |
| `werkzeug-ohne-ergebnis` | je Werkzeug-App (convert, labels, lookup, pass, share, speak und jede App mit `page-narrow`, außer profile/sites-admin/dashboard) 1, wenn kein Element mit `class="… tool-result …"` im Markup vorkommt — Kommentare, Selektoren und Namenslisten zählen nicht (7e Punkt 8, WZ-02; Stand Welle 4: convert, share, speak je 1, Ziel 0) |
| `katalog` | Klassen aus tokens.css, die zwei Apps nutzen, aber der Katalog nicht zeigt — und Katalog-Klassen, die es nicht (mehr) gibt |

Jeder Zähler hat einen Selbsttest, der einen Verstoß im Speicher einspielt und Rot erwartet.

### Nachzug Design-Welle 2 (Kurzregeln)
- **Zeichensatz vor Dialogen:** `<script src="/shared/icons.js">` steht in jeder Seite und jedem Server-Template
  vor `dialog.js` — dialog.js fügt ihn nicht mehr selbst ein (`ui-conventions.test.js` prüft das, für das Portal
  auch die Freigabeliste `@shared_allow` in `caddy/Caddyfile`). Zeichen nur aus `stackIcon(name)`; neu im Satz:
  `key`, `logout`, `qr`, `file-text`, `folder`, `list`, `shield-check`, `chart`, `pin`, `ticket`.
  `work-shell.js` nimmt in `items[].icon` jeden stackIcon-Namen — keine eigene ICONS-Tabelle in der App.
- **Endkundenseiten** tragen `<html data-formal>`: `friendlyFetchError` siezt dann von selbst. Keine App
  überschreibt `friendlyFetchError.TEXT` (`scripts/test/formal-pages.test.js`).
- **Fehlerzeile bei einem Knopf ohne Formular** (z. B. „aus Vorlage anlegen“): `stackDialog.fieldError(bereich, msg)`
  — nie eine `<p class="field-error">` je Klick anhängen.
- **Unbekannte Adresse** (Router, Reiter-Hash): `stackShell.unknownRoute(...)`, nie stumm umschalten. Der Sprunglink
  `#main` und `#`/`#/` sind keine Adressen. **Seite ohne Bereich** (404): `<html data-no-current>`.
- **Filterleiste** `.filter-bar`: zentral einzeilig-umbrechend mit `--space-2` Abstand; Außenabstand setzt die App.
  **Zeilenaktion als Zeichenknopf** mit Rahmen: `.btn-icon.is-outlined`, auf Touch-Flächen zusätzlich `.is-touch`
  (44 px). **Farbige Tags**: `.tags > .tag.is-tinted` mit `style="--state: …"` bzw. Palettenklasse.
  **Verlaufsgruppe** `<details class="feed-group">` gilt als Aufklapp-Variante (wie `.fold`).

## 9. Ablauf für Änderungen

1. Feedback sammeln: Screenshot + ein Satz je Punkt (Ordner `emha-feedback`) oder Liste im Chat.
2. Gruppieren: (a) zentral in `shared/` für alle Apps, (b) pro App, (c) Geschmacksfragen.
3. Zentrales zuerst bauen, dann Apps (parallel möglich, je App ein Auftrag).
4. Prüfen: Tests/CI, dann live in **hell und dunkel**, Desktop und schmal (≈ 390 px).
5. Nach Änderung in `shared/`: `docker compose restart shared`; App-CSS/JS: mit `?v=__BUILD__` einbinden, der Docker-Build setzt die Kennung ein (nichts hochzählen).
