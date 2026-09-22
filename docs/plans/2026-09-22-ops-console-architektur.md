# Architekturbericht: EMHA Operations Console (Analysephase)

Lead Architect, 2026-09-22. Rahmen: `docs/superpowers/plans/2026-09-22-ops-console-agent-rahmen.md`.
Auftrag: `docs/superpowers/plans/2026-09-22-auftrag-analyse-lead-architect.md`.
Arbeitsbaum `C:\Users\User\emha-stack`, Branch `feat/ops-console`. **Nur gelesen**, einzige
geschriebene Datei ist dieser Bericht. Alle Zeilenangaben beziehen sich auf den Stand dieses
Branches.

---

## 0. Kernaussagen vorweg

1. Die Hypothese des Orchestrators trägt in ihrem Kern (Console-API im Dienst `customers`,
   Caddy-Snippet `console_api`, Rechtefilter nach Gruppen) — **mit vier Korrekturen**, die unten
   ausführlich begründet sind:
   - Das Snippet **muss** `route { }` innerhalb des `handle`-Blocks benutzen. Ohne `route` sortiert
     Caddy `request_header` hinter `forward_auth` und die `X-Authentik-*`-Header kommen leer an —
     genau der live nachgewiesene Fehler von 2026-09-16 (`caddy/Caddyfile:421-426`).
   - `/api/console/*` muss auf **allen 15 App-Hosts** eingefügt werden, und zwar an einer je Host
     unterschiedlichen Stelle: die sechs Hosts mit eigenem Split (`doku`, `pass`, `share`,
     `status`, `go`, `tickets`) importieren `sso_app` gar nicht, bei `go` kollidiert
     `/api/console/*` zusätzlich mit dem Matcher `@admin path … /api/* …` (`caddy/Caddyfile:492`).
   - **Deep-Links tragen heute NICHT durchgängig die `central_id`.** Der Rahmen (Abschnitt
     „Kundenstamm", Punkt „Deep-Links … `?customer=<centralId>`") stimmt nur für `go`. `tickets`,
     `status`, `emergency` und `speak` verlinken mit der **lokalen** ID, `runbooks` benutzt einen
     anderen Parameternamen (`customerId`), `know` benutzt `customerCentralId` bzw. den Klarnamen.
     Das ist die größte Einzelabweichung dieses Berichts und blockiert Punkt 4 der Hypothese
     (Kundenkontext über die Shell) bis zur Vereinheitlichung.
   - Die Ereignisbasis bekommt in dieser Runde **keine Outbox in allen Apps**. Nur `customers`
     (Schreiber und Leser) sowie `tickets` und `status` (Schreiber) werden angebunden; `doku`,
     `runbooks` folgen in Phase C. Begründung in Abschnitt 4.

2. Zwei Befunde aus dem Bestand, die die Console direkt betreffen und unabhängig von ihr repariert
   gehören:
   - **`customers.name_norm` ist nicht UNIQUE** (`customers/lib/db.js:65` — nur `CREATE INDEX`).
     Der Dublettenschutz lebt ausschließlich in `findByNormalizedName()`
     (`customers/lib/db.js:177-182`); `POST /api/internal/customers/match` kennt die Race selbst und
     fängt sie nachträglich ab (`customers/server.js:376-381`). Bei 15 Apps, die beim Start parallel
     `adopt()` fahren, ist das ein reales Fenster.
   - **`doku` biegt bei einem zentralen Merge keine Fremdschlüssel um** (`refs: []` in
     `doku/server.js:390`, bewusst so entschieden, Kommentar `doku/server.js:377-380`). Die Warnung
     landet nur im Containerlog (`doku/server.js:406-410`) — bei echten Kundendaten heißt das:
     nach jedem Merge hängen Geräte, Standorte, Dokumente und Assets am toten Kunden, und niemand
     sieht es in der Oberfläche. Das ist der Hauptgrund für das Reconciliation-Dashboard in
     Abschnitt 2.

3. Was **nicht** nötig ist: kein Blind-Rewrite der lokalen Integer-Primärschlüssel auf UUIDs, kein
   Message-Broker, kein neuer Compose-Dienst, keine Workflow-Engine, kein Umbau der
   `customers-sync.js`-Kopiermechanik. Details in Abschnitt 2.6.

---

## 1. Kunden-ID-Modell — Ist-Zustand, exakt

### 1.1 Das zentrale Modell

`customers` hält die Hoheit. Schema `customers/lib/db.js:32-106`:

- `customers.id TEXT PRIMARY KEY` = `crypto.randomUUID()` (`customers/lib/db.js:164-166`). Wird
  **nie** geändert — weder bei Umbenennung (`updateCustomer`, `customers/server.js:236`), noch beim
  Merge (das Ziel behält `id` und `number`, `customers/lib/merge.js:1-6`), noch beim
  Soft-Delete/Restore. **`central_id` ist damit stabil und unveränderlich.**
- `customers.number TEXT UNIQUE` (`K-1001`, `customers/lib/numbers.js`).
- `meta.version` ist ein globaler, monoton wachsender Zähler; jede Änderung an Kunde *oder* Kontakt
  erhöht ihn (`customers/lib/db.js:150-162`). `GET /api/internal/customers?since=<n>` liefert genau
  `version > n`, inklusive Tombstones (`customers/server.js:360-365`).
- Tombstone-Arten: `deleted_at` (Papierkorb), `merged_into` (zusammengeführt),
  `purged_at` (endgültig, 30 Tage, `customers/lib/trash.js`).

### 1.2 Die Client-Bibliothek

`customers/client/customers-sync.js` (480 Zeilen), byte-identische Kopien unter `<app>/lib/`, erzwungen
von `customers/test/client-copies.test.js`. Modell: zentral ist die Quelle, lokal ist **Cache**;
gelesen wird lokal, geschrieben immer erst zentral (`create/rename/remove`, Zeilen 443-466).

Drei Mechanismen, die für die Console relevant sind:
- `pull()` (Z. 288-360): legt an, aktualisiert, purged, und biegt in einem **zweiten** Durchgang
  Merges um (`remapRefs`, Z. 331-339).
- `adopt()` (Z. 364-389): lokale Zeilen ohne `central_id` werden per
  `POST /api/internal/customers/match` **über den Namen** zugeordnet oder zentral angelegt.
- `findUnlinkedByName()` (Z. 82-84 / 144-147): Notbremse gegen die UNIQUE-Verletzung, wenn die
  Adoption beim Start scheiterte (live auf Prod am 2026-09-21 gesehen, Kommentar Z. 79-81).

Zwei Varianten der Anbindung:
- **Variante A (Cache)**: eigene `customers`-Tabelle + `createCustomerSync`. Apps: doku, tickets,
  runbooks, emergency, status, speak.
- **Variante B (Proxy)**: keine lokale Kundentabelle, stattdessen Spalte `customer_central_id` auf
  den Fachtabellen und ein lesender Proxy mit Cache. Apps: know, go, lookup, labels.

### 1.3 Tabelle je App

