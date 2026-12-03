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

- **Kundenlogo** (seit 2026-09-24): in den Stammdaten hochladen (PNG/JPEG, ≤ 1 MB). Es erscheint
  rechts oben in PDFs und Druckansichten aller Apps (Leistungsnachweis, Einsatzprotokoll,
  IT-Dokumentation, SLA-Bericht, Wissenseintrag); links steht das Logo des IT-Betriebs aus den
  Einstellungen. Die Apps holen es über `GET /api/internal/customers/:id/logo` (folgt
  Zusammenführungen, Papierkorb → 404) mit der gemeinsamen Bibliothek
  `packages/stack-core/stack-branding.js`.

### Kundenliste
Suche über Name, Kurzname, Nummer, Ort, E-Mail, Debitorennummer und Ansprechpartner; Filter nach
Status (aktiv/inaktiv/interessent), Tag und Zuständig (`owner`, `-` = ohne). Der Status steht immer
als Wort mit Zeichen, nie nur als Farbe.

Seit der Tiefe-Runde 2026-09-26 (Paket 8) läuft alles serverseitig in SQL:
`GET /api/customers?q&status&tag&owner&sort=name|number|city|updated&dir=asc|desc&page=&pageSize=25|50|100|200`
liefert `{customers, total, matched, page, pageSize, pages, sort, dir, trashCount}`. **Ohne `page`**
antwortet die Route wie bisher mit bis zu 500 Kunden am Stück (Zusammenführen-Dialog, ältere
Aufrufer). Der Tag-Filter vergleicht über `lower_u()` (JS-Kleinschreibung, auch Umlaute).
- **Massenaktionen**: `POST /api/customers/bulk {ids[≤500], action: tag-add|tag-remove|status|owner|trash, value}`.
  Recht je Aktion (`customers.bearbeiten`, Papierkorb `customers.deaktivieren`), neue Tags nur mit
  `customers.tags-neu`. Erst alles prüfen (jede Id, Tag-Grenze), dann eine Transaktion; je Kunde
  derselbe Schreibweg wie in der Akte, also mit Protokolleintrag. `GET /api/owners` liefert die
  vergebenen Zuständigen.
- **Gespeicherte Filter**: `GET/PUT /api/saved-filters {filters:[{name, query}]}` — in
  `console_prefs.savedFilters.customers` (lib/console/prefs.js, höchstens 12, Name ≤ 60, Query ≤ 300).

### Kundenakte
- **Stammdaten**: Name, Kurzname, Status, Branche, Website, E-Mail, Telefon, Anschrift, USt-ID.
  Die Website darf ohne `https://` eingetragen werden — das ergänzt die App.
- **Ansprechpartner** mit Funktion, E-Mail, Telefon, Mobil, Notiz und genau einem Hauptkontakt.
  Der Hauptkontakt erscheint in der Kundenliste und in den angebundenen Apps. Seit 2026-09-26
  (Paket 6): `roles` (entscheider/technik/buchhaltung/notfall, mehrere), `mainRoles` (Hauptkontakt
  je Rolle, je Kunde höchstens einer — `lib/contacts.js claimMainRoles` nimmt ihn dem bisherigen ab
  und protokolliert das), `preferredChannel` (email/telefon/mobil/teams/portal), `availability`
  (Freitext ≤ 120). Die Felder gehen mit in den Sync (`contactOut`).
- **Debitoren eindeutig und Steuerfall** (Re-Audit R2, R-C1, Migration 14): `debtorNumber` und
  `datevAccount` dürfen keinem anderen Kunden als Debitorenkonto, Debitoren- oder Kundennummer
  gehören (409 mit Namen); Nummern endgültig gelöschter Kunden bleiben 10 Jahre gesperrt.
  `ensureDebtorUniqueIndex()` legt bei jedem Start `ux_customers_datev_live` an, wenn es keine
  Dubletten gibt, und schreibt Konflikte (gleicher wirksamer Debitor = Debitorenkonto, sonst
  Debitoren-, sonst Kundennummer) als Befund `debitor-konflikt` — nie stilles Überschreiben.
  `vatTreatment` (`vat_treatment`, NULL = `inland`, sonst `eu_reverse_charge` — nur mit USt-ID
  eines anderen EU-Staats — oder `drittland`) geht mit `billing` an tickets (0 % mit Hinweis).
- **Kontakt-Anonymisierung → tickets** (R-T3): `anonymizeContactRow` legt (außer bei
  Zusammenführung) einen Auftrag in `pending_ticket_scrubs` (Kennung + SHA-256 der Adresse) an;
  `lib/ticket-scrub-queue.js` ruft tickets' `POST /api/internal/contacts/:id/anonymize` mit
  `CONTACT_SCRUB_SECRET` sofort („Jetzt anonymisieren“) bzw. im täglichen Aufräumlauf, bis tickets
  bestätigt.
- **Automatik** (Paket P7, Migration 16): `automation: { autoTickets, autoResolve }` am Kunden
  (`auto_tickets`, `auto_tickets_resolve`, Vorgabe 1). Ändern: `PUT /api/customers/:id/automation`
  (Recht `customers.bearbeiten`, Protokoll-Bereich `automatik`). Lesen für doku/status/tickets:
  `GET /api/internal/customers/:id/automation` (Allowlist in `lib/caller-auth.js`, folgt
  Zusammenführungen, gepurgt → 410); Client `client/customer-automation.js` (Kopien in
  doku/status/tickets, Cache 60 s, Ausfall → letzter Wert, sonst an; `decide()` für die Dreistufe).
- **Abrechnung** (Paket 5): `billing` am Kunden — `debtorNumber` (je lebendem Kunden eindeutig,
  partieller Index `ux_customers_debtor_live`), `datevAccount` (4–9 Ziffern), `paymentTermsDays`
  (0–365), `billingName/Street/Zip/City/Country/Email`, `lexofficeId`, `sevdeskId`, dazu `vatId`
  und `addressDiffers`. Ändern: `PUT /api/customers/:id/billing` (Recht `customers.abrechnung`,
  Standard aus, Vorlage Buchhaltung). Lesen für Apps:
  `GET /api/internal/customers/:id/billing` (folgt Zusammenführungen, gepurgt → 410 mit
  `debtorNumber`); außerdem in jedem `customerOut` (Sync). tickets holt den Stamm beim
  **Festschreiben** eines Abrechnungslaufs und legt ihn in den Snapshot (`customer.billing`):
  DATEV-Debitor = DATEV-Konto bzw. Debitorennummer, wenn gesetzt (passt sie nicht zur Kontenlänge:
  Fehler, schon beim Festschreiben mit DATEV-Vorlage), sonst Kundennummer → Sammeldebitor. Ist
  customers beim Festschreiben nicht erreichbar, antwortet tickets 503 (kein Festschreiben ohne Stamm); lexoffice/sevDesk
  nehmen die Kontakt-Id ohne Suche, das Zahlungsziel des Kunden gilt vor dem der Vorlage.
