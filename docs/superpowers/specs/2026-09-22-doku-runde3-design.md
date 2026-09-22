# doku Runde 3 — IT-Dokumentation konsolidieren, Schränke ausbauen, neue Werkzeuge

Stand: 2026-09-22. Gilt für `doku/` (Node/Express, Vanilla-JS-Frontend, Postgres `doku`).
Freigabe des Owners: „mach mal alles was du für sinnvoll hältst" — Umfang und Entscheidungen
in diesem Dokument sind damit gesetzt; Rückfragen nur bei echtem Datenrisiko.

## 1. Ausgangslage (Befund vom 2026-09-22)

IT-Dokumentation hat neun Reiter (Netzwerk-Übersicht, Geräte, Benutzer, Provider, Zugangsdaten,
Lizenzen, Notizen, Dokumente, Assets). Gefundene Probleme:

- **Provider vs. Zugangsdaten** sind fachlich derselbe Datensatztyp (Anbieter/Benutzer/Passwort/
  Link); nur Kundennummer bzw. Rotationsintervall unterscheiden sie.
- **Notizen vs. Dokumente**: Notizen (Freitext + abhakbare Schritte, `notes`/`note_steps`) sind
  durch Dokumente (Markdown, Versionen, Ordner, Tags) und das Runbooks-Modul überholt.
- **Drei Geräte-Welten**: `general_devices` (Inventar), Rack-`devices` (Elevation) und Asset-Arten
  Drucker/MFP, Firewall, Telefonanlage. Assets sind auf Staging/Prod leer (0 Zeilen).
- **Querfunktionen ungleich verteilt**: Tags nur bei Geräten/Lizenzen/Dokumenten/Assets, Papierkorb
  nur bei Dokumenten/Assets, Datei-Anhänge nur an Schränken/Rack-Geräten, Sortierung fehlt bei
  Dokumenten/Assets.
- **Keine Person-Sicht**: Benutzer ↔ Zugänge ↔ Geräte ↔ Lizenzen sind nicht verknüpft
  (`relations` erlaubt `it_user`, die UI erzeugt es nirgends).
- Änderungsverlauf (`#/verlauf/:id`) und Abläufe (`#/ablauf`) sind aus der IT-Doku nicht verlinkt.

Schränke: Gerätestammdaten (Typ/HE/Ports/PoE) nach dem Anlegen nicht editierbar; `PATCH
/api/ports/:id` (Label) ohne UI; Verbindungen nur innerhalb eines Schranks anlegbar (Backend
erlaubt kundenweit); Rack ↔ Inventar nur einseitig verknüpft und in der Elevation unsichtbar;
kein Standortwechsel im Bearbeiten-Dialog; keine HE-Auslastung; keine Kabelliste als CSV/Druck;
keine Tests für die Rack-Logik (server.js ~1441–1927).

Datenbestand Staging (Kopie Prod, 2026-09-22): 5 Kunden, 3 Schränke, 19 Rack-Geräte,
31 Verbindungen, 181 Inventargeräte, 50 Benutzer, **9 Provider, 10 Zugangsdaten, 7 Notizen mit
32 Schritten**, 15 Lizenzen, 0 Dokumente, 0 Assets, 0 Anhänge.

## 2. Ziel

Sechs Reiter statt neun, jede Querfunktion für jeden Datensatztyp, Schränke als vollwertiges
Werkzeug, und drei neue Ansichten, die aus vorhandenen Daten Nutzen ziehen (IP-Plan, Reifegrad,
Notfallblatt) plus eine Person-Sicht mit Off-/Onboarding-Checkliste.

## 3. Nicht in dieser Runde

- Rack-`devices` und `general_devices` bleiben getrennte Tabellen (nur bidirektional verknüpft und
  gegenseitig sichtbar). Zusammenlegen wäre eine eigene Migration mit Risiko für die Elevation.
- Rückansicht, PDU-/Strommodell, Kabellänge im Rack.
- Kopplung Domain/SSL-Assets an status.emha.app (Cross-App-Vertrag, eigene Runde).
- Passwort-Hygiene-Check, Kundenportal, Ticket-Erzeugung aus Offboarding.
- `device_relations` (Gerät↔Gerät im Inventar) bleibt bestehen; wird nicht nach `relations`
  migriert.

