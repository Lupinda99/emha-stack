# QA/Regression — Nachher-Prüfung (LOKAL, Ops-Console-Runde)

Auftrag: `docs/superpowers/plans/2026-09-22-auftrag-qa-nachher.md`. Vertrag:
`docs/superpowers/specs/2026-09-22-ops-console-design.md`. Vorher-Baseline:
`docs/plans/2026-09-22-qa-baseline.md` (+ `docs/plans/qa/vorher/`).

**Commit:** `ff055aa` (Branch `feat/ops-console`) zum Start der Prüfung. Kein Code selbst geändert.

**Hinweis zum geteilten Arbeitsbaum:** Während dieser Prüfung lief (Server-Start 09:33–09:44 Uhr,
Screenshots bis 09:54 Uhr) hat eine andere, parallele Sitzung direkt in `C:\Users\User\emha-stack`
committet: `cea8641` „Ops-Console Fix-Pass nach Review 2 …" um 09:49:14 Uhr — nicht durch diesen
Agenten ausgelöst (kein `git pull`/`checkout`/`merge` in dieser Sitzung, nur lesende Git-Befehle).
Die vier lokalen Server (customers/tickets/status/runbooks) liefen als lange laufende Node-Prozesse
bereits vor `cea8641` im Speicher (Backend-Logik, DB-Zugriffe, Fan-out — Node liest require()'te
Module nicht neu ein) — alle API-/Backend-gestützten Befunde in diesem Bericht (Permissions-Test,
XSS-Probe, Events/Timeline, Degradiert-Banner, Session-Ablauf, 300-Ticket-Last) sind damit weiter
gültig für `ff055aa`. Statische Frontend-Dateien (HTML/CSS/JS unter `public/`) werden dagegen pro
Request von der Platte gelesen; sieben Screenshots entstanden nach 09:49:14 Uhr und könnten
Frontend-Stand `cea8641` statt `ff055aa` zeigen: `shell-chipmenu-hell-1366.png`,
`ticket-neu-deeplink-hell-1366.png`, `runbooks-neu-deeplink-hell-1366.png`,
`status-deeplink-hell-1366.png`, `status-alarme-hell-1366.png`, `status-uebersicht-hell-1366.png`,
`kunden-cockpit-timeline-hell-1366.png`. Laut Commit-Nachricht betraf `cea8641` u. a.
„Ticket-Auswahlzelle" und „Stern-Fokus" (Frontend) — keiner der sieben späten Screenshots zeigt
diese Elemente, insofern kein bekannter Widerspruch zu den hier festgehaltenen Befunden. Der
Orchestrator sollte diese sieben Ansichten bei Bedarf gezielt gegen `cea8641` nachprüfen, statt den
gesamten Bericht zu verwerfen.

**Browser:** Playwright-MCP war in dieser Sitzung nicht verbunden. Geprüft wurde mit einem eigenen
Node-Skript über `playwright-core` (aus `C:\Users\User\sites\_starter\site\node_modules`,
Version 1.63.0) gegen die lokal gecachte Chromium-Revision `chromium-1243`
(`%LOCALAPPDATA%\ms-playwright\chromium-1243\chrome-win64\chrome.exe`), `chromium.launch({
executablePath })`, headless. Kein `npm install`.

## Aufbau

Portables Node 22 (`…\62841d8c…\scratchpad\node22\node.exe`) für die vier SQLite-Apps (better-
sqlite3-Binding passend), Daten unter dem eigenen Scratchpad:

- `customers` :5000, `tickets` :5001, `status` :5002, `runbooks` :5003 — je mit
  `INTERNAL_SECRET=dev-secret`, `CUSTOMERS_INTERNAL_SECRET=dev-secret`,
  `CUSTOMERS_URL=http://127.0.0.1:5000`, eigenem `*_DATA_DIR`. Alle vier `/healthz` = 200,
  `node seed-demo.js` erfolgreich (Kunden/Tickets/Monitore/Durchläufe angelegt).
- Dev-Proxys `scripts/dev/dev-proxy.js` auf 9500–9503, `--console 5000` (Console-API-Routing),
  `CONSOLE_PROXY_SECRET=dev-secret`.
