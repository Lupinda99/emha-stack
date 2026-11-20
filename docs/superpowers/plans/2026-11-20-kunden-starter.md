# Kunden-Starter Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ein Formular in doku (`#/kunde-einrichten`), das Kunde, Ansprechpartner, Standorte, Netzwerk, Zugangsdaten, Schränke, Geräte und Vertrag/Dienste abfragt und mit „Alles anlegen“ in Kundenstamm, doku, tickets und status schreibt.

**Architecture:** doku hält Entwürfe (Geheimnisse verschlüsselt), validiert in einem eigenen Modul, legt den Kunden zentral per `POST /api/internal/customers` an, schreibt seinen eigenen Teil in **einer** pg-Transaktion und ruft danach Nebendienste (Kontakte, Gruppe, Vertrag, Monitore, Enrollment) einzeln auf; deren Ergebnis wird im Entwurf gehalten und ist wiederholbar.

**Tech Stack:** Node/Express, pg (`pool.connect()` + BEGIN/COMMIT), vanilla JS-SPA (globale Skripte), `@emha/stack-core` (service-auth, stack-perms, customers-sync), `node --test` mit `TEST_DB=1` und `doku/test-db.js freshDb()`.

**Spec:** `docs/superpowers/specs/2026-11-20-kunden-starter-design.md` (Abschnitte „Entscheidungen nach dem Builder-Check“ und „Abbildung auf vorhandene Datenmodelle“ sind verbindlich).

## Global Constraints

- Bauregeln aus `CLAUDE.md` (Repo) gelten: keine Inline-Scripts/`onclick=`, `stackDialog` statt alert/confirm, `label.check`, `.view-header`, Status nie nur per Farbe, keine Emojis als Icons, `?v=__BUILD__` für neue `public/*.js`.
- Validierung ist ein eigener, ablehnender Schritt vor jedem Schreiben (422 mit `errors: [{path, message}]`).
- Nur der Firmenname ist Pflicht.
- Geheimnisse nie im Klartext in DB, Log, Audit-Detail oder Event; Entwurf: `secrets_enc`, AAD `starter_drafts:secrets_enc:<draftId>`.
- Migrationen nur als `doku/migrations/YYYYMMDDHHMM_name.sql` (Runner `@emha/stack-core/migrate`), additiv.
- Interne App-zu-App-Aufrufe nur über `serviceFetch`/`serviceAuth`, Nutzer im Header `X-Actor`.
- Neue Routen: Starter-Endpunkte unter `/api/starter/…`, Hash-Route `#/kunde-einrichten` und `#/kunde-einrichten/<draftId>`.
- Entwürfe älter als 30 Tage werden gelöscht.
- Commit-Nachrichten Deutsch, erste Zeile `<app>: <was>`; Branch `feat/kunden-starter`.

## Review Focus

1. Doppelklick / zweiter Aufruf von „Alles anlegen“ nach Netzwerkabbruch → kein zweiter Kunde, keine doppelten Standorte (Test in Task 7: `commit is idempotent after central create`).
2. Fehler mitten im doku-Teil (z. B. HE ragt aus dem Schrank, VLAN-ID doppelt) → nichts aus dem doku-Teil gespeichert, keine Events für zurückgerollte Zeilen (Test in Task 4: `rollback leaves no rows and emits no events`).
3. Ziel-App kennt den neuen Kunden noch nicht (Sync-Verzug) → Punkt „Nacharbeit“, kein Monitor/Vertrag ohne Kunden (Tests in Task 6).
4. Nutzer ohne `doku.secrets-edit` / `customers.anlegen` / `rmm.enrollment.manage` → Abschnitt gesperrt bzw. Starter nicht startbar, Server lehnt trotzdem ab (Test in Task 7: `commit rejects missing permission per section`).
5. Zwei Browser-Tabs autosaven denselben Entwurf → letzter gewinnt nicht still über neueren Stand: `version`-Feld, 409 bei veralteter Version (Test in Task 2: `stale version is rejected`).

