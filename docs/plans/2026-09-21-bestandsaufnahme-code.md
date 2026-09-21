# Bestandsaufnahme Code 2026-09-21

Stand: Branch `feat/verkaufsreife`, lokaler Klon `C:\Users\User\emha-stack` (Arbeitsbaum mit
uncommitteten Änderungen anderer Sessions; die drei heute neu angelegten Verzeichnisse `tickets/`,
`runbooks/`, `emergency/` sind auf Anweisung **nicht** geprüft). Nur gelesen, nichts geändert.

Abgrenzung: Sicherheit steht in `docs/sicherheit-audit-2026-09-16.md` und
`docs/plans/2026-09-21-bestandsaufnahme-sicherheit.md` (H1 Policies, M1 sites-Basic-Auth, M2/M3
Installer/Proxy-CIDRs), Dokumentation/Produktreife in `docs/plans/2026-09-21-bestandsaufnahme-doku-produkt.md`.
Dieser Bericht wiederholt deren Befunde nicht, sondern prüft Bauregeln, Bugs, Tests, Halbfertiges,
UI-Konsistenz und Abhängigkeiten je App. Methode: skriptgestützte Musterprüfung über alle
`server.js`/`lib/`/`public/` (Regex), gezieltes Lesen der Treffer; große Dateien (`doku/server.js`
6.082 Zeilen, `doku/public/app.js` 7.335 Zeilen) nur abschnittsweise.

Prioritäten: KRITISCH (Datenverlust/Sicherheit/Crash) > HOCH (sichtbarer Funktionsfehler) >
MITTEL > NIEDRIG.

---

## 1. Kurzfassung

- **Kein KRITISCH-Befund** im Code. Die Bauregeln 11–17 (Internal-Auth als erste Middleware mit
  `timingSafeEqual` und fail-closed, `headerUtf8`, async-Route-Wrapper, zentrale
  Fehler-Middleware ohne `err.message`, `unhandledRejection`-Netz, Lockfile + `npm ci`, kein
  Inline-Script, kein `on*=`) sind in **allen 13 geprüften Node-Apps erfüllt** — einzige
  Abweichungen: `go` liest `X-Authentik-*` in `server.js` ohne `headerUtf8` (Prüfung in `lib/`
  nötig), `sites-admin` parst den Body vor der Internal-Auth-Prüfung, `sites` hat einen
  `.sites.emha.app`-Fallback im Code.
- **Whitelabel sauber:** keine Host-Literale in Markup oder Logik; alle Treffer auf `emha.app`
  sind Kommentare. Head-Reihenfolge, `data-link`/`data-brand`, Kontomenü (Profil/Passwort/Admin/
  Abmelden), Theme-Toggle sind in allen 12 App-Seiten byte-identisch.
- **Größter sichtbarer Makel (HOCH):** das Assistant-Widget ist in 10 Apps eingebunden, aber nur
  `doku` hat `/api/assistant/interpret`. Der Kunde sieht überall den Knopf und bekommt „Der
  Assistent ist auf dieser Seite noch nicht verfügbar.“
- **Tests:** 862 Unit-Tests in 12 Apps + doku-API-Tests gegen Wegwerf-DB. **`profile` hat 0
  Tests**; `labels` hat entgegen der Annahme 95 (in `tests/`, nicht `test/`). Ungetestet bleiben
  vor allem die Express-Routen selbst (nur doku/agent-api, share/go per manuellem
  Integrationsskript).
- **Halbfertig, für Nutzer sichtbar:** HIBP-Schalter in `pass` (deaktiviert, „noch nicht
  freigegeben“), Feature-Flag `auto_remediation` in `doku` („Noch ohne Wirkung“), `authbrand`
  bricht bei unbekannten Authentik-Stages mit „Dieser Schritt wird noch nicht unterstützt“ ab,
  lookup-PDF mit „reserviertem“ Logo-Feld ohne Upload.
- **Abhängigkeiten:** Node 20 überall (EOL seit April 2026, bekannt); Express 4.22.x (Lockfiles);
  multer 2.3/2.4 (DoS-CVEs von 2.0.0 sind damit erledigt); `pdf-parse` 1.1.4 in `know`
  (unmaintainter Fork mit gebündeltem altem pdf.js — prüfen/ersetzen); `@anthropic-ai/sdk`
  0.32 (2024) in know/doku; `geoip-lite`-Datenbank ohne Update-Pfad in lookup.

---

## 2. Bauregel-Matrix (Regeln 1–17, 21)

