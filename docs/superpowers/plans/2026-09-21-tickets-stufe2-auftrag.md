# Auftrag: tickets — Ausbaustufe 2 (2026-09-21)

Erweiterung von `tickets/` (Service Desk) im lokalen Klon `C:\Users\User\emha-stack` um die
Punkte aus `docs/plans/2026-09-21-funktionsparitaet-checkliste.md` (Abschnitt tickets), die nach
Stufe 1 (Tags, Kategorien, Vorlagen, Checklisten, Anhänge, IMAP-Eingang, Antworten per Mail,
Beobachter, Verwaltung) noch fehlen. Zuständigkeit: `tickets/` und `docs/module/tickets.md`.
Keine Commits. Bestehende Tests bleiben grün; Schemaänderungen nur additiv über `migrate()`.

Vorher lesen: den gesamten aktuellen Stand von `tickets/` (server.js, lib/*, public/*, test/*),
`docs/superpowers/plans/2026-09-21-neue-module-agent-rahmen.md`, `~/.claude/CLAUDE.md`,
`shared/design.html`, `docs/superpowers/specs/2026-09-21-kundenstamm-design.md` (Kunden werden
weiterhin über `customer_id` referenziert; die Umstellung auf den Kundenstamm macht ein anderer
Agent — Kundenlogik nicht anfassen).

## Umfang (jede Stufe mit Tests)

1. **Board-Ansicht (Kanban)**: Reiter „Board", Spalten je Status, Karten (Nummer, Titel, Kunde,
   Priorität als Wort, Zuständiger, SLA-Rest), Verschieben per Drag & Drop UND per Tastatur
   (Karte fokussieren, Pfeil links/rechts + Enter, Menü „Verschieben nach …"), Filter wie in der
   Liste, Spaltenzähler.
2. **Massenaktionen** in der Liste: Auswahl-Checkboxen (≥ 24 px), Aktionsleiste (Status,
   Zuständiger, Priorität, Tag hinzufügen/entfernen, Kunde) → ein `POST /api/tickets/bulk`
   (Transaktion, Verlaufseintrag je Ticket, max. 200 Tickets).
3. **Verknüpfen und Zusammenführen**: `ticket_links(a_id, b_id, kind 'bezug'|'duplikat'|'blockiert')`,
   Zusammenführen (Quelle bekommt Status geschlossen + Verlaufseintrag + Link „duplikat",
   Kommentare/Zeiten/Anhänge werden in das Ziel übernommen, Melder als Beobachter), Anzeige im
   Detail.
4. **Wiederkehrende Tickets**: `recurring_tickets(id, title, description, customer_id, contract_id,
   priority, category, assignee, tags_json, checklist_json, interval 'woechentlich'|'monatlich'|
   'quartal'|'jaehrlich', weekday/day_of_month, next_run_at, active, last_ticket_id)`, Minutenjob
   (unref) erzeugt fällige Tickets (Verlaufseintrag „aus Wartungsplan"), Reiter in der Verwaltung.
5. **Timer**: Start/Stop je Nutzer und Ticket (`time_timers(username PK, ticket_id, started_at)`),
   Anzeige laufend im Kopf (mm:ss, aria-live höflich alle 60 s), Stop → Zeiteintrag-Dialog mit
   vorgefüllten Minuten.
6. **Berichte-Reiter**: Tickets je Kunde und Monat, Durchlaufzeit (Median), SLA-Quote
   (Reaktion/Lösung eingehalten in %), Auslastung je Techniker (Minuten, abrechenbar/nicht),
   Top-Kategorien; Zeitraumfilter; CSV je Tabelle; Zahlen immer mit Wort. Reine Berechnung in
   `lib/reports.js` (testbar).
7. **Leistungsnachweis als PDF** (pdfkit, DejaVu wie in status/labels: prüfen wie die es tun;
   Kopf mit `BRAND_NAME`, Kunde, Zeitraum; Tabelle; Summen; Seitenzahlen) und
   **Rechnungsexport** als CSV (Positionen je Vertrag/Ticket: Datum, Beschreibung, Minuten,
   Stunden, Stundensatz aus Vertrag, Betrag; Sammelzeile je Vertrag) — `?format=pdf|invoice-csv`.
8. **Statuslink für Melder**: `tickets.public_token` (24 Byte base64url, Migration); öffentliche
   Seite `/t/<token>` (Rate-Limit 60/min) zeigt Nummer, Titel, Status als Wort, öffentliche
   Kommentare, „Antwort schreiben"-Formular (Honeypot, wird öffentlicher Kommentar mit Quelle
   `formular`) — Link steht in der Bestätigungsmail. Dateien `public/status.html/.js/.css`.
   PUBLIC PATHS oben in server.js ergänzen (`/t/*`, `/status.css`, `/status.js`); der Orchestrator
   passt Caddy an.
9. **Ticket ↔ Gerät**: Feld `device_ref_json` am Ticket (`{app:"doku", customerCentralId, deviceId,
   name}`), Auswahl-Dialog holt Geräte über `GET ${CUSTOMERS_URL-ähnlich}` … NEIN: über doku:
   `GET http://doku:3000/api/internal/customers/<centralId>/devices` mit Header
   `X-Internal-Auth: CUSTOMERS_INTERNAL_SECRET` (Env). Da tickets heute noch keine
   `central_id` kennt, den Aufruf in `lib/doku-devices.js` kapseln und die Kunden-ID als Parameter
   nehmen; UI zeigt den Baustein nur, wenn der Kunde eine `central_id` hat (Spalte darf fehlen →
   dann ausgeblendet). Test mit gemocktem fetch.
10. **KB-Vorschläge**: im Ticketdetail Kasten „Passende Wissenseinträge" aus know:
    `GET http://know:3000/api/internal/search?q=<Titel>` (gleicher Header), max 5 Treffer mit
    Link; know liefert das erst nach seiner Integration — bis dahin Kasten ausgeblendet bei 404.
    In `lib/know-search.js` kapseln, Test mit gemocktem fetch.
11. **Automatisierungsregeln** (Verwaltung): `automations(id, name, trigger 'anlage'|'inaktiv',
    conditions_json {customerId?, category?, priority?, source?, days?}, actions_json
    {assignee?, priority?, addTags?, comment?}, active)`; Trigger „anlage" läuft synchron beim
    Anlegen (auch per Formular/Mail), „inaktiv" im Minutenjob (Ticket ohne Änderung seit n Tagen
    → Aktion + Benachrichtigung an Zuständigen). Reine Auswertung in `lib/automations.js`.
12. **Assistent**: `POST /api/assistant/interpret` nach dem Muster in `doku/server.js` (suche
    dort nach `/api/assistant/interpret` und `shared/assistant-widget.js`: propose-then-confirm,
    Antwortform mit `proposal`/`confirmToken`), Aktionen: Ticket anlegen (Kunde, Titel,
    Priorität), Status setzen, Zeit erfassen, Ticket suchen. Ohne `ANTHROPIC_API_KEY` → 503 mit
    Meldung (Muster know/doku); der Orchestrator reicht den Schlüssel in Compose durch.
13. Doku: `docs/module/tickets.md` fortschreiben.

Tests ≥ 35 neu (Board-Verschiebung = PATCH status, Bulk inkl. Limit/Transaktion,
Merge-Übernahmen, Wartungsplan-Fälligkeiten (Zeit gemockt), Timer, Berichte-Berechnungen,
PDF-Bytes/CSV-Positionen, Statuslink (Token, 404, Antwort, Honeypot, Rate-Limit), Geräte-/KB-
Aufrufe mit gemocktem fetch, Automationen (anlage/inaktiv), Assistent mit gemocktem Modell).

Lokal: portables Node 22 im Scratchpad (`node-v22.19.0-win-x64\node.exe` oder `node22\node.exe`
unter `C:\Users\User\AppData\Local\Temp\claude\C--Users-User\62841d8c-cb3b-4750-a9f4-2abf93cf0d03\scratchpad\`),
`--test "test/*.test.js"`, Browser-Prüfung hell/dunkel über `scripts/dev/dev-proxy.js`
(Ports 3220/8220). Abgabe nach Rahmen §8, inkl. neuer Umgebungsvariablen und öffentlicher Pfade.