---

## Welle 1 — doku-Grundlagen

### Task 1: Migration Standort-Adresse + Entwurfstabelle

**Files:**
- Create: `doku/migrations/202611201800_kunden_starter.sql`
- Test: `doku/starter-db.test.js`

**Interfaces:**
- Produces: Spalten `locations.street, zip, city, access_notes text, workplaces int` (nullable); Tabelle `starter_drafts (id serial pk, created_by text not null, title text, payload jsonb not null default '{}', secrets_enc text, status text not null default 'entwurf' check (status in ('entwurf','nacharbeit')), result jsonb, central_id uuid, local_customer_id int, version int not null default 1, created_at, updated_at timestamptz default now())`, Index auf `(created_by, updated_at desc)`.

- [x] Step 1: Test `migration adds location address columns and starter_drafts` mit `freshDb()`: Insert in `locations` mit `street/zip/city/access_notes/workplaces` gelingt; Insert in `starter_drafts` mit `status='foo'` wirft Check-Fehler.
- [x] Step 2: `cd doku && TEST_DB=1 node --test starter-db.test.js` → FAIL.
- [x] Step 3: Migration schreiben.
- [x] Step 4: Test → PASS.
- [x] Step 5: Commit `doku: Migration Kunden-Starter (Standort-Adresse, Entwürfe)`.

### Task 2: Feldliste, Validierung und Entwurfs-API

**Files:**
- Create: `doku/public/starter-fields.js` (UMD: `window.STARTER_FIELDS` im Browser, `module.exports` in Node)
- Create: `doku/lib/starter-validate.js`
- Create: `doku/routes/starter-drafts.js`
- Modify: `doku/server.js` (Registrierung neben `./routes/customers`, ca. :933)
- Test: `doku/lib/starter-validate.test.js`, `doku/starter-db.test.js`

**Interfaces:**
- Produces `STARTER_FIELDS`: Array von Abschnitten `{key, title, lead, kind:'form'|'table'|'repeat', fields:[{key, label, type:'text'|'email'|'tel'|'number'|'select'|'secret'|'textarea'|'he', options?, required?, placeholder?, suggest?}], rowsSuggest?}` für `kunde, kontakte, standorte, netzwerk (internet, lan, vlans, wlans je standortIndex), zugaenge, schraenke, geraete, vertrag`. Werte aus dem Mockup/Spec; Zugangs-Vorschläge: „Router / Firewall“, „Domänen-Admin“, „Microsoft 365 Admin“. Geräte-Typen: `firewall, router, switch, server, ups, patchpanel, nas, drucker, sonstiges`.
- Produces `validateDraft(payload, secrets) -> {errors:[{path,message}], warnings:[{path,message}], counts:{kontakte, standorte, vlans, wlans, zugaenge, schraenke, geraete, monitore}}` — Regeln: Firmenname Pflicht; Kontakt-E-Mail-Format; VLAN-ID 1–4094 und eindeutig; IP/CIDR/Host über `fieldValidate.validateField`; HE-Parser `parseHe("10–14") -> {position_u:10,height_u:5}` (auch `-`, einzelne Zahl); HE innerhalb `height_u` des Schranks und ohne Überschneidung je Schrank; doppelte IP → warning.
- Produces Routen: `GET /api/starter/drafts` (eigene, Felder `id,title,status,updated_at`), `POST /api/starter/drafts` → `{id, version}`, `GET /api/starter/drafts/:id` → `{id,payload,secrets,status,result,version}` (Geheimnisse nur bei `doku.secrets`, sonst maskiert `"••••"`), `PUT /api/starter/drafts/:id {payload, secrets, version}` → `{version}` bzw. 409 bei veraltetem `version`, `DELETE /api/starter/drafts/:id`, `POST /api/starter/drafts/:id/validate` → Ergebnis von `validateDraft`. Nur der Ersteller (`currentUser`) sieht/ändert seinen Entwurf. Beim Start der App und täglich: `DELETE … WHERE updated_at < now() - interval '30 days'`.

