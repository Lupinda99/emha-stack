# Übersichtlichkeit + Tätigkeiten — Design und Umsetzungsvertrag (2026-09-22, abends)

Nutzerauftrag (Moritz): Sortierung und Darstellung in den Tools vereinheitlichen, vor allem
**Kunden, Tickets, Doku, Know** — die täglich benutzten, untereinander verknüpften Module.
Überall derselbe Aufbau. Auf der Startansicht nur, was jeden Tag gebraucht wird; Seltenes
(Import/Export, Einstellungen, …) verschwindet in ein Menü oder hinter „Erweitert". Dazu ein
neues Leistungs-/Tätigkeitsmodell in Tickets.

Branch: `feat/uebersicht` (von `main` = `badf11b`). Jede Seite lädt `<script src="/shared/more-menu.js"></script>` direkt nach `account-menu.js`. Geteilte Bausteine liegen schon im Branch
(Orchestrator): `shared/more-menu.js`, CSS `.more-menu*`, `.menu-sep`, `.menu-label`, `.fold` in
`shared/tokens.css`.

---

## 1. Standardaufbau jeder Ansicht (verbindlich für alle Module)

Die Navigation zwischen Modulen ist die Shell-Leiste oben (gibt es schon). **Innerhalb** eines
Moduls gilt dieselbe Reihenfolge von oben nach unten — keine linke Seitenleiste, keine
modul-eigenen Zweitsuchen.

```
┌ Shell-Leiste (global, app-shell.js) ───────────────────────────────────────────────┐
│ Kopf     .view-header:  [Brotkrume]  H1                 [Hauptaktion] [⋯ Mehr]      │
│ Reiter   .tabs:          nur tägliche Ansichten, höchstens 5                        │
│ Werkzeug .toolbar:       Suche · 2–3 Filter · „Weitere Filter" · gespeicherte Sicht │
│ Inhalt                                                                              │
└─────────────────────────────────────────────────────────────────────────────────────┘
```

Regeln:
1. **Kopf**: H1 = Modulname bzw. Datensatzname (Detailansicht mit Brotkrume darüber). Rechts
   höchstens **zwei** sichtbare Knöpfe: die Hauptaktion (`btn-primary`, z. B. „Ticket anlegen",
   „Kunde anlegen", „Eintrag erfassen") und optional eine zweite häufige Aktion. Alles andere
   gehört in **genau ein** Menü „Mehr" (`shared/more-menu.js`, Markup siehe Kopf der Datei,
   Knopf `btn btn-secondary` mit Drei-Punkte-SVG + Wort „Mehr"; Menüeinträge gruppiert mit
   `.menu-label`, getrennt mit `.menu-sep`). Kein zweites Werkzeuge-Menü daneben.
2. **Reiter** (`.tabs`, `role=tablist`, `wireTablist`): nur Ansichten, die täglich geöffnet
   werden. Verwaltung, Import/Export, Einstellungen, Papierkorb, Abgleich, Vorlagen,
   Automationen, Berichte, Leistungsnachweis → **ins Mehr-Menü**. Sie bleiben eigene Routen
   (alte Hash-Adressen gültig!), ihre Seite hat oben die Brotkrume „‹Modul› / ‹Seite›" und
   keinen Reiter aktiv markiert.
3. **Werkzeugleiste**: Suchfeld zuerst (volle Breite bis ~480 px), dann höchstens 3 Filter,
   „Weitere Filter" klappt den Rest auf, „Zurücksetzen" nur sichtbar, wenn ein Filter aktiv ist.
   Anzeigeoptionen (Spalten & Dichte) ins Mehr-Menü oder als Symbolknopf am Tabellenkopf.
4. **Innerhalb von Detailansichten**: Täglich gebrauchte Blöcke offen oben, Seltenes als
   `<details class="fold">` (zu, mit Anzahl in `.fold-count`; offen, wenn es Inhalt hat UND
   wichtig ist — Regel je Modul unten). Leere Blöcke nicht als große Leerkarte mit Erklärtext
   zeigen, sondern eingeklappt „Checkliste (0)".
