# Übersicht-Runde: customers + know (Bericht customers-know-Agent, 2026-09-22)

Vertrag: `docs/superpowers/specs/2026-09-22-uebersicht-design.md`, Abschnitte 1, 4, 5, 6.
Branch: `feat/uebersicht-customers-know` (auf `feat/uebersicht` = `1e2d6fc`).

## Commits
- `fe5465c` customers: Standardkopf, Mehr-Menü, Cockpit-Kacheln mit Deep-Links
- `abd6d29` know: Standardkopf „Wissen", Mehr-Menü, Suche als Werkzeugleiste
- (dieser Bericht)

## customers
- **Reiter**: nur noch „Kunden". Abgleich, Import/Export, Einstellungen, Papierkorb stehen im
  Mehr-Menü (Gruppen „Daten" und „Verwaltung"). Alte Hash-Adressen (`#/abgleich`, `#/import`,
  `#/einstellungen`, `#/papierkorb`) funktionieren weiter; diese Seiten haben die Brotkrume
  „Kunden / ‹Seite›", H1 = Seitenname, kein Reiter aktiv (der erste bleibt per Tab erreichbar).
- **Kopf** (`renderHead()` in `public/app.js`, je Ansicht neu geschrieben, Handler per Delegation):
  Liste = H1 „Kunden", Hauptaktion „Kunde anlegen", Mehr. Der CSV-Knopf ist jetzt der
  Menüeintrag „Kundenliste als CSV" und folgt dem aktuellen Filter. Offene Abgleich-Befunde:
  Zahl am Mehr-Knopf (mit `aria-label`) und als Wort im Menüeintrag.
- **Werkzeugleiste**: Suche (bis 30 rem) · Status · Tag · „Zurücksetzen" nur bei aktivem
  Filter · Trefferzahl rechts. Nebenbei behoben: jeder Tastendruck im Suchfeld baute vorher die
  ganze Ansicht neu und das Feld verlor den Fokus; jetzt lädt nur die Tabelle (mit
  Sequenzschutz gegen verspätete Antworten).
