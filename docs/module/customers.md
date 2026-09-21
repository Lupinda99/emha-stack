# customers — zentraler Kundenstamm

## Zweck

`customers` ist die eine Kundenakte für den ganzen Werkzeug-Stack: Stammdaten, Ansprechpartner,
Tags und Notizen stehen hier einmal und werden von allen anderen Apps mitbenutzt. Jede App führt
weiterhin ihre eigene Kundenzeile — aber nur noch als Zwischenspeicher, der sich aus dem
Kundenstamm bedient. Wer einen Kunden anlegt, umbenennt oder deaktiviert, tut das ab sofort an
einer Stelle und nicht mehr in sieben.

## Für wen

Für alle, die im Stack mit Kunden arbeiten. Kunden ansehen, anlegen, ändern und Ansprechpartner
pflegen darf jeder angemeldete Benutzer. **Löschen (Papierkorb), Wiederherstellen, endgültiges
Löschen, Zusammenführen und der CSV-Import sind der Gruppe `admins` vorbehalten** — sie wirken auf
alle Werkzeuge gleichzeitig.

## Erste Schritte

1. `customers.<domain>` öffnen. Der Reiter **Kunden** zeigt die Liste mit Nummer, Name, Ort,
   Hauptkontakt, Tags und Status.
2. **Kunde anlegen** — Pflicht ist nur der Name. Die Kundennummer vergibt der Nummernkreis
   automatisch (Vorgabe `K-1001`, `K-1002`, …).
3. In der Kundenakte (`#/kunden/<id>`) stehen Stammdaten, Ansprechpartner, Tags, Notizen, das
   **Cockpit** (was die anderen Werkzeuge zu diesem Kunden wissen) und das Änderungsprotokoll.
4. Eine vorhandene Kundenliste kommt über **Import/Export** herein: Vorlage herunterladen,
   ausfüllen, erst „Prüfen (nichts schreiben)“, dann „Importieren“.
5. Doppelt angelegte Kunden werden über **Zusammenführen** vereinigt — mit Vorschau, was passiert.

## Funktionen

### Kundenliste
Suche über Name, Kurzname, Nummer, Ort, E-Mail und Ansprechpartner; Filter nach Status
(aktiv/inaktiv/interessent) und Tag. Der Status steht immer als Wort mit Zeichen, nie nur als Farbe.

### Kundenakte
- **Stammdaten**: Name, Kurzname, Status, Branche, Website, E-Mail, Telefon, Anschrift, USt-ID.
  Die Website darf ohne `https://` eingetragen werden — das ergänzt die App.
- **Ansprechpartner** mit Funktion, E-Mail, Telefon, Mobil, Notiz und genau einem Hauptkontakt.
  Der Hauptkontakt erscheint in der Kundenliste und in den angebundenen Apps.
- **Tags** aus einer gepflegten Vorschlagsliste (mit Farbe) oder frei eingetragen.
- **Cockpit**: je Werkzeug eine Kachel mit Zahlen und Link (z. B. „Offene Tickets 3“). Antwortet
  ein Werkzeug nicht innerhalb von 3 Sekunden, steht in der Kachel „nicht erreichbar“ — die
  Kundenakte bleibt benutzbar.
- **Änderungsprotokoll**: wer wann was geändert hat, einschließlich der Änderungen, die über die
  interne API aus anderen Apps kamen.

### Papierkorb statt Löschen
„Deaktivieren“ ist ein Soft-Delete: der Kunde verschwindet aus den Listen, die angebundenen Apps
setzen ihre Zeile auf inaktiv — Tickets, Dokumente und Messwerte bleiben vollständig erhalten.
Administratoren stellen ihn im Reiter **Papierkorb** wieder her — solange er dort noch nicht
endgültig gelöscht wurde (siehe nächster Abschnitt).