5. Breite: Inhaltsbreite wie tickets/customers (`main` aus tokens.css); know rückt auf dieselbe
   Breite und dieselbe Kopfzeile.
6. Status nie nur per Farbe (Zeichen oder Wort), hell + dunkel prüfen, Tastatur (Esc, Pfeile),
   keine Inline-Skripte, keine Emojis — die bestehenden Regeln gelten unverändert.
7. Kundenkontext: Öffnet der Nutzer einen Kunden in einem Modul (doku-Kundenseite,
   customers-Cockpit, Ticketliste mit Kundenfilter), ruft das Modul
   `window.stackShell?.setCustomer({id: centralId, name, number})` auf, damit der Kundenchip
   oben nicht einen anderen Kunden zeigt als die Seite (Befund: doku zeigte Musterbau, Chip
   „Zahnarztpraxis"). Nur setzen, wenn die central_id bekannt ist.

---

## 2. Tickets = Leistungen mit Tätigkeiten

### 2.1 Begriffe
- **Ticket** = eine **Leistung** für einen Kunden (Störung, Auftrag, Projektschritt). UI-Wort
  bleibt „Ticket"; im Anlegen-Dialog Untertitel „Leistung für einen Kunden".
- **Tätigkeit** = ein Arbeitsschritt im Ticket, ersetzt in der Oberfläche „Arbeitszeit"/
  „Zeit erfassen". Technisch Erweiterung von `time_entries` (keine neue Tabelle, damit Berichte,
  Kontingente, Nachweis, Rechnungs-CSV, Timer, Papierkorb weiter funktionieren).
- **Zeitart** (Abrechnungsart) = Kennzeichen, wie die Tätigkeit abgerechnet wird.

### 2.2 Zeitarten (neue Tabelle `activity_types`, in Einstellungen pflegbar)
| code | Bezeichnung | abrechnen | Kontingent | Faktor | Takt |
|---|---|---|---|---|---|
| `AZ0` | AZ0 – Normale Arbeit | ja | ja (wenn Vertrag) | 1,0 | 15 |
| `AZG` | AZ Garantie | nein | nein | 1,0 | 0 |
| `MSP1` | MSP Level 1 | nein (pauschal im Vertrag) | ja | 1,0 | 0 |
| `MSP2` | MSP Level 2 | nein (pauschal) | ja | 1,0 | 0 |
| `MSP3` | MSP Level 3 | nein (pauschal) | ja | 1,0 | 0 |
| `AZOB` | AZ ohne Berechnung (Kulanz/intern) | nein | nein | 1,0 | 0 |
| `AZN` | AZ Notdienst / außerhalb Geschäftszeit | ja | ja | 1,5 | 15 |
| `ANF` | Anfahrt | ja | nein | 1,0 | 0 |

Spalten: `code TEXT PK` (A–Z0–9, 2–8 Zeichen), `label`, `billable INTEGER` (0/1),
`counts_quota INTEGER` (zählt gegen Vertragskontingent), `factor REAL` (Abrechnungsfaktor),
`round_minutes INTEGER` (Abrechnungstakt, 0 = keiner; gerundet wird **nur in Nachweis/CSV/
Berichten** nach oben, gespeichert wird die echte Dauer), `color` optional (nur Deko — Kürzel
steht immer als Text), `sort`, `active`. Zeitarten mit Einträgen nicht löschen, nur deaktivieren.
Vorgabe-Zeitart je Vertrag optional (`contracts.default_activity_type`, z. B. MSP-Vertrag →
`MSP2`), sonst `AZ0`. Die Vorbelegung im Formular: Vertragsvorgabe → zuletzt vom Nutzer
benutzte → `AZ0`.

### 2.3 Felder einer Tätigkeit (`time_entries` + Spalten, Migration als nächster Schritt in
`tickets/lib/db.js`, idempotent)
- `activity_type` TEXT (FK-artig auf `activity_types.code`); Altbestand: `billable=1 → AZ0`,
  `billable=0 → AZOB`. `billable` bleibt als abgeleitete Spalte erhalten (beim Schreiben aus der
  Zeitart gesetzt), damit bestehende Abfragen stimmen.
