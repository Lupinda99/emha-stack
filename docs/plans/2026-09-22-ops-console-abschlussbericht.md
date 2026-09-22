# EMHA Operations Console — Abschlussbericht (2026-09-22)

Branch `feat/ops-console` (15 Commits auf `main`@b1166ac, 333 Dateien, +33 309 / −1 169 Zeilen),
CI grün (5 Läufe, zuletzt `/tmp/ci-ops-console-5.log`), auf Staging in drei Deploys verifiziert,
zwei Review-Runden (3 + 2 Opus-Reviewer), zwei Korrekturrunden, QA vorher/nachher.
Verbindliche Dokumente: Vertrag `docs/superpowers/specs/2026-09-22-ops-console-design.md`,
Analyseberichte `docs/plans/2026-09-22-{ops-console-architektur,agent-sicherheit,ux-konzept,
frontend-a11y-befund,qa-baseline}.md`, Umsetzungsberichte `docs/plans/2026-09-22-umsetzung-*.md`,
Reviews `docs/plans/2026-09-22-review{1,2}-*.md`, QA `docs/plans/2026-09-22-qa-nachher.md`.

## 1. Zusammenfassung der Änderungen

- **Gemeinsame App-Shell** (`shared/app-shell.js` 69 KB, `app-shell.css`, `dialog.js`) auf allen 17
  Seiten: Hauptnavigation Übersicht · Kunden · Service Desk · Dokumentation · Monitoring · Runbooks
  · Wissen, Toolbox-Menü (lookup, pass, share, speak, convert, labels, go, sites, profile,
  emergency), Favoriten, Zuletzt, Kundenchip mit Schnellaktionen, Command Palette (Ctrl/Cmd+K),
  mobiles Sheet, Skip-Link, statischer Modus ohne API. Aktiver Bereich aus `data-app`.
- **Console-API im Kundenstamm** (`customers/console-api.js`, `lib/console/*`): `nav`, `attention`,
  `search`, `customers/:id/quick`, `prefs`, `recent`, `timeline`; auf jedem Host same-origin über
  das Caddy-Snippet `console_api` (route{}, forward_auth, drittes Secret `CONSOLE_PROXY_SECRET`
  nur in Caddy + customers). Rechte je Modul aus den Authentik-Gruppen (`modules.js`, Test gegen
  `access-control.yaml`); nicht berechtigte Module werden nie angefragt. Fan-out mit 3-s-Timeout,
  Cache je Modul (+Gruppen-Hash), Negativ-Cache, Circuit-Breaker, Rate-Limits.
- **Kundenkontext** serverseitig in den Prefs (kein Basisdomain-Cookie — `sites.<domain>` bekäme
  ihn sonst mit), `window.stackShell.customer`, Ereignis `stack:customer`. Deep-Link-Konvention
  vereinheitlicht: `?customer=<centralId uuid>` in allen Apps, aus `location.search` und Hash.
- **Dashboard = Operations Console**: Attention Queue (Priorität als Zeichen+Wort, Kunde, Objekt,
  Problem, Alter, Auswirkung, Zuständig, Aktion; Sortierung critical→warning→info), „Meine Arbeit",
  zuletzt geöffnete Kunden, Favoriten, vier Modulgruppen, Toolbox kompakt, Zustände (Skeleton,
  degradiert, leer, Console nicht aktiv).
- **Fan-out-Endpunkte je App** (`GET /api/internal/attention|search`, `summary` mit `kind`):
  tickets, status, doku, runbooks, emergency, go, know (gefilterte `console-search`), speak (search).
- **Kunden-Cockpit**: typisierte Kacheln, Risiken-Callout, Timeline aus Ereignissen; Abgleich-
  Dashboard `#/abgleich` (Dubletten-Verdacht, Syncfehler, unadoptiert, Merge nicht nachgezogen);
  partieller UNIQUE-Index auf `name_norm`; `sync-status`-Push aus allen Apps; speak im Cockpit.