| App | IntAuth 1. MW | headerUtf8 | trust proxy | async-Wrapper | Err-MW | unhandledRej. | Body-Limit | Rate-Limit | Lock+npm ci | seed-demo | Widget | Profil-Link | Inline/on*= | Host-Literal |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| know | ✓ (66) | ✓ | – (keine abs. URLs) | ✓ | ✓ | ✓ | 2 MB | ✓ (KI, Import) | ✓ | ✓ | – (Ausnahme) | ✓ | ✓ | – |
| doku | ✓ (101) | ✓ | ✓ | ✓ | ✓ | ✓ | 1 MB | ✓ (10 Stellen) | ✓ | ✓ | ✓ (einzige Impl.) | ✓ | ✓ | – |
| convert | ✓ (54) | ✓ | – | ✓ | ✓ | ✓ | Default 100 kB | **keins** | ✓ | – (stateless) | ✓ | ✓ | ✓ | – |
| lookup | ✓ (48) | ✓ | – | ✓ (`wrapRouteMethods` Z. 33) | ✓ | ✓ | Default | nur Batch | ✓ | ✓ | ✓ | ✓ | ✓ | – |
| speak | ✓ (56) | ✓ | – | ✓ | ✓ | ✓ | Default | **keins** | ✓ | ✓ | ✓ | ✓ | ✓ | – |
| pass | ✓ (43) | ✓ | ✓ | ✓ (route-safety) | ✓ | ✓ | 256 kB | ✓ öffentl. | ✓ | – (Einmal-Geheimnisse) | ✓ | ✓ | ✓ | – |
| share | ✓ (80) | ✓ | ✓ | ✓ | ✓ | ✓ | Default + multer | ✓ öffentl. | ✓ | ✓ | ✓ | ✓ | ✓ | – |
| go | ✓ (50) | **? (server.js liest X-Authentik ohne latin1-Decode; lib prüfen)** | ✓ | ✓ | ✓ | ✓ | 1 MB /api, 16 kB öffentl. | ✓ öffentl. | ✓ | ✓ | ✓ | ✓ | ✓ | – |
| profile | ✓ (50) | ✓ | ✓ | ✓ | ✓ | ✓ | Default | keins (unkritisch) | ✓ | – | ✓ | – (ist selbst profile) | ✓ | – |
| status | ✓ (49) | ✓ | ✓ | ✓ | ✓ | ✓ | 256 kB | ✓ öffentl. | ✓ | ✓ | ✓ | ✓ | ✓ | – |
| labels | ✓ (59) | ✓ | ✓ | ✓ | ✓ | ✓ | Default + multer 5 MB | keins | ✓ | ✓ | ✓ | ✓ | ✓ | – |
| sites (Gateway) | n/a (öffentlich, by design) | n/a | ✓ | teils (Middleware async mit next(err)) | ✓ | – (kein Netz in server.js) | – | ✓ Fehlversuche | ✓ | – | n/a | n/a | n/a | **`.sites.emha.app` Fallback `lib/app.js:13`** |
| sites-admin | ✓, **aber `express.json` davor (`lib/app.js:39` vs `:48`)** | ✓ | – | – (alle Routen sync) | ✓ | ✓ | 16 kB | keins | ✓ | – | ✓ | ✓ | ✓ | – |
| dashboard (statisch) | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | ✓ | **fehlt** (`dashboard/index.html`) | ✓ | – |
| authbrand (statisch) | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | n/a | – (Login-Seite) | n/a | ✓ | – (nur Kommentare) |

Weitere regelnahe Beobachtungen:
- **Regel 17 (JSON.parse von LLM-Ausgaben):** `know/server.js:421` hat den eigenen try/catch mit
  degradierter Antwort (Vorbild). `know/server.js:277` (`/api/structure`) und `:1543`
  (`bulkStructureEntries` → `/api/import`) sowie `doku/server.js:5447` (`/api/assistant/interpret`)
  liegen zwar in einem äußeren try/catch (kein Crash, kein Hänger), enden aber als generisches
  500 statt der geforderten degradierten Antwort. MITTEL.
- **Regel 16 (jsonb):** doku schreibt jsonb ausschließlich über `JSON.stringify` (5 Stellen), know
  ebenso (`import_cache.candidates`, Z. 1580). Keine Rohschreibung gefunden.
- **`uncaughtException`** fängt keine App — richtig so (Container-Neustart durch Compose).
- **`SIGTERM`** behandelt keine App: `docker stop` wartet 10 s, dann SIGKILL. Laufende
  Uploads (share, convert 200 MB) oder ElevenLabs-Aufrufe (speak) werden hart abgebrochen. NIEDRIG.
- **Ressourcen/Timer:** `setInterval` ohne `.unref()` in convert (Job-Sweep), lookup (2×: Watchlist
  stündlich, Digest wöchentlich), speak (1×), pass (1×), share (3×) — nur kosmetisch, da die
  Prozesse ohnehin dauerhaft laufen. doku und go rufen `.unref()`.

---

## 3. Befunde je App

### 3.1 know — **verkaufsreif**
Kern sauber, 79 Tests auf allen reinen Modulen (markdown, links, visibility, review, shareLinks,
rateLimit, seed). Assistant-Widget bewusst nicht eingebunden (eigener KI-FAB).
- MITTEL — `server.js:277` und `:1543`: LLM-JSON ohne eigenen try/catch (siehe Regel 17 oben).
  Ein `/api/import` mit kaputter Modellantwort endet als 500 „Import fehlgeschlagen“ statt
  „Antwort nicht verwertbar, bitte erneut“. Datei: `know/server.js:277`, `:1543`, `:1550-1590`.
