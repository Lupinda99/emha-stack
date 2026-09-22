# EMHA Operations Console — Design und Umsetzungsvertrag (2026-09-22)

Zusammenführung der Analyseberichte (Architektur `docs/plans/2026-09-22-ops-console-architektur.md`,
UX `…-ux-konzept.md`, Frontend/A11y `…-frontend-a11y-befund.md`, Sicherheit `…-agent-sicherheit.md`,
QA-Baseline `…-qa-baseline.md`). Dieses Dokument ist der **verbindliche Vertrag** für alle
Umsetzungs-Agenten: Schnittstellen, Markup, Dateihoheit. Rahmen und Bauregeln gelten weiter
(`docs/superpowers/plans/2026-09-22-ops-console-agent-rahmen.md`).

## 1. Entscheidungen (Lead)

1. Console-API lebt im Dienst `customers` als eigener Router `customers/console-api.js` +
   `customers/lib/console/*`. Kein neuer Dienst, kein Broker.
2. Caddy-Snippet `console_api` mit `route { }` auf allen 17 App-Hosts (Orchestrator).
3. Rechte je Modul aus Gruppen-Header (`admins` = alles; `return True`-Module für alle; sonst
   `tool-<app>`), Tabelle `customers/lib/console/modules.js`, Test gegen `access-control.yaml`.
   Nicht berechtigte Module werden **nie** angefragt.
4. Deep-Link-Konvention verbindlich: `?customer=<centralId>` (uuid). Jede App parst **beides**
   (uuid → `central_id`, Zahl → lokale ID). `summary`/`attention`/`search` liefern nur noch uuid.
   Die Shell hängt `?customer=` nur an Ziele mit `customerAware: true`.
5. Kundenkontext: Cookie `stack_customer` auf der Basisdomain (wie `theme`), Wert
   `<centralId>|<encodeURIComponent(name)>|<number>`; `window.stack.customer` + Ereignis
   `stack:customer` auf `document`. Kein Secret, nur UI-Wirkung; alles Fachliche prüft der Server.
6. Ereignisbasis `stack.event/1`: Tabelle `events` in customers, `POST /api/internal/events`,
   Bibliothek `customers/client/stack-events.js` (Outbox, Retry, Dead-Letter). Diese Runde:
   Emitter in customers, tickets, status. `events` ist Anzeige-Ebene, kein Audit-Ersatz.
7. Kundenstamm-Hygiene: partieller UNIQUE-Index auf `name_norm`, Tabelle `reconcile_findings`,
   Ansicht `#/abgleich` (kein Auto-Merge), `speak` ins Cockpit, Summary-Schema mit `kind`.
8. doku: „Neuer Kunde" wird „Kunde aus dem Kundenstamm anbinden"; Papierkorb wandert in die
   Verwaltung; additive Migration `017` für Merge-Befunde; Fan-out-Endpunkte liefern nie Geheimnisse.
9. Design: Alias-Token-Schicht (keine Umbenennung), gezielte Reduced-Motion-Regel, Skip-Link,
   `.chip`/`.tab-btn` Touch-Ziele, neue Shared-Bausteine Toast, Degraded-Banner, Filterleiste,
   Sidepanel/Sheet, Dialog-Fokusfalle als `shared/dialog.js`.
10. Agent/RMM: keine unsichere Zwischenlösung; Umsetzung nur der Punkte, die der Sicherheits-
    bericht als „jetzt sicher machbar" ausweist; UI/Doku nennen den Agent nicht produktionsreif.

### 1.1 Korrekturen aus dem Sicherheitsbericht (verbindlich, ersetzen Punkt 5 oben)

- **Drittes Secret `CONSOLE_PROXY_SECRET`**: kennt nur Caddy und `customers`. Caddy setzt im
  Snippet `console_api` `header_up X-Console-Auth {env.CONSOLE_PROXY_SECRET}` (zusätzlich zu
  `X-Internal-Auth`). Der Router `/api/console/*` in customers verlangt `X-Console-Auth`
  (timing-safe, fail-closed bei leerer Variable) — keine Oder-Verknüpfung mit dem
  Kundenstamm-Secret. `/api/internal/*` ignoriert weiterhin alle `X-Authentik-*`-Header (Test).
