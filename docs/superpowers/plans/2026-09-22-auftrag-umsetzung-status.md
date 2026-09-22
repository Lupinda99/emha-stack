# Auftrag Umsetzung: Monitoring (`status/`)

Lies zuerst: Rahmen, Vertrag (`docs/superpowers/specs/2026-09-22-ops-console-design.md` 1.1, 2.2,
2.3, 2.4, 2.5), UX-Konzept Abschnitt 7, 9, 10, Frontend-Befund 5–6 (Tabellen, Dialoge ohne role),
Architektur 1.3/Z5 und Wünsche 5–6 (`internal-checks`, Regex). Bericht:
`docs/plans/2026-09-22-umsetzung-status.md`. Memory-Hinweise: Port 25 vom VPS gesperrt, Domain-
Monitoring vorhanden (`emha-app-status`).

Dateihoheit: `status/*` außer `status/lib/customers-sync.js`, `status/lib/stack-events.js`.
Ports: status 4000, customers 4001, Dev-Proxy 8000+? → nimm 9000 (`--console 4001`).
Tests: `<node22> --test "test/*.test.js"`.

## Aufgaben (Priorität)

1. **Interne Endpunkte** (Vertrag 2.2): `GET /api/internal/attention` → Monitor down (critical),
   warn (warning), Backup-/Heartbeat-Ausfall (critical, `object.type:"backup"`), Zertifikat/Domain
   läuft in ≤ 14 Tagen ab (warning), ≤ 3 Tage (critical), offene manuelle Vorfälle (warning),
   Domain-Warnungen (Blacklist/E-Mail-Sicherheit) (warning). `customer` = zugeordneter Kunde
   (central_id) oder null (stackintern); `since` = Beginn des Zustands; `impact` aus Monitor-
   Beschreibung/Abhängigkeiten falls vorhanden; `owner` = Quittierer/Zuständiger; `action` =
   Monitor öffnen. Quittierte/unterdrückte Alarme → severity `info`, `problem` mit „(quittiert
   von …)". `GET /api/internal/search` → Monitore, Domains, Vorfälle. `summary` mit `kind`
   (`alarm` je aktivem Alarm, `backup` mit letztem Signal, `count`). Wunsch 5: `internal-checks.js`
   um customers, tickets, runbooks, emergency ergänzen. Fehlersemantik einheitlich (404).
2. **Deep-Links** (Z5): Regex `#/monitors?customer=(\d+)` ersetzen: uuid → `central_id`, Zahl →
   lokal; `?customer=` auch aus `location.search`; `summary`-URLs uuid. `stack:customer` setzt den
   Kundenfilter der Monitorliste.
3. **Übersicht neu geordnet** (UX 7): 1. Störungen und Warnungen als **Alarmkarten**
   (`.alert-card`: Titel mit Zeichen+Wort, Alter, letzte erfolgreiche Prüfung, Kunde, Abhängigkeiten
   falls Monitor eine `depends_on`-Angabe hat — sonst weglassen, nicht erfinden —, Wartungsfenster
   aktiv?, Zuständig, Aktionen Quittieren/Übernehmen/Eskalieren/Ticket anlegen), 2. betroffene
   Kunden (Gruppierung der Alarme je Kunde), 3. Backup & Heartbeat als eigener Abschnitt, 4.
   Zertifikate & Domains (bald ablaufend zuerst), 5. „n Dienste ohne Befund" zusammengefasst
   (aufklappbar), 6. Details (Stack-Dienste, Verfügbarkeit 7 Tage). Alarmgruppierung: gleiche Ursache
   (gleicher Host/Kunde, gleiches Zeitfenster ± 2 min) als eine Karte mit „n weitere".
4. **Datenmodell** (SQLite-Migration in `lib/db.js`, additiv): `alert_acks(monitor_id, acked_by,
   acked_at, note, until)`, Zuständigkeit `monitors.owner`, Eskalation (`escalated_at`,
   `escalated_to`), `last_ok_at` je Monitor (falls nicht vorhanden), `ticket_ref` (Ticket-Nummer/URL,
   manuelle Zuordnung). Routen: `POST /api/monitors/:id/ack|unack|assign|escalate|link-ticket`,
   Audit im vorhandenen Änderungslog. „Ticket anlegen" = Link `https://tickets.<d>/#/new?customer=
   <uuid>&title=<Monitorname>&source=monitoring` (tickets liest `title`/`source`; Vertrag mit dem
   Tickets-Agenten — Parameter genau so).
5. **A11y**: Dialoge `role="dialog" aria-modal="true"` + Fokusfalle (`window.stackDialog` aus
   `/shared/dialog.js`, falls vorhanden, sonst eigene 20 Zeilen), Tabellen `<caption>`/`scope`, Status
   nie nur Farbe (Zeichen ✕/!/✓ + Wort), Live-Region nur bei Zustandswechsel, Skip-Link,
   `<main id="main">`, `nav aria-label`, Shell-Einbindung laut Vertrag 2.5, mobile Tabs als Scroller,
   Tabellen mobil als Karten oder Spalten reduziert. Public-Statusseite (`/p/*`) unverändert.
6. **Assistent-Profil** `GET /api/assistant/profile`: „Monitoring-Assistent", Beispiele „Gruppiere die
   aktuellen Alarme nach Ursache", „Was ist die wahrscheinliche Ursache für <Monitor>?", „Welche
   Kunden sind von <Host> betroffen?", „Erstelle einen Ticketentwurf für den Backup-Ausfall". Ist
   kein Assistent-Backend in status vorhanden, nur das Profil liefern und `OPTIONS /api/assistant/
   interpret` NICHT beantworten (Widget bleibt aus) — im Bericht vermerken.
7. **Events** (Vertrag 2.3): sobald `status/lib/stack-events.js` existiert: `monitor.failed`,
   `monitor.recovered`, `backup.heartbeat.missed` aus der Prüfschleife (einmal je Zustandswechsel),
   `customer_id` = central_id des Monitors. Fehlt die Datei: optional laden, vermerken.
8. Tests für Endpunkte/Ack/Deep-Link; Playwright-Prüfung hell/dunkel/390/1366, Screenshots nach
   `docs/plans/qa/status/`. `docs/module/…` gibt es für status noch nicht → kurzes
   `docs/module/status.md` anlegen (Struktur wie tickets.md).
