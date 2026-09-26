# UI-Playbook — wie wir Oberflächen bauen

Stand 2026-09-23. Gilt für jede App im Stack. Die Bausteine selbst stehen in `shared/tokens.css`
und sind in `shared/design.html` (auf jedem Host unter `/shared/design.html`) mit Beispiel zu sehen.
Dieses Dokument sagt, **welchen Baustein man wann nimmt** — damit jede App gleich funktioniert und
niemand ein Problem zum zweiten Mal löst.

## 1. Aufbau jeder Ansicht

1. `.view-header` — in JEDER App, auch in einfachen Werkzeugen (H1 und Einleitung stehen darin,
   nicht in der ersten Karte): Brotkrume, H1, höchstens zwei Knöpfe, dazu genau ein „Mehr"-Menü
   (`shared/more-menu.js`) für Seltenes (Import/Export, Papierkorb …).
2. Darunter höchstens fünf Reiter (`.tabs`) für Tägliches.
3. Dann Werkzeugleiste (`.toolbar`/`.filter-bar`): Suche und Filter **linksbündig in einer Reihe**,
   Zähler rechts. Keine zweite, rechts abgesetzte Leiste.
4. Inhalt als Karten (`section.card`). Oben steht, was man zuerst wissen muss (Überblick,
   Kennzahlen, Risiken) — als **eine** Karte, nicht als lose Kacheln.

## 2. Ein- und Ausklappen (überall)

- Jede größere Karte einer Detailansicht ist einklappbar: `section.card[data-fold="key"]` +
  `stackFold.wire(view, { storageKey: "<app>.folds" })` aus `shared/fold.js`. Zustand je Browser.
- Selten Gebrauchtes startet eingeklappt: `data-fold-default="closed"` (z. B. Kommunikation im
  Ticket, WLAN in der Doku, Protokolle).