- [x] Step 1: Unit-Tests `validateDraft`: `requires company name`, `rejects vlan id 0 and 4095 and duplicates`, `parseHe handles 10–14, 10-14, 7`, `rejects he outside rack height`, `rejects overlapping he in same rack`, `warns on duplicate ip`, `counts sections`.
- [x] Step 2: DB-Tests: `draft roundtrip encrypts secrets` (Spalte `secrets_enc` enthält Klartext nicht), `other user cannot read draft` (404), `stale version is rejected` (409), `secrets masked without doku.secrets`, `drafts older than 30 days are purged`.
- [x] Step 3: Tests → FAIL.
- [x] Step 4: Implementieren (Krypto: `encryptField(JSON.stringify(secrets), fieldAad("starter_drafts","secrets_enc",id))`; jsonb mit `JSON.stringify`).
- [x] Step 5: Tests → PASS; `node --test` in doku grün.
- [x] Step 6: Commit `doku: Entwürfe und Prüfung für den Kunden-Starter`.

### Task 3: Transaktionsfähige Schreibfunktionen

**Files:**
- Modify: `doku/routes/records.js:99` (`insertRecordRow`), `doku/server.js:861` (`logAudit`), `doku/rack-routes.js:100` (`overlaps`)
- Test: bestehende Tests + `doku/starter-db.test.js`

**Interfaces:**
- Produces: `insertRecordRow(req, rt, customerId, customerName, body, actor, detail, opts)` akzeptiert `opts.db` (Client; Default `pool`) und `opts.audit` (Array; wenn gesetzt, werden Audit-Einträge gesammelt statt sofort geschrieben). `logAudit(db, entry, {emit=true})` — mit `emit:false` kein `dokuEvents.fromAudit`. Neue Funktion `flushAudits(entries)` schreibt Events nach dem Commit. `overlaps(rackId, positionU, heightU, excludeId, db=pool)`.
- Bestehende Aufrufer bleiben unverändert (Defaults).

- [x] Step 1: Test `insertRecordRow with client rolls back with transaction` (BEGIN, insert access_credentials über `opts.db`, ROLLBACK → 0 Zeilen) und `logAudit emit:false emits no event`.
- [x] Step 2: FAIL → implementieren → PASS; komplette doku-Suite grün.
- [x] Step 3: Commit `doku: Schreibfunktionen transaktionsfähig (Starter-Vorbereitung)`.

### Task 4: doku-Teil in einer Transaktion schreiben

**Files:**
- Create: `doku/lib/starter-commit.js`
- Test: `doku/starter-commit-db.test.js`

**Interfaces:**
- Consumes: Task 2 `validateDraft`, `parseHe`; Task 3 `opts.db`, `logAudit emit:false`.
- Produces: `async writeDokuPart(pool, deps, {localCustomerId, customerName, payload, secrets, actor, req}) -> {locations:[{index,id}], racks:[{index,id}], devices:[{index,id,generalId}], vlans:number, wlans:number, credentials:number, audits:[...] }`. Reihenfolge: Standorte (mit Adressfeldern) → `network_overview` je Standort (gateway, dns, ip_adressbereich, dhcp_bereich, domaene, oeffentliche_ip; Upsert) → Provider-Record (`kategorie='provider'`) wenn Provider angegeben → VLAN-Records → WLANs → Zugangsdaten → Racks → Rack-Geräte (`devices`, Typ-Mapping nas/drucker/sonstiges→`other`, `createPorts` nur mit port_count 0) + verknüpfter `general_devices`-Eintrag → Geräte ohne Schrank (`general_devices`). Alle Geheimnisse mit Kunden-AAD. Wirft bei Fehler; Aufrufer rollt zurück.