- **Zuständig** (`owner`, Freitext/Benutzername) in den Stammdaten, Filter und Massenaktion.
- **Tags** aus einer gepflegten Vorschlagsliste (mit Farbe) oder frei eingetragen.
- **Cockpit**: je Werkzeug eine Kachel mit Zahlen und Link (z. B. „Offene Tickets 3“). Antwortet
  ein Werkzeug nicht innerhalb von 3 Sekunden, steht in der Kachel „nicht erreichbar“ — die
  Kundenakte bleibt benutzbar. Seit Ausbau-Runde 2026-09-24 "Rückverweise" auch **share** dabei
  („Aktive Freigaben N“, `lib/apps.js` COCKPIT_APPS + `lib/console/modules.js` MODULES) — share
  bekam dafür erstmals eine Kundenstamm-Anbindung.
- **Änderungsprotokoll**: wer wann was geändert hat, einschließlich der Änderungen, die über die
  interne API aus anderen Apps kamen. Seit 2026-09-26 (Paket 2, `lib/changes.js`) mit Feld-Diff
  (`changes.detail_json` = `[{field, label, from, to}]`, Werte ≤ 300 Zeichen), Bereich
  (`changes.kind`: kunde/kontakt/abrechnung/felder/portal/system) und `changes.contact_id`.
  Geschrieben werden nur echte Änderungen (ein Speichern ohne Unterschied erzeugt keinen Eintrag
  und keine neue Version). `GET /api/customers/:id/changes?kind&contactId&q&limit` filtert; die
  Akte zeigt je Eintrag „n Felder: alt → neu“ zum Aufklappen. Beim Anonymisieren eines Kontakts
  bzw. endgültigen Löschen eines Kunden werden die Diff-Werte entfernt und Kontaktnamen in den
  Zusammenfassungen durch „Ehemaliger Kontakt“ ersetzt (`scrubContact`/`scrubCustomer`).

### Papierkorb statt Löschen
„Deaktivieren“ ist ein Soft-Delete: der Kunde verschwindet aus den Listen, die angebundenen Apps
setzen ihre Zeile auf inaktiv — Tickets, Dokumente und Messwerte bleiben vollständig erhalten.
Administratoren stellen ihn im Reiter **Papierkorb** wieder her — solange er dort noch nicht
endgültig gelöscht wurde (siehe nächster Abschnitt).

