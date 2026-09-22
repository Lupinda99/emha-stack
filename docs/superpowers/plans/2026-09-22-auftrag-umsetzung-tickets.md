# Auftrag Umsetzung: Service Desk (`tickets/`)

Lies zuerst: Rahmen, Vertrag (`docs/superpowers/specs/2026-09-22-ops-console-design.md`, 1.1, 2.2,
2.3, 2.4, 2.5), UX-Konzept Abschnitt 6, 9, 10 (`docs/plans/2026-09-22-ux-konzept.md`),
Frontend-Befund Abschnitte 4–6 (Tabellen-Diff, Dialoge), Architektur 1.3/Z5 (Deep-Links),
Sicherheitsbericht Abschnitt 4 (tickets-Zeilen). Bericht: `docs/plans/2026-09-22-umsetzung-tickets.md`.

Dateihoheit: `tickets/*` außer `tickets/lib/customers-sync.js` und `tickets/lib/stack-events.js`
(Kopien, legt der Customers-Agent). Ports: tickets 3900, customers (für Sync/Tests) 3901,
Dev-Proxy 8900 (`--console 3901`). Tests: `<node22> --test "test/*.test.js"` (212 bestehende müssen
grün bleiben).

## Aufgaben (Priorität)

1. **Interne Endpunkte** (Vertrag 2.2, gleiche Auth wie `summary`, Aufrufer-Header
   `X-Console-Actor/-Groups` lesen, aber tickets hat keine feinere Sichtbarkeit → nur loggen):
   `GET /api/internal/attention` → Items: SLA verletzt (critical), SLA in < 2 h (warning), nicht
   zugewiesen und älter 1 h (warning), wartet auf Kunde > 3 Tage (info), heute fällig (info).
   Felder laut Schema; `owner` = zugewiesener Nutzername; `action` = Ticket öffnen; `since` =
   Erstell-/Fälligkeitszeit; URLs absolut mit `?customer=<centralId>`. `GET /api/internal/search`
   → Tickets (Nummer/Titel/Melder, `type:"ticket"`), Verträge (`type:"contract"`), limit ≤ 20.
   `summary` erweitern: Items mit `kind` (`ticket` je offenes Ticket bis 5, `count`, `contract` mit
   Restkontingent). Fehlersemantik: falsches Secret 404, unbekannter Kunde 404. Tests.
2. **Deep-Links** (Z5): `?customer=<uuid>` aus `location.search` UND aus dem Hash-Query
   akzeptieren; uuid → lokale Kunde über `central_id` (Kundenliste liefert `central_id` bereits?
   sonst `GET /api/customers/by-central/:id` ergänzen); Zahl → lokal (Kompatibilität).
   `#/new?customer=<uuid>` öffnet das Anlegen-Formular mit vorbelegtem Kunden. `summary`-URLs
   liefern uuid. Auf `stack:customer`-Ereignis: Kundenfilter der Liste setzen (nicht neu laden, wenn
   gleich).
3. **Tabs**: sichtbar Übersicht, Tickets, Board, Verträge; „Verwaltung" als Sammelreiter mit
   Pillen-Unternavigation (`.tabs.is-pills`): Kunden, Leistungsnachweis, Berichte, Einstellungen
   (bisheriger Admin-Bereich; nur für Admins sichtbar, sonst Pillen ohne Einstellungen). Alte
   Hash-Routen (`#/customers`, `#/report`, `#/stats`, `#/admin`) bleiben gültig (Weiterleitung auf
   den Sammelreiter). Mobil < 640 px: Tab-Leiste als horizontaler Scroller mit sichtbarem Rand oder
   `<select>` (Auswahlmenü) — eine Lösung, konsistent.
4. **Filterleiste**: Status, Kunde, Zuständig, Suche sichtbar; „Weitere Filter" (Priorität, Tag,
   Kategorie, Vertrag, Quelle, Zeitraum, Sortierung, Richtung) als aufklappbares Panel
   (`aria-expanded`, `.filterbar`); aktive weitere Filter als entfernbare Chips; „Zurücksetzen".
   **Gespeicherte Ansichten** als Chip-Reihe über der Leiste: Meine offenen, Nicht zugewiesen, SLA
   kritisch, Wartet auf Kunde, Heute fällig, Gelöst aber nicht abgerechnet (Definition aus
   vorhandenen Feldern; „nicht abgerechnet" = gelöst + Zeitbuchungen ohne Rechnungsexport-Marke,
   falls es die gibt, sonst gelöst + offene Zeit). Eigene Ansichten speichern (Name + Filter) über
   `PUT /api/console/prefs savedFilters.tickets` (same-origin `/api/console/…`; wenn 404 →
   localStorage-Fallback mit Hinweis).