- `worked_on` (Datum, gibt es), `started_at`/`ended_at` optional (HH:MM, Von–Bis rechnet
  Minuten aus; Minuten allein reicht auch), `minutes` (gibt es).
- `author` (gibt es; Vorgabe = angemeldeter Nutzer, im Formular auf Kollegen änderbar).
- `location` TEXT `remote|vor_ort` (Vorgabe remote).
- `description` (gibt es; **Pflicht**, das ist der Text im Leistungsnachweis).
- `internal_note` TEXT optional (erscheint nie im Nachweis).
- **Betrifft**: `subject_kind` `device|user|null`, `subject_ref` JSON `{app:"doku",
  customerCentralId, id, name}` — Auswahl per Dropdown aus doku: Geräte (Endpunkt gibt es,
  `tickets/lib/doku-devices.js`) und Benutzer (NEU, siehe 2.6). Name wird als Schnappschuss
  gespeichert, damit Nachweise auch nach Löschen in doku lesbar bleiben. Ist doku nicht
  erreichbar: Freitextfeld „Betrifft" (`subject_ref.name` ohne id).

### 2.4 Oberfläche Ticketdetail (neu sortiert)
Kopf: Brotkrume „Tickets / T-1005", H1 Titel, Status-Pille + Priorität. Rechts: Hauptaktion
**„Tätigkeit erfassen"**, zweite Aktion „Zeit messen"/„Stoppen", dann „Mehr" (Beobachten,
Bearbeiten, Verknüpfen, Zusammenführen, Statuslink kopieren, Leistungsnachweis dieses Tickets,
In Papierkorb).
Darunter **eine kompakte Faktenzeile** (inline-editierbar): Kunde · Status (Segment) ·
Zuständig · Priorität · Vertrag + Kontingentrest · Gerät · SLA-Rest.