## 4. Paket B — Reiterstruktur und Datenmodell

### 4.1 Neue Reiter (Reihenfolge)

| key | Label | Inhalt |
|---|---|---|
| `network-overview` | Netzwerk | wie heute (je Standort) + neuer Abschnitt **IP-Plan** (§6.1) + Abschnitt **VLANs** (kundenweit; die eigene Seite `#/kunden/:id/vlans` bleibt und wird von hier verlinkt) |
| `general-devices` | Geräte | wie heute |
| `users` | Benutzer | wie heute + Tags + Verknüpfungen (§6.4) + Off-/Onboarding |
| `access-credentials` | Zugänge | Zugangsdaten **plus** ehemalige Provider, Feld `kategorie` |
| `licenses` | Lizenzen & Verträge | Abschnitt „Lizenzen" (bestehende Tabelle) + Abschnitt „Verträge & Dienste" (bisheriger Assets-Reiter, unverändert eingebettet) |
| `documents` | Dokumente | wie heute; ehemalige Notizen sind migrierte Dokumente |

Alte Tab-Schlüssel bleiben als Weiterleitung gültig: `?tab=providers` → `access-credentials`,
`?tab=notes` → `documents`, `?tab=assets` → `licenses` (mit Sprung zum Abschnitt „Verträge &
Dienste"). `#/kunden/:id/dokumente` bleibt.

Toolbar der IT-Doku bekommt zwei Links: „Verlauf" (`#/verlauf/:id`) und „Fristen" (`#/ablauf?
customerId=:id`). Über den Reitern eine **Fristen-Leiste**: eine Zeile „N Fristen in 90 Tagen ·
M überfällig" aus `GET /api/ablauf?customerId=:id&days=90`, verlinkt auf `#/ablauf`; bei 0/0
nicht gerendert. Status mit Wort, nicht nur Farbe.

### 4.2 Migration `021_zugaenge_notizen_papierkorb.sql` (Schema) + Datenschritt in JS

**Zugänge.** `access_credentials` erhält:
- `kategorie TEXT NOT NULL DEFAULT 'anwendung' CHECK (kategorie IN ('provider','anwendung','portal','sonstiges'))`
- `kundennummer TEXT NOT NULL DEFAULT ''`
- `provider_legacy_id INTEGER` (Herkunft; NULL für normale Zeilen)

`providers` wird **nicht gelöscht**, sondern per `ALTER TABLE providers RENAME TO providers_legacy`
aufbewahrt (Löschung in einer späteren Migration, frühestens 30 Tage nach Rollout). Die Routen
`/api/customers/:id/providers` und `/api/providers/:id` verschwinden.

Feldabbildung Provider → Zugang: `anbieter→anwendung`, `benutzername→benutzer`, `link→portal`,
`sonstiges→bemerkung`, `kundennummer→kundennummer`, `kategorie='provider'`, `created_at/created_by`
übernommen, `last_rotated_at = created_at`.

**Passwörter sind AAD-gebunden** (`fieldAad(table, field, customerId)`, Tabelle ist Teil der AAD).
Ein SQL-Kopieren des Chiffrats wäre unentschlüsselbar. Deshalb kopiert die SQL-Migration **keine
Zeilen**; das macht ein JS-Datenschritt `data-migrations.js`, der in `server.js` direkt nach
`runMigrations()` und vor `listen()` läuft:
- Bookkeeping in `schema_migrations` mit `version = '021_providers_data.js'` (gleiche Tabelle,
  gleiche Einmal-Semantik, Checksumme über die Datei).
- Für jede Zeile in `providers_legacy`: Klartext = `decryptField(passwort, fieldAad('providers',
  'passwort', customer_id))`, dann `INSERT INTO access_credentials (…, passwort = encryptField(
  klartext, fieldAad('access_credentials','passwort',customer_id)), provider_legacy_id = id)`.
- Idempotent: Zeilen mit vorhandener `provider_legacy_id` werden übersprungen. Läuft in einer
  Transaktion. Bei einem Entschlüsselungsfehler wird die Zeile mit leerem Passwort angelegt und
  in `bemerkung` der Hinweis „Passwort aus Provider-Migration nicht entschlüsselbar" angehängt —
  kein Abbruch, kein Datenverlust (Legacy-Tabelle bleibt).
- `tag_assignments` mit `entity_type='provider'` gibt es nicht (Provider war nicht taggable).
- `audit_log`: ein Eintrag je Kunde „Provider in Zugänge überführt (n Datensätze)".

**Notizen → Dokumente** (SQL, in derselben Migration; keine Verschlüsselung betroffen):
- Je `notes`-Zeile ein `documents`-Datensatz: `title = titel` (leer → „Notiz vom <Datum>"),
  `folder = 'Notizen'`, `tags_json = '["Notiz"]'`, `body_md = inhalt || E'\n\n' || Schritte`
  mit Schritten als `- [ ] text` / `- [x] text` in `position`-Reihenfolge; erledigte Schritte
  bekommen ` _(erledigt von <done_by> am <done_at>)_` angehängt, falls `done_by` gesetzt.
  `created_by/updated_by/created_at` übernommen, `updated_at = notes.updated_at`, `version = 1`.
- Slug über dieselbe Regel wie `documents.js slugify()` — in SQL nachgebildet (lower, Umlaute
  ae/oe/ue/ss, Nicht-Alphanumerisch → `-`, Mehrfach-`-` zusammenfassen, trimmen); bei Kollision
  `-2`, `-3` (Unique-Index `(customer_id, slug) WHERE deleted_at IS NULL`).
- `notes`/`note_steps` werden zu `notes_legacy`/`note_steps_legacy` umbenannt; Routen `/api/customers/
  :id/notes`, `/api/notes/:id`, `/api/note-steps/:id` verschwinden.

**Markdown-Aufgabenlisten**: `public/markdown.js` rendert `- [ ]`/`- [x]` als Checkbox-Listen
(`<li class="task"><input type="checkbox" disabled …>`). In der Dokument-Ansicht sind die
Checkboxen **klickbar**: Klick → `POST /api/documents/:id/task {index, checked}` → Server ersetzt
die n-te Aufgabenzeile in `body_md`, erhöht `version` und schreibt die Vorfassung nach
`document_versions` (Änderungsnotiz „Aufgabe abgehakt/geöffnet"). Häkchen gelten für alle (wie
bisher bei Notizen — steht als Hinweis unter der Liste).

**Assets**: `DELETE FROM asset_types WHERE name IN ('Drucker/MFP','Firewall','Telefonanlage')
AND NOT EXISTS (SELECT 1 FROM assets WHERE type_id = asset_types.id)`. Es bleiben Domain,
SSL-Zertifikat, Microsoft-365-Tenant, Backup-Job, Wartungsvertrag. Die Seed-Liste in 015 wird nicht
angefasst (angewendete Migration); `seed-demo.js` legt die drei Arten nicht mehr an.

**Papierkorb** für die fünf Datensatztypen (`general_devices`, `it_users`, `access_credentials`,
`licenses`, `vlans`) — **nicht** über `deleted_at`-Spalten (zu viele Abfragen in server.js müssten
filtern), sondern über eine Ablage:

```
record_trash (
  id SERIAL PK, customer_id INT NOT NULL REFERENCES customers ON DELETE CASCADE,
  table_name TEXT NOT NULL, record_id INT NOT NULL,
  payload JSONB NOT NULL,      -- die Zeile inkl. Chiffrat, plus tags: [...], relations: [...], attachments: [...]
  deleted_at TIMESTAMPTZ NOT NULL DEFAULT now(), deleted_by TEXT NOT NULL DEFAULT '',
  UNIQUE (table_name, record_id)
)
```

`DELETE /api/<segment>/:id` schreibt vor dem Löschen die Zeile samt Tag-Zuweisungen,
`relations`-Kanten und Anhang-Metadaten nach `record_trash` (Anhang-Dateien bleiben liegen, ihre
`attachments`-Zeilen werden gelöscht und im Payload mitgeführt). `POST /api/trash/:id/restore`
fügt die Zeile **mit derselben id** wieder ein (`INSERT … OVERRIDING SYSTEM VALUE` bzw. explizite
id; danach `setval` der Sequenz auf `max(id)`), stellt Tags/Kanten/Anhänge wieder her und löscht
den Trash-Eintrag; 409, wenn die id inzwischen neu vergeben wurde. `GET /api/customers/:id/trash`
listet. `retention.js` bekommt eine Zeile: `record_trash` älter als 30 Tage wird gelöscht (dabei
die verwaisten Anhang-Dateien mit). UI: Eintrag „Papierkorb (n)" im Werkzeuge-Menü der IT-Doku,
Liste mit Typ, Name, gelöscht von/am, Knopf „Wiederherstellen".

**Tags** für Benutzer und Zugänge: `TAGGABLE_TYPES` um `it_user` und `access_credential`
erweitern, `taggable:` in `registerRecordType` und `RECORD_TYPES` setzen.

**Anhänge** für alle sechs Datensatztypen: die bestehende Registrierung der Anhang-Routen
(`/api/<urlPrefix>/:id/attachments`, bisher Racks/Rack-Geräte) wird in `registerRecordType`
aufgerufen (`entity_type` = `rt.entityType`), und `documents`/`assets` bekommen dieselben Routen.
UI: Abschnitt „Anhänge" im Bearbeiten-Dialog jedes Datensatzes und in Dokument-/Asset-Ansicht
(Liste, Upload, Löschen; gleiche Komponente wie `openRackPhotosDialog`, generalisiert).

**Sortierung** für Dokumente (Titel, Ordner, geändert am) und Assets (Name, Art, Ablauf) — dieselbe
Sortier-UI wie bei den Datensatztypen.

**Assets ohne Standort**: bleibt so; die verbliebenen Arten sind nicht standortgebunden.

### 4.3 Alle Stellen, die „providers"/„notes" kennen (vollständig anpassen)

`server.js`: `registerRecordType(providers)` entfernen; Dashboard-KPI (`providers`-Count →
`access_credentials WHERE kategorie='provider'`); `buildItDokuPdfBuffer` (Abschnitt „Provider" →
„Zugänge" gruppiert nach Kategorie); Export-ZIP; Assistant-Kontext (`buildAssistantContext` sieht
ohnehin keine Zugänge); globale Suche über `RECORD_TYPE_REGISTRY` (automatisch); Bulk-Import
(`bulk-import.js`: Segment `providers` bleibt als **Alias**, importiert nach `access_credentials`
mit `kategorie='provider'` und Feld-Aliasen anbieter/benutzername/link/sonstiges); `console-api`
Summary behält den Schlüssel `providers` (Vertrag mit der Ops-Console), gefüllt aus der
Kategorie; `central-customers.js` Zeile 506 (`["providers","Provider"]` → Zugänge-Zählung);
`crypto-fields.js` Kommentar und `fieldAad`-Aufrufe; `scripts/migrate-key-versioning.sql` und
`takeover-rekey` (Liste verschlüsselter Spalten: `providers.passwort` entfällt, Legacy-Tabelle wird
beim Rekey **nicht** mehr berührt — die Umbenennung ist genau deshalb sinnvoll).
`public/app.js`: `RECORD_TYPES`, `drawItDoku`, `printItDoku`, `renderNotesSection` (entfällt),
Dashboard-Kacheln, Werkzeuge-Menü, Import-Dialog, Deep-Links. `seed-demo.js`: `providers` →
`access_credentials` mit Kategorie, `runbooks` → `documents` mit Aufgabenliste.
`docs/` (Produktübersicht, Modul-Handbuch doku): Reiterliste aktualisieren.

## 5. Paket A — Schränke

### 5.1 Gerätestammdaten editierbar
`PATCH /api/devices/:id` akzeptiert zusätzlich `type`, `height_u`, `port_count`, `sfp_port_count`,
`poe`. Regeln: `type ∈ DEVICE_TYPES`; bei `height_u`-Änderung Überlappungs- und Schrankhöhen-
Prüfung wie beim Anlegen; bei Verringerung von `port_count`/`sfp_port_count` werden die
wegfallenden Ports gelöscht — **409**, wenn einer davon eine Verbindung hat (Meldung nennt die
Ports); bei Erhöhung werden Ports angelegt (Nummerierung fortlaufend, gleiche Logik wie beim
Anlegen). Audit-Detail nennt geänderte Felder. UI: `openEditDeviceDialog` zeigt alle Felder.

### 5.2 Port-Beschriftung und Patchliste
- Klick auf einen **freien** Port öffnet nicht mehr sofort den Verbindungsmodus, sondern ein
  kleines Popover: „Verbindung anlegen" (bisheriges Verhalten) · Feld „Beschriftung" (Speichern →
  `PATCH /api/ports/:id {label}`). Klick auf einen **belegten** Port zeigt wie bisher die
  Verbindung, zusätzlich mit Beschriftungsfeld beider Ports.
- Beschriftung erscheint als `title` am Port und unter der Portnummer (gekürzt, `text-overflow`)
  wenn gesetzt; in `renderConnections` (Kabelliste) als eigene Spalte je Seite.
- **Patchliste**: im Gerätemenü (⋯) jedes Geräts mit Ports „Patchliste drucken" →
  `GET /api/devices/:id/patchlist` liefert JSON `{device, rack, ports:[{nr, kind, label,
  peer:{rack, device, port, label}|null, vlan, speed, cable_type}]}`; das Frontend rendert daraus
  ein Druckblatt (Mini-Sheet wie `printDeviceLabel`), Kopf: Kunde · Schrank · Gerät · Datum.

### 5.3 Verbindungen über Schränke hinweg
Im Verbindungsdialog nach dem ersten Port-Klick gibt es „Gegenstelle in anderem Schrank": Kaskade
Schrank → Gerät → freier Port (Daten aus `GET /api/customers/:id/racks-ports`, neu, liefert alle
Schränke mit Geräten und freien Ports des Kunden, ohne Zugangsdaten). Anlegen über das vorhandene
`POST /api/connections`. Darstellung am Port: „→ <Schrank> / <Gerät> P<nr>" (der Fallback
„anderer Schrank" in app.js:2729 wird durch den echten Namen ersetzt). In der
Verbindungsübersicht des Rack-Details werden Gegenstellen in anderen Schränken mit Schranknamen
gezeigt; Namen werden nicht mehr abgeschnitten (Umbruch, volle Breite).

### 5.4 Auslastung und Dichte
- Rack-Liste: je Karte „belegt 6 / 12 HE" + schmaler Balken; `GET /api/customers/:id` liefert
  `used_u` je Schrank (Summe `height_u` der Geräte).
- Rack-Detail-Kopf: dieselbe Angabe.
- Umschalter „Kompakt" (Werkzeuge-Menü): `--u` 76 px → 44 px, Portreihen verkleinert; Zustand in
  `localStorage` `doku.rack.compact` (reine Betrachter-Bequemlichkeit, kein Theme).

### 5.5 Rack ↔ Inventar sichtbar und beidseitig
- `GET /api/racks/:id` liefert je Gerät `inventory: {id, name, ip_adresse, mac_adresse, os,
  location_name} | null` über `general_devices.linked_device_id` (ohne Passwort). Gerätebox zeigt
  IP (und MAC im `title`) und den Link „Inventar öffnen" (`#/kunden/:id/it-doku?tab=general-devices
  &open=<id>` — `open` = Bearbeiten-Dialog dieses Datensatzes öffnen, neu, generisch für alle
  Datensatztypen).
- `openEditDeviceDialog` bekommt „Inventargerät" (Auswahl aus `GET /api/customers/:id/
  general-devices-list`); Speichern schreibt `general_devices.linked_device_id` über
  `PATCH /api/general-devices/:id` (bestehende Route). Löst ein bestehendes Gerät ab, wird dessen
  Verknüpfung entfernt (Hinweis im Dialog).

### 5.6 Kleinigkeiten
- Rack-Bearbeiten-Dialog: Standort-Auswahl (Server unterstützt `location_id` bereits).
- Kabelliste (`#/kunden/:id/verbindungen`): „CSV" (clientseitig aus geladenen Daten, UTF-8 mit
  BOM, Semikolon) und „Drucken" (Druck-CSS der Tabelle).

### 5.7 Tests
Neue Datei `rack-db.test.js` (Muster `assets-db.test.js`, TEST_DB=1, eigene Zeile in
`scripts/ci.sh`): Schrank anlegen; Gerät anlegen mit Überlappung → 409; Stammdaten ändern (HE
vergrößern in belegten Bereich → 409; Ports verringern mit Verbindung → 409, ohne → Ports weg;
Ports erhöhen → neue Ports da); Port-Label setzen; Verbindung im selben Schrank und über zwei
Schränke; Patchliste; Schrank verkleinern mit belegter HE → 400; `used_u`.

## 6. Paket C — Neue Werkzeuge

### 6.1 IP-Plan (Abschnitt im Reiter Netzwerk, je Standort)
`lib/ip-plan.js` (reine Funktion, testbar ohne DB):
`buildIpPlan({cidr, dhcpRange, gateway, dns, devices:[{id,name,geraetetyp,ip_adresse}]})` →
`{network, hosts_total, used, free, ranges:[{from,to,kind:'frei'|'dhcp'}], entries:[{ip, device|null,
flags:['doppelt'|'ausserhalb'|'gateway'|'dns'|'dhcp']}], invalid:[{device, ip_adresse}]}`.
Regeln: CIDR aus `ip_adressbereich` (leniente Erkennung wie `parseDhcpRange`; kein CIDR → Plan
„nicht berechenbar" mit Hinweis); IPv4 only; Geräte-IPs mit mehreren Adressen (Komma/Leerzeichen)
werden einzeln gezählt; Adressen außerhalb des Netzes landen in `entries` mit `ausserhalb`;
Duplikate mit `doppelt`. `GET /api/locations/:id/ip-plan` reichert mit Geräten des Standorts an
(`general_devices.location_id`; Geräte ohne Standort zählen beim einzigen Standort mit, sonst
nicht). UI: Zusammenfassung (belegt/frei, freie Bereiche), Tabelle nach IP sortiert, Hinweise
mit Wort + Zeichen (`!` doppelt, `↗` außerhalb).

### 6.2 Doku-Reifegrad
`lib/completeness.js`: `assess(facts)` → `{score: 0..100, checks:[{key, label, ok, weight, hint}]}`.
Fakten sammelt `GET /api/customers/:id/completeness` (eine Handvoll Count-Abfragen).
Prüfungen (Gewicht): je Standort IP-Bereich+Gateway+DNS (15), Domäne+Domänen-Admin (10),
Backup dokumentiert (10), ≥1 Zugang mit Kategorie Provider (10), ≥1 Gerät (5), Geräte mit
Standort ≥ 90 % (10), Geräte mit IP ≥ 80 % (5), ≥1 Benutzer (5), Lizenzen mit Ablaufdatum ≥ 90 %
(10), ≥1 Dokument oder Schrank (5), Ansprechpartner in Kundennotiz/Dokument „Kontakte" (5),
keine überfälligen Fristen (10). Anzeige: Kachel „Doku-Reifegrad 72 %" auf dem Kunden-Dashboard
mit aufklappbarer Liste (✓/✗ + Hinweis + Link zum Reiter); Badge in der Kundenliste. Kein
Ops-Console-Ereignis in dieser Runde.

### 6.3 Notfallblatt
`GET /api/customers/:id/notfallblatt?passwoerter=0|1` liefert eine **eigenständige HTML-Seite**
(serverseitig gerendert, eigenes Druck-CSS, kein app.js, `script-src 'self'` ohne Skript):
Kunde, Standorte mit Notizen, je Standort Netzwerk-Kerndaten, Domäne + Domänen-Admin, Backup,
Telefonanlage/Mailsystem, Zugänge der Kategorie Provider (Anbieter, Kundennummer, Portal,
Benutzer), Schränke (Name, Standort, HE), Verträge/Domains/SSL mit Ablauf, angepinnte Dokumente
(Titel). Passwörter standardmäßig `••••••` mit Fußnote; `passwoerter=1` nur für Gruppen mit
Secret-Recht (`decryptIfAllowed`), Zugriff wird auditiert (`action: 'exported'`, Detail
„Notfallblatt mit/ohne Passwörter"). Link „Notfallblatt" im Werkzeuge-Menü des Kunden-Dashboards
und der IT-Doku.

### 6.4 Person-Sicht und Off-/Onboarding
- Benutzer-Bearbeiten-Dialog erhält Abschnitt „Verknüpfungen" über `mountRelations` (Typ
  `it_user`) — verknüpfbar mit `general_device`, `credential`, `license`, `asset`, `document`.
  Zugänge- und Lizenz-Dialoge zeigen Benutzer-Kanten in ihrer bestehenden Verknüpfungsliste.
- `POST /api/it-users/:id/checklist {kind:'offboarding'|'onboarding'}` erzeugt ein Dokument im
  Ordner „Onboarding/Offboarding", Titel „Offboarding <Benutzer> <YYYY-MM-DD>", Tags
  `["Offboarding"]`, Inhalt: Kopf (Benutzer, E-Mail, Datum, angelegt von), Abschnitt „Geräte"
  (verknüpftes Gerät + `relations`-Geräte), „Zugänge" (Kanten), „Lizenzen" (Kanten), „Sonstiges"
  (Assets/Dokumente), jeweils als Aufgabenliste `- [ ] <Name> — <Aktion>` (Offboarding: „einziehen/
  sperren/Passwort ändern/freigeben"; Onboarding: „bereitstellen/anlegen/zuweisen"), danach ein
  Standardblock (Offboarding: AD-Konto deaktivieren, Mail-Weiterleitung, MFA-Geräte entfernen,
  Gruppen/Freigaben prüfen, Hardware zurücknehmen, Lizenzen freigeben, bekannte gemeinsame
  Passwörter rotieren; Onboarding: Konto, Mail, MFA, Gerät, Gruppen, Einweisung). Passwörter
  stehen **nie** im Dokument. Antwort `{document_id}`; UI öffnet das Dokument. Knopf in der
  Benutzer-Zeile (⋯-Menü): „Offboarding-Checkliste" / „Onboarding-Checkliste".

## 7. Frontend-Regeln (Hausregeln gelten)
Design-Komponenten aus `/shared/design.html`; Inline-SVG-Icons; Status mit Wort/Zeichen; hell +
dunkel prüfen; keine Inline-Skripte; Werkzeuge-Menü für seltene Aktionen; Tab-Wechsel ohne
Neuladen. Neue Ansichten in eigene Dateien (`public/ip-plan-ui.js`, `public/trash-ui.js`,
`public/rack-tools.js`), nicht in app.js anhängen; app.js nur an den Nahtstellen ändern.

## 8. Rollout
Branch `feat/doku-runde3` → Push (CI) → Staging-Deploy → Prüfung auf Staging: Migration 021 +
JS-Datenschritt gegen die Staging-Kopie (9 Provider, 7 Notizen) — Ergebnis manuell prüfen
(Zugänge-Reiter zeigt 19 Datensätze, davon 9 Kategorie Provider mit entschlüsselbaren
Passwörtern; Dokumente zeigen 7 Notizen mit Aufgabenlisten) → Login end-to-end → Promote.
Vor Prod zusätzlich `CREATE DATABASE doku_migtest TEMPLATE doku` und Migration dort proben
(Hausregel 19) — inkl. JS-Datenschritt gegen die Kopie (`DATABASE_URL` auf die Kopie zeigen).

## 9. Tests (Ergänzung zu §5.7)
- `lib/ip-plan.test.js`, `lib/completeness.test.js` (reine Funktionen, ohne DB).
- `data-migrations.test.js` (TEST_DB): Provider mit verschlüsseltem Passwort → Zugang mit
  entschlüsselbarem Passwort unter neuer AAD; Idempotenz; Fehlerzeile mit Hinweis.
- `documents.test.js` ergänzen: Aufgabe abhaken erzeugt Version; Notizen-Migration erzeugt
  Dokumente mit Aufgabenliste und eindeutigen Slugs.
- `trash-db.test.js` (TEST_DB): löschen → Papierkorb → wiederherstellen mit gleicher id, Tags,
  Kanten, Anhang-Zeilen; 409 bei vergebener id; Retention.
- `markdown.test.js` ergänzen: Aufgabenlisten-Rendering.
- `seed-demo.test.js` anpassen (Provider → Zugänge, Notizen → Dokumente, fünf Asset-Arten).
