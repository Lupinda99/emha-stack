# Auftrag Umsetzung: Customers-Kern (Console-API, Prefs, Reconcile, Events)

Lies zuerst: `docs/superpowers/plans/2026-09-22-ops-console-agent-rahmen.md`,
`docs/superpowers/specs/2026-09-22-ops-console-design.md` (Vertrag, Abschnitt 1.1 + 2 verbindlich),
`docs/plans/2026-09-22-ops-console-architektur.md` (Abschnitte 2, 3, 4 — deine Vorgabe),
`docs/plans/2026-09-22-agent-sicherheit.md` Abschnitt 3 (Bedingungen).
Bericht am Ende: `docs/plans/2026-09-22-umsetzung-customers.md`.

Dateihoheit: alles unter `customers/` **plus** die Kopien `<app>/lib/customers-sync.js` und
`<app>/lib/stack-events.js` in doku/tickets/runbooks/emergency/status/speak (byte-identisch,
Test `customers/test/client-copies.test.js`). Nichts anderes. Ports lokal: customers 3500,
Dev-Proxy 8500 (`node scripts/dev/dev-proxy.js --app customers --upstream 3500 --port 8500 --console 3500`).

## Aufgaben (Reihenfolge = Priorität)

1. **`customers/client/stack-events.js` zuerst** (andere Agenten warten darauf): API laut
   Vertrag 2.3 (`createEventEmitter`, `sqliteOutbox(db)`, `pgOutbox(pool)`, `emit()` synchron in
   Outbox-Tabelle `event_outbox`, Batch-Versand alle 15 s, Backoff, `dead_at` nach 8 Versuchen,
   AbortController 3 s, Header `X-Internal-Auth`/`X-Origin-App`, `status()`). Keine npm-Abhängigkeit.
   Kopien nach `tickets/lib/`, `status/lib/`, `doku/lib/` legen (nur dorthin — die anderen Apps
   folgen später) und `client-copies.test.js` um die zweite Datei erweitern. Unit-Tests in
   `customers/test/stack-events.test.js` (Outbox-Adapter mit better-sqlite3 in-memory, Fake-fetch).