- **Ereignisbasis** `stack.event/1`: Tabelle `events` + `POST /api/internal/events` (Allowlist,
  Katalog, Idempotenz, 180 Tage), Bibliothek `customers/client/stack-events.js` (Outbox, Backoff,
  Dead-Letter) mit byte-identischen Kopien in tickets/status/doku; Emitter: customers (`customer.*`),
  tickets (`ticket.created|closed|sla_at_risk`), status (`monitor.failed|recovered`,
  `backup.heartbeat.missed`).
- **Tickets**: 4+1 Reiter, Filterleiste mit „Weitere Filter" und Chips, 6 gespeicherte Ansichten
  (+eigene über Prefs), Tabelle mit caption/scope/nativem Zeilenlink, Spaltenwahl, Dichte,
  Mobil-Karten, Ticketakte (Lösen primär, ⋯-Menü, Merge-Vorschau, Auto-Save-Anzeige,
  Kommentarentwurf, Verlauf Technik/Kunde), `#/new?customer&title&source`, Assistent-Profil.
- **Monitoring**: Alarmkarten zuerst (Alter, letzte erfolgreiche Prüfung, Zuständig, Quittieren,
  Übernehmen, Eskalieren, Ticket), betroffene Kunden, Backup & Heartbeat als eigener Abschnitt,
  Zertifikate/Domains, „n Dienste ohne Befund" zusammengefasst, Details nachrangig; interne
  Checks um die vier neuen Module erweitert.
- **Know**: Suche zuerst, Composer als Umschaltzeile (kein `<details>`), Filter-Chips, „Weitere
  Tags", gespeicherte Suchen, Hilfreich-Zähler, Prüfung-fällig-Badge, ähnliche Lösungen,
  Übergabe „Aus Ticket dokumentieren", sensible Daten vor KI-Aufrufen markiert/maskiert.
- **Runbooks**: Arbeitsmodus `#/runs/:id/step/:n` (Einzelschritt, Auto-Save, Nachweis-Link,
  Ticket-Ref, Mobil-Standard), `#/runs/new?customer=`.
- **Doku**: „Neuer Kunde" → „Kunde anbinden" (nur Kundenstamm), Papierkorb + Abgleich unter
  Verwaltung, ein Suchfeld, Risiken/letzte Aktivität zuerst, Übernahme „X → Y" mit Vorschau und
  **Umschlüsselung aller AAD-gebundenen Chiffrate in derselben Transaktion**, Reveal-Audit,
  Migration 019, Beziehungen „versorgt / hängt ab von", Dialoge/Tabellen A11y.
- **RMM/Agent-Härtung**: Notaus-Flag `agent_commands` als Veto im Auslieferpfad (017),
  ablaufende `running`-Befehle, `POST /deregister`, https-Zwang, `GET /update` (signed:false),
  Credential-Rotation mit Überlappung und Obergrenze (018, 020), `rmm.view` an Leserouten,
  Massenwiderruf mit Vorschau, `redactOutput`, Paket-Weg als Standard mit Hinweisleiste,
  `docs/betrieb/agent-sicherheit.md`. Reifegrad: **„Pilotbetrieb, nicht freigegeben für
  Kundenverteilung in der Breite"** (kein Code-Signing).
- **Design-System**: Alias-Token-Schicht (`--surface*`, `--text-*`, `--border-*`,
  `--action-primary`, `--status-*`, `--focus-ring`, `--warning/--success/--accent-contrast/
  --on-accent/--surface-2`), gezielte Reduced-Motion-Regel statt Blanket, Touch-Ziele ≥ 44 px,
  Badge-Kontrast ≥ 4,5:1, neue Bausteine Toast, Degraded-Banner, Filterleiste, Sidepanel, Sheet,
  Attention-Row, Autosave-Status, `.row-link`, `.is-compact`, Karten-Fallback für Tabellen,
  `design.html` erweitert.