- [x] Step 1: Tests: `writes full example draft` (Mockup-Daten → erwartete Zeilenzahlen, WLAN-/Zugangs-Passwort verschlüsselt und mit Kunden-AAD entschlüsselbar), `rollback leaves no rows and emits no events` (Gerät mit HE außerhalb → Fehler, danach 0 locations/racks/records des Kunden, Event-Stub 0 Aufrufe), `vlan net and purpose go to bemerkung`, `provider record carries kundennummer`.
- [x] Step 2: FAIL → implementieren → PASS.
- [x] Step 3: Commit `doku: Starter schreibt den doku-Teil in einer Transaktion`.

**Stand Welle 1 (2026-11-20):** Tasks 1–4 erledigt (11bde349, 0e4308fb, 98a06161, 0acea3d3 + Review-Nachzug). Abweichungen und Übergaben für Welle 2/3:
- `logAudit`/`flushAudits` in `doku/lib/audit-log.js`; `commitDokuPart(pool, deps, args)` kapselt BEGIN/COMMIT/ROLLBACK + `flushAudits`; Fehler tragen `err.status`/`err.path`.
- Geheimnisse liegen unter Pfaden (`zugaenge.<i>.passwort`, `netzwerk.<i>.wlans.<j>.passwort`); jede Zeile mit Geheimnis trägt `_key` (vom Server vergeben). **Task 8:** `_key` unverändert zurückschicken; fehlender Wert oder Maske `••••` = gespeicherter Wert derselben Zeile, `""` löscht.
- PUT auf Entwurf im Status `nacharbeit` → 409; Task 7 setzt `central_id`, `local_customer_id`, `result`, `status`, `secrets_enc = NULL` selbst per SQL. Entwürfe in Nacharbeit verfallen nicht.
- **Task 7:** `writeDokuPart` umgeht `denySecretChange` → `doku.secrets-edit` dort selbst prüfen. Geheimnisse über `decryptSecrets(row)` aus `routes/starter-drafts.js`.
- Vertrag: Optionen tragen `kind`, SLA `responseHours`; `slaResolveHours` noch festlegen. `optionsFrom:"kundengruppen"` braucht in Task 8 eine Datenquelle. WLAN-„VLAN“ wird als „WLAN <SSID>“ in die Bemerkung des VLANs geschrieben.

## Welle 2 — andere Apps und Ablauf

### Task 5: customers — interne Routen für Starter

**Files:**
- Modify: `customers/server.js` (neben :933), `customers/lib/caller-auth.js` (`ROUTES`)
- Test: `customers/test/internal.test.js`

**Interfaces:**
- Produces: `POST /api/internal/customers/:id/contacts` Body `{contacts:[{name,email,role,phone,mobile}]}` → 201 `{contacts:[{id,name,email}]}`; erzwingt `portalAccess:'none'`; Allowlist nur `doku`; Akteur aus `X-Actor`. `PUT /api/internal/customers/:id/groups` Body `{groupIds:[…]}` → 200, Allowlist nur `doku`, nutzt `GROUPS.setCustomerGroups`. `PUT /api/internal/customers/:id` (vorhanden) für Übernehmen — kein Code nötig, aber Test.
- Erweiterung `customers/public/app.js`: Hash-Query `?einladen=<id,id>` auf `#/kunden/<uuid>` öffnet `data-fold="portal"`, zeigt Knopf „Einladungen verschicken (n)“, der nacheinander `POST /api/contacts/:id/invite` ruft (vorher, falls `portalEnabled` aus: `stackDialog.confirm` → Portal einschalten über vorhandene Route); Ergebnis je Kontakt ✓/✕.