| App | lokale ID-Spalte | `central_id` | Uniqueness | Anlage-Pfad | Cockpit-`summary` | Deep-Link, der wirklich ausgewertet wird | Lücken |
|---|---|---|---|---|---|---|---|
| **customers** | `id TEXT` (uuid) | — (Hoheit) | `number` UNIQUE; **`name_norm` nur INDEX** (`lib/db.js:65`) | `POST /api/customers`, `/api/internal/customers`, `/match`, CSV-Import | — | `#/kunden/:uuid` | Dublettenschutz nur in Anwendungslogik; Race in `/match` (`server.js:376-381`) |
| **doku** (PG) | `customers.id SERIAL` | `TEXT UNIQUE` (`migrations/016_central_customers.sql:13`) | ja (Spalten-UNIQUE) | `POST /api/customers` (`server.js:735`) → `sync.create()`; **Fallback rein lokal, wenn `CUSTOMERS_INTERNAL_SECRET` leer** (`server.js:741-748`) | `central-customers.js` (`/:centralId/summary` + `/devices`) | `#/kunden/<lokalId>`, `#/ablauf?kunde=<lokalId>` (`central-customers.js:47,66`) | **`refs: []`** → Merge zieht FKs nicht nach (`server.js:390`); eigener Poll statt Bibliotheks-Timer (`server.js:401-425`) |
| **tickets** | `customers.id INTEGER` | `TEXT` + `idx_customers_central_id` UNIQUE (`lib/db.js:351-356`) | ja | `sync.create()`; zusätzlich Sammelkunde **„Unzugeordnet"** (`lib/db.js:320,336-340`), zentral wieder deaktiviert über `deactivateUnassignedCentrally` (`lib/db.js:437-442`) | `server.js:136-153` | `#/tickets?customer=<lokalId>`, `#/contracts?customer=<lokalId>` (`server.js:148-150`, Parser `public/app.js:379-382`) | Sammelkunde landet als echter Kunde im Stamm, bis die Deaktivierung greift; `name UNIQUE` lokal erzwingt Kollision bei Umbenennung |
| **runbooks** | `customers.id INTEGER` | `TEXT` + UNIQUE-Index (`lib/db.js:103-107`) | ja | `sync.create()` mit `defaults: created_at` (`server.js:94`) | `server.js:115-131` | **`#/runs?customerId=<lokalId>`** (`server.js:126-128`) | Parametername weicht ab (`customerId` statt `customer`) |
| **emergency** | `customers.id INTEGER` | `TEXT` + UNIQUE-Index (`lib/db.js:107-111`) | ja | `sync.create()` | `server.js:104-124` (antwortet 403 statt 404 bei falschem Secret — abweichend von allen anderen) | **`#/kunden/<lokalId>`** als Pfad (`server.js:116`) | Kein Query-Parameter, daher von der Shell nicht anhängbar |
| **status** | `customers.id INTEGER` | `TEXT` + UNIQUE-Index (`lib/db.js:180-184`) | ja | `sync.create()` | `server.js:66-91` | **`#/monitors?customer=<lokalId>`** (`server.js:82`, Parser `public/app.js:1441` erwartet `\d+`) | Parser akzeptiert ausschließlich Ziffern → eine uuid fällt still durch |
| **speak** | `customers.id TEXT` | `TEXT` + UNIQUE-Index (`db.js:71-75`) | ja | `sync.create()` | `server.js:122` — **aber `speak` fehlt in `customers/lib/apps.js`** | `#/bibliothek?customer=<lokalId>` (`public/app.js:142-149`) | Kachel existiert serverseitig, wird nie abgefragt (toter Endpunkt) |
| **know** (PG) | keine Kundentabelle | `entries.customer_central_id TEXT` (`schema.sql`) | keine FK | kein Anlegen; Proxy `lib/customersProxy.js` liest `?since=0` mit 60-s-Cache | `server.js:99-111` + `/api/internal/search` (`server.js:117`) | `?customerCentralId=<uuid>` **oder** `?customer=<Name>` (`lib/customersInternal.js` `summaryUrl`, Parser `public/app.js:436-442`) | Altbestand hängt nur am Freitext-Namen; Zählung mischt beide Welten (`buildSummaryWhere`) |
| **go** (PG) | keine Kundentabelle | `customer_central_id` auf 7 Tabellen (campaigns, links, mailings, pixels, images, files, sites) | keine FK | kein Anlegen; `routes/admin.js:9` Proxy | `routes/internal.js:53-57` (kein Existenzcheck, liefert immer 0 statt 404, Kommentar Z. 10-14) | **`?customer=<centralId>`** (`public/app.js:16-17,40,60`) — als einzige App korrekt | Kachel kann nicht „unbekannt" melden |
| **lookup** | keine Kundentabelle | Proxy `lib/customers-proxy.js` (Timeout 3 s) | — | kein Anlegen | **fehlt** | keiner | kein Cockpit, keine Deep-Links |
| **labels** | keine Kundentabelle | Proxy `lib/customers-proxy.js` (Timeout 3 s) | — | kein Anlegen | **fehlt** | keiner | kein Cockpit, keine Deep-Links |
| **profile / pass / share / convert / sites-admin** | — | — | — | — | — | — | ohne Kundenbezug, bleiben es auch |

### 1.4 Wo heute noch Dubletten entstehen

1. **Race in `/match`** (`customers/server.js:367-383`): zwei Apps adoptieren gleichzeitig denselben
   Namen. Die Nachprüfung fängt den Regelfall ab, aber ohne DB-Constraint bleibt ein Fenster
   zwischen `findByNormalizedName` (Z. 372) und dem `INSERT` in `insertCustomer` (Z. 196-198).
2. **doku ohne Secret** (`doku/server.js:741-748`): `POST /api/customers` legt rein lokal an. In der
   Produktion ist `CUSTOMERS_INTERNAL_SECRET` gesetzt (`docker-compose.yml:296`), aber eine
   Fehlkonfiguration erzeugt stillschweigend nicht-adoptierbare Kunden, die beim nächsten Start
   namensbasiert zentral angelegt werden — als Dublette, wenn der Name inzwischen anders geschrieben
   ist.
3. **Namensbasierte Adoption generell** (`customers-sync.js:372`): `normalizeName()`
   (`customers/lib/normalize.js`) ist die einzige Entscheidungsgrundlage. „Müller GmbH" vs.
   „Mueller GmbH" vs. „Müller G.m.b.H." werden zu drei Kunden. Kein Unschärfevergleich, keine
   Prüfliste, kein Mensch dazwischen.
4. **tickets-Sammelkunde „Unzugeordnet"**: wird bei der ersten Adoption zentral angelegt und danach
   deaktiviert (`tickets/lib/db.js:437-442`). Schlägt die Deaktivierung fehl (Kundenstamm nicht
   erreichbar), bleibt ein sinnloser Kunde `K-xxxx` „Unzugeordnet" für alle 15 Apps sichtbar.
5. **know/go-Altbestand**: Einträge ohne `customer_central_id` werden nur über den Klarnamen
   gezählt (`know/lib/customersInternal.js` `buildSummaryWhere`). Wird der Kunde zentral umbenannt,
   verschwinden sie aus der Zählung, ohne dass irgendwo etwas gemeldet wird.

### 1.5 Fehlende Fremdschlüssel / Uniqueness