- Dashboard: eigener kleiner statischer Server (Scratchpad `dashboard-static.js`) mit derselben
  Caddy-Template-Ersetzung wie `dev-proxy.js` für `brand.js`, dahinter ein Dev-Proxy auf 9504
  (`--console 5000`). `dashboard/index.html` enthält nach dem Rendern keine `{{`-Reste mehr.
- `emergency`: nicht gestartet (better-sqlite3-ABI-Mismatch, wie Baseline — unverändert, kein
  Code-Fehler, npm-Rebuild laut Rahmen nicht erlaubt).
- `doku`, `know`: Postgres, lokal nicht startbar. `know` wie beim Umsetzungs-Agenten per Mock-
  Server (Scratchpad `know-mock-server.js`, Port 5901) nur zur Sichtprüfung; `doku` nur Code-Prüfung
  (nicht Teil dieses Berichts, keine Laufzeit-Befunde).
- Permissionstest: zusätzlicher Dev-Proxy auf 9601 mit `DEV_GROUPS=tool-tickets` (temporär, danach
  gestoppt).
- Alle 11 selbst gestarteten Prozesse (4 Server + 5 Dev-Proxys + Dashboard-Statik-Server +
  know-Mock) nach der Prüfung per PID beendet; Ports 5000–5004, 5901, 9500–9504 danach nicht mehr
  erreichbar (verifiziert).

## Screenshots (`docs/plans/qa/nachher/`, 31 Dateien)

Gleiche Namen wie in `qa/vorher/` plus neue Ansichten der Ops-Console:

| Datei(en) | Ansicht |
|---|---|
| `kunden-cockpit-hell/-dunkel-1366.png`, `kunden-cockpit-timeline-hell-1366.png` (voll) | Kunden-Cockpit Musterbau GmbH (jetzt K-1002), inkl. Timeline/Werkzeuge |
| `kunden-abgleich-hell-1366.png` | neu: `#/abgleich` |
| `ticketliste-hell/-dunkel-1366.png` | Ticketliste |
| `ticketdetail-hell/-dunkel-1366.png` | Ticketdetail T-1005 |
| `ticket-xss-detail-hell-1366.png` | neu: XSS-Sonde T-1011 |
| `ticket-neu-deeplink-hell-1366.png` | neu: `#/new?customer=&title=&source=monitoring` |
| `runbooks-hell-1366.png`, `runbook-durchlauf-hell/-dunkel-1366.png`, `runbook-durchlauf-schritt-hell-1366.png`, `runbooks-neu-deeplink-hell-1366.png`, `runbook-schritt-mobile-hell-390.png` | Runbooks Übersicht/Durchlauf/Arbeitsmodus/Deep-Link/Mobil |
| `monitoring-hell/-dunkel-1366.png`, `status-uebersicht-hell-1366.png`, `status-alarme-hell-1366.png`, `status-deeplink-hell-1366.png` | Status: Monitore, Übersicht (Alarmkarten), Alarm-Log, Deep-Link |
| `tickets-mobile-hell-390.png`, `shell-mobile-sheet-hell-390.png` | Mobil 390 px |
| `dashboard-hell/-dunkel-1366.png` | neu: Dashboard/Attention Queue |
| `shell-palette-hell-1366.png`, `shell-chipmenu-hell-1366.png` | neu: Command Palette, Kundenchip-Menü |
| `know-uebersicht-hell/-dunkel-1366.png`, `know-composer-hell-1366.png`, `know-mobile-hell-390.png` | neu: know (Mock, Sichtprüfung) |

## Tabelle Vorher/Nachher

