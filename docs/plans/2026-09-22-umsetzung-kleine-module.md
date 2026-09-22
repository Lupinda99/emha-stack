# Umsetzung Kleine Module: runbooks, emergency, go, speak (2026-09-22)

Bericht zum Auftrag `docs/superpowers/plans/2026-09-22-auftrag-umsetzung-kleine-module.md`. Grundlage:
Vertrag `docs/superpowers/specs/2026-09-22-ops-console-design.md` (2.2 interne Endpunkte, 2.4
Assistent, 2.5 Shell-Markup), UX-Konzept Abschnitt 8–10, Architektur 1.3/Z5, Frontend-Befund 5–6.

Dateihoheit eingehalten: nur `runbooks/*`, `emergency/*`, `go/*`, `speak/*` verändert (keine
`lib/customers-sync.js`/`lib/stack-events.js`-Kopien angefasst), plus die vier Berichts-/Moduldateien
(`docs/module/runbooks.md`, dieser Bericht).

## Korrekturrunde 1 (Review-Befunde)

Aus `docs/plans/2026-09-22-review1-frontend.md`, `-fachlogik.md`, `-sicherheit.md`, soweit in meinen
vier Modulen belegt:

- **B3 (frontend, P1)**: `go`/`speak` lasen `?customer=` nur aus dem Hash, die Shell schreibt ihn in
  `location.search` — Kundenkontext ging still verloren. Fix wie in `emergency`: `go` mischt
  `location.search` in `params` (Hash gewinnt bei Überschneidung) und springt bei nackter Wurzel-URL
  in `#/campaigns?customer=`; `speak` liest `location.search` als Fallback in
  `applyDeepLinkFromHash()` und spiegelt in den Hash. `runbooks` geprüft: der bestehende
  Boot-Redirect griff nicht, wenn der Link bereits einen eigenen Hash mitbrachte (z. B. `#/runs`) —
  `parseHash()` merged jetzt immer `location.search` als Fallback.
- **Fachlogik #2 (P1) — Vertrag Owner/OwnerName**: `owner` = Username, `ownerName` = Anzeigename.
  runbooks' `assignee` war schon der Username; `attention` liefert jetzt zusätzlich `ownerName` über
  einen `users_seen`-Join. emergency/go haben kein Owner-Konzept, liefern jetzt explizit
  `owner: null, ownerName: null` für ein einheitliches Schema.
- **Fachlogik #18 (P3)**: runbooks- und go-URLs in `attention`/`search` trugen kein `?customer=` —
  ergänzt (`runUrl()` in runbooks, `withCustomer()` in go), Tests angepasst.
- **Fachlogik #22 (P3)**: runbooks-Suche verkettete `description`/`category` per Template-String —
  bei NULL stünde "null" im Heuhaufen. Jetzt `[name, description, category].filter(Boolean).join(" ")`.
- **Fachlogik #4 (P2)**: `customers/lib/console/modules.js` deklariert speak mit
  `capabilities: ["summary", "search"]`, speak hatte aber keine `/api/internal/search` — gebaut
  (durchsucht die Bibliothek über `listLibrary({ q })`), statt die Modulliste (nicht meine
  Dateihoheit) zu verengen.
- **Fachlogik #16 (P2)**: verirrte SQLite-Datei mit zusammengeklebtem Windows-Pfad als Dateiname in
  `speak/` — war zum Zeitpunkt dieser Runde bereits durch einen vorherigen Commit entfernt (Verlauf
  bestätigt); `speak/db.js`/`server.js` lösen `SPEAK_LIBRARY_DIR` normal über `path.join` auf, kein
  Codefehler gefunden, vermutlich ein einmaliger Lauf mit falsch interpoliertem Env-Wert.
- **B19 (frontend, P2)**: „← Dashboard"-Knopf neben der neuen Shell-„Übersicht" aus allen vier
  `index.html` entfernt.