- **A11y stackweit**: Skip-Link und `<main id>` in 16 Apps, `nav aria-label`, caption/scope an
  ~55 Tabellen, Dialoge mit role/aria-modal und gemeinsamer Fokusfalle, Status nie nur Farbe.

## 2. Entscheidungen der Agenten

| Rolle (Modell) | Kernentscheidungen |
|---|---|
| Lead Architect (Opus) | Console-API im Dienst customers statt neuem Dienst; Caddy-Snippet mit `route{}`; Deep-Links trugen nicht die central_id → Vereinheitlichung als Voraussetzung für den Kundenkontext; kein Broker, keine uuid-Umstellung lokaler IDs, kein Auto-Merge; Events zunächst nur customers/tickets/status |
| Security/RMM (Opus) | drittes Secret für `/api/console/*`; kein Kundenkontext-Cookie auf der Basisdomain; Aufrufer-Kontext beim Fan-out, know-Suche gefiltert; doku liefert nie Zugangsdaten/Geräte-IDs; Agent nicht „produktionsreif"; Token-Patch in der MSI ist die eigentliche Sperre für Signierung |
| UX (Sonnet) | 7 Kernbereiche + Toolbox-Menü; Composer in know als Umschaltzeile statt `<details>`; Tickets 4+1 Reiter; Monitoring-Reihenfolge; Runbook-Einzelschrittmodus |
| Frontend/A11y (Sonnet) | Alias-Schicht statt Umbenennung; gezielte Reduced-Motion-Regel; Hit-Area per `::before`; `.row-link`-Muster |
| Umsetzung (Opus: customers, shell, tickets, status, doku-console, doku-rmm; Sonnet: dashboard, tools, know, kleine Module) | siehe `docs/plans/2026-09-22-umsetzung-*.md`, je mit Abschnitten „Korrekturrunde 1"/„Fix-Pass" |
| Reviewer (Opus ×5) | Runde 1: 9 P1 (alle behoben); Runde 2: Freigabe für main, keine P1, P2 im Fix-Pass behoben |
| QA (Sonnet) | Vorher lokal (Produktion nicht erreichbar, keine Browser-Session), Nachher 31 Screenshots, keine Regression P1/P2 |

Orchestrator-Entscheidungen: `speak` bekommt die Suche (Route gebaut, Capability aktiv);
`lookup`/`sites` ohne Kundenbezug; Status-Navigationslink mit Kundenkontext öffnet die Übersicht;
`/api/internal/*` des Kundenstamms am Rand 404 (war seit 21.09. über den SSO-Host erreichbar).

## 3. Geänderte Dateien je Bereich (Auszug, vollständig: `git diff --stat b1166ac..HEAD`)

- Infrastruktur: `caddy/Caddyfile` (Snippet + 17 Imports + customers-404), `docker-compose.yml`,
  `.env.example`, `scripts/install/lib.sh`, `scripts/dev/dev-proxy.js` (`--console`, `X-Console-Auth`).
- shared: `app-shell.js`, `app-shell.css`, `dialog.js` (neu), `tokens.css` (+509 Zeilen),
  `assistant-widget.js`, `design.html`.
- customers: `console-api.js`, `lib/console/{modules,fanout,cache,attention,search,prefs,events,
  timeline}.js`, `lib/reconcile.js`, `client/stack-events.js`, `client/customers-sync.js` (+Kopien),
  `lib/db.js`, `server.js`, `public/*`, 5 neue Testdateien.
- dashboard: `index.html`, `app.js`.
- tickets: `lib/console.js`, `server.js`, `public/*`; status: `lib/{attention,search,events}.js`,
  `lib/db.js` (Migration 4+5), `server.js`, `public/*`; doku: `central-customers.js`, `server.js`,
  `public/{app.js,deep-link.js,styles.css,index.html}`, `agent-api.js`, `command-state.js`,
  `feature-flags.js`, `rmm-routes.js`, `rmm-monitor.js`, `retention.js`, Migrationen 017–020,
  `agent/Emha.Collector/*.cs`, `agent/Installer/Package.wxs`; know: `server.js`, `lib/{attention,
  feedback}.js`, `public/*`; runbooks/emergency/go/speak: `server.js`, `lib/db.js`, `public/*`;
  Werkzeug-Apps: nur `public/`.
