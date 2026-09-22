# Auftrag: QA/Regression — Baseline VORHER (Produktion, nur lesen)

Rahmen: `docs/superpowers/plans/2026-09-22-ops-console-agent-rahmen.md` (zuerst lesen).
Bericht: `docs/plans/2026-09-22-qa-baseline.md`; Screenshots nach
`C:\Users\User\emha-stack\docs\plans\qa\vorher\` (PNG, Dateiname `<ansicht>-<theme>-<breite>.png`).
Nichts in der Anwendung ändern (keine Formulare absenden, nichts anlegen/löschen).

Werkzeug: Claude-in-Chrome (`mcp__claude-in-chrome__*`): zuerst `tabs_context_mcp`, dann eigenen
Tab anlegen. Der Nutzer ist in Chrome bei `*.emha.app` angemeldet (Authentik-Session).
Fenstergröße per `resize_window` setzen und mit `window.innerWidth` verifizieren (Memory: die
Erfolgsmeldung ist nicht verlässlich). Theme per Klick auf den Theme-Knopf umschalten (Cookie
`theme` auf `.emha.app`).

## Aufnahmen (Produktion `https://…emha.app`)

Je Ansicht: Desktop 1366 px hell + dunkel, Mobil 390 px hell. Ansichten:
1. Dashboard `https://emha.app/`
2. Kunden-Cockpit `https://customers.emha.app/#/kunden/<id>` (ersten Kunden aus der Liste nehmen)
3. Know `https://know.emha.app/`
4. Ticketliste `https://tickets.emha.app/`
5. Ticketdetail (erstes Ticket der Liste öffnen)
6. Doku-Kundendetail `https://doku.emha.app/#/kunden/<id>` (ersten Kunden)
7. Runbook-Durchlauf `https://runbooks.emha.app/` (ersten laufenden Durchlauf, sonst Übersicht)
8. Monitoring `https://status.emha.app/`
9. Mobile Navigation: Dashboard + tickets bei 390 px (Kopfzeile)

Falls Screenshots einfrieren (bekannt), `get_page_text`/`read_page` als Ersatz und im Bericht
vermerken.

## Messungen

- Subdomain-Wechsel: `performance.getEntriesByType("navigation")[0]` (responseStart, domContent-
  LoadedEventEnd, loadEventEnd) und `performance.getEntriesByType("resource")` (Anzahl, Bytes
  transferSize gesamt, größte 5) je Seite — per `javascript_tool`, Ergebnis als Tabelle.
- Zeit bis erster sinnvoller Inhalt: `performance.getEntriesByType("paint")` (FCP/LCP falls
  verfügbar über PerformanceObserver-Puffer: `performance.getEntriesByType("largest-contentful-paint")`).
- Konsolenfehler je Seite (`read_console_messages`, nur Errors/Warnings).
- Touch-Ziele: per JS die Höhe von Know-Tagbuttons, Brand-Link, Breadcrumb, Tabs messen
  (`getBoundingClientRect`), Tabelle.
- Anzahl Ticket-Tabs, Tabellenspalten, ob `<caption>`/`aria-label`/`scope` vorhanden (DOM-Abfrage).
- Skip-Link vorhanden? (`document.querySelector('a[href="#main"], .skip-link')`).

## Bericht

Tabellen mit Zahlen, Liste der Screenshot-Dateien, Auffälligkeiten (nur belegte). Keine
Bewertung der Gestaltung, nur Messung und Beschreibung.
