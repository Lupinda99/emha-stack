# Auftrag Umsetzung: Wissen (`know/`)

Lies zuerst: Rahmen, Vertrag (`docs/superpowers/specs/2026-09-22-ops-console-design.md` 1.1, 2.2,
2.4, 2.5), UX-Konzept Abschnitt 5 (`docs/plans/2026-09-22-ux-konzept.md`), Frontend-Befund
Abschnitte 2, 4 (Tag-Chips), 6, Sicherheitsbericht 3.2 (know-Suche ohne Sichtbarkeitsfilter),
Memory-Hinweis: know hat einen eigenen KI-FAB, kein Ops-Widget; der Composer wurde 2026-09-14
ausdrücklich wieder über die Suche und dauerhaft offen gestellt — **kein `<details>`, kein
Verstecken während des Tippens**. Bericht: `docs/plans/2026-09-22-umsetzung-know.md`.

Dateihoheit: `know/*`. know braucht Postgres → lokal nur Unit-Tests (`<node22> --test
"test/*.test.js"`, node_modules fehlen ggf. → Tests, die ohne Module laufen; verbindlich ist die CI
auf dem VPS). Für Oberflächenprüfung: statische Vorschau über einen Mock-Server im Scratchpad
(kleiner Express/HTTP-Server, der `/api/*` mit Beispieldaten beantwortet) hinter dem Dev-Proxy
(Ports 4100/9100).

## Aufgaben

1. **Standardsicht** (UX 5): Suche + Ergebnisse zuerst; der Composer wird zu einer immer sichtbaren
   schmalen Zeile „Neuen Eintrag erfassen" **über** der Ergebnisliste (nicht unten — der Nutzer
   wollte ihn oben), die per Klick/Fokus zum vollen bestehenden Composer-Markup wird (Panel-
   Umschaltung, kein `<details>`); bleibt offen solange `raw-input` Text enthält oder bis
   Speichern/Abbrechen; Zustand in `sessionStorage`. Beim Öffnen mit `?title=&fromTicket=&customer=`
   (Vertrag mit tickets: „Aus Ticket dokumentieren") Composer sofort offen und vorbelegt.
2. **Filter**: Kategorie/Kunde/Tags logisch gruppiert (`.filterbar`), aktive Filter als entfernbare
   Chips, häufige Tags (Top N) sichtbar, „Weitere Tags" als Popover mit Suche; gespeicherte Suchen
   (Name + Query/Filter) über `PUT /api/console/prefs savedFilters.know` (same-origin
   `/api/console/prefs`; 404 → localStorage-Fallback). Tag-Chips Touch-Ziele (Befund 4: Padding +
   `::before`-Hit-Area 44 px).
3. **Ergebnisliste**: Snippet, Kategorie, Alter, Verknüpfungen (Kunde/Gerät/Ticket/Runbook sichtbar,
   soweit Datenmodell es kennt), `⚠ Prüfung fällig` (`.badge badge-warn`) direkt in der Zeile,
   Hilfreich/Nicht hilfreich (Zähler; Tabelle `entry_feedback(entry_id, username, helpful, at)`
   in `schema.sql` additiv — schema.sql ist idempotent? prüfen, sonst Migrationsmechanik von know
   nutzen), ähnliche Lösungen im Detail (bestehende Ähnlichkeitssuche/Volltext), Vorschlag
   „Wissenseintrag aus abgeschlossenem Ticket" = Eingang über `?fromTicket` (kein Polling).
4. **Interne Endpunkte** (Vertrag 2.2 + Sicherheit 3.2): `GET /api/internal/search` bleibt für
   tickets unverändert (Kommentar „nicht für die Console"); neu `GET /api/internal/search?scope=console`
   (oder eigene Route `/api/internal/console-search`) mit Aufrufer-Header `X-Console-Actor/-Groups`
   und **denselben Sichtbarkeitsregeln wie die Oberfläche** (keine Entwürfe/Review-Einträge/
   eingeschränkte Mandanten, wenn so modelliert). `GET /api/internal/attention` → Einträge mit
   überfälliger Prüfung (info, max 10), `summary` mit `kind`. Deep-Link: `?customer=<uuid>` als
   `customer_central_id` interpretieren (uuid-Form erkennen), Name bleibt Fallback.
5. **KI-Assistent (eigener FAB) je Kontext**: Fähigkeiten strukturieren, Duplikate erkennen
   (Ähnlichkeitssuche vor dem Speichern: Hinweis „3 ähnliche Einträge"), fehlende Schritte
   erkennen, sensible Daten markieren (Regex für Passwörter/IPs/Tokens im Text → Warnung, bevor
   an die Anthropic-API gesendet wird, mit Möglichkeit zur Maskierung), Kunden-/Mandantenbezug
   im Prompt. Beispiele im FAB an know anpassen (kein Netzwerk-Beispiel).
6. **A11y/Shell**: Vertrag 2.5 (app-shell.css/js einbinden, Skip-Link, `<main id="main">`, `nav
   aria-label`), `<h1>` bleibt, Dialog-Fokusfalle ggf. auf `window.stackDialog` umstellen, hart
   codierte `#fff` → `var(--accent-contrast)`, Skeleton beim Start. Mobil ohne Überlauf.
7. Tests (Unit) für Feedback/Sichtbarkeitsfilter/Deep-Link-Parsing; `docs/module/know.md` (neu,
   kurz). Screenshots (Mock) nach `docs/plans/qa/know/`.