- Kleine Unterabschnitte in einer Karte („Erweitert", Checkliste): `<details class="fold">`.
- Nichts in einer Karte scrollt innen senkrecht. Wird der Inhalt länger, wird die Seite länger.
  Nur breite Tabellen dürfen auf schmalen Bildschirmen waagerecht scrollen.

## 3. Auswahl — welcher Baustein wofür

| Fall | Baustein |
|---|---|
| Ein Wert aus einer festen Liste (Status, Priorität, Zeitart, Zuständig) | `<select>` — zentral gestaltet, auch die aufgeklappte Liste |
| Freitext mit Vorschlägen (Branche, Kategorie, Rolle) | `<input list>` + `<datalist>` — die Liste zeichnet `shared/combobox.js` |
| 2–3 Werte, die man ständig umschaltet (Ansicht, Zeitraum) | Segmentknöpfe `.tabs.is-pills` |
| Filter mit Mehrfachauswahl (Status, Gruppen) | Chips `.chip[aria-pressed]` |
| Ja/Nein | Ankreuzfeld `<label class="check"><input type="checkbox"> Text</label>` (zentral gestaltet, grau/Akzent + Haken) |
| An/Aus mit sofortiger Wirkung (Schalter) | `<label class="switch-line"><input type="checkbox" role="switch"> Text</label>` |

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
stackDialog.error(err.message);     // Toast „✕ …", 10 s
stackDialog.warn("Keine Updates ausgewählt.");   // „! …"
stackDialog.notice("3 Datensätze übernommen.");
```

- `confirm` leitet Knopfwort und Gefahr aus dem Text ab („… löschen?" → roter Knopf „Löschen",
  Fokus auf „Abbrechen"); ausdrücklich über `{ title, confirmLabel, cancelLabel, danger }`.
- Die Frage nennt das Objekt und die Folge („… in den Papierkorb legen? Lässt sich 30 Tage
  wiederherstellen."), nicht nur „Sind Sie sicher?".
- Aufrufende Funktion muss `async` sein. Liegt schon ein App-Dialog offen, bekommt er danach
  seine Fokusfalle zurück.

## 4. Formularfelder

- Immer `.field` (Beschriftung, Feld, `.hint`, `.field-error`). Mehrere nebeneinander: `.field-row`.
- Der Fokusrahmen liegt direkt am Feld; Hinweise halten Abstand. Keine app-eigenen `margin`-Regeln,
  die das wieder zusammenziehen.
- Passwort-/Zugangsfelder: maskiert, Auge zum Aufdecken, Kopieren-Knopf.
- Validierung ist ein eigener, ablehnender Schritt vor dem Speichern.

## 5. Status und Ausrichtung

- Status nie nur über Farbe: `.badge` mit Zeichen + Wort (`✓ erfüllt`, `! Überfällig`, `– Offen`).
- Mehrere Badges in einer Zelle: in einer Hülle mit `display:flex; flex-wrap:wrap; gap` (`.cluster`)
  — sie dürfen sich nie berühren.
- Kennzahlen/Werte in Listen: Bezeichnung links, Zahl rechtsbündig mit `tabular-nums`, oben
  ausgerichtet. Keine rohen Schlüssel (`minutesUsed: 165`) in der Oberfläche — immer übersetzen.

## 6. Einstellungen gehören zentral

Einstellungen, die ein Administrator einmal setzt, stehen in der App **Einstellungen**
(`settings`), Reiter „Werkzeuge". Apps verlinken dorthin (Mehr-Menü → „Einstellungen") statt eine
eigene Seite zu haben. Erreichbar über Kontomenü, Dashboard unten links und Dashboard-Kachel.

## 7. Kopfleiste

Die Bereiche (Übersicht, Kunden, Service Desk …) stehen immer ausgeschrieben. Wird es eng, rücken
sie in eine zweite Zeile — nie Zeichen ohne Wort. Unter 640 px übernimmt das Menü (Hamburger):
die Leiste ist dann eine Zeile (App-Name, Konto-Knöpfe, Suche, Menü ganz rechts), „emha /" und
Hell/Dunkel stehen im Menü. `.shell-bar` (Suche, Glocke, Menü) wächst/schrumpft dort NICHT
(Re-Audit R4: mit der Glocke reichte „darf schrumpfen" nicht mehr, der Menüknopf lief bei sehr
schmalen Screens aus dem Bild) — allein der App-Name kürzt mit „…". Eine Brotkrume (`.crumb`)
kürzt unter 640 px ebenfalls einzeilig, aber von VORNE („… letzte Ebene") statt vom Rand
abgeschnitten zu werden — nur die letzte Ebene bleibt sichtbar und anklickbar.

Die **Glocke** („Heute" und Posteingang, `shared/bell.js`) setzt die Shell selbst neben die Suche,
sobald die Console-API antwortet — keine App baut eine eigene. Sie zeigt eine Zahl (aria-hidden,
Inhalt im aria-label) und bei Überfälligem ein „!" davor, nie nur Rot.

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

1. **Tabellen** werden auf dem Handy von selbst zu Karten, wenn sie nicht passen
   (`shared/mobile.js` setzt `.is-cards` und `data-label` aus dem Tabellenkopf). Die Zelle mit
   dem `.row-link` ist der Kartentitel, „⋯" sitzt oben rechts. Eine Tabelle, die Tabelle bleiben
   muss (Matrix, Kalender), trägt `.no-cards` und steht in einem `.table-wrap`. Keine
   `min-width` auf `.data-table` für das Handy.
2. **Reiter** (`.tabs`) und Chip-Reihen mit `.scroll-row` sind eine Zeile zum Wischen; der
   aktive Eintrag kommt ins Bild. Lange Filterleisten auf diese Weise flach halten.
3. **Eingabefelder** haben auf dem Handy 16 px Schrift (sonst zoomt iOS beim Antippen),
   Ankreuzfelder 20 px, Beschriftungen als Klickfläche 44 px hoch — zentral, nicht je App.
4. **Unten rechts schwebt der Assistent.** `main` hat deshalb auf dem Handy unten Luft; eigene
   feste Leisten unten müssen ihm ausweichen.
5. Prüfen bei 375 px hell und dunkel; Desktop vorher/nachher vergleichen (Werkzeug
   `emha-visual`: `desktop-check.sh`).

## 7c. Rechte in der Oberfläche (seit 2026-09-26)

Der Server prüft jede Aktion selbst (`lib/permissions.js` + `lib/stack-perms.js` je App, Katalog in
`settings/client/stack-perms.js`). Die Oberfläche soll nur verhindern, dass jemand auf einen Knopf
drückt, der ohnehin abgelehnt würde:

1. `/shared/perms-ui.js` direkt nach `dialog.js` laden; nach `/api/me` einmal
   `stackPerms.init(me)` (die App liefert dort `permissions` und `permsLocked`).
2. Knöpfe und Felder bekommen `data-perm="<schlüssel>"` (mehrere durch Leerzeichen, alle nötig).
   Ohne Recht werden sie **deaktiviert** und tragen den Grund als Hinweis; Links und Elemente mit
   `data-perm-mode="hide"` werden ausgeblendet. Später gerenderte Elemente erfasst das Skript
   selbst.
3. Ganze Bereiche, die ohne Recht keinen Sinn ergeben (Löschen im Detail, Protokoll-Karte), rendert
   die App gar nicht erst: `stackPerms.can("<schlüssel>")`.
4. Ist die Rechteverwaltung nicht erreichbar, blendet das Skript unter dem Seitenkopf einen
   `.callout-warn` ein — kein eigener Banner je App.

## 8. Automatisch geprüft

`scripts/test/ui-conventions.test.js` läuft in jeder CI (Abschnitt „Modulübergreifend") und
lehnt ab: `alert/confirm/prompt` in Browser-Code, App-Seiten ohne `shared/dialog.js` vor
`app-shell.js`, Apps mit Shell ohne `.view-header`, Ankreuzfeld-Gestaltung in App-CSS,
App-Seiten ohne `shared/row-menu.js`, klickbare Tabellenzeilen per `tabindex`/Klick-Zuhörer statt
`.row-link` (7a), Regeln außerhalb der Handy-Media-Abfrage in `tokens.css` Abschnitt 7c (7b).
Seit Re-Audit R4 (Paket `shell-ux`, D4) zusätzlich je einzelner Ansicht statt nur „irgendwo in der
App": `<h1>` als erstes Element direkt in einer `.card` (gehört ins `.view-header` darüber, siehe
Abschnitt 1) und zentrale Bausteine (`.badge`/`.icon-btn`/`.data-table`/`.chip`/`.view-header`/
`.empty-state`) als blanke Basisregel in App-CSS (Allowlist im Test für begründete Druck-/
Handy-Ausnahmen ohne Optikänderung). Schlägt die Prüfung fehl, wird der Code angepasst, nicht die
Prüfung.

## 9. Ablauf für Änderungen

1. Feedback sammeln: Screenshot + ein Satz je Punkt (Ordner `emha-feedback`) oder Liste im Chat.
2. Gruppieren: (a) zentral in `shared/` für alle Apps, (b) pro App, (c) Geschmacksfragen.
3. Zentrales zuerst bauen, dann Apps (parallel möglich, je App ein Auftrag).
4. Prüfen: Tests/CI, dann live in **hell und dunkel**, Desktop und schmal (≈ 390 px).
5. Nach Änderung in `shared/`: `docker compose restart shared`; App-CSS/JS: `?v=` hochzählen.
