# UI-Playbook — wie wir Oberflächen bauen

Stand 2026-09-23. Gilt für jede App im Stack. Die Bausteine selbst stehen in `shared/tokens.css`
und sind in `shared/design.html` (auf jedem Host unter `/shared/design.html`) mit Beispiel zu sehen.
Dieses Dokument sagt, **welchen Baustein man wann nimmt** — damit jede App gleich funktioniert und
niemand ein Problem zum zweiten Mal löst.

## 1. Aufbau jeder Ansicht

1. `.view-header`: Brotkrume, H1, höchstens zwei Knöpfe, dazu genau ein „Mehr"-Menü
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
| Ja/Nein | Ankreuzfeld (zentral gestaltet, grau/Akzent + Haken) |

Nie: eigene Dropdown-Komponenten, eigene `select`-Farben, Segmentleisten über die ganze Breite
für vier und mehr Werte (die gehören in ein `<select>`).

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
sie in eine zweite Zeile — nie Zeichen ohne Wort. Unter 640 px übernimmt das Menü (Hamburger).

## 8. Ablauf für Änderungen

1. Feedback sammeln: Screenshot + ein Satz je Punkt (Ordner `emha-feedback`) oder Liste im Chat.
2. Gruppieren: (a) zentral in `shared/` für alle Apps, (b) pro App, (c) Geschmacksfragen.
3. Zentrales zuerst bauen, dann Apps (parallel möglich, je App ein Auftrag).
4. Prüfen: Tests/CI, dann live in **hell und dunkel**, Desktop und schmal (≈ 390 px).
5. Nach Änderung in `shared/`: `docker compose restart shared`; App-CSS/JS: `?v=` hochzählen.