- **Cockpit `#/kunden/:id`**: Brotkrume „Kunden / K-1001", H1 = Kundenname + Statusetikett.
  Sichtbar nur „Bearbeiten" + Mehr (Gruppe „Dieser Kunde": Tags ändern, Ansprechpartner
  hinzufügen, Zusammenführen, Deaktivieren bzw. Jetzt endgültig löschen, nur für Admins, mit den
  bestehenden Bestätigungsdialogen). Darunter vier Kacheln **Offene Tickets · Doku-Reifegrad ·
  Monitoring · Verträge/Kontingent**. Jede Kachel ist als Ganzes ein Link (gleicher Tab) mit dem
  Deep-Link aus der Modulantwort, sonst `‹modul›/?customer=<uuid>`. Der Zustand steht immer als
  Zeichen + Wort da (✓/!/✕/–, „SLA verletzt", „nicht erreichbar", „kein Zugriff",
  „nicht angebunden"); die Farbe am Rand ist nur Zusatz. Dann zwei Spalten: Ansprechpartner +
  Stammdaten links, „Letzte Tätigkeiten" + Ereignisse (10) rechts. Eingeklappt (`.fold`):
  „Alle Werkzeuge (n)" (bisherige Kachelwand), „Änderungsprotokoll (n)", „Hierher
  zusammengeführt (n)".
- **Kundenkontext** (Regel 7): Die Kundenakte ruft `window.stackShell.setCustomer({id, name,
  number})` auf, wenn der Chip einen anderen Kunden zeigt, sonst wie bisher `rememberCustomer`.
  Lokal geprüft: Chip zeigt „Musterbau GmbH · K-1001".
- **Kachel-Logik** als reine Funktion `customers/public/kpi.js` (Browser + node), Tests in
  `customers/test/kpi.test.js` (9 Fälle).
- **Server**: `lib/console/fanout.js` kennt `kind: "activity"`; `lib/cockpit.js` gibt Tätigkeiten
  eine eigene Obergrenze (5) neben den 8 Kachelzeilen, damit sie die Vertragszeilen von tickets
  nicht verdrängen (Test dazu).
- Tests: customers 190/190 grün (vorher 181, +9), Node 22.20 portabel.

## know
- Kopf wie die anderen: H1 „Wissen" (vorher nur `sr-only`), Hauptaktion „Eintrag erfassen"
  öffnet den Erfassen-Bereich an alter Stelle über der Suche (vorher eine große Umschaltkarte;
  zugeklappt wird nur per „Einklappen"/„Abbrechen"). Das „Werkzeuge"-Menü im Composer ist
  aufgelöst → Mehr-Menü im Kopf: *Daten* Importieren, Exportieren (CSV); *Prüfen* Prüfung fällig,
  Kritisches Feedback, Wissenslücken; *Einstellungen* Prüfintervalle. Kategorien-, Mandanten- und
  Papierkorb-Verwaltung gibt es in know nicht, daher keine Einträge dafür. Die alte lokale
  Menülogik ist entfernt; `closeToolsMenu()` schließt jetzt das gemeinsame Menü und legt den Fokus
  auf den Mehr-Knopf (Dialoge geben ihn beim Schließen dorthin zurück, geprüft).
- Suche als Werkzeugleiste: Suche · „Mit KI fragen" · Kategorie · Kunde · gespeicherte Suchen.
  Tag-Wolke eingeklappt als `<details class="fold">` „Tags (24)", klappt bei aktivem Tag-Filter
  von selbst auf; „Weitere Tags" heißt jetzt „Alle Tags durchsuchen".
- Breite `--page-max: 1280px` und Kopfstil wie tickets/customers (`redesign.css`).
- Kein Assistant-Widget (know-Regel), der eigene FAB bleibt. Tests: know 133 grün, 2 übersprungen
  (unverändert).

## Browserprüfung (lokal, dev-proxy 8430/8431, Upstreams 3430/3431)
customers lief echt (Node 22, Demo-Seed) mit gefälschten Modulantworten fürs Cockpit (go absichtlich
„nicht erreichbar"). know hat lokal kein Postgres, deshalb ein statischer Mock der `/api`-Antworten
nur für die Oberfläche. Keine Seitenfehler, kein waagerechtes Scrollen bei 390 px, Esc schließt das
Menü und gibt den Fokus an „Mehr" zurück.

Screenshots (Scratchpad dieser Sitzung,
`C:\Users\User\AppData\Local\Temp\claude\C--Users-User\c3eda7be-8950-4b97-8fcf-d7e0e690ef15\scratchpad\shots\`):
- customers-liste-{light,dark}-{1280,390}.png
- customers-mehr-{light,dark}-{1280,390}.png (Mehr-Menü offen)
- customers-cockpit-{light,dark}-{1280,390}.png
- know-start-{light,dark}-{1280,390}.png, know-mehr-{light,dark}-{1280,390}.png,
  know-erfassen-dark-1280.png

## Wünsche an andere (Dateihoheit, Abschnitt 5)
1. **shared (Orchestrator)**: `.btn-secondary` gibt es in `shared/tokens.css` nicht. Ich setze
   `btn btn-ghost btn-secondary`. Vorschlag: `.btn-secondary` als Alias von `.btn-ghost`
   definieren, damit Markup nach Vertrag ohne `btn-ghost` gleich aussieht.
2. **shared**: Der Kopfstil (`.view-header` mit großer H1 und Linie darunter, Breite 1280 px) steht
   jetzt dreimal app-lokal (tickets/customers `redesign.css`, know `styles.css`). Wäre ein Kandidat
   für eine gemeinsame Regel in `tokens.css`.
3. **tickets-Agent**: Für „Letzte Tätigkeiten" im Cockpit bitte in
   `GET /api/internal/customers/:centralId/summary` bis zu 5 Einträge **am Ende** anhängen:
   `{ kind: "activity", label: <Beschreibung>, value: "<Zeitart> · <h:mm>", url: <Ticket-Deep-Link>,
   meta: { date: "TT.MM.JJJJ", author: <Name>, ticket: "T-1042" } }`, neueste zuerst.
   customers nimmt sie an (eigene Obergrenze, zählen nicht gegen die 8 Kachelzeilen). Solange
   keine kommen, bleibt die Karte verborgen.
4. **doku-Agent**: Die Kachel „Doku-Reifegrad" sucht in der doku-Summary einen Eintrag, dessen
   Label „Reifegrad" enthält (z. B. `{ kind: "count", label: "Reifegrad", value: "68 %", url:
   <Deep-Link Reifegrad> }`). Heute gibt es den nicht; die Kachel zeigt dann ehrlich „—" und
   „Reifegrad nicht gemeldet" plus Gerätezahl.

## Offen / bewusst nicht gemacht
- Ein einzelner Reiter „Kunden" wirkt etwas verloren, steht aber so im Vertrag (Regel 2 und 4).
  Wenn das stört: Reiterleiste in customers ganz weglassen, die Brotkrume trägt die Orientierung.
- `index.html` wird weiter mit `max-age=300` ausgeliefert; die Skripte/CSS tragen jetzt `?v=`,
  sodass nach dem Deploy spätestens nach fünf Minuten alles zusammenpasst.
- Nichts deployt, nichts gepusht.