Hauptspalte, in dieser Reihenfolge:
1. **Beschreibung** (gekürzt auf ~6 Zeilen, „mehr anzeigen").
2. **Tätigkeiten** — Tabelle: Datum · Zeitart (Kürzel-Pille + Wort) · Dauer · Mitarbeiter ·
   Betrifft · Beschreibung · ⋯ (Bearbeiten, Löschen). Summenzeile je Zeitart
   („AZ0 1:30 · MSP2 0:45 · gesamt 2:15, abrechenbar 1:30"). Darüber/darin das **Schnellformular**
   in einer Zeile (auf schmalen Schirmen umbrechend): Zeitart (Select) · Dauer (Minuten oder
   h:mm, Schnellknöpfe 15/30/60) · Beschreibung (wächst) · Betrifft (Select: — / Geräte… /
   Benutzer…) · „Erfassen". „Erweitert" im Formular klappt auf: Datum, Von–Bis, Mitarbeiter,
   Ort (remote/vor Ort), interne Notiz. Strg+Enter erfasst. Nach Erfassen Fokus zurück in die
   Beschreibung, Formular leer, Zeitart bleibt.
3. **Kommunikation** (Kommentare; öffentlich/intern wie bisher).
4. `<details class="fold">` eingeklappt, jeweils mit Anzahl: Checkliste, Anhänge, Verknüpfte
   Tickets, Verlauf. Checkliste und Anhänge offen, wenn sie Einträge haben.

Seitenspalte (schmal): Melder/Kontakt, SLA-Details, Passendes Wissen (know), Runbook,
Statuslink — kompakt, Überschrift klein. Der Timer bleibt die untere Leiste; „Stoppen und
erfassen" öffnet das Tätigkeitsformular mit vorbelegter Dauer.

### 2.5 Startansichten Tickets
- Reiter: **Übersicht · Tickets · Board** (drei). „Verträge" und „Verwaltung" verschwinden als
  Reiter → Mehr-Menü: *Abrechnung*: Leistungsnachweis, Rechnungs-Export (CSV), Berichte;
  *Stammdaten*: Verträge, Kunden-Meldeformulare, Zeitarten, Kategorien/Tags/Vorlagen;
  *System*: Automationen, Wartungspläne, E-Mail-Eingang, Einstellungen, Papierkorb.
- Kopf: H1 „Service Desk", Hauptaktion „Ticket anlegen", Mehr-Menü.
- Übersicht: Kennzahlen als EINE Zeile kompakter Kacheln (max. 6: Offen, Neu, Mir zugewiesen,
  Wartet auf Kunde, SLA verletzt, Heute erfasst h), jede Kachel klickbar = gefilterte Liste.
  Darunter „Mir zugewiesen" zuerst, dann „SLA verletzt/bald fällig", dann „Neu, nicht
  zugewiesen". „Gelöst (7 Tage)" raus aus der Kachelreihe.
- Liste: Werkzeugleiste nach Regel 3, gespeicherte Ansichten als Chips bleiben (sie sind
  täglich), „Spalten & Dichte" → Symbolknopf.
- **Ticket anlegen** (Dialog): Kunde (Vorbelegung = aktiver Kunde der Shell), Titel,
  Beschreibung, Priorität; „Erweitert": Kategorie, Vertrag, Zuständig, Melder, Fälligkeit,
  Vorlage, Gerät. Zusätzlich Schalter **„Schon erledigt — Tätigkeit gleich erfassen"**: blendet
  das Tätigkeitsformular ein (Zeitart, Dauer, Beschreibung, Betrifft) und legt Ticket +
  Tätigkeit an und setzt Status „Gelöst" — der schnelle Weg für kleine Leistungen.
- Leistungsnachweis/PDF und Rechnungs-CSV: gruppiert nach Zeitart, Spalten Zeitart-Kürzel,
  erfasste Dauer, abgerechnete Dauer (Takt + Faktor), Betrifft, Ort. Nicht abrechenbare
  Zeitarten erscheinen im Nachweis mit „ohne Berechnung", zählen nicht in die Rechnungssumme.
  Kontingentverbrauch zählt nur Zeitarten mit `counts_quota=1`.
- API: `GET/POST/PATCH /api/activity-types` (Schreiben nur Admin wie andere Stammdaten),
  `POST/PATCH /api/tickets/:id/time` um die neuen Felder erweitert (Validierung als eigener,
  ablehnender Schritt), `GET /api/tickets/:id/subjects` = Geräte + Benutzer des Kunden aus doku
  (`{available, devices:[…], users:[…]}`), Assistent/Console-Summaries unverändert lauffähig.
- `seed-demo.js` bekommt Tätigkeiten mit verschiedenen Zeitarten und Betrifft-Bezug.

### 2.6 doku-Endpunkt für Benutzer (Vertrag zwischen doku- und tickets-Agent)
`GET /api/internal/customers/:centralId/users` in doku, gleiche Absicherung und gleicher Router
wie der bestehende `…/devices` (`X-Internal-Auth`), Antwort
`{ users: [{ id, name, username, email, department }] }` — **nur** diese Felder, keine
Zugangsdaten/Passwörter, max. 500, gelöschte (`deleted_at`) nicht. 404 wenn Kunde unbekannt.
tickets-Client analog `doku-devices.js` (`lib/doku-subjects.js` oder Erweiterung), tolerant
gegen 404 (Endpunkt noch nicht da → nur Geräte).

---

## 3. doku — was weg kann

- **Kundenliste (`#/`)**: Kopf H1 „Kunden", Hauptaktion „Kunde anbinden"; „Werkzeuge" und
  „RMM" → RMM wird Reiter (`Kunden · RMM`), Werkzeuge/Import/Export/Abgleich/Papierkorb/
  Einstellungen ins Mehr-Menü. Kundenkarten ruhiger: Name + Nummer, Befund-Status, Reifegrad,
  Schränke-Anzahl; Beschreibung max. 1 Zeile; „Doku" als ganze Karte klickbar statt zwei Knöpfe
  (Schränke erreicht man in der Kundenseite).
- **Kundenseite (`#/kunden/:id/…`)**: Kopf Brotkrume „Kunden / Musterbau GmbH", H1
  Kundenname (nicht „IT-Dokumentation"), Hauptaktion kontextabhängig („Gerät anlegen" im Reiter
  Geräte, „Benutzer anlegen" im Reiter Benutzer …) + Mehr-Menü mit: Verbindungen, Verlauf,
  Fristen, Drucken/Exportieren, Notfallblatt, IP-Plan, Reifegrad, Checklisten, Werkzeuge.
  Die sechs Einzelknöpfe verschwinden. **Schränke** wird ein Reiter (7 Reiter:
  Netzwerk · Geräte · Benutzer · Zugänge · Lizenzen & Verträge · Dokumente · Schränke — oder
  Schränke unter Geräte, wenn 7 zu breit; Entscheidung doku-Agent, Begründung im Bericht).
  Fristen-Leiste nur, wenn etwas überfällig oder ≤ 30 Tage fällig ist.
- **Reiter Netzwerk**: Stammdaten (Netzwerk, Domäne, Systeme & Dienste) oben kompakt; WLAN,
  IP-Plan, VLANs darunter als `fold` (IP-Plan zu, WLAN offen).
- **Zweitsuche „Alles durchsuchen"** in der Kopfzeile entfernen — die Shell-Suche (Strg+K)
  fächert schon an doku aus; so hat die Shell-Nav wieder Platz für Beschriftungen statt nur
  Symbole. Die Suche auf der Kundenliste bleibt (sie filtert die Liste).
- Kundenkontext setzen (Regel 7).
- Erstaufruf-Fehler: Nach dem Deploy zeigte doku beim ersten Aufruf „Diese Ansicht konnte nicht
  geladen werden", nach Neuladen ok. Ursache finden (Cache `max-age=300` für app.js vs. neue
  Teil-Dateien? Versionsparameter an allen doku-Skripten/CSS wie tickets `?v=`), beheben.
- Endpunkt 2.6.

## 4. Kunden (customers) und Know

- **customers**: Reiter nur „Kunden" (+ Cockpit ist Detailansicht). „Abgleich, Import/Export,
  Einstellungen, Papierkorb" → Mehr-Menü; Hauptaktion „Kunde anlegen", CSV-Knopf ins Menü.
  Cockpit (`#/kunden/:id`): Kopf = Kundenname, darunter kompakte Kacheln „Offene Tickets ·
  Doku-Reifegrad · Monitoring · Verträge/Kontingent" mit Deep-Links (`?customer=<uuid>`), dann
  „Letzte Tätigkeiten" (aus tickets-Summary, falls vorhanden) — Kundenkontext setzen.
- **know**: gleicher Kopf wie die anderen: H1 „Wissen", Hauptaktion „Eintrag erfassen"
  (öffnet den Erfassen-Bereich, der heute als große Karte oben steht), Mehr-Menü (Import/
  Export, Kategorien, Mandanten, Prüfen/Review, Papierkorb — was es gibt). Dann Suche als
  Werkzeugleiste (Suche + „Mit KI fragen" + 2 Filter; Tag-Wolke eingeklappt „Tags (24)"),
  dann Ergebnisse. Inhaltsbreite wie die anderen Module.

## 5. Dateihoheit (ein schreibender Agent je Datei)
- Orchestrator: `shared/*`, dieses Dokument, Merge, CI, Deploy.
- tickets-Agent: `tickets/**`.
- doku-Agent: `doku/**`.
- customers-know-Agent: `customers/**`, `know/**`.
Braucht ein Agent eine Änderung an `shared/*`, schreibt er sie in seinen Bericht
(`docs/plans/2026-09-22-uebersicht-<modul>.md`) statt die Datei zu ändern.

## 6. Fertig heißt
Tests grün (`node --test` des Moduls, Node 22 wegen better-sqlite3), eigene Tests für neue
Logik (Zeitarten-Migration, Validierung, Rundung/Faktor im Nachweis, doku-Endpunkt ohne
Geheimfelder), lokal im Browser (dev-proxy) in hell + dunkel, 1280 px und 390 px geprüft,
Screenshots im Bericht referenziert. Commits auf dem eigenen Worktree-Branch, Bericht im Repo.