5. **Tabelle** (Frontend-Befund 5): `<caption class="sr-only">`, `scope="col"`, erste Zelle nativer
   Link (`.row-link`), Zeilenklick delegiert, `tabindex` auf `<tr>` entfällt; Spaltenwahl (Menü
   mit Checkboxen, Kernspalten fest, Auswahl in Prefs/localStorage), Dichte „Komfortabel/Kompakt"
   (`.data-table.is-compact`), Mobil < 640 px Kartenliste (Nr./Titel/Kunde/Status/Priorität/SLA-Rest)
   statt 9 Spalten. Bulk-Bar: vor Massenaktion „n Tickets betroffen" im Bestätigungsdialog.
6. **Ticketdetail**: Kopf mit Kunde (Link Kundenakte), Gerät, Vertrag/Kontingent, SLA-Rest
   zusammengeführt (`.facts`); primäre Aktion „Lösen" (`.btn-primary`, solange offen), sekundär
   Zeit messen/Beobachten/Bearbeiten (`.btn-ghost`), kritisch Zusammenführen/Löschen in ein
   „⋯"-Menü mit Trennlinie und Bestätigungsdialog (Objekt + Auswirkung). Auto-Save-Anzeige
   (`.autosave-status`) an Statusänderungen/Notizen; Kommentarentwurf in localStorage je Ticket
   (Wiederherstellung mit Hinweis); Trennung „Technische Aktivität" (intern, Zeit, Statuswechsel) vs.
   „Kundenkommunikation" (Kommentare an Melder) als zwei Tabs oder Filter im Verlauf; Karte
   „Passendes Wissen" (bestehende know-Vorschläge) + „Runbook empfehlen" (Link zu runbooks mit
   `?customer=`); Aktion „Aus Ticket dokumentieren" → Link zu know mit vorbelegtem Titel/Kunde
   (`https://know.<d>/?customer=<uuid>&title=…&fromTicket=<nr>` — know liest `title`/`fromTicket`
   beim Öffnen des Composers; Vertrag mit dem Know-Agenten: Parameter genau so).
7. **Assistent-Profil** `GET /api/assistant/profile` (Vertrag 2.4): Titel „Service-Desk-Assistent",
   Beispiele „Fasse Ticket T-1003 zusammen", „Formuliere eine Antwort an den Kunden zu T-1003",
   „Ähnliche Tickets zu ‚Drucker druckt nicht'", „Welches Runbook passt zu T-1003?", „Bereite einen
   Wissenseintrag aus T-1003 vor"; `capabilities` mit `risk`. Bestehenden Assistent-Backend
   (`/api/assistant/interpret`) an das Profil anpassen: Systemanweisung je Fähigkeit, nur lesende
   Vorschläge automatisch, schreibende (Status/Antwort senden) als Vorschlag mit Bestätigung, Audit
   `X-Via-Assistant`. Keine Kundendaten außerhalb des Tickets an die API senden.
8. **Events** (Vertrag 2.3): sobald `tickets/lib/stack-events.js` existiert (Customers-Agent legt es
   an; ggf. am Ende noch einmal prüfen): Outbox-Tabelle über `sqliteOutbox(db)`, Emit von
   `ticket.created`, `ticket.closed`, `ticket.sla_at_risk` (aus dem SLA-Job, einmal je Ticket),
   `customer_id` = central_id, `data` ohne Beschreibungstexte (nur Nummer, Titel gekürzt 120,
   Priorität, Status). `CUSTOMERS_URL`/`CUSTOMERS_INTERNAL_SECRET` sind vorhanden. Fehlt die Datei
   beim Abschluss: Emitter-Code hinter `try { require("./lib/stack-events") } catch {}` optional
   laden und im Bericht vermerken.
9. **Sicherheit/Aktionen** (Sicherheitsbericht 4): Ticket/Zeit löschen → Bestätigung mit Objekt,
   Audit-Eintrag im Verlauf; Massenaktion mit Obergrenze (z. B. 200) und „n betroffen"; Merge mit
   Vorschau. `index.html`: Shell-Einbindung laut Vertrag 2.5, Skip-Link, `<main id="main">`, `nav
   aria-label`. Hart codierte Farben `styles.css:183,199,303` → Tokens/Alias.
10. Prüfen mit Playwright-MCP: hell/dunkel, 390/768/1366, Tastatur, Tabelle/Karten, Screenshots
    nach `docs/plans/qa/tickets/`. `docs/module/tickets.md` aktualisieren (Ansichten, Filter,
    Endpunkte, Events).