- Doku: `docs/betrieb/agent-sicherheit.md` (neu), `docs/module/{customers,tickets,doku,runbooks,
  status,know}.md`, `docs/agent-api.openapi.yaml` (1.3), `docs/current-state.md`.

## 4. Datenbankmigrationen

| Wo | Migration | Inhalt | Probe |
|---|---|---|---|
| doku (Postgres, echte Daten) | `017_agent_killswitch.sql` | Flag-Zeile `agent_commands` global an | pg_dump-Kopie `doku_migtest`, zweimal angewendet (idempotent), Zeilenzahlen aller 45 Tabellen vorher/nachher identisch bis auf +1 Flag-Zeile und neue Tabelle; Prüfbereich „Kunden ohne central_id" leer |
| doku | `018_agent_credentials.sql` | `rmm_agent_credentials` mit Backfill, Teilindexe | dito; 0 Agenten ohne Credential-Zeile, 0 mit zwei unbefristeten |
| doku | `019_customer_merge_reconcile.sql` | `customers.merged_into_central_id`, `merge_seen_at`, Teilindex | dito, rein additiv |
| doku | `020_agent_rotation_stalled.sql` | `rmm_agents.credential_rotation_stalled_at` + Teilindex | dito |
| customers (SQLite) | Schritte 3–4 | `events`, `console_prefs`, `reconcile_findings` (+`ignored_at`), partieller UNIQUE-Index `name_norm` (nur ohne Dubletten) | Tests; Staging |
| status (SQLite) | Schritte 4–5 | `alert_acks`, `monitors.owner/owner_name/escalated_*/ticket_ref`, `monitor_state.last_ok_at` | Tests; Staging |
| runbooks (SQLite) | Schritt 3 | `run_steps.proof_url`, `runs.ticket_ref`, `current_step` | CI |

Keine angewendete Migrationsdatei wurde geändert; keine destruktive Änderung.

## 5. Neue Komponenten

Shell (Nav, Toolbox-Menü, Kundenchip, Palette, Sheet, Skip-Link, Toast), `stackDialog`
(Fokusfalle), Alias-Tokens, `.toast`, `.degraded-banner`, `.filterbar`, `.sidepanel`, `.sheet`,
`.attention-row`, `.autosave-status`, `.row-link`, `.data-table.is-compact|.is-cards`,
`.data-table tbody th`, Attention Queue, Alarmkarte (status), Runbook-Arbeitsmodus,
Composer-Umschaltzeile (know), Abgleich-Ansicht und Timeline (customers).

## 6. Neue oder geänderte APIs

- Console (customers, hinter `/api/console/*` auf jedem Host): `GET nav`, `GET attention?customer&mine`,
  `GET search?q&limit&customer`, `GET customers/:id/quick`, `GET/PUT prefs`, `POST recent`,
  `GET timeline?customer`. Auth: `X-Internal-Auth` + `X-Console-Auth`.
- Intern (Auth `CUSTOMERS_INTERNAL_SECRET`): je App `GET /api/internal/attention`, `GET
  /api/internal/search` (know: `/api/internal/console-search`), `summary` mit `kind`; customers
  `POST /api/internal/events`, `POST /api/internal/sync-status`; doku `GET /api/internal/reconcile`.
- Apps: tickets `GET /api/tickets/:id/merge-preview`, Filter `contractId/source/from/to/unassigned/
  sla/dueToday/unbilled`; status `POST /api/monitors/:id/ack|unack|assign|unassign|escalate|link-ticket`;
  know `GET /api/entries/:id/similar`, Feedback; doku `POST /api/customers/:id/uebernehmen`
  (+Vorschau), `POST /api/enrollment-profiles/:id/revoke-agents`, `GET /api/locations/:id/agent-paket`;
  Agent-API 1.3: `POST /api/agent/v1/deregister`, `GET /api/agent/v1/update`, Heartbeat `rotate`.