| Ort | Befund |
|---|---|
| `customers/lib/db.js:65` | `idx_customers_norm` ist kein UNIQUE-Index |
| `go/schema.sql` | `customer_central_id` auf 7 Tabellen ohne FK (Variante B kann keine haben). Index nur auf `campaigns` (Z. 16) und `links` (Z. 34); **auf `mailings`, `pixels`, `images`, `files`, `sites` fehlt er** (Z. 49, 76, 94, 110, 123) |
| `know/schema.sql:38-39` | `entries.customer_central_id` ohne FK, aber mit partiellem Index — korrekt gelöst, taugt als Vorlage für go |
| `doku` | FK vorhanden (`general_devices.customer_id → customers(id)`), aber `refs: []` im Sync → Merge lässt sie stehen |
| `emergency`, `status`, `runbooks`, `tickets`, `speak` | FK-Ziele korrekt in `refs` eingetragen; `purge()` löscht referenzierende Zeilen transaktional (`customers-sync.js:113-120`) |
| `customers` | keine Tabelle, die Syncfehler festhält — `state.lastError` lebt nur im Prozessspeicher der jeweiligen App (`customers-sync.js:216,474-476`) |

---

## 2. Zielmodell und Migrationsstrategie

Ziel des Nutzerauftrags: globale unveränderliche Customer-ID, zentrale Hoheit, keine manuellen
Mappings, Dubletten-/Konflikterkennung, Reconciliation-Dashboard, nachvollziehbare Syncfehler,
Ereignisse bei Kundenänderungen.

### 2.1 Was schon erreicht ist

Globale unveränderliche ID (uuid), zentrale Hoheit beim Schreiben, Tombstone-Propagation,
systemweiter Papierkorb mit 30-Tage-Frist, Merge mit Vorschau. **Hier ist nichts neu zu bauen.**

### 2.2 Was fehlt — mit Dateien

**Z1 — Dublettenschutz auf DB-Ebene.**
`customers/lib/db.js`: neuer Migrationsschritt `{ version: 3 }` in `MIGRATIONS` (Z. 110-115):
```sql
CREATE UNIQUE INDEX IF NOT EXISTS ux_customers_norm_live
  ON customers(name_norm) WHERE merged_into IS NULL AND purged_at IS NULL;
```
Partiell, damit Tombstones und endgültig Gelöschte den Namen freigeben — genau die Semantik, die
`findByNormalizedName` heute schon in JS abbildet (`db.js:177-182`). Der Schritt **muss** vorher
prüfen, ob bereits Dubletten in der Live-DB stehen; findet er welche, bricht er nicht ab, sondern
schreibt sie in die neue Tabelle `reconcile_findings` (Z2) und legt den Index **nicht** an. Ein
Migrationsschritt, der den Dienst nicht starten lässt, ist bei echten Kundendaten das schlechtere
Übel.
`customers/server.js:376-381`: der Catch-Block bleibt, er fängt jetzt zusätzlich den
Constraint-Fehler ab (`SQLITE_CONSTRAINT_UNIQUE`) und antwortet mit dem gefundenen Bestandskunden.

**Z2 — Syncfehler und Zuordnungsprobleme sichtbar machen.**
Neu: `customers/lib/reconcile.js` + Tabelle `reconcile_findings`
(`id, kind, app, subject_id, subject_label, detail_json, first_seen, last_seen, resolved_at`).
`kind` ∈ `dubletten-verdacht | sync-fehler | merge-nicht-nachgezogen | unadoptiert | waise`.
Befüllt aus drei Quellen:
- **Push**: jede App meldet ihren Sync-Zustand. Dafür bekommt `customers-sync.js` einen neuen,
  optionalen Endpunktaufruf `POST /api/internal/sync-status` mit
  `{ app, lastPullAt, lastError, version, unadopted }` am Ende von `safePull()` (Z. 393-407).
  **Achtung Dateihoheit**: das ist eine Änderung an der kanonischen Datei — alle sieben Kopien
  (`doku`, `tickets`, `runbooks`, `emergency`, `status`, `speak` + `customers/client`) müssen im
  selben Commit nachgezogen werden, sonst bricht `client-copies.test.js`.
- **Pull**: `customers` fragt einmal pro Stunde `GET /api/internal/reconcile` bei den Variante-A-Apps
  (neuer Endpunkt, liefert `{ unadopted: n, mergedSourcesWithData: [{localId, centralId, rows}] }`).
  Für doku ist genau dieses Feld die Antwort auf `refs: []`.
- **Lokal**: `reconcile.js` sucht in `customers` selbst nach fast gleichen Namen
  (Levenshtein auf `name_norm`, Schwelle 1-2) und nach Kunden ohne `number`.

**Z3 — Reconciliation-Dashboard.**
`customers/public/app.js` + `customers/public/index.html`: neue Ansicht `#/abgleich`. Zeigt die
Befunde gruppiert, je Zeile eine Aktion: „Zusammenführen" (führt in die bestehende Merge-Vorschau,
`customers/server.js:751-763`), „Ignorieren" (setzt `resolved_at`), „In App öffnen" (Deep-Link).
**Kein Auto-Merge.** Die bestehende Vorschau `mergePreview` (`customers/lib/merge.js:60-85`) bleibt
das einzige Tor. Status nie nur farbig, immer mit Wort (Bauregel 21).