- MITTEL — `pdf-parse` (Lockfile 1.1.4) für PDF-Import (`extractImportText`). Das Paket ist ein
  unmaintainter Fork mit eigenem gebündelten pdf.js; ob die 1.1.4-Ausgabe pdf.js ≥ 4.2.67
  (CVE-2024-4367, JS-Ausführung über Type1-Fonts) enthält, ist ohne Netz nicht prüfbar. Da die
  Datei aus Benutzer-Uploads stammt: prüfen, ggf. auf `pdfjs-dist` direkt oder `pdftotext`
  (poppler, wie in convert) umstellen. Datei: `know/package.json`, `know/server.js` (require).
- NIEDRIG — `public/app.js`: 27 `innerHTML`-Zuweisungen; das Escaping (`esc()`) ist vorhanden,
  eine vollständige Durchsicht war im Rahmen nicht möglich.
- NIEDRIG — keine Tests für die Express-Routen (Sichtbarkeit/Mandanten-Filter wird nur auf
  Lib-Ebene getestet).

### 3.2 doku — **fast** (funktional das reifste Modul, aber Monolith mit Restlücken)
6.082 Zeilen `server.js` + 20 Module, 138 Routen, 15 Testdateien mit 120 Tests (Root-Ebene, nicht
`test/`) plus `agent-api.test.js` gegen Wegwerf-DB (CI). Verschlüsselung, Migrationen (13,
SHA-256-geprüft), Transaktionen (5× BEGIN/COMMIT/ROLLBACK mit `client.release()`), Rate-Limits je
Nutzer, Soft-Delete, Audit — alles vorhanden. Rule-Matrix vollständig grün.
- MITTEL — **Keine ID-Validierung** (`app.param` fehlt in doku, know, go, share, speak, labels,
  status): `GET /api/customers/abc/locations` → Postgres „invalid input syntax for type integer“
  → 500 statt 400/404. Datei: `doku/server.js` (z. B. `:2224`, `:2257`, `:2308`), gleiches Muster
  in `know`, `go`, `share`. Fix: ein `app.param("id", …)` mit `Number.isInteger`-Prüfung je App.
- MITTEL — `server.js:5447`: LLM-JSON ohne eigenen try/catch (endet als 500 in `:5491`).
- MITTEL — `public/app.js`: 7.335 Zeilen, 93 `innerHTML`-Zuweisungen in einer Datei; kein
  Modulschnitt wie in `go/public/views-*.js`. Wartbarkeit, nicht Funktion.
- NIEDRIG — Feature-Flag `auto_remediation` („Checks dürfen Tasks auslösen. Noch ohne Wirkung.“,
  `doku/feature-flags.js:610`) ist in der Flag-Verwaltung sichtbar, tut aber nichts.
- NIEDRIG — Routen ohne UI-Aufruf: `/api/device-types`, `/api/sync-rules/:id`, `/api/ports/:id`,
  `/api/tags/:id` (DELETE), `/api/general-devices/:id/suggestions`. Teils bewusst
  (`/api/agent/download/:kind` laut Kommentar `:2676` absichtlich nicht verlinkt); die übrigen
  entweder verdrahten oder streichen.
- NIEDRIG — `package.json` hat kein `"test"`-Script; CI ruft `node --test` direkt. Für Einheitlichkeit
  ergänzen.
- OK — `${table}` in SQL (`:1747`, `:2224` ff.) kommt ausschließlich aus dem serverseitigen
  `RECORD_TYPE_REGISTRY`, nie aus Eingaben. Downloads (`:2684`, `:3360`) laufen über
  `agentFileInfo(kind)`-Whitelist, kein Pfad-Traversal. Multer-Limits 5 MB/25 MB.

### 3.3 convert — **verkaufsreif**
Stateless, 89 Tests auf allen Konvertern, Debian-Image (`node:20-bookworm-slim`) für die
System-Tools. `jobId` kommt aus einer serverseitigen Map (`server.js:247`), der `path.join` mit
`req.params.jobId` (`:255`) ist dadurch unkritisch.
- MITTEL — **kein Rate-Limit**, aber Uploads bis 200 MB (`:123`, `:309` ×20 Dateien) und
  CPU-teure Konvertierungen (LibreOffice, OCR, sharp). Ein angemeldeter Nutzer/ein Skript kann den
  Container mit wenigen parallelen Anfragen lahmlegen. Fix: `rateLimit.perUser` wie in know
  (`know/lib/rateLimit.js`) auf `/api/upload*`, `/api/ocr`, `/api/documents/convert`.
- NIEDRIG — `jobs`-Map im Speicher (`:129`): Container-Neustart verliert hochgeladene, noch nicht
  konvertierte Dateien (Fehlertext „bitte erneut hochladen“ existiert, ist also bedacht).
- NIEDRIG — kein `seed-demo.js` — korrekt, kein Datenbestand.

