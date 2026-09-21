# Zentraler Kundenstamm (`customers`) — Design 2026-09-21

## Problem

Jede App führt ihre eigene Kundenliste (tickets, runbooks, emergency, status, speak: eigene Tabelle;
doku: Postgres-Tabelle mit echten Kundendaten; go liest Kunden aus doku; know/lookup/labels: nur ein
Freitext-Kundenname). Ein Kunde, der in doku angelegt wird, existiert in tickets nicht, und
umgekehrt. Ein Systemhaus braucht EINE Kundenakte, aus der alle Werkzeuge sich bedienen.

## Entscheidung

Neuer Dienst **`customers`** (`customers.<domain>`, Node/Express + SQLite, gleiches Gerüst wie
tickets) ist die einzige Quelle für Kunden und Ansprechpartner. Jede App behält ihre lokale
Kundentabelle als **Cache** (damit sie ohne den Dienst weiterläuft und ihre Fremdschlüssel
funktionieren), synchronisiert sie aber ausschließlich über den Kundenstamm:

- **Lesen**: Pull alle 60 s (`GET /api/internal/customers?since=<version>`) plus vor jeder
  Kundenliste, wenn der letzte Pull älter als 30 s ist.
- **Schreiben** (anlegen, umbenennen, deaktivieren): geht IMMER über den Kundenstamm; erst wenn
  der antwortet, wird die lokale Zeile geschrieben. Ist der Dienst nicht erreichbar, lehnt die App
  ab („Kundenstamm nicht erreichbar") — keine stillen lokalen Kunden mehr.
- **Übernahme (Adoption)** beim Start: lokale Zeilen ohne `central_id` werden per
  `POST /api/internal/customers/match` (normalisierter Name) dem Kundenstamm zugeordnet oder
  dort angelegt. Idempotent, additiv, löscht nie etwas.
- **Löschen** im Kundenstamm ist ein Soft-Delete; die Apps setzen ihre Zeile auf inaktiv
  (`active = 0`), Daten bleiben. **Zusammenführen** (Dubletten) liefert der Kundenstamm als
  Tombstone `merged_into`; die Client-Bibliothek biegt lokale Fremdschlüssel auf die Zielzeile um.

Warum nicht doku als Quelle: doku ist die schwerste App mit echten Kundendaten; jede andere App
an sie zu koppeln macht doku zum Single Point of Failure und vermischt Stammdaten mit CMDB.
Warum kein Postgres: kein Rollen-Provisioning auf Prod/Staging nötig, gleiches Muster wie die
drei neuen Module; die Datenmenge (Kunden, Kontakte) ist winzig.

## Datenmodell des Kundenstamms

```
customers(id TEXT PK uuid, number TEXT UNIQUE 'K-1001'.., name TEXT NOT NULL,
  short_name TEXT, status TEXT 'aktiv'|'inaktiv'|'interessent', industry TEXT, website TEXT,
  email TEXT, phone TEXT, street TEXT, zip TEXT, city TEXT, country TEXT DEFAULT 'DE',
  vat_id TEXT, notes TEXT, tags_json TEXT '[]', custom_json TEXT '{}',
  origin_app TEXT, created_by TEXT, created_at INTEGER, updated_at INTEGER,
  deleted_at INTEGER NULL, merged_into TEXT NULL, version INTEGER NOT NULL)
contacts(id TEXT PK, customer_id TEXT FK, name, role, email, phone, mobile, is_primary 0/1,
  notes, created_at, updated_at, deleted_at NULL, version INTEGER)
changes(id INTEGER PK, customer_id TEXT, ts INTEGER, actor TEXT, app TEXT, summary TEXT)
tags(name TEXT PK, color TEXT)           -- Vorschlagsliste; Zuordnung in customers.tags_json
meta(key TEXT PK, value TEXT)            -- 'version' = globaler monotoner Zähler
```

`version`: globaler Zähler, bei jeder Änderung an Kunde ODER Kontakt +1 und in die geänderte
Zeile geschrieben. `since=<n>` liefert alle Zeilen mit `version > n`, auch gelöschte/zusammen-
geführte (Tombstones). Normalisierter Name für Match: `lower(trim(name))`, Mehrfach-Leerzeichen
zu einem, Umlaute bleiben.

## Interne API (für App-Backends, Netz `web`)

Auth: Header `X-Internal-Auth` = `CUSTOMERS_INTERNAL_SECRET` (eine Variable für die ganze
Kundenfabrik; jede App bekommt sie in ihr Compose-Environment, Caddy braucht sie für den
SSO-Host des Dienstes ebenfalls). Zusätzlich `X-Origin-App: <app>` und `X-Actor: <username>`
für das Änderungsprotokoll. Antworten JSON, Fehler `{ error }`.

```
GET  /api/internal/customers?since=<version>      -> { version, customers:[…], contacts:[…] }
GET  /api/internal/customers/:id                  -> { customer, contacts }
POST /api/internal/customers                      { name, … } -> 201 { customer }   (409 bei Namensdublette: { error, existing:{id,name} })
PUT  /api/internal/customers/:id                  { name?, status?, … } -> { customer }
DELETE /api/internal/customers/:id                -> 204 (Soft-Delete)
POST /api/internal/customers/match                { name, origin_app } -> { customer, created:bool }
GET  /api/internal/customers/:id/contacts         -> { contacts }
POST /api/internal/customers/:id/contacts         { name, email, … } -> 201 { contact }
PUT  /api/internal/contacts/:id ; DELETE /api/internal/contacts/:id
GET  /api/internal/lookup?email=<mail>            -> { customer, contact } | 404   (für tickets-E-Mail-Eingang)
```

Kunden-Cockpit (Zahlen aus den Apps): der Kundenstamm ruft je App
`GET http://<app>:3000/api/internal/customers/:centralId/summary` mit demselben
`CUSTOMERS_INTERNAL_SECRET` (jede App prüft auf `/api/internal/*` NUR dieses Secret, nicht ihr
eigenes) und erwartet `{ items:[{ label:"Offene Tickets", value:3, url:"https://tickets.<domain>/#/tickets?customer=<centralId>" }] }`.
Timeout 3 s, Fehler = Kachel „nicht erreichbar", nie ein Fehler der ganzen Seite. Die App-Liste
steht im Kundenstamm in `lib/apps.js` (tickets, doku, status, runbooks, emergency, know, go).

## Client-Bibliothek `customers-sync.js`

Kanonische Fassung: `customers/client/customers-sync.js`; jede App hält eine BYTE-IDENTISCHE
Kopie unter `<app>/lib/customers-sync.js` (Apps sind getrennte Images). `customers/test/
client-copies.test.js` vergleicht die Kopien aller Apps mit der kanonischen Datei — Drift bricht
die CI. Keine npm-Abhängigkeit (nur `fetch`/`crypto` aus Node 20).

```js
const sync = createCustomerSync({
  app: "tickets",
  baseUrl: process.env.CUSTOMERS_URL || "http://customers:3000",
  secret: process.env.CUSTOMERS_INTERNAL_SECRET,
  adapter: sqliteAdapter(db, { table: "customers", refs: [["tickets","customer_id"],["contracts","customer_id"]] }),
  // oder pgAdapter(pool, { table: "customers", refs: [...] })
  intervalMs: 60000, log: console,
});
await sync.start();                 // Adoption + erster Pull + Timer (unref)
await sync.ensureFresh();           // vor Kundenlisten: Pull, wenn > 30 s alt (Fehler werden geschluckt, Cache bleibt)
await sync.create({ name, actor }); // -> lokale Zeile { id, central_id, name, number, active }
await sync.rename(localId, name, actor); await sync.remove(localId, actor);
sync.status();                      // { lastPullAt, lastError, version, reachable }
```

Lokale Tabelle (Minimum, Adapter erwartet genau diese Spalten; bestehende Spalten bleiben):
`central_id TEXT UNIQUE NULL, number TEXT, active INTEGER NOT NULL DEFAULT 1,
central_version INTEGER`. Spaltenname des Kundennamens ist `name`. Der Adapter liefert
`listLocal()`, `findByCentralId()`, `findByLocalId()`, `insert()`, `update()`, `remapRefs(from,to)`.
Der Pull schreibt `name`, `number`, `active` (0 bei `deleted_at`), `central_version`; bei
`merged_into` remappt er die Fremdschlüssel und setzt die alte Zeile inaktiv.

Fehlerklasse `CustomersUnavailableError` (Message „Kundenstamm nicht erreichbar") — die
App antwortet damit 503 `{ error }`.

## Oberfläche des Kundenstamms (SSO, `customers.<domain>`)

Reiter: **Kunden** (Suche, Filter Status/Tag, Tabelle Nummer/Name/Ort/Ansprechpartner/Tags/Status
als Wort), **Kundenakte** `#/kunden/:id` (Stammdaten-Formular, Ansprechpartner-Tabelle mit
Hauptkontakt, Tags, Notizen, Cockpit-Kacheln je App mit Link, Änderungsprotokoll, Aktionen:
deaktivieren, zusammenführen mit … (Dialog, Zielkunde wählen, Vorschau was passiert)),
**Import/Export** (CSV mit Vorlage; Dublettenprüfung), **Einstellungen** (Tags mit Farbe,
Nummernkreis-Präfix). Papierkorb für gelöschte Kunden mit Wiederherstellen.

## Rollout

1. Dienst bauen + Client-Bibliothek + Tests.
2. Apps integrieren (je App eigener Agent, nur `<app>/`): Tabelle erweitern, Kundenrouten auf
   `sync.*` umstellen, UI: Kunde anlegen nur noch mit Name (+ Link „Kundenakte öffnen" per
   `window.stack.url("customers") + "#/kunden/" + centralId`), `/api/internal/customers/:id/summary`
   (+ bei doku `/devices`), `CUSTOMERS_INTERNAL_SECRET`/`CUSTOMERS_URL` aus der Umgebung.
   doku: Migration `014_central_customers.sql` (nur ADD COLUMN), pgAdapter.
   go: liest Kunden künftig aus dem Kundenstamm statt aus doku (DOKU_INTERNAL_SECRET dort weg).
   know/lookup/labels: Kunden-Auswahlfeld aus dem Kundenstamm (Server-Proxy `GET /api/customers`
   → Kundenstamm), gespeichert bleibt der Name plus `customer_central_id`.
3. Orchestrator: Compose (Dienst, Volume `customers_data`, Secret in Caddy + jeder App),
   Caddyfile, Blueprint, Dashboard-Kachel (an erster Stelle), Installer-Listen, Backup-Umfang,
   ci.sh, seed-all, Staging-Kante, Doku.
4. Staging: Adoption beobachten (Demo-Kunden aus 6 Apps müssen zu genau 3 Kunden verschmelzen —
   gleiche Namen), Cockpit prüfen, dann Prod. Prod-Adoption legt für doku's echte Kunden
   Stammdaten (nur Name) an — keine Geheimnisse verlassen doku.
