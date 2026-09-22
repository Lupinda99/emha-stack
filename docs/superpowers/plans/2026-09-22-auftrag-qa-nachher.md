# Auftrag: QA/Regression — Nachher-Prüfung (lokal + Staging-Routing)

Rahmen: `docs/superpowers/plans/2026-09-22-ops-console-agent-rahmen.md`; Vertrag
`docs/superpowers/specs/2026-09-22-ops-console-design.md`; Vorher-Baseline
`docs/plans/2026-09-22-qa-baseline.md` (+ `docs/plans/qa/vorher/`). Bericht:
`docs/plans/2026-09-22-qa-nachher.md`, Screenshots `docs/plans/qa/nachher/` (gleiche Dateinamen wie
vorher, plus neue Ansichten). Nichts am Code ändern; Befunde mit Datei/Zeile und Repro.

**Browser:** Playwright-MCP ist in dieser Sitzung nicht verbunden; die Umsetzungs-Agenten haben
erfolgreich einen eigenen Playwright-Lauf über eine lokal gecachte Chromium-Revision benutzt
(siehe `docs/plans/2026-09-22-umsetzung-tickets.md`, Abschnitt QA, und `…-umsetzung-know.md`) —
denselben Weg nehmen (kleines Node-Skript im Scratchpad, `require("playwright")` aus einem
vorhandenen node_modules, z. B. `C:\Users\User\sites\_starter\site\node_modules` oder das der
Playwright-MCP-Installation; kein `npm install`).

**Lokaler Stack (Node 22 aus dem Rahmen, Ports 5000–5010 / Proxys 9500–9510):** customers (5000,
`CONSOLE_PROXY_SECRET=dev-secret`, `INTERNAL_SECRET=dev-secret`), tickets (5001), status (5002),
runbooks (5003, falls better-sqlite3 lädt — sonst vermerken), jeweils mit
`CUSTOMERS_URL=http://127.0.0.1:5000`, `CUSTOMERS_INTERNAL_SECRET=dev-secret`, Datenverzeichnisse im
Scratchpad, Demo-Seeds (`node seed-demo.js`). Dev-Proxy je App:
`node scripts/dev/dev-proxy.js --app <app> --upstream <port> --port <9500+n> --console 5000`.
Dashboard: gerenderte Kopie von `dashboard/index.html` (Platzhalter `{{env "DOMAIN" | html}}` →
`localhost:9505` usw., `{{html (placeholder …)}}` → Beispielwerte) über einen statischen Server
hinter dem Dev-Proxy (`--app dashboard --console 5000`). know/doku: Mock-Server wie der Know-Agent
(nur Sichtprüfung), doku ohne Postgres nur Code-Prüfung.

## Prüfliste (jede Zeile mit Ergebnis: ✓ / ✕ + Beleg)

1. **Shell auf jeder lokal laufenden App**: Skip-Link (erstes Element, sichtbar bei Fokus, springt
   in `<main>`), Hauptnavigation mit `aria-current` auf dem aktiven Bereich, Toolbox-Menü, Kundenchip
   (kein Kunde → „Kunde wählen"; Kunde setzen über Palette → Chip auf **allen** Apps gleich, weil
   Prefs serverseitig), Chip-Menü-Aktionen zeigen auf `?customer=<uuid>`-Ziele, „Kunde entfernen",
   Ctrl+K öffnet Palette (Fokus im Eingabefeld, ↑↓/Enter/Escape, Fokus zurück auf den Öffner),
   Suche liefert Gruppen aus customers/tickets/status; degradierte Module als gedämpfte Zeile;
   mobile Sheet bei 390 px (Hamburger, Fokusfalle, Escape). Session-Ablauf-Simulation: Proxy stoppt
   → Shell zeigt keine Fehlermeldung, kein Reload-Loop.
2. **Dashboard**: Attention Queue mit echten Einträgen (tickets SLA/unzugewiesen, status down/
   Heartbeat), Sortierung critical→warning→info, „Meine Arbeit", Kundenkontext-Filter, degradiert
   (eine App stoppen → Banner „<Modul> nicht erreichbar", Queue bleibt), leer, Modulgruppen,
   Toolbox-Chips, keine HTML-Einschleusung (Ticket mit Titel `<img src=x onerror=alert(1)>` anlegen →
   Text). Vorher/Nachher-Screenshot.
3. **Kunden-Cockpit** (customers `#/kunden/<id>`): typisierte Kacheln, Risiken-Callout, Timeline
   (Events aus tickets/status kommen an? → Ticket anlegen, Monitor down simulieren, nach ≤ 30 s
   sichtbar), `#/abgleich` mit Befunden, `#/verwaltung`-Äquivalent.
4. **Tickets**: 4+1 Reiter (Verwaltung mit Pillen, alte Hashes), Filterleiste + Weitere Filter +
   Chips + 6 Ansichten (jede liefert plausible Treffer), Tabelle (caption/scope, `.row-link`,
   Strg-Klick öffnet neuen Tab), Spaltenwahl, Dichte, Mobil-Karten bei 390, Ticketakte (Lösen primär,
   ⋯-Menü, Merge-Vorschau, Auto-Save-Anzeige, Kommentarentwurf nach Reload), `#/new?customer=&title=
   &source=monitoring`, Deep-Link `?customer=<uuid>` aus Query und Hash, Assistent-Profil-Route.
5. **Status**: Reihenfolge, Alarmkarten mit Quittieren/Übernehmen/Eskalieren/Ticket, Backup-
   Abschnitt, „n Dienste ohne Befund" aufklappbar, Deep-Link uuid, Dialoge (Fokus), Mobil.
6. **Runbooks**: Arbeitsmodus `#/runs/:id/step/:n` (Tastatur, Auto-Save, Skip mit Begründung, Mobil-
   Standard), `#/runs/new?customer=`.
7. **Know (Mock)**: Composer-Zeile/Umschalten, bleibt offen beim Tippen, Filter-Chips, Weitere Tags,
   `?title=&fromTicket=` öffnet Composer.
8. **Themes/Breakpoints**: jede Ansicht hell + dunkel, 390/768/1366; kein horizontaler Überlauf
   (`scrollWidth <= innerWidth`), Touch-Ziele ≥ 44 px (chip inkl. ::before, tab-btn, Brand-Link,
   know tag-chip), Kontrast Badges (axe-core falls in node_modules erreichbar), Konsole ohne Fehler
   (den Vorher-Fehler „Unexpected token '{'" gezielt suchen: welche Datei/Zeile?).
9. **Berechtigungen**: Dev-Proxy mit `DEV_GROUPS=tool-tickets` (ohne admins) → Nav zeigt nur
   erlaubte Module, `/api/console/attention` enthält keine status-Einträge und status wird laut
   customers-Log nicht angefragt; `DEV_GROUPS=admins` → alles.
10. **Große Datenmenge**: 300 Tickets per Seed/Schleife → Liste/Filter/Queue bleiben bedienbar,
    `/api/console/attention` < 1 s (Cache).
11. **Staging-Routing** (ohne Login, nur Erreichbarkeit): der Orchestrator liefert dir eine Liste
    `curl`-Ergebnisse; du prüfst nichts per SSH.

Am Ende: Tabelle Vorher/Nachher (Tabs, Spalten, Touch-Ziele, Skip-Link, caption/scope, Konsole),
Liste der Screenshots, Regressionen (P1/P2/P3) mit Repro, alle eigenen Prozesse per PID beenden.