- [x] Step 1: Tests `internal contacts create forces portal none`, `internal contacts rejects non-doku caller` (403), `internal groups set by doku`, `internal put fills fields for takeover`.
- [x] Step 2: FAIL → implementieren → PASS (`cd customers && node --test`).
- [x] Step 3: UI-Deep-Link bauen; `node --test scripts/test/ui-conventions.test.js` grün.
- [x] Step 4: Commit `customers: interne Routen und Sammel-Einladung für den Kunden-Starter`.

### Task 6: tickets-Vertrag und status-Monitore intern

**Files:**
- Modify: `tickets/server.js` (neue Route nahe :910), `status/server.js:173` (Allowlist, unbekannter Kunde)
- Test: `tickets/*internal*.test.js` (vorhandenes Muster), `status/*.test.js`

**Interfaces:**
- Produces: tickets `POST /api/internal/contracts` (serviceAuth `allow:["doku"]`, `rejectStatus:404`) Body `{customerCentralId, name, kind, slaResponseHours, slaResolveHours}` → 201 `{id}`; unbekannte `central_id` → einmal `sync.pull()`, dann 409 `{error:"kunde_unbekannt"}`. status `from-lookup`: Allowlist + `doku`; `customerCentralId` gesetzt aber unbekannt → einmal pull, dann 409 statt Monitor ohne Kunde.

- [x] Step 1: Tests `internal contract created for known customer`, `internal contract unknown customer returns 409 after pull`, `status from-lookup allows doku`, `status from-lookup unknown customer returns 409`.
- [x] Step 2: FAIL → implementieren → PASS.
- [x] Step 3: Commit `tickets, status: interne Anlage für den Kunden-Starter`.

### Task 7: Ablauf „Alles anlegen“ und Nacharbeit

**Files:**
- Create: `doku/lib/starter-run.js`
- Modify: `doku/routes/starter-drafts.js`
- Test: `doku/starter-run-db.test.js` (mit `service-auth-testkit`, Ziel-Apps per `fetch`-Stub)

**Interfaces:**
- Consumes: Tasks 2, 4, 5, 6.
- Produces: `POST /api/starter/drafts/:id/commit` → 200 `{status:'fertig'|'nacharbeit', customer:{centralId, localId, number}, items:[{key:'kontakte'|'gruppe'|'vertrag'|'monitore'|'enrollment'|'einladungen', state:'ok'|'fehler'|'offen', message, link}]}`; `POST /api/starter/drafts/:id/retry/:key`; `POST /api/starter/drafts/:id/dismiss/:key`. `GET /api/starter/check-name?name=` → `{existing:{id,name,number,status}|null}` (über `POST /api/internal/customers/match` bzw. lookup).
- Ablauf: Rechte prüfen (`doku.write`; `customers.anlegen` über `stackPerms.permissionsFor`; `doku.secrets-edit` wenn Geheimnisse; `rmm.enrollment.manage` wenn Enrollment) → `validateDraft` (422) → zentral: wenn `draft.central_id` gesetzt, überspringen; sonst `payload.uebernehmen` ? interne PUT nur leere Felder + `status:'aktiv'` : `POST /api/internal/customers` mit Stammdaten (+ Adresse von Standort mit `istFirmenadresse`) → `central_id` sofort im Entwurf speichern → lokaler Cache-Eintrag (Muster `reactivateCentral`) → `local_customer_id` speichern → Transaktion `writeDokuPart` → nach COMMIT `flushAudits` → Entwurf: Geheimnisse löschen (`secrets_enc=null`), `status='nacharbeit'` → Nebendienste einzeln (Kontakte, Gruppe, Vertrag wenn gewählt, Monitore Website+Mail-Domain, Enrollment-Profil `expiresInDays:30`) → `einladungen` immer `offen` mit Link `customers/#/kunden/<uuid>?einladen=…` wenn Portal-Zugang gewünscht → wenn alle Items ok/verworfen: Entwurf löschen.

