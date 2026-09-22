# QA/Regression — Baseline VORHER (LOKAL, da Chrome-Session fehlt)

Auftrag ursprünglich: `docs/superpowers/plans/2026-09-22-auftrag-qa-baseline.md` (Produktion,
per Claude-in-Chrome). Umgestellt durch den Koordinator auf eine **lokale** Aufnahme mit
portablem Node 22 + Dev-Proxy + Playwright-MCP, weil in Chrome keine Authentik-Session bestand
und ein Login durch den Agenten nicht zulässig ist (siehe vorheriger Versuch, jetzt hier
überschrieben).

**Commit zum Zeitpunkt der Aufnahme:** `git rev-parse HEAD` =
`b1166ac56a57c85f559a63db84881a5603dffed7` (= `main`@b1166ac, Arbeitsbaum sonst unverändert bis
auf neue Dokumente unter `docs/`).

## Aufbau

- Portables Node 22 (`…/scratchpad/node22/node.exe`), Datenverzeichnisse unter
  `%TEMP%/claude/.../scratchpad/data/<app>`.
- Gestartet: `customers` (3400), `tickets` (3401), `runbooks` (3402), `status` (3403), je mit
  `INTERNAL_SECRET=dev-secret`, `CUSTOMERS_INTERNAL_SECRET=dev-secret`,
  `CUSTOMERS_URL=http://127.0.0.1:3400`, eigenem `*_DATA_DIR`, `PORT`. Alle vier `/healthz` = 200.
- Demo-Daten mit `node seed-demo.js` je App eingespielt (customers/tickets/runbooks/status —
  jeweils "Kunden angelegt: 3", siehe Konsolenausgabe).
- Dev-Proxys `scripts/dev/dev-proxy.js` auf 8400–8403 (setzt `X-Authentik-*`/`X-Internal-Auth`,
  liefert `/shared/*`), alle vier Root-Antworten 200.
- **`emergency` NICHT gestartet**: `node_modules/better-sqlite3` dort ist gegen
  `NODE_MODULE_VERSION 137` (Node 24) gebaut, das portable Node 22 braucht 127
  (`package.json`: emergency nutzt `better-sqlite3 ^12.11.1`, alle anderen `^11.10.0` mit
  passendem Prebuild vom 2025-05-08; emergency-Binärdatei vom 2026-06-15 — Umgebungslücke, kein
  Code-Fehler). Ein Rebuild wäre eine npm-Aktion und laut Rahmen nicht erlaubt — nicht versucht.
  Damit auch keine Screenshots/Messungen für `emergency`.
- **Nicht aufgenommen** (wie vom Koordinator vorgegeben): Dashboard (Caddy-Templates, lokal nicht
  baubar), `doku` und `know` (Postgres, lokal nicht startbar).
- Nach der Aufnahme alle 8 selbst gestarteten Node-Prozesse (4 Server + 4 Dev-Proxys) per PID
  beendet, keine fremden Prozesse angefasst.
- Playwright-Browser wird von mindestens einer weiteren parallelen Session mitgenutzt (Tab 0 war
  bereits offen, Ports 8220/8931 gehören nicht zu dieser Aufnahme); es wurde ausschließlich der
  selbst geöffnete Tab (Ports 8400–8403) verwendet, keine fremden Tabs verändert.

## Screenshots (`docs/plans/qa/vorher/`)

| Datei | Ansicht |
|---|---|
| `kunden-cockpit-hell-1366.png` / `-dunkel-1366.png` | Kunden-Cockpit, Musterbau GmbH (K-1001, erster Kunde) |
| `ticketliste-hell-1366.png` / `-dunkel-1366.png` | Ticketliste (`#/tickets`) |
| `ticketdetail-hell-1366.png` / `-dunkel-1366.png` | Ticketdetail T-1005 (erstes Ticket der Liste) |
| `runbooks-hell-1366.png` | Runbooks-Übersicht (zusätzlich, zeigt den Einstieg zum Durchlauf) |
| `runbook-durchlauf-hell-1366.png` / `-dunkel-1366.png` | Runbook-Durchlauf „Mitarbeiter-Offboarding – Tobias Krüger" (einziger überfälliger/laufender Durchlauf) |
| `monitoring-hell-1366.png` / `-dunkel-1366.png` | Status/Monitoring-Startseite |
| `tickets-mobile-hell-390.png` | tickets-Kopfzeile mobil, 390 px, hell |

11 Screenshots zur Baseline (+ 1 zusätzlicher Übersichts-Screenshot runbooks) = **12 Dateien**.
Zusätzlich liegt noch `blocker-login-page.jpg` aus dem ersten (verworfenen) Versuch gegen
Produktion im selben Ordner (Beleg für die fehlende Chrome-Session, kein Baseline-Inhalt).