- **Nicht in meiner Dateihoheit, daher nur vermerkt**: Fachlogik #5 (`customers/lib/console/
  modules.js` fehlt „attention" in den Capabilities von emergency/go, obwohl beide die Route seit
  Runde 1 haben) — Endpunkte sind korrekt, die Freischaltung muss im Customers-Kern erfolgen.

Tests: go `test/unit/*` (52/52, inkl. angepasster attention/search-Assertions) und runbooks
`progress.test.js`/`validate.test.js` (20/20) liefen lokal grün. `runbooks/test/internal-attention.test.js`
und `speak/test/customers-sync-enabled.test.js` um Owner/OwnerName-, `?customer=`- und
Such-Regressionen ergänzt, aber weiterhin nur `node --check` lokal (better-sqlite3-Binding fehlt) —
läuft in CI.

## runbooks (größter Teil)

- `GET /api/internal/attention`: überfällige Durchläufe (`warning`, ab 7 Tagen `critical`), fällige
  Wartungs-Runbooks (Vorlagenkategorie „Wartung“, fällig ≤ 7 Tage, `info`), Pflichtschritt
  übersprungen ohne Nachweis-Link (`info`). `GET /api/internal/search`: Vorlagen + laufende
  Durchläufe. Beide hinter derselben Middleware wie `summary` (`CUSTOMERS_INTERNAL_SECRET`, 404
  bei fehlendem/falschem Secret). `summary` bekommt `kind: "runbook"` je Kachel („Laufende
  Durchläufe“ als `x/y`, „Überfällige“ mit `severity: "warning"` bei > 0) und liefert die URL jetzt
  als `?customer=<centralId>` statt der lokalen ID (Z5).
- Deep-Links: `#/runs?customer=<centralId>` zusätzlich zu `customerId=`, `#/runs/new?customer=&
  template=` startet den Neu-Dialog vorbelegt. Die Wurzel-URL `https://runbooks.<domain>/
  ?customer=<centralId>` (Kundenchip-Aktion „Runbook starten“) wird vor dem ersten Rendern in
  `#/runs/new?customer=…` übersetzt — Vorlage wählt man im Dialog.
- **Arbeitsmodus** `#/runs/:id/step/:n`: neue Ansicht `renderRunWorkMode`/`wireWorkMode` in
  `public/app.js` — ein Schritt groß, Fortschritt + Kunde/Objekt im Kopf, Vor/Zurück, Notiz mit
  Auto-Save-Anzeige, Nachweis-Link statt Datei-Upload (neue Spalte `run_steps.proof_url`,
  Migration `version: 3` in `lib/db.js`), verknüpftes Ticket (`runs.ticket_ref`, gleiche
  Migration), Link zur doku-Kundenakte (`?customer=<centralId>`), Überspringen (bestehender Dialog,
  jetzt mit `onSaved`-Callback statt hartem `renderRunDetail`-Aufruf, damit der Arbeitsmodus nach
  dem Speichern weiterspringen kann statt zur Liste zurückzufallen). Tastatur: `Enter` = Erledigt,
  `←`/`→` vor/zurück, beides nur ohne fokussiertes Formularfeld. Mobil (< 640 px) startet ein
  laufender Durchlauf automatisch im Arbeitsmodus beim ersten offenen Schritt; „Alle Schritte“
  führt in die Listenansicht.
- `ticket_ref` außerdem in der normalen Durchlauf-Detailansicht editierbar (Facts-Liste).
- A11y/Shell: Skip-Link, `<main id="main">`, `nav aria-label="Kontoaktionen"`,
  `/shared/app-shell.css`+`.js` verdrahtet (Dateien selbst gehören dem Shell/Design-Agenten — hier
  nur die Einbindung). Alle 6 Tabellen in `public/app.js` bekommen `<caption class="sr-only">` +
  `scope="col"`. Kritische Aktionen „Durchlauf abbrechen“/„… löschen“ nennen jetzt den Durchlauf-
  Titel im Bestätigungsdialog.
- `GET /api/assistant/profile`: Titel „Runbook-Assistent“, drei Beispiele aus dem Auftrag.

## emergency

- `summary`: 403 → 404 (Wunsch 2, neue `customersAuthOk()`-Hilfsfunktion), `kind: "count"` je
  Kachel, URL jetzt `?customer=<centralId>`.
- `?customer=<uuid>` als Query-Variante neben `#/kunden/:id`: `parseRoute()` erkennt
  `#/kunden?customer=<uuid>` und `#/?customer=<uuid>`, löst über `/api/customers` (bereits
  geladene `centralId`-Liste) auf lokale ID auf und leitet auf `#/kunden/<lokal>` um; ein
  eigener Leerzustand, wenn der Kunde (noch) nicht bekannt ist. Wurzel-URL `?customer=` (ohne Hash)
  wird vor dem ersten `route()`-Aufruf in die Hash-Variante übersetzt.
- `GET /api/internal/attention`: Handbuch unvollständig (`info`), Notfallkarte seit über 12 Monaten
  nicht geprüft bzw. nie geprüft (`info`) — je aktivem Kunden mit `central_id`.
  `GET /api/internal/search`: Kunden-Handbücher nach Name.
- Shell: Skip-Link, `<main id="main">`, `nav aria-label`, `/shared/app-shell.*` verdrahtet;
  `@media print { .shell-nav, .shell-customer { display: none !important; } }` ergänzt (die Shell
  hängt Nav/Kundenchip als eigene Elemente ein, `.app-header` allein blendet sie nicht mit aus).
  Alle 6 Tabellen (Kontakte/Systeme/Änderungsprotokoll je zweimal — Ansicht und gedrucktes
  Handbuch) mit `<caption class="sr-only">` + `scope="col"`.
- Tests: `test/customers-sync.test.js` — bestehender Summary-Test auf 404 statt 403 und die neue
  `?customer=`-URL umgestellt, zwei neue Tests für `attention`/`search`.

## go

- `routes/internal.js`: `GET /api/internal/customers/:centralId/summary` antwortet jetzt `404` für
  eine central_id, die der Kundenstamm selbst nicht kennt (Wunsch 3) — über eine neue
  `customersProxy.exists()`-Funktion in `lib/customers.js` (gleicher 60-s-Cache wie die
  Kunden-Combobox). Ist der Kundenstamm nicht erreichbar, bleibt es beim alten Verhalten (Nullen
  statt 404), damit ein Netzfehler nicht wie ein gelöschter Kunde aussieht.
- `schema.sql`: Index auf `customer_central_id` für `mailings`, `pixels`, `images`, `files`,
  `sites` nachgezogen (campaigns/links hatten ihn schon); alle `CREATE INDEX IF NOT EXISTS`,
  wendet sich beim nächsten Start automatisch an (`initDb()` spielt `schema.sql` komplett ein).
- `GET /api/internal/attention`: fehlgeschlagene Mailing-Sendungen (`mailing_recipients.send_error`)
  und abgelaufene Links (`expires_at < now()`), beide `info`. `GET /api/internal/search`:
  Kampagnen + Links.
- Shell: Skip-Link, `nav aria-label="Kontoaktionen"`, `/shared/app-shell.*` verdrahtet (`<main
  id="view">` gab es schon, `.subnav` hatte schon `aria-label`). Beide Tabellen (Live-Treffer,
  Mailing-Empfänger) mit `<caption class="sr-only">` + `scope="col"`.
- Hartcodierte Farben `styles.css:128,257,273,276` → vier neue lokale Alias-Custom-Properties im
  `:root`-Block (`--go-light-surface`, `--go-on-light-surface`, `--go-badge-fg`, `--go-scrim`) —
  bewusst app-lokal, `shared/tokens.css` gehört dem Shell/Design-Agenten.
- Tests: `test/unit/internal.test.js` (neue `buildAttention`/`buildSearch`-Tests, Fake-DB wie
  `buildSummary` schon), `test/unit/schema.test.js` (Index-Check auf alle 7 Tabellen statt nur
  campaigns/links). Alle 52 Unit-Tests laufen lokal grün (go braucht für den Rest Postgres → nur
  Unit-Tests, wie im Auftrag vorgegeben).

## speak

- `?customer=<uuid>` → central_id: speaks lokale Kunden-ID ist selbst eine `crypto.randomUUID()`
  (zufällig gleich geformt wie die zentrale ID, aber ein anderer Wert) — `applyDeepLinkFromHash()`
  löst den Parameter jetzt immer über den geladenen Kunden-Cache (`centralId` → lokale `id`) auf,
  fällt ohne Treffer auf den Rohwert zurück (Rückwärtskompatibilität).
- `summary`-URL liefert jetzt `?customer=<centralId>` direkt aus dem Routenparameter statt
  `customer.id` (der lokalen ID).
- Shell: Skip-Link, `nav aria-label`, `/shared/app-shell.*` verdrahtet, **kein**
  `data-shell-customer="off"` (speak hat Kundenbezug über die Bibliothek). `<main id="view">` gab
  es schon. Keine Tabellen im Frontend (`grep -rn "<table" public/` liefert nichts) — nichts zu tun.
- Tests: `test/customers-sync-enabled.test.js` — Summary-Test prüft jetzt central_id statt lokaler
  ID in der URL.

## Tests (Zusammenfassung)

Lokal ausgeführt und grün: alle reinen Logik-Tests ohne SQLite-Öffnung (runbooks
`progress.test.js`/`validate.test.js`, go `test/unit/*` — 52 Tests inkl. der neuen
attention/search/schema-Tests). **Nicht lokal ausführbar**: alle Tests, die `better-sqlite3`
öffnen (runbooks, emergency, speak) — bekanntes Umgebungsproblem (`ERR_DLOPEN_FAILED`,
NODE_MODULE_VERSION 127 vs. 137, `npm rebuild` wird von der `allowScripts`-Policy geblockt). Diese
Dateien sind syntaktisch geprüft (`node --check`) und folgen eng den bestehenden Testmustern; sie
laufen in CI (Node-Version mit passendem Prebuild).

## Offen

- **Screenshots runbooks Arbeitsmodus hell/dunkel/390 px** (`docs/plans/qa/runbooks/`) konnten
  nicht erzeugt werden: der Server startet lokal mangels `better-sqlite3`-Binding gar nicht
  (dasselbe Problem wie oben, hier aber blockierend statt nur die Tests betreffend). Muss auf
  Staging nachgeholt werden, sobald der Container dort läuft.
- go: `#/mailings` unterstützt bisher kein `?customer=`-Filter (nur `#/campaigns` und `#/links`) —
  war nicht Teil dieses Auftrags, für eine künftige Kundenchip-Filterung auf Mailings aber ein
  Folgepunkt.
- Alle vier Apps: die neuen `/api/internal/attention`/`search`-Endpunkte sind nur gegen die
  Console-API (`customers`) getestet, die selbst außerhalb dieser Dateihoheit liegt — das
  Zusammenspiel (Fan-out, `X-Console-Actor`/`X-Console-Groups`, Degraded-Anzeige) prüft erst die
  Orchestrator-Runde (CI/Review) end-to-end.
- `go/public/UsersUserAppDataLocal…speak.db`-artiger Fund: in `speak/` liegt eine Datei mit
  zusammengesetztem Windows-Temp-Pfad als Dateiname (`speak/UsersUser…speak.db`) — offensichtlich
  ein Artefakt aus einer früheren, fehlgeschlagenen Pfadauflösung einer anderen Sitzung, nicht von
  dieser Runde angelegt und nicht angefasst.