- [x] Step 1: Tests: `commit creates customer and doku part`, `commit is idempotent after central create` (zweiter Aufruf nach simuliertem Abbruch nach zentralem Anlegen → genau ein `POST /api/internal/customers`), `doku failure keeps draft and central id`, `side service failure yields nacharbeit and retry succeeds`, `takeover fills only empty fields and sets aktiv`, `commit rejects missing permission per section`, `secrets removed from draft after doku part`.
- [x] Step 2: FAIL → implementieren → PASS; doku-Suite grün.
- [x] Step 3: Commit `doku: Kunden-Starter legt alles an (mit Nacharbeit)`.

**Stand Welle 2 (2026-11-20):** Tasks 5–7 erledigt (79953e04, 9c498f6e, e47a7c7b + Abgleich). Übergaben für Welle 3:
- customers antwortet bei unbekanntem Kunden mit **404** (Kontakte/Gruppen), tickets/status mit **409 `kunde_unbekannt`**; beides wird im Starter zu „fehler“ mit Erneut versuchen. doku darf jetzt `GET /api/internal/customers/:id` (Namensprüfung, Übernehmen).
- Vertrag „Stundenpaket“ braucht `vertrag.stunden` (neues Feld mit `showIf: {vertrag:"stundenpaket"}` — **Task 8 muss `showIf` umsetzen**), geht als `hoursIncluded` an tickets. `slaResolveHours` bleibt leer → SLA-Standards aus den Einstellungen.
- `check-name` sucht im lokalen Cache (nicht `/match`, das legt an). Abbruch nach zentralem Anlegen ohne gespeicherte `central_id` → zweiter Versuch 409 `{existing}`: **Task 8 bietet dann „Übernehmen“ an.**
- Commit-Antwort: `{status, customer:{centralId,localId,number,name}, items:[{key,label,state:'ok'|'fehler'|'offen'|'verworfen',message,link}]}`; Fehler 403 `{permission, section}`, 422 `{errors,warnings}`, 409 „läuft bereits“/`{existing}`, 503.
- Links für tickets/status/Enrollment zeigen nur auf die App — genaue Hash-Routen in Task 8 nachziehen (`SIDE_SERVICES` in `doku/lib/starter-run.js`).
- Debitorennummer landet als Zeile in den Kundenstamm-Notizen (kein eigenes Feld).
- customers-Tests brauchen Node 22 (better-sqlite3); lokal Node 24 → auf dem VPS mit `/opt/work/ks-cust-test.sh` (Image stack-customers, Quelle `/opt/work/ks-src`).

## Welle 3 — Oberfläche

### Task 8: Starter-Seite in doku

**Files:**
- Create: `doku/public/app-starter.js`, `doku/public/starter.css` (nur Seitenleiste/Raster, Rest aus tokens.css)
- Modify: `doku/public/index.html` (Skripte mit `?v=__BUILD__`), `doku/public/app.js:960` (Route `kunde-einrichten`), `doku/public/nav-map.js` + `nav-map.test.js`, `doku/public/app-customers.js` (Anbinden-Dialog: Hauptknopf „Neuen Kunden einrichten“; `openNewCustomerSetupWizard` entfernen, Aufruf :372 auf Starter umlenken), `customers/public/app.js:390` (Knopf „Kunde anlegen“ → doku `#/kunde-einrichten` über `window.stack.url("doku")`)
- Test: `doku/nav-map.test.js`, `scripts/test/ui-conventions.test.js`

