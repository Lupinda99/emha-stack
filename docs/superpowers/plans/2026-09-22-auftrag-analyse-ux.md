# Auftrag: UX/Product Designer (Analysephase)

Rahmen: `docs/superpowers/plans/2026-09-22-ops-console-agent-rahmen.md` (zuerst lesen).
Bericht: `docs/plans/2026-09-22-ux-konzept.md`. Nur lesen; einzige geschriebene Datei ist der
Bericht. Deutsch. Innerhalb des bestehenden Designs (tokens.css, design.html) bleiben.

## Was zu analysieren ist (Code lesen, nicht raten)

- `dashboard/index.html` + `dashboard/app.js`; `shared/tokens.css` (Abschnitte Header, Tabs,
  Chips, Tabellen, Dialoge, Empty/Skeleton), `shared/design.html`.
- Je Modul die Hauptansicht: `customers/public/app.js` (Kundenliste, Kundenakte/Cockpit),
  `tickets/public/app.js` (Tabs, Filter, Tabelle, Detail), `know/public/index.html` + `app.js`
  (Composer, Suche, Tags), `status/public/app.js` (Reihenfolge der Abschnitte), `runbooks/public/
  app.js` (Durchlauf), `doku/public/app.js` (Kundenübersicht, Suche, Papierkorb, „Neuer Kunde"),
  `doku/public/index.html`.
- Bekannte Befunde aus dem Nutzerauftrag (Dashboard 15 gleichgewichtete Kacheln, kein
  Kundenkontext, Know-Überladung, 8 Ticket-Tabs, kleine Touch-Ziele, Backup-Heartbeat versteckt,
  Assistent mit falschem Beispiel) sind Ausgangspunkt — bestätige sie mit Zeilenangaben.

## Ergebnis (Wireframes als ASCII/Markdown-Tabellen, keine Bilder nötig)

1. **App-Shell**: Kopfzeile Desktop (Marke · Nav 7 Kernbereiche · Toolbox-Menü · Kundenchip ·
   Suche/Ctrl+K · Theme · Konto), Tablet, Mobil (Hamburger/Sheet, Chip unter Kopfzeile). Aktiver
   Bereich, Zustände (kein Kunde / Kunde aktiv / Kunde nicht im Modul). Kundenchip-Menü mit
   Schnellaktionen (Ticket anlegen, Geräte, Doku, Runbook starten, Monitoring, Zugangsdaten sofern
   berechtigt, Kunde wechseln/entfernen). Beschriftungen exakt (Deutsch).
2. **Command Palette**: Aufbau, Gruppen (Kunden, Tickets, Geräte, Doku, Runbooks, Wissen,
   Monitore, Aktionen, Module), Tastatur, Leer-/Lade-/Fehlerzustand, Beispiele wie im Auftrag.
3. **Dashboard = Operations Console**: Attention Queue (Spalten/Kartenfelder: Priorität, Kunde,
   Objekt, Problem, Alter, Auswirkung, Zuständig, Aktion), Zusammenfassung „n Systeme gesund",
   „Meine Arbeit", Zuletzt geöffnete Kunden, Kennzahlen, Favoriten, Modulgruppen (4 Gruppen aus dem
   Auftrag), Toolbox kompakt. Leerzustand („Nichts wartet") und Fehlerzustand (App nicht erreichbar).
4. **Kunden-Cockpit** (customers `#/kunden/:id`): Aufteilung Risiken/Tickets/Geräte/Alarme/Backup/
   Lizenzen/Runbooks/Änderungen/Techniker/Verträge/Timeline; welche Daten es heute schon gibt
   (Summary-Items je App) und welche neuen Endpunkte nötig sind.
5. **Know**: Standardsicht Suche+Ergebnisse, Erfassung sekundär (Achtung: 2026-09-14 wurde ein
   `<details>`-Einklappen vom Nutzer ausdrücklich zurückgenommen — schlage eine Lösung vor, die
   die Erfassung sichtbar, aber nicht dominant hält, z. B. schmale Zeile „Neuen Eintrag erfassen"
   mit Aufklappen zum vollen Composer, ohne den Composer zu verstecken, wenn der Nutzer gerade
   schreibt), Tag-Chips (häufige + „Weitere"), Filtergruppen, aktive Filter als Chips, gespeicherte
   Suchen, Treffer-Snippets, Verknüpfungen, veraltet-Kennzeichen, Hilfreich-Feedback.
6. **Tickets**: Tab-Reduktion (welche 8 gibt es, welche 4–5 bleiben, Rest unter „Verwaltung"),
   Filterleiste (Status/Kunde/Zuständig/Suche + „Weitere Filter"), gespeicherte Ansichten (6 aus
   dem Auftrag), Mobil-Karten, Spaltenwahl, Dichte; Ticketdetail-Aufteilung, Aktionshierarchie.
7. **Monitoring**: neue Reihenfolge (Störungen → betroffene Kunden → Backup/Heartbeat → Zertifikate/
   Domains → gesund zusammengefasst → Details), Alarmkarte-Felder (Alter, letzte erfolgreiche
   Prüfung, Abhängigkeiten, Wartungsfenster, Zuständig, Quittieren, Eskalation, Ticket).
8. **Runbook-Arbeitsmodus**: aktueller Schritt, vor/zurück, Fortschritt, Kunde/Objekt, Nachweis,
   Skip-Begründung, Auto-Save-Anzeige, Mobil „eine Aufgabe jetzt".
9. **Gemeinsame Zustandsmuster** (Abschnitt 18 des Auftrags): Liste mit Komponentennamen
   (bestehend in tokens.css oder neu) und Text-Vorgaben (Deutsch).
10. **Aktionshierarchie** (primär/sekundär/kritisch): Regeln + Beispiele je Modul.
11. **Priorisierung**: Was ist Phase A (zwingend), B, C — mit Aufwand S/M/L und Abhängigkeiten
    zur Shell/API.

Jeder Vorschlag mit Bezug auf vorhandene Komponenten (`.chip`, `.badge`, `.tabs`, `.data-table`,
`.dialog-card`, `.empty-state`, `.skeleton-*`, `.callout`, `.list-row`, `.facts`) — was neu
gebraucht wird, klar als „neu" markieren.