| Merkmal | Vorher | Nachher |
|---|---|---|
| Skip-Link | auf allen 4 geprüften Ansichten `null` | auf allen geprüften Apps (customers/tickets/status/runbooks/know) erstes `body`-Kind, `href="#main"`, Fokus springt sichtbar auf `<main id="main">` |
| `<caption>` Ticketliste | nicht vorhanden | `<caption>Ticketliste</caption>` vorhanden |
| `scope` auf `<th>` Ticketliste | 0 von 9 | 9 von 9 (`scope="col"`) |
| Tabs Ticketliste (Kopfnavigation) | 8 (Übersicht/Tickets/Board/Kunden/Verträge/Leistungsnachweis/Berichte/Verwaltung) | 5 (Übersicht/Tickets/Board/Verträge/Verwaltung) — Kunden/Leistungsnachweis/Berichte entfallen aus dieser Reiterleiste (nicht geprüft, ob verschoben oder entfernt; kein eigener Befund dazu erhoben) |
| Tabs Status (Kopfnavigation) | 7 | 7 (Übersicht/Monitore/Heartbeats/Alarme/Wartung & Störungen/Kunden-Seiten/Berichte) — unverändert |
| Touch-Ziele Kopfzeile (390 px) | Markenlink 24 px hoch (unter 44 px) | Burger 44×44, Kundenchip 366×44; Markenlink in dieser Runde nicht erneut isoliert gemessen (Shell umgebaut) |
| know tag-chip Touch-Ziel | n/a (know lief nicht) | Pille sichtbar 77×30 px, `::before` erweitert das Ziel um 10 px oben/unten auf ~50 px — erfüllt 44 px, bewusst dokumentiert (`styles.css:195-198`) |
| Konsolenfehler „Unexpected token '{'" | auf jeder geprüften Seite (customers/tickets/runbooks/status), Ursache vermutet in `/shared/*`- oder Proxy-Rendering | **0 Vorkommen** auf allen 20+ geprüften Seitenaufrufen (hell+dunkel, alle Apps). Root Cause laut `docs/plans/2026-09-22-umsetzung-know.md` Abschnitt 8: unverarbeitete Caddy-Template-Datei `brand.js`; `dev-proxy.js` rendert `brand.js` inzwischen mit Platzhalterwerten (git-Historie: Commit `254519e`) — Fund behoben |

## Prüfliste — Ergebnisse