**Interfaces:**
- Consumes: `STARTER_FIELDS`, Routen aus Tasks 2 und 7, `passwordInputHtml/wirePasswordInputs/secretBodyValue`, `api()`, `can()`.
- Verhalten: `.view-header` (H1 „Neuen Kunden einrichten“ + Einleitung, Links „Aus Excel-Mappe vorbefüllen“ und „Nur Stammdaten anlegen“ → `customers/#/kunden/neu`); Einstiegsliste offener Entwürfe (Hinweis „Nacharbeit offen“); Seitenleiste mit Abschnitts-Stand (✓ fertig / teilweise / leer als Wort); Abschnitte aus der Feldliste; Namensprüfung mit Hinweis „Bestehenden Kunden übernehmen“; Standort-Haken „ist Firmenadresse“ (Standort 1 vorausgewählt); Netzwerk-Umschalter je Standort; Einfügen Tab-getrennter Zeilen in Tabellen (paste-Handler); Autosave 1,5 s nach letzter Änderung + `visibilitychange`, Anzeige „Entwurf gespeichert · HH:MM“; Prüfabschnitt ruft `/validate`; „Alles anlegen“ → Ergebnisansicht mit ✓/✕ je Item, „Erneut versuchen“, „Verwerfen“ (`stackDialog.confirm`), Links zu Objekten; gesperrte Abschnitte mit Hinweis statt still fehlend; Handybreite: Seitenleiste waagrecht.

- [x] Step 1: `nav-map.test.js` um `kunde-einrichten` erweitern → FAIL → Route registrieren → PASS.
- [x] Step 2: Seite bauen; `node --test scripts/test/ui-conventions.test.js` grün.
- [x] Step 3: Lokal mit `emha-visual --local` (Memory „Mobile 09-25“) hell/dunkel und 375 px ansehen.
- [x] Step 4: Commit `doku: Seite „Neuen Kunden einrichten“`.

### Task 9: Excel-Mappe vorbefüllen

**Files:**
- Modify: `doku/routes/starter-drafts.js`, `doku/public/app-starter.js`
- Test: `doku/starter-db.test.js`

**Interfaces:**
- Produces: `POST /api/starter/drafts/:id/import-workbook` (multer-Feld `file`) → nutzt `parseWorkbook(buffer, targets)` für `general-devices` und `access-credentials` plus `overview` → mappt in `payload.geraete`, `secrets/payload.zugaenge`, `payload.netzwerk[0].lan`; ergänzt nur leere Felder/hängt Zeilen an; Antwort `{payload, added:{geraete, zugaenge}, skippedSheets}`.

- [x] Step 1: Test `workbook prefill appends devices and credentials` mit vorhandener Test-Mappe aus den bulk-import-Tests → FAIL → implementieren → PASS.
- [x] Step 2: Commit `doku: Starter aus Excel-Mappe vorbefüllen`.