### 3.4 lookup — **fast**
88 Tests; `wrapRouteMethods`/`errorHandler` aus `lib/route-safety.js` sind eingesetzt (Z. 33,
1665), SSRF-Guard vor jeder Zielauflösung, Validierung als eigener Schritt vor dem Persistieren
(`:1320` — Regel 16 erfüllt).
- MITTEL — **Read-modify-write ohne Sperre** auf `watchlist.json`: der stündliche Hintergrundlauf
  (`:1363-1370`) liest die Liste, prüft jeden Eintrag sequentiell (kann Minuten dauern) und
  schreibt die *gesamte* Liste zurück. Ein `POST /api/watchlist` oder `DELETE` in dieser Zeit
  wird überschrieben (verlorener Eintrag bzw. gelöschter Eintrag kehrt zurück). Gleiches Muster
  `runWeeklyDigests` (`:1387`). Fix: nur die geprüften Felder je ID zurückmergen statt die Liste
  zu ersetzen, oder ein Mutex um Lesen/Schreiben.
- MITTEL — Rate-Limit nur für `/api/batch-check`; die Einzelchecks (`/api/tls-deep`,
  `/api/blacklist` = viele DNSBL-Abfragen, `/api/whois` = `execFile`) sind ungedrosselt.
- NIEDRIG — Watchlist/History als JSON-Dateien auf dem Volume (`history.json` auf 500 Einträge
  gekappt, `:1414`) — funktional, aber kein Konzept für Mehrfachinstanzen.
- NIEDRIG — PDF-Bericht reserviert eine Logo-Fläche ohne Upload/Konfiguration („no
  upload/branding config exists yet“, `:1611`). Halbfertig, aber unsichtbar (leerer Kasten).
- NIEDRIG — `geoip-lite` (Datenbank im Paket, Stand des Releases) ohne Update-Skript; `go` hat
  dafür `scripts/update-ip2asn.sh`, lookup nicht.

### 3.5 speak — **fast**
63 Tests (Voices, Presets, Templates, Holidays, Pricing, Library, DB). SQLite über
`better-sqlite3`, Library-Downloads über `id.wav` aus DB-Eintrag (`:568`), kein Traversal.
- HOCH — **`/api/speak` ohne Rate-Limit** (`server.js:251`): jeder Aufruf kann eine
  kostenpflichtige ElevenLabs-/Azure-Synthese auslösen. Ein Skript oder ein hängender Doppelklick
  verbraucht Kontingent ungebremst; `RATE_LIMITED: 429` (`:241`) betrifft nur die Antwort des
  Anbieters. Fix: `perUser(10/min)` + In-Flight-Zähler je Nutzer (S).
- NIEDRIG — `public/app.js`: 0 Leerzustände gefunden (Library leer → leere Tabelle ohne Hinweis?).
  Im Browser prüfen.

### 3.6 pass — **verkaufsreif** (bis auf einen sichtbaren toten Schalter)
Route-Safety, 256-kB-Body, öffentlicher Limiter, `trust proxy`, 65 Tests inkl. Krypto-Envelope
und Route-Sicherheit.
- MITTEL — **HIBP-Schalter sichtbar, aber `disabled`** mit Text „noch nicht freigegeben, deshalb
  aus“ (`pass/public/checker.js:38-39`). Für einen Kunden ist das ein halbfertiges Feature im
  Produkt. Entweder freigeben (k-Anonymity-Abfrage ist unproblematisch, braucht nur Netz vom
  Container) oder Schalter entfernen.
- NIEDRIG — `public/app.js:171` fester Vorlagen-String `{ pattern: "Aa9#-xxxx-9999" }` als
  Platzhalter-Default; 9 `localStorage`-Zugriffe (Verlauf/Presets — zulässig, Theme liegt im Cookie).

### 3.7 share — **verkaufsreif**
Alle öffentlichen Routen (`/d/*`, `/u/*`) mit Limiter, `X-Robots-Tag`, Passwortversuche gedeckelt
(10), Index atomar geschrieben (`lib/store.js:331-335`), 38 Unit-Tests + Integrationsskript.
- MITTEL — Read-modify-write auf `index.json` je Request (`store.loadIndex()` → mutieren →
  `saveIndex`): beim Chunk-Upload mit parallelen `PUT …/uploads/:uploadId` und `complete` können
  zwei Requests dieselbe Ausgangsliste laden und die Änderung des anderen überschreiben
  (verlorene Datei im Index bei erhaltener Datei auf Platte). Fix: eine In-Process-Warteschlange
  um Index-Mutationen (S).
- NIEDRIG — `/api/stats` (`:401`) ohne UI-Aufruf.
- NIEDRIG — `test/integration.js` läuft nur manuell per `docker exec`, nicht in `ci.sh`.