### Papierkorb und endgültiges Löschen
Ein Kunde im Papierkorb wird nach einer Frist (Vorgabe **30 Tage**, in **Einstellungen → Werkzeuge → Kunden** unter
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
   **Apps ohne lokale Kundentabelle** (go, know, share, lookup) halten nur die Kennung an ihren
   Datensätzen. Sie lesen die Liste über ihren eigenen Proxy und löschen mit `purgedIdsOf()` aus
   `@emha/stack-core/customers-sync`, was exakt zu einem endgültig gelöschten Kunden gehört — samt
   Dateien, mit Protokollzeile, wiederholbar: go Kurzlinks und QR-Dateien (`lib/customer-purge.js`),
   know Einträge samt Anhängen (`lib/customerPurge.js`), share Freigaben und Dateien
   (`lib/customer-purge.js`), lookup Verlauf und Watchlist. Streng ausgelegt: zeigt eine
   Zusammenführung auf einen lebenden Kunden oder ins Leere, wird nichts gelöscht.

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
Die Vorschau nennt vor dem Klick genau das, was passieren wird. Seit 2026-09-26 übernimmt das Ziel
auch den Abrechnungsstamm in **leere** Felder (`billingAdopted`, geschrieben erst nach dem
Umstellen der Quelle, wegen der eindeutigen Debitorennummer) und den Zuständigen; Hauptkontakt-Rollen
der wandernden Kontakte, die das Ziel schon vergeben hat, entfallen.

### Ansprechpartner: Papierkorb, Anonymisierung, Zusammenführen, Auskunft (Paket 3, 9)
`lib/contacts.js`. Lebenslauf: aktiv → **Papierkorb** (`deleted_at`; Portalzugang, Hauptkontakt und
Hauptrollen fallen sofort weg, Portal-Purge wie bisher) → nach der Papierkorb-Frist
**anonymisiert** (`purged_at`; Name „Ehemaliger Kontakt“, alle Kontaktfelder NULL, Portal-Purge in
der Warteschlange, Dubletten-Befunde weg). Die Zeile wird nie hart gelöscht (außer beim Purge des
ganzen Kunden). Der tägliche Lauf (`lib/trash.js purgeExpired`) nimmt die Kontakte mit.
- `GET /api/contacts/trash`, `POST /api/contacts/:id/restore` (`customers.kontakte`, kommt ohne
  Portalzugang zurück), `POST /api/contacts/:id/anonymize` (nur Admins, nur aus dem Papierkorb).
- **Verweise auflösen** (`lib/contacts.js resolveContact`, die interne Route `GET /api/internal/contacts/:id` ist seit vf-w4-rest
  entfernt, kein Aufrufer): `{state, resolved, resolvedState, label}`;
  folgt `merged_into` zum Ziel; Label „Name (ehemaliger Kontakt)“ im Papierkorb, „Ehemaliger
  Kontakt“ nach der Anonymisierung. tickets zeigt für einen Kontakt, der nicht mehr im Sync-Cache
  steht, „Ehemaliger Kontakt“.
- **Kontakt-Zusammenführung** nur innerhalb eines Kunden: `POST /api/contacts/:id/merge-preview`
  bzw. `/merge {targetId}` (`customers.kontakte`). Ziel behält seine Werte, leere Felder aus der
  Quelle, Rollen vereinigt, Portalzugang = der **engere** (`none < own < all`). Abweichende Werte der
  Quelle stehen als eigener Eintrag mit Diff im Protokoll des Ziels. Die Quelle kommt in den
  Papierkorb (`deleted_at`, `merged_into` = Ziel, nicht wiederherstellbar) und wird nach der Frist
  anonymisiert; ihr Portal-Purge läuft über die Warteschlange.
- **Dubletten** im Abgleich: Befundart `kontakt-dublette` (`lib/reconcile.js findContactDuplicates`,
  stündlich und nach Import/Merge): gleiche E-Mail (case-insensitiv) oder gleiche Telefonnummer
  (Ziffern, +49/0049 → 0, ab 6 Ziffern) bei lebenden Kontakten lebender Kunden, auch
  kundenübergreifend. `subject_id` enthält nur einen Hash, keine Adresse. Nicht mehr zutreffende
  Befunde werden geschlossen.
- **DSGVO-Auskunft** `GET /api/contacts/:id/auskunft` (eigenes Recht `customers.auskunft`,
  Standard aus = nur Admins; Regel in `lib/permissions.js`): JSON mit Person, Kunde, den
  Protokolleinträgen dieses Kontakts (nur `contact_id`, nie per Namenssuche), Portal-Aktivität (nur mit `customers.portal`) und Tickets aus tickets
  (`GET http://tickets:3000/api/internal/contacts/:id/auskunft?email=`, `CUSTOMERS_INTERNAL_SECRET`,
  nur Nummer/Titel/Status/Rolle). Die Auskunft selbst wird protokolliert; anonymisiert → 410.

### Import / Export der Ansprechpartner (Paket 7)
`lib/contacts-csv.js`. `GET /api/contacts/export.csv[?customerId]` (Recht `customers.export`, Vorlagen
Techniker/Buchhaltung; mit Protokolleintrag, ohne Portalzugang).
`GET /api/contacts/import/template.csv`. `POST /api/contacts/import?mode=neu|ergaenzen&dryRun=1|0`
(`customers.import`, Standard ist die Vorschau): Kunde über `Kundennummer`, sonst `Kunde` (Name);
Dublette je Kunde über E-Mail, ohne E-Mail über den Namen; Dubletten in der Datei werden
übersprungen. `ergaenzen` füllt nur leere Felder und fehlende Rollen, abweichende Werte kommen als
Warnung. Hauptkontakt und „Hauptkontakt für“ nur, wo der Kunde noch keinen hat. Der Plan läuft in
EINER Transaktion; die Antwort enthält je Zeile `action` (create/update/skip/error), `text`,
`diff` (Feldnamen) und `warnings`, nie die Rohwerte.

### Import / Export
- **Import** (Recht `customers.import`): CSV mit Kopfzeile, Trennzeichen wird erkannt (Semikolon, Komma,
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

Seit 2026-09-23 werden sie zentral gepflegt: **Einstellungen → Werkzeuge → Kunden** (App settings,
nur Administratoren). Der Mehr-Menü-Eintrag „Einstellungen" im Kundenstamm führt dorthin, die alte
Adresse `#/einstellungen` leitet weiter. settings prüft Admin selbst (frische Authentik-Auskunft)
und ruft dann `GET/PUT /api/internal/settings` bzw. `GET/POST/PUT/DELETE /api/internal/tags[/:name]`
mit `CUSTOMERS_INTERNAL_SECRET` und `X-Actor` = echter Benutzer auf; das Änderungsprotokoll zeigt den
Menschen als Akteur und `settings` als Herkunft. Die Oberflächenrouten `PUT /api/settings` und
`POST/PUT/DELETE /api/tags` gibt es weiter, aber nur für die Gruppe admins.

## Für App-Entwickler: Integration in sechs Schritten

Jede App behält ihre lokale Kundentabelle als Cache und synchronisiert sie über die mitgelieferte
Bibliothek. Gelesen wird lokal (die App läuft weiter, wenn der Kundenstamm steht), geschrieben wird
immer erst zentral.

1. **Bibliothek einbinden**: `require("@emha/stack-core/customers-sync")` (liegt einmal in
   `packages/stack-core/`, keine Kopie). Dafür im Dockerfile `COPY --from=core …` und in compose
   `build.additional_contexts: { core: ./packages/stack-core }` wie bei den anderen Apps
   (`packages/stack-core/test/core.test.js` prüft beides). Keine npm-Abhängigkeit nötig.
2. **Lokale Tabelle erweitern** (nur `ADD COLUMN`, bestehende Spalten bleiben):
   `central_id TEXT UNIQUE NULL`, `number TEXT`, `active INTEGER NOT NULL DEFAULT 1`,
   `central_version INTEGER`. Die Namensspalte heißt `name`.
3. **Umgebung**: `CUSTOMERS_URL` (im Stack `http://customers:3000`) und
   `CUSTOMERS_INTERNAL_SECRET` ins Compose-Environment der App, dazu das eigene Geheimnis
   `CUSTOMERS_CALLER_SECRET: ${CUSTOMERS_SECRET_<APP>:-}` und in `server.js` ganz oben
   `require("@emha/stack-core/customers-caller").install({ app: "<app>" })`. Die App in die Allowlist von
   `customers/lib/caller-auth.js` eintragen, `CUSTOMERS_SECRET_<APP>` bei customers durchreichen
   und in `scripts/secrets/add-customers-secrets.sh` ergänzen — `scripts/test/customers-secrets-env.test.js`
   prüft die ganze Kette. Seit 2026-10-01 außerdem Dienst-Tokens
   (`@emha/stack-core/service-auth`), die App in `scripts/secrets/service-keys.js`
   (`APPS`) und compose (`SERVICE_KEY_<APP>`, `SERVICE_PUBKEYS`) eintragen —
   `scripts/test/service-auth-env.test.js`; Betrieb in `docs/betrieb/service-auth.md`.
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
6. **Cockpit-Endpunkt anbieten**: `GET /api/internal/customers/:centralId/summary`, geprüft mit
   `serviceAuth.authenticateService(req, { app: "<app>", allow: ["customers"], legacy: CUSTOMERS_INTERNAL_SECRET })`
   (Dienst-Token vom Kundenstamm; das gemeinsame Geheimnis nur im Übergang, nie das app-eigene),
   Antwort `{ items: [{ label, value, url }] }`. Aufrufe anderer Dienste immer über
   `serviceFetch("<ziel>", url, { legacySecret, … })` — nie eigene `X-Internal-Auth`-Header.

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

## Console-API

Der Kundenstamm beherbergt seit dem 22.09.2026 die **Operations Console**: den Router
`/api/console/*` (`customers/console-api.js` + `customers/lib/console/`). Caddy leitet diesen Pfad
von **jedem** App-Host hierher weiter (Snippet `console_api`), damit die gemeinsame App-Shell auf
`tickets.<domain>` genauso same-origin arbeitet wie hier — CSP bleibt `script-src 'self'`, kein
CORS, kein fremder Hostname im Code. **Keine App darf `/api/console/*` selbst belegen.**

Zwei Vertrauensmodelle auf einem Port, strikt getrennt:

| Pfad | Ausweis | Identität |
| --- | --- | --- |
| `/api/internal/*` | `X-Internal-Auth` (eigenes Geheimnis je Dienst, siehe „Interne API: Aufrufer und Allowlist") | wird **ignoriert** — hier spricht eine App |
| `/api/console/*` | `X-Console-Auth` (= `CONSOLE_PROXY_SECRET`, kennt nur Caddy) | `X-Authentik-*` entscheidet über die Rechte |

Es gibt **keine Oder-Verknüpfung**: eine Anfrage mit dem Kundenstamm-Secret, aber ohne das
Console-Geheimnis wird abgewiesen (401). Ohne gesetztes `CONSOLE_PROXY_SECRET` antwortet der Router
mit 503 „Console nicht konfiguriert" — er schließt, er öffnet nicht. Sonst könnte jeder Container
im Docker-Netz, der das Kundenstamm-Secret kennt, sich selbst `X-Authentik-Groups: admins` setzen
und wäre Administrator der ganzen Console.

Endpunkte (alle JSON, Fehler `{ error }`, Nutzer = `X-Authentik-Username`):

| Endpunkt | Inhalt | Cache |
| --- | --- | --- |
| `GET /api/console/nav` | Nutzer, alle Module mit `allowed`, Einstellungen | — |
| `GET /api/console/attention?customer=&mine=1` | Fan-out `GET /api/internal/attention` + eigene Abgleich-Befunde | 30 s je Modul |
| `GET /api/console/search?q=&limit=&customer=` | eigene Kundensuche + Fan-out `GET /api/internal/search` + Aktionen/Module | 10 s je `modul+q` |
| `GET /api/console/customers/:id/quick` | Kunde, Hauptkontakt, Schnellaktionen | 15 s |
| `GET`/`PUT /api/console/prefs` | Favoriten, Zuletzt, Filter, Startansicht, aktiver Kunde | — |
| `POST /api/console/recent` | `{customer}` oder `{module}` nach vorn | — |
| `GET /api/console/timeline?customer=&limit=` | Ereignisse, gefiltert auf die Module des Nutzers | — |
| `GET /api/console/today` | „Heute" der Glocke: Attention Queue nach `dueAt`, mit Nutzerzustand | 30 s je Modul (derselbe Fan-out) |
| `GET /api/console/bell` | Zähler der Glocke: `unread` + `due {overdue, today, soon}` | wie `today` |
| `POST /api/console/attention/state` | `{id, action: ack|unack|snooze|unsnooze, sig?, until?: 1h|tomorrow|week}` | — |
| `GET /api/console/inbox?before=&limit=` | Posteingang (30 je Seite), nur Module, die der Nutzer sehen darf | — |
| `POST /api/console/inbox/read` | `{ids: [...]}` oder `{all: true}`, nur eigene Zeilen | — |

**Rechte je Modul** stehen als Tabelle in `customers/lib/console/modules.js`: sichtbar, wenn
`admins` ODER Policy `return True` ODER Gruppe `tool-<slug>`. Dieselbe Regel gilt für den
Fan-out der Kundenakte (`GET /api/customers/:id/cockpit`, 15 s Cache je Modul und Kunde,
30 Anfragen je Minute und Nutzer) — sonst wäre die Akte die Umgehung genau dieser Tabelle.
Ein Modul, für das der Nutzer nicht berechtigt ist, wird **nie angefragt** — das ist nicht Anzeige-Hygiene, sondern verhindert, dass
die Console die Authentik-Policy umgeht. Die Tabelle wird von
`customers/test/console-modules.test.js` gegen `authentik/blueprints/access-control.yaml` geprüft:
wer dort eine Anwendung hinzufügt und hier nicht, bricht die CI.

**Einträge mit eigenem Recht** (Welle G/J): ein Modul kennzeichnet Kacheln und Befunde, die ein Recht verlangen (`perm`,
z. B. doku `rmm.view` für alles aus dem RMM); der Kundenstamm liefert sie je Aufrufer beim Ausliefern, nicht im
Zwischenspeicher (`lib/cockpit.js` `withoutGatedItems`, Rechteauskunft aus den Einstellungen, fail-closed, Admin = alles).
Eine freie Kachel, deren Wert zum Teil aus so einem Bereich kommt, trägt zwei Fassungen: `value`/`severity` gelten für jeden,
`withPerm: { perm, value, severity }` ersetzt sie nur für Aufrufer mit dem Recht (doku „Geräte“: „davon n mit Problemen“ zählt
offene RMM-Alarme mit). Beide Felder verlassen den Kundenstamm nie; ein Kundenstamm, der `withPerm` nicht kennt, zeigt nur die
freie Fassung. Für ein älteres doku ohne beides gibt es den Rückfall nach Beschriftung (`public/kpi.js` `withoutRmmItems`).

Beim Fan-out reisen `X-Console-Actor` und `X-Console-Groups` mit, damit jede App ihre eigenen
Sichtbarkeitsregeln anwenden kann; der Cache-Schlüssel endet deshalb auf einen Hash der sortierten
Gruppenliste — sonst bekäme der nächste Nutzer die gefilterte Antwort des vorigen.
`search` ist auf 60, `attention` auf 30 Anfragen je Minute und Nutzer begrenzt (429 mit
`Retry-After`): eine Suchanfrage löst einen Fan-out an bis zu acht Dienste aus.
Ein `AttentionItem` trägt `owner` (**Anmeldename** oder null) und `ownerName` (Anzeige);
`mine=1` filtert über `owner`, die Oberfläche zeigt `ownerName || owner`. Antworten werden misstrauisch gelesen (Längen, nur
`http:`/`https:`-URLs, `severity` nur aus der bekannten Menge, `module` erzwungen). Ein Modul, das
nicht antwortet, erscheint in `degraded` mit `reason` — **„nicht erreichbar" und „kein Zugriff"
sind ausdrücklich verschiedene Zustände**: das zweite taucht nirgends auf, das erste immer.
Timeout 3 s, Negativ-Cache 5 min nach einem 404, Breaker nach drei Zeitüberschreitungen 60 s.

### Glocke: „Heute" und Posteingang (seit 2026-09-26)

Die gemeinsame Shell (`shared/bell.js`, geladen von `app-shell.js`) zeigt neben der Suche eine
Glocke, sobald `/api/console/nav` antwortet. Zwei Datenquellen, bewusst getrennt:

- **Heute** (Zustand, Pull): `lib/console/today.js` ruft denselben `attention()`-Fan-out wie das
  Dashboard auf und schneidet nach Fälligkeit: überfällig, heute (bis Mitternacht in `STACK_TZ`,
  Vorgabe Europe/Berlin), nächste 48 h. Ein Alarm ohne `dueAt` gilt ab `since`; ein Eintrag ohne
  jede Frist bleibt in der Queue und erscheint nicht in „Heute".
- **Posteingang** (Ereignis, Push): `lib/console/inbox.js`, Tabelle `inbox_items`. **Nur settings
  schreibt** (`POST /api/internal/inbox`, `X-Origin-App: settings`, sonst 403): eine App meldet wie
  bisher an settings `/api/internal/notify`, settings löst Empfänger auf, filtert nach dem Kanal
  „In-App" (Vorgabe + eigene Wahl) und reicht die Anmeldenamen hierher. Beim Lesen gilt der
  Rechtefilter `allowedSlugs(groups)`: Meldungen aus Modulen ohne Zugriff erscheinen nicht.
  Dedupe je Nutzer über `sha256(app|event|dedupeKey)`; Aufbewahrung 90 Tage. **Vertrag:** ein
  `dedupeKey` muss je `app`+`event` 90 Tage lang eindeutig für genau eine Meldung stehen — ein
  wiederverwendeter Schlüssel (etwa nur die Ticketnummer) verschluckt spätere Meldungen im
  Posteingang. Zeitanteil in den Schlüssel (tickets tut das: Zeitstempel bzw. 10-Minuten-Fenster).

**Quittieren/Zurückstellen** (`lib/console/attention-state.js`, Tabelle `attention_state`) ist ein
Anzeigezustand je Nutzer, keine fachliche Erledigung. Quittieren merkt sich eine Signatur aus
`severity|kind|dueAt` (bewusst ohne Problemtext, der bei manchen Modulen minütlich zählt): eskaliert
der Eintrag oder verschiebt sich die Frist, ist er wieder offen. Zurückstellen: 1 h, morgen 8 Uhr,
nächster Montag 8 Uhr (Betriebs-Zeitzone). Quittungen leben 30 Tage. Die Dashboard-Queue bleibt
davon unberührt (sie zeigt alles).

**Vertrag 2.3** (Erweiterung des AttentionItem, alle Felder optional): `dueAt` (ISO; wann es
reißt bzw. seit wann es fällig ist), `kind` (`sla|frist|alarm|runbook|pruefung|eingang|abgleich`,
sonst null) und `actions[]` (höchstens zwei `{label, url}`, nur http(s), reine Sprungziele; die
Console führt in einem Modul nie etwas aus). `assignee` aus dem Vorschlag ist das bestehende
`owner`. Lieferanten: tickets (SLA, Fälligkeit, nicht zugewiesen), doku (RMM-Alarme, Agent offline,
Lizenzen, Assets, Zugangsdaten-Rotation, Rollout-Token), status (Ausfall/Instabil ab
Zustandswechsel, Zertifikat bis `validTo`, Störungsmeldungen), runbooks (Durchläufe), emergency
(jährliche Prüfung der Notfallkarte), know (fällige Prüfung).

**Der aktive Kunde** liegt serverseitig in den Prefs, nicht in einem Cookie auf der Basisdomain:
`sites.<domain>` und `*.sites.<domain>` sind Subdomains derselben Basisdomain, ein Cookie dort ginge
an jede Kundenwebsite mit. **Invariante: der aktive Kunde ist niemals eine Autorisierungsquelle.**
Jede Prüfung leitet den Kunden aus dem eigenen Pfad- oder Query-Parameter ab; dafür gibt es einen
Regressionstest.

### Sammel-Katalog des Assistenten (Paket P5, 2026-10-01)

`GET /api/console/assistant-catalog` liefert die Übergabe-Ziele aller Apps, die der Nutzer sehen und benutzen darf:
`{ catalog: [{ app, label, host, actions[] }], degraded }`. Quelle je App ist `GET /api/internal/assistant-catalog`
(`lib/assistant-catalog.js` der App; Fähigkeit `assistant` in `lib/console/modules.js`, derselbe Fan-out wie `/attention`,
5 Minuten Cache, Mengenbremse 30/min je Nutzer). Der Kundenstamm führt seine eigenen Aktionen lokal. Antworten der Apps
werden misstrauisch gelesen (`client/assistant-handoff.js`: bekannte App, bekannte Felder, wohlgeformtes Ziel; der Host
entsteht nur aus Slug + `DOMAIN`). Rechtefilter serverseitig: Authentik-Gruppe für den Zugang, `stack-perms` für die
Aktion (Admins immer); nicht erlaubte Aktionen werden nicht geliefert, ohne Rechteauskunft fallen Aktionen mit Recht weg.
Eine Aktion ist ein Übergabe-Ziel (Deep-Link mit vorbefüllten Feldern), nie eine Ausführung. pass hat Datei und Route,
hängt aber nicht am Fan-out (kein Fan-out-Geheimnis).

Für den Assistenten von doku und tickets gibt es denselben Katalog serverseitig: `GET /api/internal/assistant-catalog`
(Allowlist doku/tickets in `lib/caller-auth.js`), Nutzer und Gruppen in `X-Console-Actor`/`X-Console-Groups`, derselbe
Filter und Cache wie die Console-Route. Die Apps holen ihn mit `createCatalogClient` aus `client/assistant-handoff.js`;
das Widget schickt seit Welle A keinen Katalog mehr mit.

## Abgleich

Reiter **Abgleich** (`#/abgleich`) zeigt, wo Kundenzuordnungen auseinanderlaufen. Befunde stehen in
`reconcile_findings`, Arten: `dubletten-verdacht`, `sync-fehler`, `merge-nicht-nachgezogen`,
`unadoptiert`, `waise`. Drei Quellen:

- **Push**: jede App meldet am Ende ihres Abgleichs `POST /api/internal/sync-status`
  (`{ app, lastPullAt, lastError, version, unadopted }`, aus `customers-sync.js`). Ein Fehler oder
  nicht übernommene Zeilen werden zum Befund; verschwindet die Ursache, schließt er sich von selbst.
- **Lokal**: stündlich Levenshtein ≤ 2 auf `name_norm` — fast gleiche Schreibweisen.
- **Migration**: bereits vorhandene Namensdubletten beim Anlegen des UNIQUE-Index.

**Dublettenschutz auf DB-Ebene**: partieller Index `ux_customers_norm_live` auf `name_norm` für
`merged_into IS NULL AND purged_at IS NULL` — Tombstones und endgültig Gelöschte geben den Namen
also wieder frei. Der Index wird bei jedem Start geprüft und angelegt; stehen schon Dubletten in
der Datenbank, wird er **nicht** angelegt (ein Dienst, der wegen Altdaten nicht startet, ist bei
echten Kundendaten das schlechtere Übel) und die Dubletten werden zum Befund. Sind sie
zusammengeführt, entsteht der Index beim nächsten Start von selbst.

Ein Befund kennt zwei Arten von „weg": `resolved_at` heißt „trifft gerade nicht zu" und wird
automatisch gesetzt — kommt die Ursache zurück, steht der Befund wieder in der Liste. `ignored_at`
setzt ein Mensch über „Ignorieren"; das überlebt jeden weiteren Lauf. Ohne diese Trennung wäre
nach dem ersten „wieder in Ordnung" jeder weitere Syncfehler derselben App für immer unsichtbar.

**Kein Auto-Merge.** Jeder Befund ist ein Vorschlag. „Zusammenführen" führt in die bestehende
Merge-Vorschau, die das einzige Tor bleibt; „Ignorieren" (nur Administratoren) legt den Befund
dauerhaft still, ohne Daten zu ändern.

## Ereignisse (keine Audit-Ebene)

Tabelle `events` (Schema `stack.event/1`) ist die **Anzeige-Ebene** für Timeline und Attention
Queue — **kein Audit-Ersatz**. Das Protokoll bleibt `customers.changes`, doku behält sein Audit v2,
die RMM-Audits bleiben unberührt. Wer `events` löscht, verliert eine Ansicht, kein Protokoll. Die
Aufbewahrung beträgt 180 Tage und läuft im selben Takt wie die Papierkorb-Aufräumung.

`POST /api/internal/events` nimmt Batches bis 100 Ereignisse an. Die Prüfung ist eine **Allowlist**
und läuft **je Ereignis**: unbekannte Felder, ein Typ außerhalb des Katalogs, `data` über 4 KB oder
tiefer als drei Ebenen und Schlüssel, die auf `password|secret|token|key|credential` passen, führen
zur Abweisung genau dieses Ereignisses — die gültigen daneben werden angenommen. Die Antwort ist
`{ accepted, ignored, rejected, errors, rejectedIds }`; 400 gibt es nur für formale Fehler des
Rumpfes (keine Liste, mehr als 100, unbekannte Herkunfts-App). Über `rejectedIds` behält die
sendende App die abgewiesenen Zeilen als Dead-Letter — ein Versionsversatz zwischen App und
Kundenstamm wird so im Abgleich sichtbar statt nur im Containerprotokoll. `event_id` ist der Idempotenzschlüssel (`UNIQUE`,
`INSERT OR IGNORE`): doppelte Zustellung ist ein No-Op, kein Fehler.

Beim endgültigen Löschen eines Kunden verschwinden seine Ereignisse mit ihm — bis auf
`customer.purged`, den Grabstein der Löschung. Ebenso fallen seine Abgleich-Befunde und seine
Einträge in den „Zuletzt geöffnet"-Listen aller Nutzer weg.

customers schreibt seine eigenen Ereignisse direkt (Erzeuger und Speicher sind dieselbe Datenbank):
`customer.created|updated|merged|deleted|restored|purged`. Andere Apps benutzen
`packages/stack-core/stack-events.js` — jede App lädt `@emha/stack-core/stack-events`, mit
lokaler Outbox-Tabelle `event_outbox`, Versand im Batch alle 15 s, Backoff 15 s → 1 min → 5 min →
30 min, nach acht Versuchen `dead_at`. Tote Einträge werden nicht gelöscht; sie sind ein Befund des
Abgleichs. Ein Ereignis darf eine Fachänderung nie scheitern lassen: `emit()` verwirft und
protokolliert, statt zu werfen.

## Öffentliche Pfade

**Keine.** Jeder Pfad außer `/healthz` verlangt den Header `X-Internal-Auth`; die Oberfläche liegt
hinter Authentik, die interne API hinter demselben Geheimnis, `/api/console/*` zusätzlich hinter
`X-Console-Auth`. Der Kundenstamm gibt nichts unauthentifiziert preis.

`/api/internal/portal/*` ist eine vierte Kategorie (seit 2026-09-24, Kundenportal): eigenes
Geheimnis `PORTAL_API_SECRET`, geprüft **vor** der allgemeinen `X-Internal-Auth`-Sperre und von ihr
getrennt (`CUSTOMERS_INTERNAL_SECRET` öffnet diese Pfade nicht, `PORTAL_API_SECRET` öffnet keinen
anderen internen Pfad). Liefert nur Login-Kandidaten zu einer Adresse, den Live-Check eines
Kontakts und das Kundenlogo — nie eine Liste von Kunden/Kontakten. Der Live-Check stellt seit dem
Sicherheitsreview 2026-09-24 (Spec §10, Befund 2) zusätzlich eine kurzlebige, signierte Bestätigung
aus (`context`, Geheimnis `PORTAL_CONTEXT_SECRET`), die das Portal unverändert an tickets
weiterreicht — tickets verifiziert sie selbst, statt Klartext-Angaben des Portals zu vertrauen.
Details: `docs/module/portal.md`, Implementierung `lib/portal-internal.js`, `lib/portal-context.js`.
Der signierte Kontext trägt seit Kundenportal Schritt 3 zusätzlich den Kontaktnamen (`name`), den
tickets als Autor einer Portal-Antwort braucht.

## Kundenportal Schritt 4 — Verwaltung, DSGVO

Vier neue, eng geschnittene Aufrufe von customers **ins** Portal (`lib/portal-admin-client.js`,
`POST /api/internal/contacts/:id/invite-link|revoke|purge`, `GET …/activity`, Auth EIGENES
Geheimnis `PORTAL_ADMIN_SECRET` — seit dem Sicherheitsreview 2026-09-24 §12 Befund 6 getrennt von
`PORTAL_API_SECRET`, das die lesenden Portal-Endpunkte oben öffnet) plus einer nach settings
(`lib/settings-mail-client.js`, `POST /api/internal/portal/invite-mail`, Auth EIGENES Geheimnis
`PORTAL_INVITE_SECRET`, seit §12 Befund 6 nicht mehr `CUSTOMERS_INTERNAL_SECRET`):

- `POST /api/contacts/:id/invite` (nur Administratoren): „Einladung senden" in der Kundenakte —
  nur wenn `portal_enabled` beim Kunden an und `portal_access` des Kontakts ≠ `none` (sonst 400,
  serverseitig durchgesetzt). Holt einen frischen Anmelde-Link vom Portal und verschickt ihn über
  settings; das Portal selbst sieht dabei nie die Klartext-Adresse.
- `POST /api/contacts/:id/revoke-sessions` (nur Administratoren): „Sitzungen beenden" — löscht
  alle Portal-Sitzungen und offenen Anmelde-Token dieses Kontakts sofort.
- `GET /api/contacts/:id/activity` und `.../activity.csv`: Anzeige „zuletzt angemeldet" und die
  DSGVO-Auskunft „Portal-Aktivität" je Kontakt (Zeitpunkt + Ereignisart, keine IP im Klartext).
- `deleteContact()` (endgültiges Löschen eines Ansprechpartners) löst im Hintergrund
  `POST .../purge` im Portal aus: Sitzungen/Token weg, Prüfprotokoll pseudonymisiert (Kontakt-
  Kennung → fester Marker) statt gelöscht. Ist das Portal gerade nicht erreichbar, verhindert das
  weder das Löschen des Kontakts selbst noch geht der Versuch verloren: er landet in der Tabelle
  `pending_portal_purges` und wird vom täglichen Papierkorb-Aufräumlauf (`lib/trash.js
  schedulePurge`, `lib/portal-purge-queue.js`) automatisch erneut versucht, bis er gelingt
  (Sicherheitsreview 2026-09-24, §12 Befund 9). Beim **endgültigen Löschen eines ganzen Kunden**
  (`purgeCustomerRow`) landet seither JEDER seiner Kontakte in derselben Warteschlange — vorher
  räumte ein Kunden-Purge die Portal-Spuren seiner Kontakte gar nicht auf.

## Kundenportal-Felder

Drei additive Spalten: `customers.portal_enabled` (Migration 8, Vorgabe aus),
`customers.portal_enabled_at` (Migration 9, Zeitpunkt des ERSTEN Einschaltens — bleibt beim
erneuten Aus-/Einschalten stehen, „Stichtag" für die Sichtbarkeit im Portal, siehe
`docs/module/portal.md`) und `contacts.portal_access` (Migration 8, `none`/`own`/`all`, Vorgabe
`none`). Gepflegt **nur über die Oberflächen-API** (`PUT /api/customers/:id {portalEnabled}`,
`PUT /api/contacts/:id {portalAccess}`, Recht `customers.portal`); das Protokoll nennt jede Änderung
am Portalzugang ausdrücklich („Portalzugang Kein Zugang → Alle Tickets").

Tiefe-Audit A4 (customers, Befunde 1, 2, 5):
- Die **interne API** (`/api/internal/customers|contacts`, `CUSTOMERS_INTERNAL_SECRET`, das viele
  Container kennen) lehnt jede Änderung an `portalEnabled`/`portalAccess` mit 400 ab; ein
  unveränderter Wert (Rundreise eines gelesenen Datensatzes) bleibt erlaubt. Die E-Mail-Adresse
  eines Kontakts mit Portalzugang ist dort nicht änderbar (409).
- In der Kundenakte ändert die Adresse eines Portal-Kontakts nur, wer `customers.portal` hat (sonst
  403, das Feld ist dann schreibgeschützt). Nach der Änderung beendet customers alle Portal-Sitzungen
  und Anmeldelinks (`portalAdmin.revoke`; die Sitzungen sind zusätzlich an den E-Mail-Hash gebunden)
  und schickt der **bisherigen** Adresse einen festen Hinweis über settings
  (`POST /api/internal/portal/address-changed-mail`, Rumpf nur `{to}`, `PORTAL_INVITE_SECRET`).
- **Zusammenführen** setzt den Portalzugang aller Kontakte der Quelle auf `none`; die Vorschau nennt
  sie (`portalAccessRevoked`), das Protokoll ebenfalls. Schaltet ein Techniker
`portalEnabled` von aus auf ein, bekommt der Hauptansprechpartner (`is_primary`) automatisch
`portalAccess = "all"` — alle anderen Kontakte bleiben bei der Vorgabe „kein Zugang".

In der Kundenakte steht dafür seit dem Sicherheitsreview 2026-09-24 eine eigene Karte
„Kundenportal": Schalter „Portal für diesen Kunden" (mit Rückfrage, Hinweis auf den Stichtag),
je Ansprechpartner die Auswahl kein/eigene/alle Tickets, Anzeige „freigeschaltet seit …". Beides ist
**Administratorensache** — nicht nur in der Oberfläche versteckt, sondern serverseitig durchgesetzt
(`PUT /api/customers/:id` mit `portalEnabled` bzw. `PUT /api/contacts/:id` mit `portalAccess`
antworten für andere Nutzer mit 403), derselbe Aufbau wie die bestehende Sperre für neue
Katalog-Tags.

## Migration 12 (Tiefe-Runde 2026-09-26)

Rein additiv: `changes.kind/contact_id/detail_json` (+ Index), `contacts.purged_at/merged_into/
roles_json/main_roles_json/preferred_channel/availability` (+ Index), `customers.owner`,
`customers.debtor_number/billing_*/payment_terms_days/ext_lexoffice_id/ext_sevdesk_id/
ext_datev_account` und der partielle UNIQUE-Index `ux_customers_debtor_live`. Alte Protokolleinträge
bleiben ohne Diff. SQL-Funktion `lower_u()` (lib/db.js openDb) für Umlaut-sichere Vergleiche,
genutzt in lookup, Portal-Kandidaten, Tag-Filter und Debitor-Prüfung.

## Kundenportal: Mein Profil (Tiefe-Runde portal-inhalte)

- Migration 13: `contacts.portal_notify` (Vorgabe 1), im Sync als `portalNotify`.
- Live-Check `GET /api/internal/portal/contacts/:id` liefert zusätzlich `profile` (E-Mail, Telefon,
  Mobil, Benachrichtigungen) des geprüften Kontakts.
- `PATCH /api/internal/portal/contacts/:id/profile`: einziger schreibender Portalweg; verlangt
  `PORTAL_API_SECRET` UND einen gültigen, selbst signierten Kontext genau dieses Kontakts (und
  Kunden); nur `name`, `phone`, `mobile`, `notify`; Protokoll „Kundenportal: …" (app `portal`).
- `packages/stack-core/portal-context.js` (`@emha/stack-core/portal-context`), geladen von customers,
  tickets, know, runbooks, emergency, status und share (`packages/stack-core/test/core.test.js`).

## Nahtstellen Runde 3 (S2-Audit, Paket nahtstellen-r3)

- **Debitor-Konflikt über die Kundennummer sofort**: Eine mitgebrachte Kundennummer (CSV-Import),
  die schon Debitorennummer oder DATEV-Konto eines anderen Kunden ist (auch gelöschter Kunden in der
  10-Jahres-Frist), wird beim Anlegen abgelehnt („Kundennummer … ist schon an … vergeben“, im
  Importbericht als Fehler). Vergebene Nummern (`lib/numbers.js nextNumber`) überspringen solche
  Werte. `ensureDebtorUniqueIndex` läuft zusätzlich im täglichen Lauf (Befund `debitor-konflikt`
  auf/zu, Index nachziehen), nicht mehr nur beim Start.
- **„Anonymisierung im Service Desk offen“** in der Attention Queue und — einen Tag nach dem
  ältesten offenen Auftrag fällig — in „Heute“ (`lib/console/attention.js scrubItems`): Anzahl der
  Kontakte, ohne Kennungen. Fehlt `CONTACT_SCRUB_SECRET`, steht es als Fehler mit genau diesem
  Hinweis da; sonst „seit N Tagen nicht bestätigt“.

## Interne API: Aufrufer und Allowlist

Seit der Härtung 2026-09-26 (`lib/caller-auth.js`) hat jeder aufrufende Dienst ein eigenes
Geheimnis `CUSTOMERS_SECRET_<APP>` (beim Aufrufer `CUSTOMERS_CALLER_SECRET`; `lib/customers-caller.js`
stempelt es auf jeden `fetch()` an customers um und setzt `X-Stack-Caller: <app>`). customers
prüft zeitkonstant und lässt jeden Dienst nur an die Endpunkte, die er laut Code-Inventar braucht:

| Endpunkt (unter `/api/internal`) | erlaubt für |
|---|---|
| `GET /customers` (Pull) | doku, emergency, runbooks, speak, status, tickets, go, know, labels, lookup, share, settings |
| `POST /customers`, `POST /customers/match`, `PUT`/`DELETE /customers/:id`, `POST /sync-status` | doku, emergency, runbooks, speak, status, tickets |
| `GET /customers/:id` | tickets, settings |
| `GET /customers/:id/logo` | doku, emergency, go, know, lookup, runbooks, status, tickets, settings |
| `GET /customers/:id/billing`, `GET /lookup` | tickets |
| `GET /customers/:id/contacts`, `POST /customers/:id/restore` | doku |
| `/tags`, `/fields`, `/settings`, `POST /inbox` | settings |
| `POST /events` | doku, status, tickets |
| Ansprechpartner einzeln (`/contacts/:id`, `POST /customers/:id/contacts`) | niemand (kein Aufrufer im Code) |

Antworten: falsches/fehlendes Geheimnis **401**, verifizierter Dienst außerhalb der Allowlist
**403**. Übergang: Dienste ohne eigenes Geheimnis nutzen weiter `INTERNAL_SECRET`
(= `CUSTOMERS_INTERNAL_SECRET`), die Allowlist wird dann nur protokolliert; sind alle zwölf
gesetzt, öffnet `INTERNAL_SECRET` `/api/internal/*` nicht mehr. Außerhalb von `/api/internal`
(Oberfläche, `/api/*`, `/api/console/*`) gilt `UI_SECRET` (= `CUSTOMERS_UI_SECRET`), das nur Caddy
und customers kennen; bis es gesetzt ist, übergangsweise `INTERNAL_SECRET`.
Nachrüsten: `scripts/secrets/add-customers-secrets.sh`, siehe [installation.md](../betrieb/installation.md).

## Umgebungsvariablen

| Name | Pflicht | Bedeutung |
| --- | --- | --- |
| `INTERNAL_SECRET` | ja | Geheimnis für `X-Internal-Auth`. Im Stack derselbe Wert, den die Apps als `CUSTOMERS_INTERNAL_SECRET` bekommen. Ist er leer, antwortet der Dienst auf alles mit 403. Für `/api/internal/*` nur noch Übergang (siehe oben). |
| `UI_SECRET` | nein (empfohlen) | = `CUSTOMERS_UI_SECRET`, kennen nur Caddy und customers. Öffnet Oberfläche, `/api/*` und `/api/console/*`. Leer = Übergang mit `INTERNAL_SECRET` (Warnung im Log). |
| `CUSTOMERS_SECRET_<APP>` | nein (empfohlen) | Eigenes Geheimnis je aufrufendem Dienst (doku, emergency, go, know, labels, lookup, runbooks, settings, share, speak, status, tickets) für `/api/internal/*`. Leer = Dienst nutzt übergangsweise `INTERNAL_SECRET`. |
| `CONSOLE_PROXY_SECRET` | für die Console | Drittes Geheimnis, das **nur** Caddy und customers kennen — in keiner anderen App-Umgebung. Ohne es antwortet `/api/console/*` mit 503. |
| `PORTAL_API_SECRET` | für das Kundenportal | Viertes Geheimnis, nur `/api/internal/portal/*` (siehe oben). Ohne es antworten diese Pfade immer 404. |
| `PORTAL_CONTEXT_SECRET` | für das Kundenportal | Fünftes Geheimnis: customers signiert damit den kurzlebigen Kontext beim Live-Check, tickets prüft ihn. Nur customers und tickets kennen es — das Portal selbst nicht. Ohne es liefert der Live-Check keinen verwertbaren Kontext, das Portal zeigt dann keine Tickets. |
| `CONTACT_SCRUB_SECRET` | für DSGVO in tickets | Re-Audit R2 (R-T3): eigenes Geheimnis (nur customers und tickets) für tickets' `POST /api/internal/contacts/:id/anonymize`. Ohne es bleiben die Aufträge in `pending_ticket_scrubs` liegen, bis es gesetzt ist. |
| `TICKETS_INTERNAL_URL` | nein (Standard `http://tickets:3000`) | Adresse von tickets für Auskunft und Anonymisierung. |
| `PORTAL_ADMIN_SECRET` | für Schritt-4-Verwaltung | Eigenes Geheimnis NUR für `/api/internal/contacts/*` im Portal (siehe oben) — seit dem Sicherheitsreview 2026-09-24 §12 Befund 6 getrennt von `PORTAL_API_SECRET`. Ohne es antworten „Einladung senden"/„Sitzungen beenden"/Aktivität/Purge mit 404. |
| `PORTAL_INVITE_SECRET` | für „Einladung senden" | Eigenes Geheimnis NUR für settings' `POST /api/internal/portal/invite-mail` — seit §12 Befund 6 nicht mehr `CUSTOMERS_INTERNAL_SECRET`. Ohne es schlägt der Versand mit 403 fehl. |
| `SETTINGS_URL` | für „Einladung senden" | Docker-interne Adresse von settings (Standard `http://settings:3000`), kein Geheimnis. Ohne Erreichbarkeit schlägt der Versand mit 503 fehl. |
| `PORTAL_URL` | für Schritt-4-Verwaltung | Docker-interne Adresse des Portals (Standard `http://portal:3000`), kein Geheimnis. Ohne Erreichbarkeit antworten „Einladung senden"/„Sitzungen beenden"/Aktivität mit 503, ein Kontakt-Löschen bleibt aber möglich (Purge landet in `pending_portal_purges`, wird vom täglichen Aufräumlauf erneut versucht). |
| `CUSTOMERS_DATA_DIR` | nein | Verzeichnis der SQLite-Datei, Vorgabe `/data`. |
| `PUBLIC_BASE_URL` | nein | Absolute Basis-URL des Dienstes, Vorgabe `https://customers.<DOMAIN>`. |
| `DOMAIN` | nein | Basisdomain des Stacks, Vorgabe `localhost`. |
| `BRAND_NAME` | nein | Anzeigename der Installation, Vorgabe `DOMAIN`. |
| `PORT` | nein | Nur für die lokale Prüfung; im Stack immer 3000. |
| `TICKETS_INTERNAL_URL` | nein | Docker-interne Adresse von tickets für die DSGVO-Auskunft (Standard `http://tickets:3000`), kein Geheimnis. |

## Datenhaltung und Backup

SQLite (WAL) unter `CUSTOMERS_DATA_DIR`, Datei `customers.sqlite`. Volume **`customers_data` →
`/data`** gehört in den Backup-Umfang. Tabellen: `customers`, `contacts`, `changes`, `tags`,
`meta`, `schema_version` sowie seit dem 22.09.2026 `reconcile_findings`, `events` und
`console_prefs`, seit dem 26.09.2026 (Migration 11) `inbox_items` (Posteingang der Glocke, 90 Tage)
und `attention_state` (quittiert/zurückgestellt je Nutzer). Zeitstempel sind Unix-Millisekunden (Ausnahme: `events.ts` ist ISO-8601 UTC, weil
es aus fremden Apps kommt; `events.received_at` ist wieder Millisekunden).

Mit `events` laufen die Aktivitäten **aller** Kunden in einer SQLite-Datei zusammen — wer diesen
Dienst kompromittiert, sieht sie alle. Das ist die neue Konzentration dieser Runde und gehört in
die Betriebsdokumentation.

Der Schlüssel der Synchronisation ist der globale Zähler `meta.version`: jede Änderung an einem
Kunden oder Kontakt erhöht ihn und schreibt ihn in die Zeile. `GET /api/internal/customers?since=n`
liefert alles mit `version > n` — einschließlich gelöschter und zusammengeführter Zeilen, sonst
erführe eine App nie, dass ein Kunde verschwunden ist.

## Demo-Daten

`node seed-demo.js` (`--dry-run`, `--help`) legt die drei Demo-Kunden des Stacks an: **Musterbau
GmbH** (Ulm, zwei Ansprechpartner), **Zahnarztpraxis Dr. Beispiel** (Augsburg) und **Kanzlei
Muster & Partner** (Stuttgart), dazu fünf Tag-Vorschläge. Erkannt wird Vorhandenes am
normalisierten Namen; ein zweiter Lauf legt nichts doppelt an. Alle Adressen enden auf `.example`,
alle Personen sind erfunden. Seit 2026-09-26 mit Rollen, Hauptkontakt je Rolle, Kanal und
Erreichbarkeit der Ansprechpartner sowie Abrechnungsstamm (Debitoren 10001–10003) — in vorhandene
Demo-Daten nur in leere Felder.

## Grenzen / nicht enthalten

- **Kein Rückgängig beim endgültigen Löschen.** Weder im Kundenstamm noch in den Apps — der
  Bestätigungsdialog sagt das ausdrücklich. Bis die Frist abläuft (oder ein Admin sofort purgt),
  bleibt „Wiederherstellen“ im Papierkorb der Weg zurück.
- **Kein Rückgängig beim Zusammenführen.** Die Vorschau zeigt vorher genau, was passiert.
- **Keine Verträge, Geräte, Rechnungen, Dateien.** Der Kundenstamm hält Stammdaten; alles andere
  bleibt in dem Werkzeug, das dafür zuständig ist (tickets, doku, …).
- **Keine Berechtigungen je Kunde.** Wer die App sehen darf, sieht alle Kunden.
- **Kein E-Mail-Versand**, keine Erinnerungen, keine Auswertungen.
- **Import überschreibt nie.** Bestehende Kunden werden übersprungen; der Ansprechpartner-Import
  ergänzt höchstens leere Felder. Massenänderungen gibt es nur für Tags, Status, Zuständigen und
  Papierkorb.
- **Keine Standorte je Kunde** (Audit-Paket 10, offen).
- **Rechte** (Rechte-Katalog, `packages/stack-core/stack-perms.js`, alle Standard aus):
  `customers.abrechnung` (Vorlage Buchhaltung), `customers.export` (Vorlagen Techniker,
  Buchhaltung), `customers.auskunft` (nur Admins, bis ein Admin es einer Rolle gibt).