**Stand Welle 3 (2026-11-20):** Tasks 8–9 erledigt (4fff51e9 + Task-9-Commit). Abweichungen und Übergaben für Welle 4:
- Eine Seite, alle Abschnitte untereinander (wie im Mockup), links shared `.side-nav` mit Stand je Abschnitt als Wort (✓ fertig / teilweise / leer, Prüfen: offen / ok / ✕ n Fehler). `starter.css` ist klein: Wiederholblock, Zählerlisten, Eingaben in Tabellenzellen, 44-px-Ziele unter 640 px (Klasse `.starter-page`).
- Neu am Server: `GET /api/starter/capabilities` (`anlegen`, `write`, `secretsEdit`, `secretsView`, `enrollment`); fehlt `anlegen` oder `write`, zeigt die Seite einen Hinweis statt des Formulars. `SIDE_SERVICES`-Links jetzt echt: tickets `#/contracts`, status `#/monitors?customer=<zentral>`, Enrollment `doku #/kunden/<lokal>/rmm`. Die Seite löst sie über `window.stack.url(slug)` auf (selber Tab; doku-Ziele bleiben Hash).
- Kundengruppen kommen aus `GET /api/customer-groups` (vorhanden); Gruppen-IDs gehen unverändert als `vertrag.gruppe` an den Kundenstamm.
- Anbinden: „Kunde anbinden“ eines leeren Kunden öffnet den Starter mit `?uebernehmen=<central>&name=<Name>` (Namenstreffer kommt aus `check-name`); `openNewCustomerSetupWizard`/`openSetupDokuStep` sind entfernt. doku-Startseite: Hauptknopf „Neuen Kunden einrichten“, „Kunde anbinden“ sekundär. customers: „Kunde anlegen“ ist ein Link in den Starter (Fallback Dialog ohne bekannte doku-Adresse).
- Excel-Mappe: `POST /api/starter/drafts/:id/import-workbook` (lib/starter-workbook.js) ergänzt Geräte (Duplikat Name+IP übersprungen), Zugänge (leere vorgeschlagene Zeile wird gefüllt, Domänen-Admin aus dem Netzkopf), LAN/Internet nur in leere Felder von Standort 1; Passwörter nur mit `doku.secrets-edit`; Blätter Benutzer/Provider/Lizenzen landen in `skippedSheets`. Antwort zusätzlich `secrets` (maskiert ohne `doku.secrets`) und `version`; die Seite zeigt Zusammenfassung dauerhaft als Hinweis (`stackDialog.notice` ist nur ein Toast).
- Nicht automatisch getestet (nur Sichtprüfung mit Stub): Autosave-Konflikt (409-Dialog), Einfügen aus Excel, Ergebnisansicht gegen echte Dienste — Browser-Generalprobe in Task 11 mit e2e-admin, e2e-ohne-rmm, e2e-lesend. `shared/brand.js` ist ein Template und lokal nicht ladbar (kein Fehler der Seite).
- Offen für Welle 4: Handbuch (Excel-Vorbefüllung, Hinweis „Entwurf nach Anlegen gelöscht, Ergebnis nur einmal sichtbar“, Link „Nur Stammdaten anlegen“), `docs/current-state.md`.
- Sichtbefund aus der Nachkontrolle (Screenshot `ks-w3/shots/375-*-05-ergebnis.png`): Ergebnis-Karte bei 375 px — Zeile „Aktion“ mit zwei Knöpfen („Einladungen verschicken“ + „Verwerfen“) quetscht das Label („AktionEinladungen…“). Beim Review in Task 11 beheben (Knöpfe umbrechen lassen, Label darüber).

## Welle 4 — Doku, Review, Live

### Task 10: Handbuch und Ist-Stand

**Files:**
- Modify: `know/handbuch/neuer-kunde.md` (auf Starter umschreiben: wann nutzen, Abschnitte, Entwurf, Übernehmen eines Interessenten, was „Alles anlegen“ tut, Nacharbeit/Erneut versuchen, Portal-Einladungen, was bewusst nicht abgefragt wird, „Nur Stammdaten anlegen“), `know/handbuch/kundenstamm.md` und `kunden-dokumentieren.md` (Verweise), `docs/current-state.md`
- [x] Step 1: Texte schreiben (intern duzen).
- [x] Step 2: Commit `know: Handbuch „Neuen Kunden einrichten“ auf den Starter umgestellt`.

### Task 11: Review, CI, live, Generalprobe

- [ ] Step 1: `code-simplifier` über den Branch, danach Code-Review (Opus) des ganzen Branches; Befunde beheben.
- [ ] Step 2: Push-Weg laut CLAUDE.md (emha01-CI; unterwegs Remote `vps`), Backup vor Migration, `promote.sh`.
- [ ] Step 3: Browser-Generalprobe per Subagent (frischer Kontext, e2e-admin): Mockup-Daten eintragen, Entwurf neu laden, Interessent übernehmen (vorher anlegen), „Alles anlegen“, Ergebnis prüfen in Kundenstamm/doku/tickets/status, Sammel-Einladung, hell + dunkel + 375 px; e2e-ohne-rmm/-lesend: Sperren sichtbar. Danach Testkunde über den normalen Löschweg löschen und Reste prüfen.
- [ ] Step 4: Memory-Datei `emha_app_kunden_starter_2026_11_20.md` + MEMORY.md-Zeile.