**Z4 — doku: Merge nachziehbar machen (additive Migration `017_*.sql`).**
`doku/migrations/017_customer_merge_reconcile.sql`, rein additiv:
```sql
ALTER TABLE customers ADD COLUMN IF NOT EXISTS merged_into_central_id TEXT;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS merge_seen_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_customers_merged_central ON customers (merged_into_central_id)
  WHERE merged_into_central_id IS NOT NULL;
```
Kein `UPDATE` auf Fachtabellen, kein `DELETE`, keine Änderung bestehender Spalten.
`doku/server.js:402-415` schreibt die Merge-Information künftig in diese Spalten statt nur ins Log.
Das Umhängen selbst bleibt eine **bewusste Handlung im doku-UI** („Datensätze von X nach Y
übernehmen"), weil hinter `general_devices`, `locations`, `documents`, `assets` und
`credentials` echte Kundendaten liegen.

Probe vor dem Einspielen, verbindlich:
```sh
psql -h postgresql -U postgres -c "CREATE DATABASE doku_migtest TEMPLATE doku;"
# Vorher-Zählung
psql -h postgresql -d doku_migtest -c "SELECT count(*) FROM customers;
  SELECT count(*) FROM general_devices; SELECT count(*) FROM documents;"
psql -h postgresql -d doku_migtest -f doku/migrations/017_customer_merge_reconcile.sql
# Nachher-Zählung: MUSS identisch sein (additive Migration ändert keine Zeilen)
# Prüfbereich mehrdeutiger Zuordnungen:
psql -h postgresql -d doku_migtest -c "
  SELECT central_id, count(*) FROM customers WHERE central_id IS NOT NULL
   GROUP BY central_id HAVING count(*) > 1;
  SELECT count(*) FROM customers WHERE central_id IS NULL AND deleted_at IS NULL;"
psql -h postgresql -c "DROP DATABASE doku_migtest;"
```
Die zweite Abfrage („`central_id IS NULL` und nicht gelöscht") ist die Liste, die **vor** dem
Produktions-Deploy ein Mensch anschauen muss. Ist sie leer, ist die Adoption vollständig; ist sie
nicht leer, gehört jede Zeile einzeln geprüft — Namen wie „Test", „Kunde 1", „alt" dürfen nicht
zentral angelegt werden.
`016_central_customers.sql` bleibt unangetastet (angewendete Migration, Bauregel 19).

**Z5 — Deep-Link-Konvention vereinheitlichen.**
Neue, verbindliche Konvention: **`?customer=<centralId>`**, uuid, in allen Apps, in allen Ansichten
mit Kundenbezug. Migrationsweg ohne Bruch:
- Jede App akzeptiert im Parser **beides** — eine uuid (36 Zeichen mit Bindestrichen) wird über
  `central_id` aufgelöst, eine reine Zahl bleibt die lokale ID. Betroffene Dateien:
  `tickets/public/app.js:379-382`, `status/public/app.js:1438-1441` (die Regex `\d+` muss weg),
  `speak/public/app.js:142-149`, `runbooks/public/app.js` (zusätzlich `customer` neben `customerId`),
  `emergency/public/app.js:197,212` (braucht eine Query-Variante neben `#/kunden/:id`),
  `know/public/app.js:436-442` (`customer` als uuid statt Name interpretieren, wenn es wie eine
  uuid aussieht), `doku/public/app.js:430-432` (`kunde=` um `customer=` ergänzen).
- Die `summary`-Endpunkte liefern ab dann `?customer=<centralId>`:
  `tickets/server.js:148-150`, `status/server.js:82`, `runbooks/server.js:126-128`,
  `emergency/server.js:116`, `doku/central-customers.js:47,66`, `know/lib/customersInternal.js`.
- Erst wenn das steht, darf die Shell `?customer=` an Navigationslinks anhängen (Hypothese Punkt 4).

**Z6 — `speak` ins Cockpit aufnehmen oder den Endpunkt entfernen.**
`customers/lib/apps.js:12-20` kennt sieben Apps, `speak` ist nicht dabei, hat aber seit dem
21.09. einen funktionierenden `summary`-Endpunkt (`speak/server.js:122`). Entweder Zeile ergänzen
oder den toten Endpunkt kennzeichnen. Ich empfehle Ergänzen — `client-copies.test.js:14` führt
`speak` bereits gesondert mit.

**Z7 — Ereignisse bei Kundenänderungen.** Siehe Abschnitt 4.

### 2.3 Was ausdrücklich NICHT gemacht wird

- **Kein Blind-Rewrite der lokalen IDs auf uuid.** Die lokalen `INTEGER PRIMARY KEY` sind in
  Fremdschlüsseln, Exporten, PDFs und Links verankert. `central_id` als zweite, stabile Achse
  reicht vollständig; der Cache-Charakter der lokalen Tabelle ist die tragende Idee der Architektur
  (`customers-sync.js:10-12`).
- **Kein Auto-Merge bei unsicheren Treffern.** Die Namensheuristik ist zu grob; jeder Merge ist
  irreversibel für Fremdschlüssel, die schon umgebogen wurden.
- **Kein Umbau von Variante B auf Variante A.** know/go/lookup/labels brauchen keinen
  Kundenstamm-Cache; der Proxy mit 60-s- bzw. 3-s-Timeout reicht.
- **Kein Entfernen der Namens-Adoption.** Sie ist der einzige Weg für Altbestand; sie bekommt nur
  einen Prüfbereich davor (Z2/Z3).
- **Kein Message-Broker.** Siehe Abschnitt 4.

---

## 3. Console-API und Shell-Erreichbarkeit

### 3.1 Entscheidung: welcher Dienst hostet die Console-API

**`customers`.** Begründung mit Belegen:
- Der Dienst kennt bereits alle Apps (`customers/lib/apps.js`), hat die Fan-out-Mechanik samt
  Timeout, Sanitizing und „nie ein Gesamtfehler"-Regel (`customers/lib/cockpit.js:42-68`) und das
  gemeinsame Geheimnis (`docker-compose.yml:629`: `INTERNAL_SECRET: ${CUSTOMERS_INTERNAL_SECRET}`).
- Er ist der einzige Dienst, den **alle** anderen ohnehin schon erreichen dürfen.
- Er hat SQLite mit WAL und ein sauberes, nummeriertes Migrationsgerüst (`customers/lib/db.js:110-128`)
  — der richtige Ort für Nutzer-Präferenzen und die Ereignistabelle.
- Ein neuer Dienst kostet: Compose-Eintrag, Dockerfile, Healthcheck, ein weiteres Secret, ein
  weiterer Caddy-Block, ein weiterer Blueprint. Kein Gegenwert.

**Aber mit klarer Trennung im Code**, weil `customers/server.js` schon 868 Zeilen hat:

```
customers/console-api.js          # Express-Router, wird in server.js einmal gemountet
customers/lib/console/modules.js  # Modultabelle (Rechte, Host, Fähigkeiten, Kundenbezug)
customers/lib/console/fanout.js   # generischer Fan-out (aus lib/cockpit.js herausgehoben)
customers/lib/console/attention.js
customers/lib/console/search.js
customers/lib/console/prefs.js
customers/lib/console/cache.js
```
`customers/Dockerfile` Zeile `COPY server.js seed-demo.js ./` wird zu
`COPY server.js seed-demo.js console-api.js ./` (Bauregel: Dockerfiles kopieren einzeln).
`lib/` ist bereits ein Verzeichnis-COPY, Unterordner `lib/console/` kommt automatisch mit.

Einhängen in `customers/server.js` **nach** der Internal-Auth-Middleware (Z. 97-104) und nach
`express.json` (Z. 106), **vor** `app.get("*")` (Z. 832):
```js
require("./console-api").mount(app, { db, fetchImpl, modules: MODULES });
```

### 3.2 Die Endpunkte

| Endpunkt | Inhalt | Cache |
|---|---|---|
| `GET /api/console/nav` | Module + Rechte des Nutzers, Favoriten, Zuletzt, aktiver Kunde | keiner (billig, rein lokal) |
| `GET /api/console/attention` | Fan-out `GET /api/internal/attention` an alle Module mit dieser Fähigkeit, gefiltert auf die Rechte des Nutzers | 30 s serverseitig, **pro Modul**, nicht pro Nutzer |
| `GET /api/console/search?q=&limit=` | Fan-out `GET /api/internal/search?q=&limit=` + eigene Kundensuche | 10 s, Schlüssel `modul+q` |
| `GET /api/console/customers/:id/quick` | Chip-Daten (Name, Nummer, Status, Hauptkontakt) + Schnellaktionen | 15 s |
| `GET /api/console/prefs`, `PUT /api/console/prefs` | Favoriten, Zuletzt, gespeicherte Filter, Startansicht — je Nutzer | — |
| `GET /api/console/timeline?customer=` | Phase C, liest `events` | 15 s |

**Cache-Schlüssel bewusst ohne Nutzer**: die Antwort einer App ist nicht nutzerabhängig (sie kennt
den Nutzer gar nicht, sie sieht nur `X-Internal-Auth`). Gecacht wird die rohe Modulantwort,
**gefiltert wird beim Lesen**. Damit skaliert die Sache: 15 Hosts × N Nutzer erzeugen weiterhin
höchstens einen Fan-out je 30 s.

### 3.3 Rechte je Modul

Der Rechtefilter kann **nicht** aus Authentik gelesen werden (die Blueprints liegen nur als YAML
vor, der Dienst hat keine API-Anbindung). Er wird deshalb als Tabelle im Code gepflegt,
`customers/lib/console/modules.js` — Ist-Stand aus `authentik/blueprints/access-control.yaml`:

| Modul | Host | Gruppe | Policy | Kundenbezug | Fähigkeiten (Ist) |
|---|---|---|---|---|---|
| dashboard | `{$DOMAIN}` | — | `dashboard-forward-auth.yaml` | nein | — |
| customers | `customers.` | `tool-customers` | `return True` (Z. 314) | ja (Hoheit) | — |
| tickets | `tickets.` | `tool-tickets` | `return True` (Z. 339) | ja | `summary`, benötigt `attention`+`search` |
| runbooks | `runbooks.` | `tool-runbooks` | `return True` (Z. 364) | ja | `summary` |
| emergency | `emergency.` | `tool-emergency` | `return True` (Z. 389) | ja | `summary` |
| status | `status.` | `tool-status` | `return True` (Z. 262) | ja | `summary` |
| labels | `labels.` | `tool-labels` | `return True` (Z. 287) | ja (Proxy) | — |
| doku | `doku.` | `tool-doku` | Superuser-Bypass (Z. 53) | ja | `summary`, `devices` |
| know | `know.` | `tool-know` | Superuser-Bypass (Z. 28) | ja | `summary`, `search` |
| go | `go.` | `tool-go` | Superuser-Bypass (Z. 237) | ja | `summary` |
| lookup | `lookup.` | `tool-lookup` | Superuser-Bypass (Z. 103) | ja (Proxy) | — |
| speak | `speak.` | `tool-speak` | Superuser-Bypass (Z. 128) | ja | `summary` (nicht verdrahtet) |
| convert | `convert.` | `tool-convert` | Superuser-Bypass (Z. 78) | nein | — |
| pass | `pass.` | `tool-pass` | Superuser-Bypass (Z. 153) | nein | — |
| share | `share.` | `tool-share` | Superuser-Bypass (Z. 178) | nein | — |
| sites-admin | `sites.` | `tool-sites` | Superuser-Bypass (Z. 203) | ja | — |
| profile | `profile.` | — | offen für alle | nein | — |

Regel in `modules.js`: sichtbar, wenn `groups.includes("admins") || policy === "open" ||
groups.includes(group)`. `authUser()` liefert die Gruppen bereits korrekt UTF-8-dekodiert
(`customers/server.js:35-46`). **Eine App, für die der Nutzer nicht berechtigt ist, wird nie
angefragt** — das ist nicht nur Anzeige-Hygiene, sondern verhindert, dass die Console als
Umgehung der Authentik-Policy dient.

Diese Tabelle muss mit den Blueprints synchron bleiben. Absicherung: neuer Test
`customers/test/console-modules.test.js`, der `authentik/blueprints/access-control.yaml` liest
(einfaches Regex-Parsing, kein YAML-Paket) und jeden dort definierten Provider gegen `modules.js`
prüft — analog zu `client-copies.test.js`, das genauso arbeitet.

### 3.4 Apps ohne `/api/internal/attention`

Heute hat **keine** App diesen Endpunkt. Verhalten:
- `modules.js` führt je Modul `capabilities: []`. Ohne `attention` wird gar nicht gefragt.
- Antwortet ein Modul mit `404`, setzt `cache.js` einen **Negativ-Cache von 5 Minuten** und fragt
  nicht erneut. Kommt der Endpunkt später hinzu, merkt die Console es spätestens nach 5 Minuten.
- Timeout **3 s** je Modul (wie `customers/lib/cockpit.js:7`), Fan-out parallel über `Promise.all`,
  ein Ausfall degradiert genau eine Zeile („Monitoring: nicht erreichbar"), nie die Seite.
- Ein einfacher Circuit-Breaker in `cache.js`: nach drei aufeinanderfolgenden Timeouts wird das
  Modul 60 s übersprungen und als „nicht erreichbar" ausgewiesen.

Das Element-Schema aus dem Rahmen (Punkt 5) übernehme ich unverändert; es wird serverseitig
genauso misstrauisch gelesen wie heute die Cockpit-Kacheln (`customers/lib/cockpit.js:13-40`:
Längenbegrenzung, nur `http:`/`https:`-URLs, `severity` nur aus der bekannten Menge, sonst `info`).

### 3.5 Das Caddy-Snippet — exakte Fassung

Einzufügen in `caddy/Caddyfile` **nach** dem `sso_app`-Snippet (nach Zeile 154):

```
# Console-API: die App-Shell laeuft auf JEDEM Host und ruft /api/console/* same-origin auf
# (CSP bleibt 'self', kein CORS, kein fremder Hostname im Code). Die Anfrage geht nicht an die
# App dieses Hosts, sondern an den Kundenstamm, der sie mit CUSTOMERS_INTERNAL_SECRET stempelt —
# die App selbst erfaehrt davon nichts und darf /api/console/* nie selbst belegen.
#
# route {} ist PFLICHT, nicht Geschmack: Caddy sortiert Direktiven nach eigener Rangfolge und
# nicht nach Dateireihenfolge. Ohne route liefe strip_client_identity NACH forward_auth und
# loeschte genau die X-Authentik-*-Header, die forward_auth gerade gesetzt hat — derselbe Fehler,
# der 2026-09-16 auf status live auftrat (siehe Kommentar im status-Block unten).
(console_api) {
	@console_api path /api/console/*
	handle @console_api {
		route {
			import strip_client_identity
			reverse_proxy /outpost.goauthentik.io/* authentik-server:9000

			forward_auth authentik-server:9000 {
				uri /outpost.goauthentik.io/auth/caddy
				copy_headers X-Authentik-Username X-Authentik-Groups X-Authentik-Email X-Authentik-Name X-Authentik-Uid X-Authentik-Jwt X-Authentik-Meta-Jwks X-Authentik-Meta-Outpost X-Authentik-Meta-Provider X-Authentik-Meta-App X-Authentik-Meta-Version
				trusted_proxies private_ranges
			}

			reverse_proxy customers:3000 {
				header_up X-Internal-Auth {env.CUSTOMERS_INTERNAL_SECRET}
			}
		}
	}
}
```

`CUSTOMERS_INTERNAL_SECRET` liegt bereits in der Umgebung des Caddy-Containers
(`docker-compose.yml:97`) und wird dort schon für `import sso_app customers:3000 …`
(`caddy/Caddyfile:559`) verwendet — es kommt kein neues Geheimnis hinzu und kein Secret wandert
in eine App.

### 3.6 Import-Stelle je Host — vollständig

`import console_api` muss **vor** dem jeweils abschließenden, breiten `handle`-Zweig stehen.
`handle`-Blöcke sind innerhalb eines Site-Blocks gegenseitig ausschließend und werden in
Dateireihenfolge geprüft.

| Host | Zeile heute | Einfügen |
|---|---|---|
| `{$DOMAIN}` (dashboard) | 199-200 | zwischen `import shared_assets` (199) und `import sso_app dashboard:80 …` (200) |
| `know.` | 210-224 | nach `import shared_assets` (210), **vor** dem `@share`-Block (216) |
| `doku.` | 234-274 | nach `import shared_assets` (234), **vor** dem `@agent`-Block (249) |
| `convert.` | 284-285 | zwischen 284 und 285 |
| `lookup.` | 295-296 | zwischen 295 und 296 |
| `pass.` | 307-333 | nach `import shared_assets` (307), **vor** `@public` (314) |
| `speak.` | 343-344 | zwischen 343 und 344 |
| `share.` | 355-389 | nach `import shared_assets` (355), **vor** `@public` (370) |
| `profile.` | 399-400 | zwischen 399 und 400 |
| `status.` | 411-446 | nach `import shared_assets` (411), **vor** `@public` (427) |
| `labels.` | 456-457 | zwischen 456 und 457 |
| `go.` | 468-512 | nach `import shared_assets` (468), **vor** `@public_exact` (480). **Kritisch**: `@admin path … /api/* …` (492) würde `/api/console/*` sonst an `go:3000` schicken |
| `sites.` | 545-546 | zwischen 545 und 546 |
| `customers.` | 558-559 | zwischen 558 und 559 (der Umweg über Caddy ist hier redundant, aber die Shell soll auf allen Hosts identischen Code fahren) |
| `tickets.` | 573-595 | nach `import shared_assets` (573), **vor** `@public` (576) |
| `runbooks.` | 605-606 | zwischen 605 und 606 |
| `emergency.` | 616-617 | zwischen 616 und 617 |

Nicht einzufügen: `www.`, `auth.`, `*.sites.` (öffentliche Kundensites, dort gibt es keine Shell).

Nach der Änderung: Container **neu starten**, nicht nur `reload` (bind-gemountete Einzeldatei,
Bauregel 9), und mit `docker exec caddy grep -c console_api /etc/caddy/Caddyfile` prüfen.
`scripts/ci.sh` validiert den Caddyfile bereits — der Lauf ist verbindlich.

### 3.7 Zwei Fallen, die die Shell abfangen muss

1. **Abgelaufene Session**: `forward_auth` antwortet einem XHR mit `302` nach `auth.<domain>`.
   `fetch()` folgt der Weiterleitung, scheitert an der CSP/CORS und wirft. Die Shell muss
   `res.redirected || res.type === "opaqueredirect"` behandeln und die Seite neu laden, statt einen
   Fehler zu zeigen. Ohne das sieht der Nutzer nach jedem Session-Ablauf eine stumme, kaputte
   Navigation.
2. **Autorisiert für den Host, aber nicht für das Modul**: ein Nutzer mit nur `tool-lookup` kommt
   auf `lookup.<domain>` durch `forward_auth`, sieht in der Nav aber nur die `return True`-Module
   plus lookup. Das ist gewollt. Wichtig ist, dass die Console **nicht** auf `customers.<domain>`
   als Autorisierungsquelle zurückfällt — sie darf ausschließlich den Gruppen-Header dieses
   Requests auswerten.

---

## 4. Ereignis-Struktur `stack.event/1`

### 4.1 Schema

```json
{
  "schema": "stack.event/1",
  "event_id": "uuid v4, vom Erzeuger vergeben, Idempotenzschlüssel",
  "type": "customer.created",
  "ts": "2026-09-22T09:14:03.117Z",
  "customer_id": "<central_id> | null",
  "actor": { "kind": "user|system|agent", "name": "mhaeberle" },
  "subject": { "type": "ticket", "id": "412", "label": "T-2026-0412", "url": "https://tickets.…/#/tickets/412" },
  "data": { }
}
```
Regeln:
- `event_id` ist der einzige Idempotenzschlüssel. `INSERT OR IGNORE` auf `events(event_id)` —
  ein doppelt zugestelltes Ereignis ist ein No-Op, kein Fehler.
- `data` ist bewusst klein und **enthält niemals Geheimnisse**: keine Passwörter, keine Tokens,
  keine Inhalte aus doku-Credentials, keine E-Mail-Rümpfe. Serverseitig erzwungen in
  `customers/lib/console/events.js`: Ablehnung (400) bei `data`-Serialisierung > 4 KB und bei
  Schlüsseln, die auf `password|secret|token|key|credential` passen.
- `url` wird wie in `cockpit.js:30-36` auf `http:`/`https:` geprüft.
- Zeitstempel ISO-8601 UTC. Die Tabelle speichert zusätzlich `received_at` (ms), damit ein
  nachgelieferter Batch chronologisch einsortierbar bleibt.

### 4.2 Typenliste dieser Runde

| Typ | Erzeuger | Datei |
|---|---|---|
| `customer.created` | customers | `customers/server.js:195` (`insertCustomer`) |
| `customer.updated` | customers | `customers/server.js:236` (`updateCustomer`) |
| `customer.merged` | customers | `customers/lib/merge.js:126-131` |
| `customer.deleted` / `customer.restored` / `customer.purged` | customers | `server.js:279,288`, `lib/trash.js` |
| `ticket.created` / `ticket.closed` / `ticket.sla_at_risk` | tickets | `tickets/server.js` (Anlage/Statuswechsel), SLA aus `tickets/lib/sla.js` |
| `monitor.failed` / `monitor.recovered` | status | Zustandswechsel in `status/lib/` (Prüfschleife) |
| `device.offline` / `agent.alert.created` | doku | `doku/agent-api.js` (Heartbeat-Ausfall), `doku/lib/` (rmm_alerts) — **Phase C** |
| `runbook.overdue` / `runbook.completed` | runbooks | `runbooks/server.js` — **Phase C** |
| `license.expiring` | doku | `expiringLicenses/-Credentials/-Assets`, heute schon in `doku/central-customers.js:53-56` — **Phase C** |

### 4.3 Speicher und Client

**Zentral**, neue Tabelle in `customers/lib/db.js` (Migrationsschritt 4):
```sql
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL,
  ts TEXT NOT NULL,
  received_at INTEGER NOT NULL,
  customer_id TEXT,
  actor_kind TEXT, actor_name TEXT,
  subject_type TEXT, subject_id TEXT, subject_label TEXT, subject_url TEXT,
  app TEXT NOT NULL,
  data_json TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_events_customer_ts ON events(customer_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_events_type_ts ON events(type, id DESC);
```
Endpunkt `POST /api/internal/events` in `customers/console-api.js`, Body `{ events: [...] }`
(Batch bis 100), Antwort `{ accepted, ignored }`. Aufbewahrung: 180 Tage, aufgeräumt vom selben
Timer wie `schedulePurge` (`customers/lib/trash.js`).

**Client**: neue kanonische Datei `customers/client/stack-events.js`, byte-identische Kopien unter
`<app>/lib/stack-events.js`, geprüft von einem zweiten Test in
`customers/test/client-copies.test.js` (dieselbe Mechanik, Z. 30-48, nur zweite Datei und eigene
App-Liste). Inhalt:
- lokale Tabelle `event_outbox (event_id TEXT PRIMARY KEY, payload_json TEXT, attempts INTEGER,
  next_try_at INTEGER, dead_at INTEGER)` — der Adapter wird wie bei `customers-sync.js` als
  `sqliteAdapter`/`pgAdapter` hereingereicht, damit die Bibliothek selbst DB-frei bleibt.
- `emit(event)` schreibt **synchron in dieselbe Transaktion wie die Fachänderung** und kehrt
  sofort zurück. Ein Ereignis darf eine Ticketanlage nie scheitern lassen; umgekehrt darf ein
  Ereignis nie ohne die Fachänderung existieren.
- Versand alle 15 s im Batch, Backoff 15 s → 1 min → 5 min → 30 min, nach **8 Versuchen**
  `dead_at` setzen. Tote Einträge werden nicht gelöscht; sie sind ein `reconcile_findings`-Befund
  vom Typ `sync-fehler` (Z2) und damit im Abgleich-Dashboard sichtbar.
- Timeout 3 s, `AbortController`, gleiche Header wie `customers-sync.js:220-224`
  (`X-Internal-Auth`, `X-Origin-App`).

**Audit**: `events` ersetzt **kein** Audit. `customers.changes` (`lib/db.js:87-95`),
`doku`s Audit v2 und die RMM-Audits bleiben unangetastet. `events` ist die Anzeige-Ebene
(Timeline, Attention Queue), nicht die Beweis-Ebene. Das gehört so in die Modul-Dokumentation,
sonst löscht irgendwann jemand die falsche Tabelle.

### 4.4 Warum kein Broker und warum nicht überall Outbox in dieser Runde

Der Stack hat 18 Dienste auf einem VPS, ein Netz, ein gemeinsames Geheimnis und bereits eine
funktionierende, verstandene Pull/Push-Mechanik. Ein Broker (Redis Streams, NATS) fügt einen
Dienst, ein Volume, ein Backup-Ziel und eine neue Ausfallart hinzu — für Ereignismengen im Bereich
von Dutzenden pro Stunde. HTTP + Outbox + Idempotenz ist hier die einfachere und die robustere
Lösung.

Die Outbox nur in `customers`, `tickets`, `status` in dieser Runde, weil jede weitere App eine
byte-identische Kopie bedeutet, die bei jeder Änderung an der Bibliothek mitgezogen werden muss.
Die Bibliothek muss sich erst an drei Apps beweisen, bevor sie in sieben liegt. `doku` kommt
zuletzt — dort liegen echte Kundendaten und die Transaktionsgrenzen sind Postgres, nicht SQLite.

---

## 5. Modulübergreifende Kommunikation heute

Alle Aufrufe laufen im Docker-Netz `web` über Dienstnamen, alle mit `X-Internal-Auth`, keiner über
Caddy, keiner mit TLS (netzintern).

| Von | Nach | Pfad | Secret | Timeout | Fundstelle |
|---|---|---|---|---|---|
| doku, tickets, runbooks, emergency, status, speak | customers | `/api/internal/customers?since=`, `/match`, `POST/PUT/DELETE /customers` | `CUSTOMERS_INTERNAL_SECRET` | **5 s** | `<app>/lib/customers-sync.js:31,202,230` |
| know | customers | `/api/internal/customers?since=0` (60-s-Cache) | dto. | 5 s | `know/lib/customersProxy.js:18,21,33` |
| go | customers | dto. | dto. | 5 s | `go/routes/admin.js:9`, `go/lib/customers.js` |
| lookup, labels | customers | dto. | dto. | **3 s** | `<app>/lib/customers-proxy.js:20,24,38` |
| customers | tickets, doku, status, runbooks, emergency, know, go | `/api/internal/customers/:centralId/summary` | dto. | **3 s**, parallel | `customers/lib/cockpit.js:7,42-68`, Ziele `customers/lib/apps.js:12-20` |
| tickets | doku | `http://doku:3000` Geräteliste | `DOKU_INTERNAL_SECRET` bzw. `CUSTOMERS_INTERNAL_SECRET` | **4 s** | `tickets/lib/doku-devices.js:11,12,38-44`, Verdrahtung `tickets/server.js:1619` |
| tickets | know | `/api/internal/search?q=` | dto. | **4 s** | `tickets/lib/know-search.js:7,8,23-32`, `tickets/server.js:1646` |
| tickets | customers | `/api/internal/lookup?email=` (Absender→Kunde) | `CUSTOMERS_INTERNAL_SECRET` | **3 s** | `tickets/lib/customer-lookup.js:40-44` |
| tickets | customers | Deaktivierung des Sammelkunden | dto. | **5 s** | `tickets/lib/db.js:437-442` |
| doku | know | `POST /api/assistant` | — (prüfen!) | **kein Timeout** | `doku/server.js:5546` |
| doku | customers | `POST /api/internal/customers/:id/restore` | `CUSTOMERS_INTERNAL_SECRET` | 5 s | `doku/central-customers.js:149-160` |
| status | 11 Dienste | `/healthz` bzw. `/readyz` | — | (eigener Controller) | `status/lib/internal-checks.js:8-18` |
| status | doku | `/metrics` | `DOKU_INTERNAL_SECRET` | (Controller) | `status/lib/internal-checks.js:43` |
| caddy | sites-gateway | `/ask` (on_demand_tls) | — | Caddy-Default | `caddy/Caddyfile:12` |

### 5.1 Risiken

1. **`doku/server.js:5546` ruft `http://know:3000/api/assistant` ohne `AbortController` auf.**
   Hängt `know`, hängt der doku-Assistent bis zum Node-Default. Das ist der einzige Aufruf im
   ganzen Stack ohne Timeout und gehört gefixt (Vorschlag: 8 s, Assistenten-Antworten sind
   langsam, aber nicht unendlich).
2. **Kein Circuit-Breaker nirgends.** Jeder Aufruf läuft bei jedem Versuch in sein volles Timeout.
   Bei sieben Cockpit-Kacheln sind das im Worst Case 3 s (parallel, gut), bei der Attention-Queue
   mit denselben sieben ebenfalls 3 s — aber pro Seitenaufruf auf 15 Hosts. Mit dem 30-s-Cache
   (3.2) und dem Breaker in `cache.js` (3.4) ist das beherrscht. Ohne Cache wäre der Fan-out ein
   Selbst-DoS.
3. **Uneinheitliche Fehlersemantik der `summary`-Endpunkte**: `tickets`, `runbooks`, `status`,
   `speak`, `doku` antworten bei falschem Secret mit `404` (gut: verraten nicht, dass es die Route
   gibt), **`emergency` mit `403`** (`emergency/server.js:109`) und `know` mit `403`
   (`know/lib/customersInternal.js`). `go` prüft die `central_id` gar nicht und liefert immer `0`
   statt `404` (`go/routes/internal.js:10-14,53-57`) — die Kachel kann „kennt diesen Kunden nicht"
   nicht von „hat null Kampagnen" unterscheiden. Für die Attention-Queue muss das vereinheitlicht
   werden, sonst ist „nicht erreichbar" nicht von „nicht zuständig" zu trennen.
4. **Ein Geheimnis für alles**: `CUSTOMERS_INTERNAL_SECRET` liegt in der Umgebung von 12 Diensten
   plus Caddy (`docker-compose.yml:97,296,326,379,402,455,509,549,629,652,691,715`). Wer einen
   App-Container übernimmt, kann den gesamten Kundenstamm lesen und schreiben. Das ist eine
   bewusste Vereinfachung aus der Kundenstamm-Runde; für die Console ändert sich daran nichts
   (die Console-API bekommt den Header von **Caddy**, nicht von der App). Ich halte es für den
   Security-Reviewer fest, schlage in dieser Runde aber keinen Umbau vor.
5. **`status/lib/internal-checks.js` kennt eine feste Dienstliste** (11 Einträge) ohne customers,
   tickets, runbooks, emergency. Die neuen Module werden nicht überwacht.

---

## 6. Umsetzungsplan Phase A / B / C

### Phase A — Fundament (parallelisierbar, keine Dateikonflikte)

| Paket | Dateihoheit | Inhalt | Abhängigkeit |
|---|---|---|---|
| **A1 Console-API** | `customers/console-api.js`, `customers/lib/console/*`, `customers/Dockerfile`, `customers/test/console-*.test.js`, Mount-Zeile in `customers/server.js` | Endpunkte `nav`, `prefs`, `attention` (leerer Fan-out), `search`, `customers/:id/quick`; Modultabelle; Cache + Breaker | — |
| **A2 Caddy** | `caddy/Caddyfile` **allein** | Snippet `console_api` + 17 Import-Zeilen | A1 (nur für den Live-Test) |
| **A3 Shell** | `shared/app-shell.js`, `shared/app-shell.css`, `shared/design.html` | Navigation, Kundenchip, Command Palette, Skip-Link; läuft ohne API | — |
| **A4 Einbindung** | `<app>/public/index.html` × 15 (**je eine Zeile**, nach `links.js`) | `<script src="/shared/app-shell.js">`, `<link rel="stylesheet" href="/shared/app-shell.css">` | A3 |
| **A5 Reduced Motion** | `shared/tokens.css:1380-1388` **allein** | globalen `*`-Kill durch gezielte Regeln ersetzen | — |
| **A6 Uniqueness + Abgleich-Tabelle** | `customers/lib/db.js`, `customers/lib/reconcile.js` | Migrationsschritte 3+4, `reconcile_findings` | — |

A1 und A6 berühren beide `customers/lib/` — A6 nur `db.js` und die neue `reconcile.js`, A1 nur
`lib/console/*`. Konfliktfrei, wenn A1 die Migrationsschritte **nicht** anfasst.
A4 ist mechanisch, aber es sind 15 Dateien in 15 Verzeichnissen — das gehört in **ein** Paket bei
**einem** Agenten, sonst kollidiert es mit jedem, der an einer App-Oberfläche arbeitet.

### Phase B — Inhalt

| Paket | Dateihoheit | Inhalt |
|---|---|---|
| **B1 Attention je App** | `tickets/`, `status/`, `doku/`, `runbooks/`, `emergency/` — je ein Agent pro App | `GET /api/internal/attention` + `GET /api/internal/search` neben dem vorhandenen `summary`-Endpunkt, gleiche Auth-Mechanik, gleiches Element-Schema |
| **B2 Deep-Link-Vereinheitlichung** | dieselben Apps, **dieselben Agenten wie B1** (sonst Konflikt in `public/app.js`) | uuid-Parser + `?customer=<centralId>` in den `summary`-URLs (Z5) |
| **B3 Dashboard = Attention Queue** | `dashboard/index.html`, `dashboard/app.js` | Queue, „Meine Arbeit", Zuletzt/Favoriten, gruppierte Module |
| **B4 Abgleich-Dashboard** | `customers/public/*`, `customers/lib/reconcile.js` | Ansicht `#/abgleich` (Z3) |
| **B5 doku-Migration 017** | `doku/migrations/017_*.sql`, `doku/server.js:402-415` | additive Spalten + Merge-Befund statt Log-Warnung (Z4) |
| **B6 Assistent je Modul** | `shared/assistant-widget.js`, `doku/`, `tickets/`, `know/` | `GET /api/assistant/profile` |

**Reihenfolge**: B1 vor B3 (sonst hat die Queue nichts zu zeigen), B2 vor der Aktivierung des
Kundenkontexts in der Shell. B5 ist unabhängig und sollte früh laufen, weil die Probe auf der
Wegwerf-Kopie Zeit braucht.

**Kritische Warnung zu B1/B2**: `tickets/public/app.js`, `status/public/app.js` und
`doku/public/app.js` sind große Dateien, an denen auch UX und Frontend/A11y arbeiten werden. Je App
darf zu jedem Zeitpunkt **genau ein** Agent schreiben. Wer etwas in einer fremden App braucht,
schreibt es als Wunsch in seinen Bericht.

### Phase C — Ereignisse und Timeline

| Paket | Dateihoheit | Inhalt |
|---|---|---|
| **C1 Ereignisbasis** | `customers/client/stack-events.js`, `customers/lib/db.js` (Schritt 5), `customers/console-api.js`, `customers/test/client-copies.test.js` | Tabelle, Endpunkt, kanonische Bibliothek, Kopien-Test |
| **C2 Emitter** | `customers/server.js`, `customers/lib/merge.js`, `customers/lib/trash.js`; `tickets/`; `status/` | `customer.*`, `ticket.*`, `monitor.*` |
| **C3 Timeline** | `customers/lib/console/timeline.js`, `customers/public/*` | `GET /api/console/timeline?customer=` + Darstellung im Cockpit |
| **C4 Nachzügler** | `doku/`, `runbooks/` | `device.offline`, `agent.alert.created`, `license.expiring`, `runbook.*` |

### 6.1 Risiken und Gegenmaßnahmen

| Risiko | Gegenmaßnahme |
|---|---|
| Caddy sortiert Direktiven um → `X-Authentik-*` leer | `route { }` im Snippet; nach dem Deploy Login end-to-end im frischen Browser-Kontext, Auth-Logs lesen (Bauregel „fertig heißt live verifiziert") |
| Fan-out-Last durch 15 Hosts | 30-s-Modul-Cache, Negativ-Cache 5 min, Breaker nach 3 Timeouts |
| `client-copies.test.js` bricht die CI | jede Änderung an `customers/client/*.js` im **selben Commit** in alle Kopien |
| Dockerfile-COPY vergessen → Container startet nicht | `customers/Dockerfile` bei jeder neuen Top-Level-Datei prüfen; CI baut die Images |
| doku-Migration auf echten Kundendaten | Probe auf `doku_migtest`, Vorher/Nachher-Zählung, additive Änderung, Prüfliste mehrdeutiger Zuordnungen vor dem Prod-Deploy |
| Zwei Agenten in derselben `public/app.js` | ein Agent je App, Wünsche über den Bericht |
| Session-Ablauf bricht die Nav stumm | Redirect-Erkennung in `app-shell.js` (3.7) |

---

## 7. Wünsche an andere Bereiche

1. **`doku/server.js:5546`** — `fetch("http://know:3000/api/assistant", …)` bekommt einen
   `AbortController` mit 8 s, analog `tickets/lib/know-search.js:30`. Einziger Aufruf im Stack ohne
   Timeout.
2. **`emergency/server.js:109`** — `403` → `404`, damit alle `summary`-Endpunkte dieselbe
   Fehlersemantik haben (`tickets/server.js:140`, `runbooks/server.js:116`, `speak/server.js:119`
   machen es bereits so).
3. **`go/routes/internal.js:53-57`** — vor dem Zählen prüfen, ob überhaupt eine Zeile mit dieser
   `customer_central_id` existiert; sonst `404`. Ohne das kann die Attention-Queue „nicht zuständig"
   nicht von „null offene Punkte" unterscheiden.
4. **`customers/lib/apps.js:12-20`** — `{ slug: "speak", label: "Ansagen" }` ergänzen (Endpunkt
   existiert seit dem 21.09., wird nie abgefragt).
4b. **`go/schema.sql`** — `CREATE INDEX … ON <tabelle>(customer_central_id)` für `mailings`,
   `pixels`, `images`, `files`, `sites` nachziehen (auf `campaigns`/`links` existiert er bereits;
   `know/schema.sql:39` zeigt die partielle Variante).
5. **`status/lib/internal-checks.js:8-18`** — `customers`, `tickets`, `runbooks`, `emergency` in die
   Prüfliste aufnehmen; die vier neuen Module werden aktuell nicht überwacht.
6. **`status/public/app.js:1441`** — die Regex `#\/monitors\?customer=(\d+)` verhindert jede
   uuid. Muss im Zuge von B2 fallen.
7. **An QA**: eine Regressionsprüfung, die auf jedem der 17 Hosts `/api/console/nav` aufruft und
   `200` + gültiges JSON erwartet. Ein vergessener `import console_api` fällt sonst erst auf,
   wenn ein Nutzer auf genau diesem Host arbeitet.
8. **An Security/RMM**: `CUSTOMERS_INTERNAL_SECRET` liegt in 13 Umgebungen. Die Console ändert das
   nicht (Caddy stempelt, nicht die App), aber die Bewertung gehört in den Sicherheitsbericht.