### Papierkorb und endgültiges Löschen
Ein Kunde im Papierkorb wird nach einer Frist (Vorgabe **30 Tage**, in **Einstellungen** unter
„Papierkorb-Frist (Tage)“ zwischen 7 und 365 Tagen änderbar) **automatisch endgültig gelöscht** —
ein täglicher Job (beim Start des Dienstes und danach alle 24 h) prüft, wessen Frist abgelaufen
ist. Administratoren können das im Papierkorb je Kunde auch sofort auslösen: **„Jetzt endgültig
löschen“** (Bestätigungsdialog: „In allen Modulen werden Tickets, Dokumente, Geräte und Verläufe
dieses Kunden entfernt. Das lässt sich nicht rückgängig machen.“). Ein zusammengeführter Kunde
(`merged_into`) wird nie gepurgt — sein Tombstone bleibt die Weiche, an der die Apps ihre
Fremdschlüssel auf den Zielkunden umbiegen.

Was in den Apps passiert — zwei Stufen:
1. **Deaktivieren (Papierkorb)**: die App-Caches setzen ihre Zeile auf inaktiv (`active = 0`).
   Der Kunde ist ausgeblendet, aber alles bleibt da: Tickets, Dokumente, Verträge, Verlauf.
2. **Endgültig gelöscht (Purge)**: der `since`-Pull liefert für diesen Kunden `purgedAt`. Die
   Client-Bibliothek (`customers-sync.js`) ruft dafür `adapter.purge()` auf — die lokale Zeile
   **und alle referenzierenden Zeilen** (worauf `refs` beim Einrichten des Adapters zeigt, z. B.
   Tickets, Verträge, Zeiterfassung) werden **gelöscht, nicht nur ausgeblendet**. Das passiert in
   jeder angebundenen App unabhängig, sobald ihr nächster Pull das `purgedAt` sieht — der
   Kundenstamm selbst wartet dabei auf niemanden.

Im Kundenstamm selbst bleiben beim Purge nur Name und Kundennummer als Tombstone stehen (fürs
Änderungsprotokoll und weil die Nummer z. B. auf alten Rechnungen steht); Notizen, `custom_json`,
Anschrift, E-Mail und Telefon werden geleert, die Ansprechpartner des Kunden hart gelöscht. Ein
gepurgter Name ist damit **wieder frei** — ein neuer Kunde mit demselben Namen wird nicht mehr als
Dublette erkannt. Die interne API antwortet für einen gepurgten Kunden auf
`GET /api/internal/customers/:id` mit **410** (statt 200); der `since`-Pull liefert ihn weiterhin
mit `purgedAt` mit, sonst erführe eine offline gewesene App nie, dass sie ihre Zeile jetzt entfernen
muss. Wiederherstellen ist nach dem Purge nicht mehr möglich (**409**).

### Zusammenführen
Beim Zusammenführen behält das **Ziel** seine Kundennummer. Ansprechpartner, Tags, Notizen,
Protokoll und alle im Ziel leeren Stammdatenfelder wandern von der Quelle dorthin; die Quelle
bleibt als Verweis (`merged_into`) stehen, damit die Apps ihre Fremdschlüssel umhängen können.
Die Vorschau nennt vor dem Klick genau das, was passieren wird.

### Import / Export
- **Import** (nur `admins`): CSV mit Kopfzeile, Trennzeichen wird erkannt (Semikolon, Komma,
  Tabulator), ein BOM stört nicht. Pflichtspalte ist `Name`; erkannt werden außerdem `Nummer`,
  `Kurzname`, `Status`, `Branche`, `Website`, `E-Mail`, `Telefon`, `Straße`, `PLZ`, `Ort`, `Land`,
  `USt-ID`, `Tags` (kommagetrennt) und `Notizen`. Kunden, die es dem normalisierten Namen nach
  schon gibt, werden **übersprungen und gemeldet** — nie überschrieben. `Prüfen` (`?dryRun=1`)
  zeigt den Ausgang, ohne zu schreiben.
- **Export**: `GET /api/export.csv`, UTF-8 mit BOM und Semikolon, also direkt Excel-tauglich;
  Filter der Kundenliste wirken mit.