2. **Console-Router** `customers/console-api.js` + `customers/lib/console/{modules,fanout,attention,
   search,prefs,cache,events,timeline}.js`, gemountet in `server.js` nach Internal-Auth und
   `express.json`, vor `app.get("*")`. `customers/Dockerfile` COPY-Zeile ergänzen. Router verlangt
   `X-Console-Auth` = `process.env.CONSOLE_PROXY_SECRET` (timing-safe, leer = 503 „Console nicht
   konfiguriert"). Endpunkte exakt wie Vertrag 2.1. `modules.js`: Tabelle aus Architektur 3.3 mit
   `group` (kunden: customers, doku; service: tickets, runbooks, know, emergency; infra: status;
   toolbox: lookup, pass, share, speak, convert, labels, go, sites, profile), `customerAware`,
   `capabilities`, `url` über `PUBLIC_BASE_URL`/DOMAIN (`https://<slug>.<DOMAIN>`, dashboard =
   `https://<DOMAIN>`). Rechte: `admins` alles; policy `open` alle; sonst `tool-<slug>`. Test
   `console-modules.test.js` liest `authentik/blueprints/access-control.yaml` per Regex und prüft
   jede Application dort gegen die Tabelle.
   Fan-out (`fanout.js`, aus `lib/cockpit.js` verallgemeinert, cockpit.js nutzt ihn danach): nur
   berechtigte Module mit der Fähigkeit; Header `X-Internal-Auth`, `X-Console-Actor`,
   `X-Console-Groups`; Timeout 3 s; Cache pro Modul (attention 30 s, search 10 s je `modul+q`,
   quick 15 s); Negativ-Cache 5 min bei 404; Breaker nach 3 Timeouts 60 s. Antworten misstrauisch
   lesen (Längen, URL-Schema, severity aus Menge; `id`/`module` erzwingen). `degraded` je Modul mit
   `reason`. Attention zusätzlich: eigene Einträge aus customers (Reconcile-Befunde offen →
   `warning`, Modul customers). `mine=1` filtert `owner === username`.
   Search: eigene Kundensuche (Name/Nummer/Ort/Kontakt-E-Mail, ohne Geheimnisse) + Fan-out;
   Gruppe `actions` (Ticket anlegen für aktiven Kunden → `https://tickets.<d>/#/new?customer=`,
   Neuer Kunde) und `modules` (Modulnamen-Treffer) aus `modules.js`; Ergebnis-Gruppen in fester
   Reihenfolge laut UX-Konzept Abschnitt 2.
   Prefs: Tabelle `console_prefs(username PK, json, updated_at)`; `PUT` merged flach; Felder
   `favorites`, `recentCustomers` (max 8), `recentModules` (max 8), `savedFilters`, `startView`,
   `activeCustomer`. `POST /api/console/recent`. Nutzer = `X-Authentik-Username`.
   `quick`: Kunde + Hauptkontakt + Aktionen nur für berechtigte Module (`credentials` nur wenn
   Gruppen `admins`/`tool-doku` enthalten und nicht `doku-no-secrets`).
   `timeline`: liest `events` gefiltert `WHERE app IN (<erlaubte Module>)`.
3. **Events zentral**: Migrationsschritt in `customers/lib/db.js` (Tabelle `events` laut
   Architektur 4.3 + `app`-Spalte), `POST /api/internal/events` (Batch ≤ 100, Allowlist-Validierung
   der Felder, `type` gegen festen Katalog aus Vertrag 2.3, `data` ≤ 4 KB und Tiefe ≤ 3, Schlüssel
   `password|secret|token|key|credential` → 400, `INSERT OR IGNORE`), Aufbewahrung 180 Tage im
   Purge-Timer. Emitter in customers selbst: `customer.created|updated|merged|deleted|restored|purged`
   (direkt in `events` schreiben, keine Outbox nötig).
4. **Kundenstamm-Hygiene** (Architektur Z1–Z3, Z6): partieller UNIQUE-Index auf `name_norm`
   (Migrationsschritt; bei bestehenden Dubletten Index nicht anlegen, Befund schreiben);
   `customers/lib/reconcile.js` + Tabelle `reconcile_findings`; `POST /api/internal/sync-status`
   (von `customers-sync.js` am Ende von `safePull()` gerufen — kanonische Datei ändern und **alle
   7 Kopien** nachziehen); stündlicher Levenshtein-Lauf (Schwelle ≤ 2 auf `name_norm`, nur Vorschlag);
   `speak` in `lib/apps.js`; Ansicht `#/abgleich` in `customers/public/` (Befunde gruppiert, Aktionen
   „Zusammenführen" → bestehende Merge-Vorschau, „Ignorieren", „In App öffnen"; kein Auto-Merge;
   Status mit Wort + Zeichen). Nav-Eintrag „Abgleich" mit Zähler.
5. **Cockpit-Ausbau** `customers/public/app.js` (UX-Konzept Abschnitt 4): Summary-Items mit `kind`
   typisiert rendern (`.badge`, `.status-*`, `.mono`), Risiken-Callout im Kopf (aus Items mit
   `severity` critical/warning), Timeline-Karte (`/api/console/timeline?customer=` — im Cockpit
   same-origin erreichbar, weil customers selbst der Host ist; Fehler → „Timeline nicht verfügbar"),
   Zustände (Skeleton, degradiert, leer). Beim Öffnen einer Kundenakte `POST /api/console/recent`.
   Deep-Link `#/kunden/:id` bleibt; zusätzlich `?customer=<uuid>` akzeptieren.
6. **A11y in customers/public**: Skip-Link, `<main id="main">`, `aria-label` auf `<nav>`, Tabellen
   mit `<caption class="sr-only">` + `scope="col"`, Shell-Einbindung laut Vertrag 2.5 (Head-Link +
   Script vor assistant-widget). Kritische Aktionen (Deaktivieren/Purge/Merge) sichtbar getrennt
   (`.btn-danger`, Bestätigungsdialog nennt Objekt + Auswirkung; Merge-Vorschau bleibt Pflicht).
7. Tests: alle neuen Routen (`console-*.test.js`) inkl. Rechtefilter (Nutzer ohne `tool-tickets`
   erhält keine tickets-Einträge und tickets wird nicht angefragt — Fake-fetch zählt Aufrufe),
   `X-Console-Auth` fehlt → 401/503, `/api/internal/*` ignoriert `X-Authentik-Groups: admins`
   (bestehendes Verhalten festschreiben), Invariante „aktiver Kunde ist keine Autorisierung".
   Bestehende Tests müssen grün bleiben (`<node22> --test "test/*.test.js"`).
8. Doku: `docs/module/customers.md` Abschnitt „Console-API", „Abgleich", „Ereignisse (keine
   Audit-Ebene)"; `.env.example` NICHT anfassen (Orchestrator registriert `CONSOLE_PROXY_SECRET`).

Nicht anfassen: `caddy/`, `docker-compose.yml`, `dashboard/`, `shared/`, andere Apps außer den
beiden Kopien-Dateien. Wünsche in den Bericht.