- Assistent: `GET /api/assistant/profile` in tickets, status, doku, runbooks, know; Widget zeigt
  Profil, Risiko mit Wort, Tippschutz „AUSFÜHREN" bei kritischen Aktionen.

## 7. Sicherheitsrelevante Änderungen

- Drittes Secret `CONSOLE_PROXY_SECRET` (Caddy + customers), timing-safe, fail-closed; Rechte-
  filter vor dem Fan-out; aktiver Kunde nie Autorisierungsquelle (Test).
- Interne Kundenstamm-API am Rand 404 (vorbestehende Exposition über den SSO-Host geschlossen).
- doku-Fan-out liefert nie `access_credentials`, `machine_guid/smbios_uuid/serial`, Chiffrate;
  Zugangsdaten-Rotation nur als Anzahl. Reveal-Audit (`secret-revealed`). Übernahme schlüsselt um
  (Test mit echten Chiffraten, inkl. `wlans` über den Standort); Spaltenliste hat eine Quelle.
- RMM: Notaus als Veto je Ebene; `running`-Befehle laufen ab; Deregister; https-Zwang; Rotation
  transaktional, nachgereicht bei verlorener Antwort, Obergrenze 5/24 h mit sichtbarem Stillstand;
  Aufbewahrung 90 Tage; `rmm.view` an 11 Leserouten; `expiresInDays` 1–90; Massenwiderruf mit
  Vorschau; Ausgabe-Redaktion; Token-Löschung im Agenten bei Ablehnung; MSI-Platzhalter entfernt.
- Events: Allowlist, Typ-Katalog, 4 KB/Tiefe 3, Geheimnis-Schlüssel abgewiesen; keine Secrets in
  der Outbox; Timeline nach Modulrechten gefiltert.
- Rate-Limits: Console-Suche 60/min, Attention 30/min, Cockpit 30/min je Nutzer.
- Frontend: nur `textContent`, `safeUrl()` für alle API-URLs, CSP unverändert `script-src 'self'`.

## 8. Testergebnisse (CI-Lauf 4/5 im Node-20-Image auf dem VPS)

| Suite | Tests | | Suite | Tests |
|---|---|---|---|---|
| doku (Unit) | 245 grün, 7 übersprungen | | doku (DB, TEST_DB=1) | 88 |
| customers | 181 | | tickets | 244 |
| status | 193 | | runbooks | 64 |
| know | 135 | | emergency | 50 |
| speak | 97 | | go | 52 |
| lookup | 103 (1 vorbestehend rot lokal, CI grün) | | labels | 108 |
| convert | 92 | | pass | 74 |
| share | 41 | | sites/sites-admin/profile | 21/13/10 |
| Installer | 109 Prüfungen | | Caddyfile + Caddyfile.staging | valide |

16 Docker-Builds grün. Neue Testdateien: 38 (u. a. `console-*.test.js`, `stack-events.test.js`,
`reconcile.test.js`, `takeover-rekey.test.js`, `ops-console.test.js`, `internal-attention.test.js`).
Nicht geprüft: C#-Build des Agenten (`dotnet`/`wixl` weder lokal noch in der CI) — Änderungen an
`agent/` sind gelesen, nicht kompiliert; Installation auf dem Test-PC steht aus.

## 9. Performance

Vorher/Nachher-Messwerte für Subdomain-Wechsel, TTFB und LCP konnten **nicht** erhoben werden:
in Chrome bestand keine Authentik-Session, Agenten dürfen sich nicht anmelden, Playwright hat
keine TOTP-Session. Gemessen wurde nur lokal (nicht aussagekräftig für Redirect-Zeiten).
Fakten: jede Seite lädt zusätzlich `app-shell.js` (69 KB roh, zstd/gzip ~17 KB) + `app-shell.css`
(18 KB) + bei Bedarf `dialog.js` (5 KB); `tokens.css` wuchs von 71 auf 95 KB; `/shared/*` ist
weiterhin nur 5 min gecacht (Versionierung mit `?v=` + `immutable` ist das nächste Ticket).
Console-Aufrufe: Fan-out gecacht (30 s Attention, 10 s Suche, 15 s Quick/Cockpit), Breaker
verhindert Selbst-DoS; QA: 300 Tickets → Liste/Filter/Queue < 1 s lokal.

