# Auftrag: App an den zentralen Kundenstamm anbinden (2026-09-21)

Gilt für genau EINE App (steht im Aufruf). Zuständigkeit: nur `<app>/` und `docs/module/<app>.md`
(wenn vorhanden; sonst nichts in docs anfassen). Keine Commits. Bestehende Tests bleiben grün.

## Vorher lesen

1. `docs/superpowers/specs/2026-09-21-kundenstamm-design.md` (Design; Abschnitte „Entscheidung",
   „Interne API", „Client-Bibliothek", „Rollout").
2. `docs/module/customers.md`, Abschnitt „Für App-Entwickler: Integration in sechs Schritten".
3. `customers/client/customers-sync.js` — die Bibliothek (Signaturen: `createCustomerSync`,
   `sqliteAdapter`, `pgAdapter`, `CustomersUnavailableError`; `create/rename/remove` werfen,
   `start/ensureFresh/pull` loggen nur).
4. Den gesamten Kundenbezug der App: `grep -n "customer" <app>/server.js <app>/lib/*.js
   <app>/public/*.js <app>/seed-demo.js`.
5. `~/.claude/CLAUDE.md`.

## Variante A — App mit eigener Kundentabelle (tickets, runbooks, emergency, status, speak)

1. `customers/client/customers-sync.js` BYTEIDENTISCH nach `<app>/lib/customers-sync.js`
   kopieren (nicht anpassen; `customers/test/client-copies.test.js` prüft das).
2. Lokale Tabelle per `migrate()`-Schritt erweitern: `central_id TEXT UNIQUE`, `number TEXT`,
   `active INTEGER NOT NULL DEFAULT 1`, `central_version INTEGER`. Wenn der Primärschlüssel kein
   INTEGER ist (speak: `id TEXT`), funktioniert der Adapter trotzdem — er arbeitet mit dem Wert
   der Spalte `id`; prüfe `insert()` in der Bibliothek darauf und gib der Zeile beim Anlegen
   die ID, wie die App sie sonst vergibt (im Zweifel `crypto.randomUUID()`) — falls die
   Bibliothek das nicht zulässt, melde es als Befund statt sie zu ändern.
3. `createCustomerSync({ app: "<app>", baseUrl: process.env.CUSTOMERS_URL, secret:
   process.env.CUSTOMERS_INTERNAL_SECRET, adapter: sqliteAdapter(db, { table: "customers",
   refs: [alle Tabellen/Spalten mit Fremdschlüssel auf customers.id] }) })`. Ohne Secret in der
   Umgebung: Sync aus, eine Warnung im Log, App läuft wie bisher (Tests brauchen keinen
   Kundenstamm). `sync.start()` nach dem Öffnen der DB, `sync.stop()` in Tests.
4. Kundenrouten umstellen: `GET` ruft `await sync.ensureFresh()` und liefert zusätzlich
   `centralId`, `number`, `active`; `POST` (Name) → `sync.create`; Umbenennen → `sync.rename`;
   Löschen → `sync.remove` (App-Regeln wie „Kunde mit Tickets nicht löschbar" bleiben davor).
   Fehler: `CustomersUnavailableError` → 503 `{ error }`, `err.status === 409` → 409 mit
   `existing`. Weitere App-Felder am Kunden (z. B. tickets: contact_email, form_token) bleiben
   lokal.
5. UI: Anlegen-Dialog nur Name (+ App-eigene Felder), Hinweis „Adresse und Ansprechpartner
   pflegst du im Kundenstamm"; in Listen Nummer vor dem Namen; inaktive Kunden mit Wort
   „inaktiv" (Filter, in Auswahlfeldern ausgeblendet, an bestehenden Datensätzen weiter
   angezeigt); Link „Im Kundenstamm öffnen" = `window.stack.url("customers") + "#/kunden/" +
   centralId` (nur wenn centralId gesetzt).
6. Interner Endpunkt für das Cockpit: `GET /api/internal/customers/:centralId/summary` →
   `{ items:[{ label, value, url }] }` (2–4 aussagekräftige Zahlen der App, `url` = Deep-Link in
   die App, gefiltert auf den Kunden — lege dafür bei Bedarf einen Hash-Parameter an, z. B.
   `#/tickets?customer=<localId>`). Auth NUR über `X-Internal-Auth == CUSTOMERS_INTERNAL_SECRET`
   (timing-safe) in einer eigenen Middleware für `/api/internal/*`, die VOR der normalen
   Internal-Auth-Sperre registriert wird; unbekannte central_id → 404; ohne Secret in der
   Umgebung → 404.
7. Seed: `seed-demo.js` legt Kunden weiterhin lokal an (läuft ohne Kundenstamm); die Adoption
   beim Start ordnet sie zu. Stelle sicher, dass ein Seed-Kunde ohne `central_id` nach
   `sync.start()` einen bekommt (Test mit In-Prozess-Kundenstamm: `require("../../customers/
   server.js").createApp()` ist NICHT verfügbar im Image — baue einen kleinen HTTP-Stub in der
   Testdatei, der `match`/`since` beantwortet).
8. Tests (≥ 8): Migration idempotent, Sync aus ohne Secret, summary 403-frei aber nur mit
   Secret, 404 bei unbekannter central_id, POST-Kunde geht über den Stub und speichert
   central_id/number, 503 bei nicht erreichbarem Stub, 409-Dublette, Adoption ordnet zu.
   Lokal mit portablem Node 22 (`C:\Users\User\AppData\Local\Temp\claude\C--Users-User\
   62841d8c-cb3b-4750-a9f4-2abf93cf0d03\scratchpad\node-v22.19.0-win-x64\node.exe` oder
   `…\node22\node.exe`) und `--test "test/*.test.js"`. Browser nur, wenn die UI sichtbar anders
   wird (dev-proxy auf dem im Aufruf genannten Port, exklusiv; Windows lässt Doppelbindung zu —
   deshalb nur den zugeteilten Port).

## Variante B — App mit Kundennamen als Text (know, lookup, labels, go)

1. Kein lokaler Cache, keine Kopie der Bibliothek. Server-Proxy `GET /api/customers` →
   `GET ${CUSTOMERS_URL}/api/internal/customers?since=0` (Header `X-Internal-Auth`), Antwort
   `{ customers:[{ id, number, name, active }] }` nur aktive, sortiert; 60 s In-Memory-Cache;
   ohne Secret → leere Liste + `available:false`.
2. Wo die App einen Kundennamen speichert (know: `customer` an Einträgen; lookup:
   Watchlist `customer`; labels: Vorlage je Kunde; go: `customer_id`/`customer_name` an
   campaigns/links/pixels — go las die Liste bisher aus doku mit `DOKU_INTERNAL_SECRET`:
   diesen Pfad durch den Kundenstamm ersetzen, `customer_id` wird zur `central_id` (TEXT-Spalte
   `customer_central_id` per Schema-Ergänzung, alte Integer-Spalte bleibt, wird nicht mehr
   geschrieben)): Auswahlfeld (Combobox mit Suche) aus dem Proxy, gespeichert bleibt der Name
   plus `customer_central_id` (neue Spalte, additiv). Freitext weiterhin möglich, wenn der
   Kundenstamm nicht erreichbar ist.
3. know zusätzlich: `GET /api/internal/customers/:centralId/summary` (Einträge je Kunde nach
   `customer_central_id` ODER Name) und `GET /api/internal/search?q=` (max 5 Treffer {id, title,
   url}) für die KB-Vorschläge in tickets — Auth wie in Variante A Punkt 6. go: summary
   (Kampagnen/Links je Kunde).
4. Tests (≥ 5): Proxy mit gemocktem fetch (Cache, ohne Secret), Spalte, summary/search.

## Abgabe

Geänderte Dateien, wörtliche Schlusszeilen der Tests, Liste der Fremdschlüssel in `refs`, Deep-
Link-Format der App, Befunde zur Bibliothek (falls etwas nicht passt — nicht selbst ändern).