## Messungen

### Tabellen/Tabs/A11y

| Ansicht | Spalten (Ticketliste) | Tabs (Kopfnavigation) | `<caption>` | `scope` auf `<th>` | Skip-Link |
|---|---|---|---|---|---|
| Kunden-Cockpit | – | 4 (Kunden/Import-Export/Einstellungen/Papierkorb) | – | – | nicht vorhanden |
| Ticketliste | 9: Alle auswählen, Nr., Titel, Kunde, Status, Priorität, Zuständig, SLA-Rest, Aktualisiert | 8 (Übersicht/Tickets/Board/Kunden/Verträge/Leistungsnachweis/Berichte/Verwaltung) | nicht vorhanden | keiner der 9 `<th>` hat `scope` | nicht vorhanden |
| Runbooks | – | 4 (Übersicht/Durchläufe/Vorlagen/Kunden) | – | – | nicht vorhanden |
| Status/Monitoring | – | 7 | – | – | nicht vorhanden |

`document.querySelector('a[href="#main"], .skip-link')` lieferte auf allen vier geprüften
Ansichten `null`.

### Touch-Ziele (Kopfzeile, tickets, 390 px, hell)

| Element | Breite × Höhe |
|---|---|
| Benachrichtigungen (Glocke) | 44 × 44 px |
| Dark Mode umschalten | 44 × 44 px |
| Konto | 44 × 44 px |
| „← Dashboard" | 131 × 44 px |
| Markenlink „0" / „tickets" (Breadcrumb links) | 9×24 px / 48×24 px |

Auffälligkeit: Der Markenlink-Bereich links in der Kopfzeile ist mit 24 px Höhe kleiner als die
übrigen Kopfzeilen-Elemente (44 px) und unter dem gängigen 44-px-Touch-Ziel-Richtwert.

### Konsolenfehler (pro Seitenaufruf, `browser_console_messages` ohne `all:true`, damit
nur der aktuelle Tab/die aktuelle Navigation gezählt wird)

| Ansicht | Fehleranzahl | Text |
|---|---|---|
| Kunden-Cockpit | 1 | `Unexpected token '{'` |
| Ticketliste | 1 | `Unexpected token '{'` |
| Ticketdetail | 1 | `Unexpected token '{'` |
| Runbooks-Übersicht | 2 | `Unexpected token '{'` (zweiter Fehler nicht mehr isoliert nachvollzogen, Prozess vor Nachprüfung beendet) |
| Status/Monitoring | 1 | `Unexpected token '{'` |

Auffälligkeit: Derselbe Fehler `Unexpected token '{'` tritt auf jeder geprüften Seite in jeder
App auf — deutet auf ein gemeinsames Skript/Template hin (z. B. `/shared/*` oder
`dev-proxy.js`-Rendering von `brand.js`), nicht auf ein Einzelproblem einer App. Zusätzlich
einmalig beim Theme-Wechsel beobachtet, aber nicht reproduzierbar isoliert:
`Identifier 'view' has already been declared`.

### Kunden-Cockpit — Werkzeug-Kacheln

„In den Werkzeugen": **0 von 7 Werkzeugen erreichbar**. Erwartet lokal, da
`customers/lib/apps.js` Stack-interne Hostnamen (`http://tickets:3000` etc.) statt der hier
verwendeten `127.0.0.1:34xx`-Ports referenziert — kein Produktionsbefund, sondern eine Grenze
dieses lokalen Testaufbaus.

### Subdomain-Wechsel / Navigation-Timing / Paint / LCP / Resource-Bytes

**Nicht gemessen** — wie vom Koordinator vorgegeben lokal nicht aussagekräftig, da Dev-Proxy statt
Caddy/CDN/TLS und alle Apps auf `127.0.0.1` statt echter Subdomains laufen. Nur auf Produktion
sinnvoll messbar (siehe ursprünglicher, blockierter Auftrag).

## Nicht umgesetzt (mit Grund)

- Dashboard: lokal nicht baubar (Caddy-Templates, kein eigener Node-Server).
- doku: lokal nicht startbar (Postgres, 16 Migrationen, echte Kundendaten).
- know: lokal nicht startbar (Postgres).
- emergency: `better-sqlite3`-Binding passt nicht zum portablen Node 22 (ABI-Mismatch 137 vs.
  127); Rebuild wäre eine npm-Aktion und laut Rahmen nicht erlaubt.
- Subdomain-Wechselzeiten, Resource-/Paint-/LCP-Messwerte: lokal nicht aussagekräftig, siehe oben.