## 10. Screenshots / Vorschau

- Vorher (lokal, `main`): `docs/plans/qa/vorher/` (13); Nachher: `docs/plans/qa/nachher/` (31,
  gleiche Dateinamen + Palette, Chip-Menü, Alarmkarten, Deep-Links, XSS-Sonde, Timeline).
- Je Modul: `docs/plans/qa/{shell,dashboard,tickets,status,know,tools}/`.
- Live: Staging `https://*.staging.emha.app` (Stand `cea8641`, letzter Tab-Fix `0c022bb` folgt mit
  dem Promote), Produktion nach Promote.

## 11. Offene Risiken

1. **Kein Login-End-to-End im echten Browser** (Bauregel „fertig heißt live verifiziert"): Shell,
   Palette und Kundenkontext sind lokal mit Identitäts-Headern und auf Staging per interner API
   geprüft, aber nicht mit einer Authentik-Sitzung. Bitte nach dem Promote einmal anmelden und
   Dashboard → Ctrl+K → Kunde wählen → Modulwechsel prüfen.
2. Agent-Quellen (C#) ungebaut; nächster `agent/build.sh` macht den MSI-mit-Token-Zweitweg zu
   einem 500 (Paket-Weg ist Standard und funktioniert).
3. `/shared/*` 5-Minuten-Cache bei 69 KB Shell-Script je Seite.
4. Superuser außerhalb der Gruppe `admins` sieht in der Console nur offene Module (Authentik
   liefert kein `is_superuser` im Header; Blueprint macht `admins` zum Anker, Test festgenagelt).
5. doku `owner` bei RMM-Alarmen = lokaler Teil der E-Mail (doku speichert E-Mail als Handelnden).
6. `CUSTOMERS_INTERNAL_SECRET` in 13 Umgebungen (bewusste Vereinfachung, unverändert).

## 12. Bewusst zurückgestellt

Message-Broker/Workflow-Engine; Events-Emitter in doku/runbooks (Folge); Alarm-Abhängigkeiten im
Monitoring; vollständiger Customer Digital Twin (nur `device_relations`-Anzeige); Vier-Augen-
Freigabe; Kundendimension der RMM-Rechte; Code-Signing/Auto-Update (wartet auf Zertifikat +
HSM); Authentik-`/if/user/`-Reskin; `/shared`-Versionierung; doku `app.js`-Aufteilung; Papierkorb
in tickets/runbooks; know eigene Fokusfalle → `stackDialog`; MSI-Token-Zweitweg entfernen
(Eigentümerentscheidung).

## 13. Priorisierte nächste Schritte

1. Login-End-to-End auf Produktion (Eigentümer), danach echte Vorher/Nachher-Performancemessung.
2. Zertifikat + Cloud-HSM bestellen (Liste in `docs/betrieb/agent-sicherheit.md`), dann
   Signierung/Update-Installation/Rollback; `agent/build.sh` im Container ausführen, Test-PC.
3. `/shared/*` versioniert ausliefern (`?v=<hash>`, `immutable`).
4. Events-Emitter doku (`device.offline`, `agent.alert.created`, `license.expiring`) und
   runbooks (`runbook.overdue|completed`), Timeline vervollständigen.
5. Eigentümerentscheidungen: `rmm.view` als Standardrecht, Kundendimension, Vier-Augen-Freigabe,
   MSI-Zweitweg, Rotationsfrist.
6. Alarm-Abhängigkeiten und Wartungsfenster je Alarmkarte; know auf `stackDialog`; Papierkorb
   tickets/runbooks.