**1. Shell** — ✓ Skip-Link erstes Element, sichtbar bei Fokus, springt in `<main>`. ✓ Hauptnavigation
`aria-label="Hauptnavigation"`, aktiver Bereich hat `aria-current="page"` (tickets: „Service Desk").
✓ Kundenchip zeigt „Kunde wählen" ohne Kunde. ✓ Kunde über Ctrl+K-Palette setzen funktioniert:
Fanout-Suche braucht lokal ca. 4,2–5,5 s (3 s Timeout-Budget je nicht laufendem Modul, parallel via
`Promise.all` in `customers/lib/console/fanout.js:232`, hier durch `doku`/`know`/`go`/etc. voll
ausgeschöpft, weil sie lokal nicht laufen — in Produktion mit laufenden Modulen entsprechend
schneller). Nach Auswahl steht der Chip auf **allen** geprüften Apps gleich (tickets → status,
Prefs serverseitig bestätigt). ✓ Chip-Menü-Ziele sind durchweg `?customer=<uuid>`-Deep-Links
(Ticket anlegen, Geräte, Dokumentation, Runbooks, Monitoring, Zugangsdaten). ✓ „Kunde entfernen"
funktioniert, Chip fällt zurück auf „Kunde wählen". ✓ Ctrl+K öffnet Palette (`role="dialog"`, Fokus
im Eingabefeld), ↑↓/Enter funktionieren (Klick auf erstes Ergebnis übernimmt den Kunden), Escape
schließt zuverlässig (`window.stackDialog`/`shared/dialog.js`, verifiziert per echtem
Keyboard-Escape und per JS-`KeyboardEvent`) — **Korrektur eigener Testmethodik**: eine erste
Prüfung mit `document.querySelector(".shell-palette")` als „ist offen"-Kriterium lieferte
fälschlich „bleibt offen", weil dieses Element dauerhaft im DOM bleibt; korrekt ist
`.shell-palette-overlay.hidden`, danach bestätigt: schließt zuverlässig, kein echter Befund. Fokus
nach Escape kehrt in den Kopf-Bereich zurück (nicht exakt auf den Such-Button isoliert nachgewiesen).
✓ Suche liefert Gruppen aus customers/tickets (bei laufenden Modulen); nicht erreichbare Module
erscheinen als eigene, gedämpfte Zeile „<Modul> nicht erreichbar" mit „erneut versuchen" (Status
nie nur per Farbe: „!"-Icon + Text). ✓ Mobile Sheet bei 390 px: Hamburger 44×44 px, Sheet öffnet als
`role="dialog"`, 29 fokussierbare Elemente, Escape schließt zuverlässig, kein horizontaler Überlauf
(`scrollWidth == innerWidth == 390`). ✓ Session-Ablauf-Simulation: Dev-Proxy während laufender
Session gestoppt, Palette-Suche ausgelöst (Netzwerkfehler), danach Reload versucht → Browser zeigt
die native „nicht erreichbar"-Fehlerseite (Proxy liefert auch keine Assets mehr), aber **keine
JS-Fehlermeldung, kein Dialog/Alert, kein erkennbarer Reload-Loop** in der App selbst (1 Navigation
gezählt = der manuelle Reload).

**2. Dashboard** — ✓ Attention Queue rendert; lokal ausschließlich im „alle Module nicht erreichbar"-
Zustand messbar (Grund: `customers/lib/console/modules.js:139` `internalUrl()` ist hart auf
`http://<slug>:3000` verdrahtet, ohne Env-Override — dieselbe, bereits in der Baseline dokumentierte
Grenze wie `customers/lib/apps.js` für die Cockpit-Werkzeugkacheln, **keine neue Regression**).
✓ Degradiert-Banner pro Modul: „!"-Icon (aria-hidden) + Text „<modul> nicht erreichbar — Ergebnisse
können unvollständig sein" + Knopf „erneut versuchen" (`role="status"`). ✓ Leerzustand „Nichts
wartet." / „Alle Module melden sich ohne Befund." vorhanden. ✓ Modulgruppen („Kunden &
Dokumentation" etc.) rendern. **XSS-Probe**: Ticket T-1011 mit Titel `XSS <img src=x
onerror=alert(1)>` angelegt (`POST /api/tickets`) — in Ticketliste UND Ticketdetail erscheint der
Titel als reiner Text (`escapeHtml()` in `tickets/public/app.js:612` u. a.), kein `<img>`-Tag im
DOM, kein `alert()` ausgelöst (Playwright-`dialog`-Event nicht gefeuert). **Kein XSS-Befund.**
Vorher/Nachher-Screenshot: `dashboard-hell/-dunkel-1366.png` (kein Vorher-Äquivalent, Dashboard war
in der Baseline nicht baubar).

**3. Kunden-Cockpit** — ✓ Typisierte Kacheln (Stammdaten, Ansprechpartner, Tags, Notizen). „In den
Werkzeugen": 0 von 8 erreichbar — Umgebungsgrenze wie oben, unverändert zur Baseline (damals 0 von
7; ein Werkzeug mehr in der Liste, sonst identisches Verhalten). ✓ Timeline/Ereignisse: Ticket über
`POST /api/tickets` angelegt, nach **< 3 s** erscheinen `ticket.created` und `ticket.sla_at_risk` im
Cockpit unter „Ereignisse" mit Link auf das Ticket (deutlich unter der geforderten 30-s-Grenze) —
Event-Pipeline `tickets → customers/api/internal/events → /api/console/timeline` funktioniert
End-to-End. Monitor-down-Ereignis (status) nicht separat erzeugt (Zeitbudget), Mechanismus ist
dieselbe Bibliothek (`customers/client/stack-events.js`-Kopie) wie bei tickets, dort verifiziert.
Kein Risiken-Callout sichtbar (kein offener `reconcile_findings`-Eintrag für diesen Kunden — leerer
Zustand, plausibel). `#/abgleich` lädt fehlerfrei (Screenshot vorhanden). `#/verwaltung`-Äquivalent
(Kunden-Verwaltungstab) nicht gesondert geprüft.

**4. Tickets** — ✓ Reiter: Übersicht/Tickets/Board/Verträge/Verwaltung (5, s. Tabelle oben).
✓ Filterleiste + „Weitere Filter" + 6 gespeicherte Ansichten (Meine offenen/Nicht zugewiesen/SLA
kritisch/Wartet auf Kunde/Heute fällig/Gelöst, nicht abgerechnet) sichtbar. ✓ Tabelle: `<caption>`
+ `scope="col"` auf allen 9 `<th>` (s. Tabelle oben). Strg-Klick auf Zeilen nicht isoliert getestet.
✓ Ticketakte: primäre Aktion „Lösen" (`btn-primary`). ✓ Kommentarentwurf übersteht Reload
(Text nach `page.reload()` unverändert im Textfeld — Auto-Save funktioniert). ✓ `#/new?customer=
&title=&source=monitoring` befüllt Titel korrekt vor, Kundenfeld vorhanden, keine Konsolenfehler.
Deep-Link `?customer=<uuid>` aus Query bestätigt (Chip-Menü-Hrefs, s. o.). Merge-Vorschau,
Assistent-Profil-Route nicht isoliert geprüft (Zeitbudget).

**5. Status** — ✓ 7 Tabs unverändert. ✓ Alarmkarten (Tab „Übersicht", **nicht** „Alarme" — dieser Tab
ist ein reines Änderungsprotokoll, s. u.) zeigen alle vier Aktionen „Quittieren/Übernehmen/
Eskalieren/Ticket anlegen" + „Monitor öffnen", Severity als Badge mit Icon+Text („✕ Kritisch") UND
rotem linkem Rand. Monitorliste zeigt Zustand als Badge „✕ Gestört"/„– Unbekannt" (nie nur Farbe).
**Beobachtung (kein Befund):** ist serverseitig ein aktiver Kunde gesetzt, springt die interne
Navigation beim Laden automatisch auf den Tab „Monitore" statt „Übersicht"
(`status/public/app.js:1965`) — dadurch wurden Alarmkarten in mehreren Testaufrufen erst nach
manuellem Tab-Wechsel sichtbar. Für eine QA/Demo-Situation nicht offensichtlich, ob gewollt.
„n Dienste ohne Befund" (`status/public/app.js:513`) nicht separat aufgeklappt geprüft. Deep-Link
`?customer=<uuid>` lädt fehlerfrei (`status-deeplink-hell-1366.png`). Dialog-Fokus/Mobil nicht
gesondert geprüft (Zeitbudget).

**6. Runbooks** — ✓ Arbeitsmodus `#/runs/1/step/1` lädt, Mobil-390-Ansicht ohne horizontalen
Überlauf. ✓ `#/runs/new?customer=<uuid>` lädt fehlerfrei, kein Überlauf. Tastatursteuerung,
Auto-Save, Skip-mit-Begründung nicht isoliert geprüft (Zeitbudget).

**7. Know (Mock)** — ✓ Skip-Link erstes Element. ✓ Composer öffnet über `#composer-toggle-btn`,
bleibt beim Tippen in `#raw-input` offen (`#composer-body` behält `hidden`-Status `false`).
✓ Tag-Wolke rendert 20 Chips aus dem Mock, „Weitere Tags"-Button vorhanden (Popover nicht geöffnet).
`?title=&fromTicket=` nicht geprüft (kein Zugriff auf die zugehörige tickets-Instanz aus dem
Know-Mock heraus). Konsolenfehler: ein 404 auf `/api/console/prefs` (vom Mock absichtlich simuliert,
siehe Kommentar in `know-mock-server.js:137` — kein App-Befund).

**8. Themes/Breakpoints** — ✓ Hell+Dunkel für dashboard/cockpit/ticketliste/ticketdetail/monitoring/
runbook-durchlauf/know-Übersicht geprüft, keine offensichtlichen Kontrast-/Lesbarkeitsprobleme in
den Screenshots. ✓ 390/1366 geprüft (768 nicht separat gerendert, Zeitbudget). ✓ Kein horizontaler
Überlauf auf allen gemessenen Seiten (`scrollWidth == innerWidth`). ✓ Touch-Ziele: Burger 44×44,
Kundenchip 366×44 (390 px), Status-`tab-btn` 65×44, know-`tag-chip` 77×30 sichtbar + `::before`
-Erweiterung auf ~50 px (Design-Absicht, s. o.). axe-core nicht ausgeführt (kein axe im erreichbaren
`node_modules`, Zeitbudget für Nachinstallation nicht vorgesehen). **Konsolenfehler „Unexpected
token '{'"**: auf keiner der über 20 geprüften Seitenansichten (hell/dunkel, alle Apps)
reproduziert — Fund aus der Baseline behoben (root cause und Fix siehe Tabelle oben). Einzige
beobachtete Konsolenfehler: `Failed to load resource: 404` auf `/api/assistant/interpret` bei
`dashboard` und `runbooks` (beide haben laut Dateihoheits-Tabelle keinen Assistant-Backend in dieser
Runde) — das ist der laut `shared/assistant-widget.js:163-173` **vorgesehene** Erkennungsweg für
„kein Assistent hier" (OPTIONS ohne `Allow: POST` → Button bleibt versteckt); kein Fehlverhalten,
aber ein sichtbarer 404 in der Konsole, den ein Reviewer ohne Kontext als Befund lesen könnte.

**9. Berechtigungen** — ✓ `DEV_GROUPS=tool-tickets` (ohne `admins`): `/api/console/nav` liefert
`customers`, `tickets`, `runbooks`, `emergency`, `status`, `labels`, `profile` als `allowed:true`,
alle anderen (`doku`, `know`, `lookup`, `pass`, `share`, `speak`, `convert`, `go`, `sites`) als
`allowed:false`. **Präzisierung zum Auftragstext**: die Erwartung „`status` wird nicht angefragt"
trifft so nicht zu — `status` (wie `customers`/`tickets`/`runbooks`/`emergency`/`labels`) hat laut
Ist-Stand des Rahmens (`…agent-rahmen.md` Zeile 59f.) bewusst Authentik-Policy `return True`, ist
also für **jeden** angemeldeten Nutzer sichtbar, unabhängig von der Gruppe — das ist der aktuelle
Sollzustand, kein Befund. Code-Prüfung bestätigt die Invariante „kein Zugriff wird nie angefragt":
`customers/lib/console/attention.js:57` filtert über `allowedWithCapability(capability, groups)`
**vor** dem Fan-out; ein lokal laufendes, tatsächlich gruppengebundenes Modul (`doku`/`know`) stand
nicht zur Verfügung, um das am echten Netzwerkaufruf zu zeigen. ✓ `DEV_GROUPS=admins` (Standard):
alle 16 Module `allowed:true`.

**10. Große Datenmenge** — ✓ 300 zusätzliche Tickets per Skript über den Dev-Proxy angelegt (300/300
erfolgreich, `Forbidden` bei direktem Aufruf ohne Proxy-Header bestätigt weiterhin aktive
Internal-Auth-Middleware). Ticketliste lädt mit 311 Tickets in 772 ms, Freitextfilter reduziert 50
sichtbare Zeilen auf 1 in ~660 ms inkl. Debounce — Liste bleibt bedienbar. `/api/console/attention`
lag bei 80–110 ms (Cache-Treffer, `TTL_MS=30000` in `customers/lib/console/fanout.js:16`); ein
wirklich kalter Aufruf mit vielen erreichbaren Modulen war lokal nicht herstellbar (s. Umgebungs-
grenze oben), Cache-Mechanismus selbst erfüllt die Vorgabe „< 1 s".

**11. Staging-Routing** — **nicht durchgeführt**: der Orchestrator hat keine `curl`-Ergebnisliste
übergeben. Offen, vom Orchestrator nachzuliefern.

## Regressionen

**Keine P1-Regressionen gefunden.** Zwei P3-Beobachtungen (kein Fehlverhalten, aber Klärungsbedarf):

- **P3** `status/public/app.js:1965` — bei aktivem Kundenkontext springt die App beim Laden immer
  auf den Tab „Monitore", auch wenn explizit `#/` oder ein anderer Tab angefragt wurde. Dadurch
  bleiben die Alarmkarten (Tab „Übersicht") ohne manuellen Klick unsichtbar, solange ein Kunde aktiv
  ist. Repro: Kunde über Ctrl+K-Palette setzen → `status`-App öffnen (egal mit welchem Hash) → Tab
  „Monitore" ist aktiv statt „Übersicht". Vermutlich beabsichtigt („Kunde gewählt → gleich seine
  Monitore zeigen"), aber nicht im Auftrag/Design-Vertrag dokumentiert; bitte beim Orchestrator
  gegenprüfen, ob das die Attention-Queue-Philosophie des Dashboards unterläuft.
- **P3** `shared/assistant-widget.js` erzeugt auf Apps ohne Assistent-Backend (`dashboard`,
  `runbooks` in dieser Runde) einen sichtbaren `404`-Konsoleneintrag für
  `OPTIONS /api/assistant/interpret`. Funktional korrekt (Button bleibt versteckt), aber
  unterscheidet sich in der Browser-Konsole nicht von einem echten Fehler — falls das stört, könnte
  der Widget-Code den erwarteten 404 stillschweigend behandeln (`res.status !== 404` würde denselben
  Zweck erfüllen, ohne dass der Browser den Request als fehlgeschlagen loggt — z. B. indem die Probe
  eine Methode nutzt, die der Browser nicht als Ressourcenfehler wertet, oder indem man den Fehler
  bewusst in Kauf nimmt und das im Frontend-Befund vermerkt).

**Vom Baseline-Fund behoben (bestätigt, kein neuer Regressionstest nötig):** Konsolenfehler
„Unexpected token '{'" trat in dieser Runde auf keiner der über 20 geprüften Seiten mehr auf.

**Umgebungsgrenzen (unverändert seit Baseline, keine Regression dieser Runde):**
- `customers/lib/console/modules.js:139` (`internalUrl`) und `customers/lib/apps.js:33`
  (`summaryUrl`) sind beide hart auf `http://<slug>:3000` (Docker-Netz) verdrahtet, ohne
  Env-Override — dadurch sind Attention Queue, Console-Suche über mehrere Module und die
  Kunden-Cockpit-Werkzeugkacheln lokal (ohne Docker-Compose-Netz) grundsätzlich nicht mit echten
  Daten prüfbar. Dieselbe Grenze bestand schon in der Baseline für `apps.js`.
- `emergency`, `doku`, `know` weiterhin nicht lauffähig im portablen Node-22/Nicht-Docker-Setup
  (better-sqlite3-ABI bzw. fehlendes Postgres) — unverändert zur Baseline.

## Nicht umgesetzt / offen

- Staging-Routing-Erreichbarkeit (Punkt 11) — wartet auf Orchestrator-Liste.
- axe-core-Kontrastprüfung — kein axe im erreichbaren `node_modules`.
- 768-px-Breakpoint nicht separat gerendert.
- Merge-Vorschau (Tickets), Assistent-Profil-Route (Tickets), Runbook-Tastatursteuerung/Skip-mit-
  Begründung, know `?title=&fromTicket=`, Status-Dialogfokus/Mobil, Strg-Klick auf Ticketzeilen —
  aus Zeitbudgetgründen nicht isoliert geprüft (kein Hinweis auf Probleme, einfach nicht erhoben).
- Monitor-down-Ereignis (status → Timeline) nicht separat erzeugt; Mechanismus über die
  ticket.created/sla_at_risk-Kette verifiziert (gleiche Bibliothek).

## Aufgeräumt

Alle 11 selbst gestarteten Prozesse (customers/tickets/status/runbooks-Server, 5 Dev-Proxys,
Dashboard-Statik-Server, know-Mock-Server) per PID beendet und Portfreiheit auf 5000–5004, 5901,
9500–9504 verifiziert. Keine fremden Prozesse angefasst. 300 Lasttest-Tickets liegen nur in der
Scratchpad-SQLite-Datei dieser Sitzung (nicht im Repo, nicht in `/opt/stack`).