### Einstellungen
Nummernkreis-Präfix (Vorgabe `K-`, höchstens 8 Zeichen), Papierkorb-Frist (Vorgabe 30 Tage, 7–365
Tage) und die Tag-Vorschlagsliste mit Farbe. Vergebene Nummern bleiben unverändert und werden nie
erneut vergeben.

## Für App-Entwickler: Integration in sechs Schritten

Jede App behält ihre lokale Kundentabelle als Cache und synchronisiert sie über die mitgelieferte
Bibliothek. Gelesen wird lokal (die App läuft weiter, wenn der Kundenstamm steht), geschrieben wird
immer erst zentral.

1. **Bibliothek kopieren**: `customers/client/customers-sync.js` → `<app>/lib/customers-sync.js`,
   byteweise identisch. `customers/test/client-copies.test.js` vergleicht die Kopien; Drift bricht
   die CI. Keine npm-Abhängigkeit nötig.
2. **Lokale Tabelle erweitern** (nur `ADD COLUMN`, bestehende Spalten bleiben):
   `central_id TEXT UNIQUE NULL`, `number TEXT`, `active INTEGER NOT NULL DEFAULT 1`,
   `central_version INTEGER`. Die Namensspalte heißt `name`.
3. **Umgebung**: `CUSTOMERS_URL` (im Stack `http://customers:3000`) und
   `CUSTOMERS_INTERNAL_SECRET` ins Compose-Environment der App.
4. **Sync beim Start**: `await sync.start()` — Übernahme der vorhandenen Zeilen, erster Pull,
   Timer (60 s, `unref()`). Vor jeder Kundenliste `await sync.ensureFresh()` (Pull, wenn der
   letzte älter als 30 s ist; Fehler werden dabei geschluckt). Ein Kunde mit `purgedAt` im Pull
   ist **endgültig gelöscht**: der Adapter ruft dafür `adapter.purge()` auf — die lokale Zeile und
   alle referenzierenden Zeilen (`refs`) werden gelöscht, nicht nur ausgeblendet. Das läuft
   automatisch mit, ohne dass die App-Route etwas dafür tun muss.
5. **Schreibrouten umstellen**: Anlegen/Umbenennen/Deaktivieren laufen über `sync.create()`,
   `sync.rename()`, `sync.remove()`. Ein `CustomersUnavailableError` wird zu
   `503 { error: "Kundenstamm nicht erreichbar" }`, ein Fehler mit `status === 409` zu einem 409
   mit `existing`.
6. **Cockpit-Endpunkt anbieten**: `GET /api/internal/customers/:centralId/summary`, geprüft
   ausschließlich gegen `CUSTOMERS_INTERNAL_SECRET` (nicht gegen das app-eigene Geheimnis),
   Antwort `{ items: [{ label, value, url }] }`.

### Codebeispiel (SQLite-App, z. B. tickets)

```js
const { createCustomerSync, sqliteAdapter, CustomersUnavailableError } = require("./lib/customers-sync");

const sync = createCustomerSync({
  app: "tickets",
  baseUrl: process.env.CUSTOMERS_URL || "http://customers:3000",
  secret: process.env.CUSTOMERS_INTERNAL_SECRET,
  adapter: sqliteAdapter(db, {
    table: "customers",
    refs: [["tickets", "customer_id"], ["contracts", "customer_id"], ["time_entries", "customer_id"]],
  }),
});

app.get("/api/customers", async (req, res) => {
  await sync.ensureFresh();                       // Pull, wenn der letzte älter als 30 s ist
  res.json({ customers: db.prepare("SELECT * FROM customers WHERE active = 1 ORDER BY name").all() });
});

app.post("/api/customers", async (req, res) => {
  try {
    const row = await sync.create({ name: req.body.name, actor: authUser(req).username });
    res.status(201).json({ id: row.id, centralId: row.central_id, number: row.number });
  } catch (err) {
    if (err instanceof CustomersUnavailableError) return res.status(503).json({ error: err.message });
    if (err.status === 409) return res.status(409).json({ error: err.message, existing: err.existing });
    throw err;
  }
});
```