### 3.8 go — **fast**
Sauber modularisiert (`lib/` 15 Module, `routes/` 6, `public/views-*.js`), öffentliche Routen
mit hartem/weichem Limiter und 16-kB-Body, 36 Unit-Tests + Integrationsskript, `.unref()` und
Retention-Job vorhanden.
- MITTEL — **`headerUtf8` fehlt in `server.js`** (liest `X-Authentik-*` 1× direkt). Ob
  `lib/util.js`/`routes/admin.js` die latin1-Korrektur enthalten, ist zu prüfen; sonst werden
  Umlaute in `created_by`/Kontomenü zu „HÃ¤berle“ (Regel 11).
- NIEDRIG — SMTP-Versand laut Memory offen (`views-mailings.js` bietet die Ansicht).
- NIEDRIG — `integration.js` nicht in CI.

### 3.9 profile — **verkaufsreif** (klein, aber ungetestet)
200 Zeilen, Zeilenschlüssel ausschließlich aus `X-Authentik-Username` (kein Fremdzugriff möglich),
`readyz`, Wrapper, Fehler-MW.
- MITTEL — **0 Tests.** Minimum (S, ~6 Tests): `/api/me` Gruppen-Parsing, `PUT`/`GET`-Roundtrip
  gegen Wegwerf-Schema, Kürzung auf 200 Zeichen, `escapeVcardField` (`;`, `,`, `\`), vCard-QR
  ohne Telefon, 401 ohne Username-Header. Dafür `createApp()` aus `server.js` herauslösen (wie
  `sites-admin/lib/app.js`).
- NIEDRIG — keine Formatprüfung für PLZ/Telefon (`cleanField` kürzt nur).
- OK — kein „Profil bearbeiten“ im eigenen Kontomenü ist folgerichtig; kein seed-demo, da
  Nutzerdaten.

### 3.10 status — **verkaufsreif**
157 Tests (die meisten im Stack), SSRF-Guard, Limiter auf Heartbeat und öffentlicher Seite,
`JSON.parse` nur auf eigene DB-Spalten. Keine Abweichung gefunden.
- NIEDRIG — `security_opt no-new-privileges` bewusst ausgenommen (setuid-`ping`) — dokumentiert in
  `docker-compose.yml:14-16`.

### 3.11 labels — **verkaufsreif**
95 Tests in `labels/tests/` (CI-Eintrag `labels:tests:tests/` passt), 17 Validierungs-400er,
Logo-Validierung vor dem Speichern, Multer 5 MB.
- NIEDRIG — kein Rate-Limit auf PDF-Erzeugung (CPU, `bwip-js`/`pdfkit`), unkritisch bei
  Einzelnutzung.
- NIEDRIG — Vorlagen-Store auf Volume (JSON), gleiche Mehrfachinstanz-Einschränkung wie lookup/share.

### 3.12 sites (Gateway) + sites-admin — **fast**
Kleine, testbare `createApp()`-Fabriken (20 + 12 Tests), Slug-Validierung vor jedem
Registry-Zugriff (`__proto__`-Fall bedacht), `rmSync` nur auf validierten Slug.
- MITTEL — `sites/lib/app.js:13`: Fallback `'.sites.emha.app'` im Code (Regel 1: kein Hostname im
  Code). `sites-admin/lib/app.js:33-34` leitet korrekt aus `DOMAIN` ab — gleiche Ableitung in
  `sites` übernehmen.
- NIEDRIG — `sites-admin/lib/app.js:39` `express.json({limit:'16kb'})` **vor** der
  Internal-Auth-Middleware (`:48`); Regel 13 verlangt sie als erste Middleware. Nur 16 kB, daher
  kein praktisches Risiko.
- NIEDRIG — `sites/lib/app.js:60`: `loadRegistry` liest bei jedem Request von Platte (bereits im
  Sicherheitsbericht M1 genannt).

### 3.13 dashboard, authbrand (statisch, Caddy-`templates`) — **fast**
- MITTEL — `authbrand/app.js:148-158`: jede Authentik-Stage außer Identification/Password/
  TOTP-Validate/TOTP-Setup/Access-Denied/Flow-Error endet in „Dieser Schritt wird noch nicht
  unterstützt.“ Sobald ein Kunde Consent-, Captcha-, WebAuthn- oder E-Mail-Stages aktiviert (was
  der Authentik-Standardflow anbietet), ist die Anmeldung tot. Mindestens: Fallback-Link auf die
  Authentik-Originalseite des Flows statt Sackgasse.
- NIEDRIG — `dashboard/index.html`: Kontomenü ohne `data-link="profile"` (Regel 3).

### 3.14 shared/ (Designsystem)
`links.js` (Domain-Ableitung, Whitelist `app:<label>`), `account-menu.js` (ARIA, Escape),
`theme.js` (Cookie auf Basisdomain), `tablist.js`, `tokens.css` (1.782 Zeilen), `design.html` — konsistent,
keine Host-Literale außer Kommentaren.
- HOCH — `assistant-widget.js:284-286`: bei 404 auf `/api/assistant/interpret` antwortet der
  Bot „Der Assistent ist auf dieser Seite noch nicht verfügbar.“ Das Widget ist in convert, lookup,
  speak, pass, share, go, profile, status, labels, sites-admin und dashboard eingebunden — **nur
  doku implementiert den Endpunkt**. Aus Kundensicht: 11 Seiten mit einem Knopf, der nichts kann.
  Fix-Optionen: (a) beim Laden `HEAD/OPTIONS /api/assistant/interpret` prüfen und den FAB bei 404
  gar nicht rendern (S, eine Datei); (b) je App eine Minimal-Implementierung mit 3–5 Aktionen (L).
  Empfehlung: (a) sofort, (b) je Modul nach Bedarf.

---

## 4. Testabdeckung

| App | Dateien | Tests | Deckt ab | Lücke (kritisch) |
|---|---:|---:|---|---|
| know | 12 | 79 | Markdown, Links, Sichtbarkeit, Review, Share-Links, Rate-Limit, Seed, Anthropic-Guard | Routen (Mandantenfilter in SQL), Import-Pipeline |
| doku | 15 (+1 DB) | 120 (+API) | Krypto, Device-Match, Windows-Import, Permissions, Command-State, Checks, Flags, Retention, Sync, Seed; Agent-API gegen Wegwerf-DB | die ~120 UI-Routen, Export-ZIP, Löschpfade (Soft-Delete/Restore), Verschlüsselungs-Rotation Ende-zu-Ende |
| convert | 10 | 89 | alle Konverter mit Fixtures | Upload/Job-Lebenszyklus |
| lookup | 11 | 88 | alle Lib-Module, Route-Safety, SSRF (indirekt), Report-PDF | Watchlist-Persistenz (Race, s. o.), Whois-`execFile` |
| speak | 10 | 63 | Voices, Presets, Templates, Pricing, Library, DB | `/api/speak`-Pfad mit Engine-Mock |
| pass | 8 | 65 | Krypto-Envelope, Generatoren, Stärke, Secrets, Route-Safety | – |
| share | 6 (+Integr.) | 38 | Store, Uploads, Render, Notify, Limiter, Seed | Index-Race, Chunk-Upload-Zustandsautomat (nur Integrationsskript, manuell) |
| go | 10 (+Integr.) | 36 | ASN, UA, Enrich, Stats, Client-Data, Limiter, Seed, Smoke | Routen (nur Integrationsskript, manuell) |
| profile | 0 | **0** | – | alles (s. 3.9) |
| status | 16 | 157 | alle Checker, Alerts, Scheduler, SSRF, State, Maintenance | – |
| labels | 12 | 95 | Formate, Barcode, PDF, ZPL, CSV, Logo, Templates | – |
| sites | 4 | 20 | App, Auth, Limiter, Registry | – |
| sites-admin | 3 | 12 | App, Auth, Registry | – |
| **Summe** | | **862** | | |

CI (`scripts/ci.sh`): Installer-Syntax + `scripts/install/test.sh`, doku `node --test` + API-Tests
gegen Wegwerf-DB, Unit-Tests aller Apps im jeweiligen Image, Docker-Builds geänderter Apps,
Caddyfile-Validierung (Prod + Staging), Migrations-Prüfsummen, Backup-Umfang. Solide; es fehlen
nur die beiden Integrationsskripte (share, go) und ein Browser-Smoke (Login end-to-end), der
laut Arbeitsregel ohnehin manuell gefordert ist.

---

## 5. Halbfertiges und Feature-Flags (Zusammenfassung)

| Wo | Was | Sichtbar für Kunde? | Prio |
|---|---|---|---|
| `shared/assistant-widget.js` + 11 Seiten | Widget ohne Backend | ja, prominent | HOCH |
| `pass/public/checker.js:38` | HIBP-Schalter disabled „noch nicht freigegeben“ | ja | MITTEL |
| `authbrand/app.js:154` | unbekannte Authentik-Stages → Sackgasse | bei Flow-Anpassung | MITTEL |
| `doku/feature-flags.js:610` | `auto_remediation` „Noch ohne Wirkung“ | ja (Flag-Verwaltung) | NIEDRIG |
| `lookup/server.js:1611` | PDF-Logo-Fläche ohne Upload | nein (leer) | NIEDRIG |
| `doku/server.js` | 5 Routen ohne UI (s. 3.2) | nein | NIEDRIG |
| `share/server.js:401` | `/api/stats` ohne UI | nein | NIEDRIG |
| `scripts/ci.sh` (For-Schleife der Testeinträge) | ein literales `\n` in der Wortliste erzeugt den Leereintrag `n` (wird durch `[ -d ]` übersprungen, harmlos) | nein | NIEDRIG |

Keine `TODO`/`FIXME`/`XXX`-Marker im Code (0 Treffer außerhalb von Tests); „noch nicht“ nur in
Nutzertexten. Das Repo ist diesbezüglich ungewöhnlich sauber.

---

## 6. UI-Konsistenz

Geprüft in allen 12 `public/index.html` + dashboard/authbrand:
- Kopfzeile identisch: `<html data-app>` → `tokens.css` → `brand.css` → `favicon.svg` →
  `brand.js` → `theme.js` → `links.js` → `styles.css`; Theme-Toggle byte-identisch
  (`id="theme-toggle"`, `aria-label="Dark Mode umschalten"`, Inline-SVG); Kontomenü mit Profil/
  Passwort/Admin(hidden)/Abmelden in derselben Reihenfolge (Ausnahme profile, dashboard s. o.).
- `role="tablist"` (shared `tablist.js`) nur in go und status statisch; doku, convert, lookup,
  speak, pass, share laden `tablist.js` und rendern Tabs dynamisch — konsistent.
- Leerzustände: doku (34), lookup (19), status (9), pass (9), go (7), know (4), convert (3),
  share (3), labels (1), sites-admin (1); **speak und profile: 0** → speak-Library leer prüfen.
- Status nie nur per Farbe: `status-dot`-Klassen in doku (3) und status (1) — dort mit Text
  daneben; `aria-live` in doku, share, speak; know, lookup, go, status haben keine
  `aria-live`-Region für Fehlermeldungen (Screenreader erfahren Fehler nicht). NIEDRIG.
- Kein Emoji als Icon gefunden; Theme im Cookie (`theme.js`), `localStorage` nur für App-Präferenzen
  (doku `doku_vlan_mode`, labels `labels_format`, pass Verlauf/Presets, lookup 3×).

---

## 7. Abhängigkeiten (Sichtprüfung `package.json` + Lockfile-Auflösung, kein `npm audit`)

| Paket | Wo | Auflösung | Bewertung |
|---|---|---|---|
| Node-Basisimage | alle | `node:20-alpine` / `-slim` / `-bookworm-slim` | Node 20 seit April 2026 EOL (bekannt, Audit 16.09. Punkt 9). Umstieg auf 22 = S je App, aber `better-sqlite3`/`sharp` neu bauen. |
| express | alle | 4.22.2 / 4.22.3 (`^4.21.1`) | aktueller 4.x-Stand; Express 5 nicht nötig. |
| multer | know, doku, convert, share, labels | 2.3.0 / 2.4.0 | DoS-CVEs aus 2.0.0/2.0.1 (2025) sind erledigt; `^2.0.0` in package.json auf `^2.4.0` anheben, damit ein Lockfile-Neuaufbau nicht zurückfällt. |
| pdf-parse | know | 1.1.4 | unmaintainter Fork, bündelt eigenes pdf.js; Uploads aus Nutzerhand → prüfen/ersetzen (MITTEL). |
| @anthropic-ai/sdk | know, doku | `^0.32.1` (2024) | funktioniert (Modellname ist ein String), aber weit hinter aktuellem SDK; Tool-Use/Streaming-Fixes fehlen. NIEDRIG. |
| geoip-lite | lookup, go | `^1.4.10` | Datenbank aus dem Paket-Release, kein Update-Job in lookup. NIEDRIG. |
| pdfkit | know/doku/labels/status `^0.15.1`, lookup `^0.20.2` | zwei Major-Stände | angleichen (NIEDRIG). |
| exceljs | know, doku | `^4.4.0` (2023) | alte Prototype-Pollution-Meldungen betrafen < 4.3; ok. |
| nodemailer | share, status | `^10` | aktuell. |
| undici | status | `^6.21` | 6.x wartet, 7.x aktuell; ok. |
| better-sqlite3 | speak, pass, status | `^11.10` | ok (12.x existiert, kein Zwang). |
| ua-parser-js | go | `~1.0.41` (bewusst gepinnt) | ok. |
| sharp | convert | `^0.35.4` | aktuell. |
| pdf-lib | convert | `^1.17.1` | unmaintained seit 2021, reine Manipulation ohne Skriptausführung; ok. |
| archiver, csv-parse, fast-xml-parser, iconv-lite, js-yaml, qrcode, bwip-js | div. | aktuell | ok. |

Alle 13 Apps: Lockfile vorhanden, Dockerfile mit `npm ci --omit=dev`, `USER node`, kein
`npm install`. Docker-`HEALTHCHECK` liegt in Compose, nicht im Image (ausreichend).

---

## 8. Gesamturteil je App

| App | Urteil | Begründung (eine Zeile) |
|---|---|---|
| know | verkaufsreif | Regeln komplett, 79 Tests; nur LLM-Parse-Degradierung und pdf-parse-Prüfung offen |
| doku | fast | größte Funktionsbreite und beste Backend-Tests, aber Monolith, keine ID-Validierung, Widget-Endpunkt nur hier |
| convert | verkaufsreif | stateless, 89 Tests; Rate-Limit fehlt (leicht nachrüstbar) |
| lookup | fast | Watchlist-Race und ungedrosselte teure Checks |
| speak | fast | `/api/speak` ungedrosselt bei kostenpflichtiger API |
| pass | verkaufsreif | einziger Makel: toter HIBP-Schalter |
| share | verkaufsreif | Index-Race bei parallelen Chunk-Uploads als einziger Restpunkt |
| go | fast | headerUtf8 in server.js offen, SMTP-Versand offen, Integrationstests manuell |
| profile | verkaufsreif | winzig und strukturell sicher, aber 0 Tests |
| status | verkaufsreif | 157 Tests, keine Abweichung |
| labels | verkaufsreif | 95 Tests, keine Abweichung |
| sites/sites-admin | fast | Host-Fallback im Code, Registry-Lesen je Request (Sicherheitsbericht M1) |
| dashboard/authbrand | fast | authbrand-Sackgasse bei unbekannten Stages, dashboard ohne Profil-Link |
| shared | fast | Designsystem konsistent; Widget ohne Backend in 11 Seiten |

---

## 9. Top-15 Fix-Aufgaben (nach Nutzen/Aufwand)

| # | Aufgabe | Prio | Aufwand | Dateien |
|---|---|---|---|---|
| 1 | Assistant-Widget: FAB nur rendern, wenn `/api/assistant/interpret` existiert (Probe beim Laden, 404 → kein Knopf) | HOCH | S | `shared/assistant-widget.js` |
| 2 | `/api/speak` drosseln: `perUser(10/min)` + In-Flight-Zähler je Nutzer | HOCH | S | `speak/server.js:251`, neues `speak/lib/ratelimit.js` (Vorlage `know/lib/rateLimit.js`) |
| 3 | ID-Validierung per `app.param("id")` (Integer-Check → 400) in doku, know, go, share, speak, labels, status | MITTEL | S | je `server.js` direkt nach dem Wrapper |
| 4 | LLM-`JSON.parse` in eigenen try/catch mit degradierter Antwort (Muster `know/server.js:421`) | MITTEL | S | `know/server.js:277,1543`; `doku/server.js:5447` |
| 5 | lookup Watchlist: Hintergrundlauf mergt nur Prüffelder je ID zurück (kein Listenersatz) | MITTEL | S | `lookup/server.js:1363-1370,1387-1394,1255` |
| 6 | share: In-Process-Queue um `loadIndex`→`saveIndex` (serielle Index-Mutation) | MITTEL | S | `share/lib/store.js`, Aufrufer in `share/server.js` |
| 7 | convert: Rate-Limit je Nutzer auf Upload/OCR/Dokumentkonvertierung | MITTEL | S | `convert/server.js:141,312,493,616` |
| 8 | profile: `createApp()` herauslösen + 6 Unit-Tests | MITTEL | S | `profile/server.js` → `profile/lib/app.js`, `profile/test/app.test.js`, `scripts/ci.sh` (Eintrag) |
| 9 | pass: HIBP-Check freigeben (k-Anonymity gegen `api.pwnedpasswords.com`, serverseitig mit Timeout) oder Schalter entfernen | MITTEL | S/M | `pass/public/checker.js:38`, ggf. `pass/server.js` |
| 10 | authbrand: unbekannte Stage → Link auf den Authentik-Standardflow statt Sackgasse | MITTEL | S | `authbrand/app.js:148-158` |
| 11 | go: `headerUtf8` in `server.js` und alle `X-Authentik-*`-Lesestellen in `lib/`/`routes/` prüfen | MITTEL | S | `go/server.js`, `go/lib/util.js`, `go/routes/admin.js` |
| 12 | sites: `SITE_SUFFIX` aus `DOMAIN` ableiten wie sites-admin, Literal entfernen; sites-admin: `express.json` hinter die Internal-Auth-MW | MITTEL/NIEDRIG | S | `sites/lib/app.js:13`, `sites-admin/lib/app.js:39-55` |
| 13 | know: `pdf-parse` durch `pdftotext` (poppler, wie convert) oder aktuelles `pdfjs-dist` ersetzen | MITTEL | M | `know/server.js` (extractImportText), `know/package.json`, `know/Dockerfile` |
| 14 | lookup: Rate-Limit auf `/api/tls-deep`, `/api/blacklist`, `/api/whois`, `/api/fullcheck` (Vorlage `batchRateLimiter`) | MITTEL | S | `lookup/server.js:592,1076,1124,1222` |
| 15 | Kleinkram in einem Durchgang: dashboard Profil-Link; doku `auto_remediation`-Flag ausblenden bis wirksam; doku `"test"`-Script; multer auf `^2.4.0`; pdfkit angleichen; `share`/`go` Integrationsskripte in `ci.sh`; `ci.sh`-`\n`-Tippfehler; `aria-live` für Fehlertexte in know/lookup/go/status | NIEDRIG | S–M | `dashboard/index.html`, `doku/feature-flags.js`, `doku/package.json`, 5× `package.json`, `scripts/ci.sh`, 4× `public/app.js` |

Nicht in dieser Liste, weil im Sicherheitsbericht von heute bereits geführt: Authentik-Policies
für go/status/labels (H1), sites-Basic-Auth/Registry-Cache (M1), Installer-Passwort im argv (M2),
Trusted-Proxy-CIDRs (M3), Node-22-Umstieg (Audit 16.09.).