- **Kein Kundenkontext-Cookie auf der Basisdomain** (`sites.<domain>` bekäme ihn mit). Der aktive
  Kunde liegt serverseitig in den Prefs (`activeCustomer:{id,name,number}|null`, `PUT
  /api/console/prefs`). Die Shell liest ihn aus `/api/console/nav`, hält ihn in
  `window.stack.customer`, cached ihn nur per-Origin in `sessionStorage` für den Sofort-Render.
  Ohne API (statischer Modus) gibt es keinen Kundenkontext, nur `?customer=`-Deep-Links.
- **Aufrufer-Kontext beim Fan-out**: customers sendet an `/api/internal/attention|search` die
  Header `X-Console-Actor: <username>` und `X-Console-Groups: a|b|c`. Jede App wendet ihre
  eigenen Sichtbarkeitsregeln an. `know` liefert für die Console nur, was ein normal angemeldeter
  Nutzer in der Oberfläche sehen darf (bestehende `/api/internal/search` ohne Filter bleibt für
  tickets, Kommentar „nicht für die Console"; Console nutzt `scope=console` oder eigene Route).
  `doku` liefert **nie** `access_credentials`, nie `machine_guid/smbios_uuid/serial`, nie Chiffrate.
- **Invariante**: der aktive Kunde ist niemals Autorisierungsquelle; jede Serverprüfung leitet den
  Kunden aus dem eigenen Pfad-/Query-Parameter ab (Regressionstest in customers).
- Command Palette: Aktionen führen nur zu regulären App-Routen (Navigation, Formular vorbelegt),
  nie direkt ausführend; Ergebnisse werden als Text gerendert (`textContent`), nie als HTML.
- Attention Queue unterscheidet „nicht erreichbar" (Modul antwortet nicht) von „kein Zugriff"
  (Modul nicht berechtigt: wird gar nicht angefragt und nicht als degradiert gezählt).
- Agent/RMM: Reifegrad-Formulierung „Pilotbetrieb, nicht freigegeben für Kundenverteilung in der
  Breite" in Doku und UI (Hinweisleiste beim MSI-Download). Doku-Migrationen dieser Runde:
  `017_agent_killswitch.sql`, `018_agent_credentials.sql` (RMM-Agent), `019_customer_merge_reconcile.sql`
  (Doku-Console-Agent). Angewendete Migrationen bleiben unangetastet.

## 2. Schnittstellen (verbindlich)

### 2.1 Console-API (customers, hinter `/api/console/*` auf jedem Host)

Auth: Caddy setzt `X-Internal-Auth: CUSTOMERS_INTERNAL_SECRET` + `X-Authentik-*` nach forward_auth.
Alle Antworten JSON; Fehler `{ error }`. Nutzer = `X-Authentik-Username`.

```
GET /api/console/nav
  -> { user:{username,name,email,isAdmin},
       modules:[{ slug, label, group:"kunden"|"service"|"infra"|"toolbox", url, allowed:bool,
                  customerAware:bool, capabilities:["summary","attention","search"] }],
       prefs:{ favorites:[slug], recentCustomers:[{id,name,number,at}], recentModules:[slug],
               savedFilters:{ [slug]:[{name,query}] }, startView:string|null } }
GET /api/console/attention?customer=<centralId>&mine=1
  -> { items:[AttentionItem], degraded:[{ module, reason:"timeout"|"error"|"unavailable" }],
       healthy:{ modules:n, summary:"n Systeme ohne Befund" }, generatedAt }
GET /api/console/search?q=&limit=20&customer=<centralId>
  -> { groups:[{ key:"customers"|"tickets"|"devices"|"docs"|"runbooks"|"knowledge"|"monitors"|"actions"|"modules",
                 label, results:[SearchResult] }], degraded:[…] }
GET /api/console/customers/:id/quick
  -> { customer:{id,name,number,status,city}, primaryContact:{name,email,phone}|null,
       actions:[{ key:"ticket"|"devices"|"doku"|"runbook"|"monitoring"|"credentials", label, url }] }
     (Aktionen nur für Module, die der Nutzer sehen darf; `credentials` nur mit doku-Recht)
GET /api/console/prefs ; PUT /api/console/prefs (Teilobjekt, wird gemerged)
POST /api/console/recent { customer:{id,name,number} } | { module:slug }
GET /api/console/timeline?customer=<centralId>&limit=50 -> { events:[Event] }
```

```
AttentionItem = { id:"<module>:<stableId>", severity:"critical"|"warning"|"info", module:slug,
  customer:{id,name}|null, object:{type,label,url}, problem, since:iso, impact:string|null,
  owner:string|null (Username wie X-Authentik-Username), ownerName:string|null (Anzeige),
  action:{label,url} }
  Apps liefern ihre Items bereits nach Severity sortiert; die Console sortiert erneut
  (critical → warning → info, dann since) und kappt danach bei 50 je Modul. (Präzisierung nach
  Review-Runde 1, 2026-09-22.)
SearchResult = { type, label, sub:string|null, url, customer:{id,name}|null, score:number }
```

### 2.2 Interne Endpunkte je App (Auth: `X-Internal-Auth` = `CUSTOMERS_INTERNAL_SECRET`, wie `summary`)

```
GET /api/internal/attention           -> { items:[AttentionItem] }   (ohne customer-Filter; Console filtert)
GET /api/internal/search?q=&limit=    -> { results:[SearchResult] }  (q >= 2 Zeichen, limit <= 20)
GET /api/internal/customers/:centralId/summary -> { items:[{ kind, label, value, url, severity? , meta? }] }
   kind ∈ ticket|device|alarm|backup|license|runbook|contract|change|count
```
Fehlersemantik einheitlich: falsches Secret → 404; unbekannter Kunde → 404; Timeout-Budget 3 s.
**Nie** Geheimnisse (Passwörter, Tokens, Credential-Inhalte, IPs nur wenn fachlich nötig) in
`attention`/`search`. URLs absolut (`PUBLIC_BASE_URL`/DOMAIN) mit `?customer=<centralId>`.

### 2.3 Ereignisse

```
POST /api/internal/events  { events:[Event] }  -> { accepted, ignored }
Event = { schema:"stack.event/1", event_id:uuid, type, ts:iso, customer_id:centralId|null,
          actor:{kind:"user"|"system"|"agent", name}, subject:{type,id,label,url}, data:{} }
```
Typen dieser Runde: `customer.created|updated|merged|deleted|restored|purged`,
`ticket.created|closed|sla_at_risk`, `monitor.failed|recovered`, `backup.heartbeat.missed`.
Bibliothek: `customers/client/stack-events.js` → `createEventEmitter({ app, baseUrl, secret,
adapter: sqliteOutbox(db) | pgOutbox(pool), intervalMs })`, `emit(event)` synchron in die Outbox,
Versand im Batch, Backoff 15 s→1 min→5 min→30 min, nach 8 Versuchen `dead_at`. Kopien
`<app>/lib/stack-events.js` byte-identisch (Test in `customers/test/client-copies.test.js`).

### 2.4 Assistent je Modul

```
GET /api/assistant/profile -> { title, intro, placeholder, examples:[string], capabilities:[{key,label,risk:"read"|"write"|"critical"}] }
```
Widget: lädt Profil; ohne Profil generischer Text („Fragen Sie nach Kunden, Tickets oder
Geräten…", kein Port-Beispiel). Schreibende Aktionen weiterhin propose-then-confirm mit Vorschau,
betroffenen Objekten, Risiko, Bestätigung, Ergebnis; Server auditiert (`X-Via-Assistant`).

### 2.5 Shell-Markup-Vertrag je App-Seite

```html
<body>
  <a class="skip-link" href="#<main-id>">Zum Hauptinhalt</a>       <!-- erstes Element -->
  <header class="app-header">
    <span class="brand">…</span>                                   <!-- bleibt -->
    <!-- app-shell.js fügt hier <nav class="shell-nav" aria-label="Hauptnavigation"> ein -->
    <nav aria-label="Kontoaktionen"> … Theme, Konto … </nav>       <!-- bestehende nav, nur aria-label neu -->
  </header>
  <main id="view|main"> … </main>                                 <!-- id vorhanden (bestehende id behalten) -->
  … <script src="/shared/account-menu.js"></script>
  <script src="/shared/app-shell.js"></script>                    <!-- NEU, vor assistant-widget -->
  <script src="/shared/assistant-widget.js"></script>
```
Head: nach `links.js` zusätzlich `<link rel="stylesheet" href="/shared/app-shell.css">`.
Die Shell rendert: Hauptnavigation (Übersicht, Kunden, Service Desk, Dokumentation, Monitoring,
Runbooks, Wissen), Toolbox-Menü, Kundenchip (+Menü), Suche/Ctrl+K (Command Palette), Mobil-Sheet.
Statisch aus `window.stack.url()`; `/api/console/nav` reichert an (Rechte, Favoriten, Zuletzt).
Session-Ablauf (302/opaqueredirect) → Seite neu laden. Apps mit `data-app` setzen den aktiven
Bereich; `data-shell-customer="off"` auf `<html>` markiert Werkzeuge ohne Kundenbezug.
Apps reagieren auf `stack:customer` optional (Filter setzen), verpflichtend nur beim Laden via `?customer=`.

## 3. Dateihoheit (ein schreibender Agent je Datei)

| Paket | Agent | Dateien |
|---|---|---|
| Orchestrator | Fable | `caddy/Caddyfile`, `docker-compose*.yml`, `scripts/dev/dev-proxy.js`, `scripts/ci.sh`, `authentik/`, `docs/` (außer Agentenberichte), Deploy |
| Customers-Kern | Opus | alles unter `customers/` **plus** `<app>/lib/customers-sync.js` und `<app>/lib/stack-events.js` in allen Apps (Kopien) |
| Shell/Design | Opus | `shared/*` (tokens.css, app-shell.js/.css, dialog.js, assistant-widget.js, design.html, Caddyfile) |
| Dashboard | Sonnet | `dashboard/*` |
| Tickets | Opus | `tickets/*` außer `lib/customers-sync.js`, `lib/stack-events.js` |
| Status | Opus | `status/*` außer Kopien |
| Doku (+RMM) | Opus | `doku/*` außer Kopien, `agent/*` |
| Know | Sonnet | `know/*` |
| Kleine Module | Sonnet | `runbooks/*`, `emergency/*`, `go/*`, `speak/*` außer Kopien |
| Einbindung Werkzeuge | Sonnet | `convert/public`, `lookup/public`, `share/public`, `pass/public`, `profile/public`, `sites-admin/public`, `labels/public` (nur index.html/styles: Shell-Markup, Skip-Link, main-id, nav aria-label) |
| QA | Sonnet | nur `docs/plans/2026-09-22-qa-*.md`, `docs/plans/qa/` |

Kopien-Regel: `customers/client/*.js` ändert nur der Customers-Agent und zieht alle Kopien im
selben Schritt nach. App-Agenten benutzen die Kopie nur.

## 4. Phasen und Reihenfolge

- **Phase A (parallel)**: Customers-Kern (Console-API, Prefs, Reconcile, Events-Basis), Shell/Design,
  Dashboard, Einbindung Werkzeuge, Caddy (Orchestrator).
- **Phase B (parallel, je App)**: tickets, status, doku, know, kleine Module — jeweils
  `attention`/`search`/Deep-Link-uuid/Summary-`kind`/Assistent-Profil/A11y-Tabellen + die
  modulspezifischen UX-Punkte aus dem UX-Konzept.
- **Phase C (in dieser Runde als Grundlage)**: Events-Emitter in customers/tickets/status,
  Timeline im Cockpit; doku/runbooks-Emitter als Folgeticket.
- **Danach**: Orchestrator: CI, Staging-Deploy, Review-Runde 1 (code-review), Korrekturen,
  QA-Nachher, Review-Runde 2, Promote.

## 5. Nicht in dieser Runde (bewusst)

Message-Broker, Workflow-Engine, Umstellung lokaler IDs auf uuid, Auto-Merge, Authentik-/if/user/-
Reskin, Code-Signing ohne Zertifikat, vollständiger Customer-Digital-Twin (nur Beziehungsgrundlage in
doku bleibt wie vorhanden), Alarm-Abhängigkeiten in status (Folgeticket).