Für Postgres (doku) ist nur der Adapter ein anderer:
`pgAdapter(pool, { table: "customers", refs: [["devices", "customer_id"]], activeType: "bool" })`.

## Öffentliche Pfade

**Keine.** Jeder Pfad außer `/healthz` verlangt den Header `X-Internal-Auth`; die Oberfläche liegt
hinter Authentik, die interne API hinter demselben Geheimnis. Der Kundenstamm gibt nichts
unauthentifiziert preis.

## Umgebungsvariablen

| Name | Pflicht | Bedeutung |
| --- | --- | --- |
| `INTERNAL_SECRET` | ja | Geheimnis für `X-Internal-Auth`. Im Stack derselbe Wert, den die Apps als `CUSTOMERS_INTERNAL_SECRET` bekommen. Ist er leer, antwortet der Dienst auf alles mit 403. |
| `CUSTOMERS_DATA_DIR` | nein | Verzeichnis der SQLite-Datei, Vorgabe `/data`. |
| `PUBLIC_BASE_URL` | nein | Absolute Basis-URL des Dienstes, Vorgabe `https://customers.<DOMAIN>`. |
| `DOMAIN` | nein | Basisdomain des Stacks, Vorgabe `localhost`. |
| `BRAND_NAME` | nein | Anzeigename der Installation, Vorgabe `DOMAIN`. |
| `PORT` | nein | Nur für die lokale Prüfung; im Stack immer 3000. |

## Datenhaltung und Backup

SQLite (WAL) unter `CUSTOMERS_DATA_DIR`, Datei `customers.sqlite`. Volume **`customers_data` →
`/data`** gehört in den Backup-Umfang. Tabellen: `customers`, `contacts`, `changes`, `tags`,
`meta`, `schema_version`. Zeitstempel sind Unix-Millisekunden.

Der Schlüssel der Synchronisation ist der globale Zähler `meta.version`: jede Änderung an einem
Kunden oder Kontakt erhöht ihn und schreibt ihn in die Zeile. `GET /api/internal/customers?since=n`
liefert alles mit `version > n` — einschließlich gelöschter und zusammengeführter Zeilen, sonst
erführe eine App nie, dass ein Kunde verschwunden ist.

## Demo-Daten

`node seed-demo.js` (`--dry-run`, `--help`) legt die drei Demo-Kunden des Stacks an: **Musterbau
GmbH** (Ulm, zwei Ansprechpartner), **Zahnarztpraxis Dr. Beispiel** (Augsburg) und **Kanzlei
Muster & Partner** (Stuttgart), dazu fünf Tag-Vorschläge. Erkannt wird Vorhandenes am
normalisierten Namen; ein zweiter Lauf legt nichts doppelt an. Alle Adressen enden auf `.example`,
alle Personen sind erfunden.

## Grenzen / nicht enthalten

- **Kein Rückgängig beim endgültigen Löschen.** Weder im Kundenstamm noch in den Apps — der
  Bestätigungsdialog sagt das ausdrücklich. Bis die Frist abläuft (oder ein Admin sofort purgt),
  bleibt „Wiederherstellen“ im Papierkorb der Weg zurück.
- **Kein Rückgängig beim Zusammenführen.** Die Vorschau zeigt vorher genau, was passiert.
- **Keine Verträge, Geräte, Rechnungen, Dateien.** Der Kundenstamm hält Stammdaten; alles andere
  bleibt in dem Werkzeug, das dafür zuständig ist (tickets, doku, …).
- **Keine Berechtigungen je Kunde.** Wer die App sehen darf, sieht alle Kunden.
- **Kein E-Mail-Versand**, keine Erinnerungen, keine Auswertungen.
- **Import überschreibt nie.** Bestehende Kunden werden übersprungen; Massenänderungen sind
  bewusst nicht vorgesehen.
