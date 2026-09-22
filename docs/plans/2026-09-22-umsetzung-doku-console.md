# Umsetzung doku — Console-Anbindung, Kundenstamm, UI (2026-09-22)

Auftrag: `docs/superpowers/plans/2026-09-22-auftrag-umsetzung-doku-console.md`.
Vertrag: `docs/superpowers/specs/2026-09-22-ops-console-design.md`.
Echte Kundendaten — jede Schemaänderung additiv, keine Änderung an Verschlüsselung, Export- oder
Löschpfaden.

Dateihoheit eingehalten: geändert wurden ausschließlich `doku/server.js`,
`doku/central-customers.js`, `doku/crypto-fields.js`, `doku/public/*`,
`doku/migrations/019_customer_merge_reconcile.sql`, eigene `doku/*.test.js` und
`docs/module/doku.md`. **Nicht angefasst**: `agent-api.js`, `command-state.js`,
`feature-flags.js`, `rmm-*.js`, `checks.js`, `migrations/017|018`, `agent/`,
`lib/customers-sync.js`, `lib/stack-events.js`, `Dockerfile`.

---

## 1. Migration 019 und der Merge-Befund

`doku/migrations/019_customer_merge_reconcile.sql` — rein additiv, drei Anweisungen:

```sql
ALTER TABLE customers ADD COLUMN IF NOT EXISTS merged_into_central_id TEXT;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS merge_seen_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_customers_merged_central ON customers (merged_into_central_id)
  WHERE merged_into_central_id IS NOT NULL;
```

Kein `UPDATE` auf Fachtabellen, kein `DELETE`, keine Änderung bestehender Spalten. `016` bleibt
unangetastet.

**Wo der Befund entsteht.** Nicht in `pollCentralCustomers` (dort liefert `sync.pull()` nur eine
Zahl), sondern im Adapter, den `server.js` an `createCustomerSync` übergibt: `remapRefs` ist die
eine Stelle, an der die Bibliothek sagt „die Datensätze dieser lokalen Zeile gehören jetzt zu
jener" — bei `pull()` nach einem Merge im Kundenstamm und bei `adopt()`, wenn zwei lokale Zeilen
auf denselben zentralen Kunden zeigen. Mit `refs: []` tut der Basis-Adapter dabei nichts; die
Umhüllung schreibt stattdessen `merged_into_central_id`/`merge_seen_at`. **`lib/customers-sync.js`
bleibt byte-identisch** — die Dateihoheit dafür liegt beim Customers-Agenten.

**Übernahme als bewusste Handlung.** `#/verwaltung/abgleich` listet die Befunde;
`GET /api/customers/:id/uebernahme-vorschau?target=<id>` zählt je Tabelle,
`POST /api/customers/:id/uebernehmen` führt aus. Nur `admins`, Bestätigung durch Abtippen des
Quellkunden-Namens, eine Transaktion, Audit-Eintrag mit Zeilenzahl.

- Tabellenliste kommt aus `information_schema` (nicht von Hand gepflegt — eine vergessene Tabelle
  wäre ein Kunde, dessen Datensätze unsichtbar bei der inaktiven Zeile liegen bleiben).
- Ausgenommen: `audit_log` (für die App-Rolle append-only, Migration 008 — ein UPDATE risse die
  Transaktion mit) und `tags` (UNIQUE `(customer_id, lower(name))`, eigens behandelt:
  gleichnamige Tags werden zusammengeführt, die Zuordnungen umgehängt, Dubletten entfernt).
- Zwei Kollisionen werden **vorher** aufgelöst: ein gleichnamiges `documents.slug` bekommt ein
  Suffix, eine kundenweite `rmm_sync_field_rules`-Regel des Ziels gewinnt.
- Der Quellkunde bleibt als inaktive Zeile stehen (kein DELETE bei echten Kundendaten).

### Migrationsprobe auf der Wegwerf-Kopie (für den Orchestrator)

```sh
# 1. Kopie anlegen (Verbindungen zur Quelle müssen für TEMPLATE geschlossen sein)
psql -h postgresql -U postgres -c "CREATE DATABASE doku_migtest TEMPLATE doku;"

# 2. VORHER — die Zahlen notieren
psql -h postgresql -d doku_migtest -At -c "
  SELECT 'customers',        count(*) FROM customers
  UNION ALL SELECT 'general_devices',   count(*) FROM general_devices
  UNION ALL SELECT 'locations',         count(*) FROM locations
  UNION ALL SELECT 'racks',             count(*) FROM racks
  UNION ALL SELECT 'documents',         count(*) FROM documents
  UNION ALL SELECT 'assets',            count(*) FROM assets
  UNION ALL SELECT 'access_credentials',count(*) FROM access_credentials
  UNION ALL SELECT 'licenses',          count(*) FROM licenses
  UNION ALL SELECT 'audit_log',         count(*) FROM audit_log;"

# 3. ANWENDEN
psql -h postgresql -d doku_migtest -v ON_ERROR_STOP=1 \
     -f doku/migrations/019_customer_merge_reconcile.sql

# 4. NACHHER — MUSS Zeile für Zeile identisch sein (additive Migration ändert keine Zeilen)
#    (dieselbe Abfrage wie unter 2. noch einmal)

# 5. Die neuen Spalten sind da und leer
psql -h postgresql -d doku_migtest -c "
  SELECT count(*) AS mit_merge_notiz FROM customers WHERE merged_into_central_id IS NOT NULL;
  SELECT indexname FROM pg_indexes WHERE tablename='customers' AND indexname='idx_customers_merged_central';"

# 6. Idempotenz: ein zweiter Lauf darf nichts tun und nicht scheitern
psql -h postgresql -d doku_migtest -v ON_ERROR_STOP=1 \
     -f doku/migrations/019_customer_merge_reconcile.sql

# 7. Prüfbereich, den VOR dem Produktions-Deploy ein Mensch ansehen muss (Architektur Z4):
psql -h postgresql -d doku_migtest -c "
  SELECT central_id, count(*) FROM customers WHERE central_id IS NOT NULL
   GROUP BY central_id HAVING count(*) > 1;
  SELECT id, name FROM customers WHERE central_id IS NULL AND deleted_at IS NULL ORDER BY name;"

# 8. Aufräumen
psql -h postgresql -U postgres -c "DROP DATABASE doku_migtest;"
```

Schritt 7, zweite Abfrage, ist die Liste der **nicht übernommenen** Kunden. Ist sie leer, ist die
Adoption vollständig. Ist sie nicht leer, gehört jede Zeile einzeln geprüft — Namen wie „Test",
„Kunde 1" oder „alt" dürfen nicht zentral angelegt werden. Dieselbe Liste steht ab jetzt in der
Oberfläche unter `#/verwaltung/abgleich` und in `GET /api/internal/reconcile`.

---

## 2. Interne Endpunkte für die Console

Neu in `central-customers.js`, eingehängt in `server.js` unter `/api/internal` **vor** der
App-eigenen Internal-Auth-Sperre (gleiches Muster wie der Cockpit-Router). Geprüft wird
ausschließlich `CUSTOMERS_INTERNAL_SECRET`, timing-sicher, fail-closed bei leerer Variable;
jeder Fehlschlag ist **404**, nie 403. `X-Authentik-*` wird nicht gelesen (Test vorhanden).

| Endpunkt | Inhalt |
|---|---|
| `GET /api/internal/attention` | offline Agenten (kritisch > 24 h, Warnung > 1 h, „nie gemeldet" = kritisch), aktive RMM-Alarme nach Severity, ablaufende Lizenzen und Assets (≤ 30 Tage Warnung, ≤ 7 Tage kritisch), fällige Zugangsdaten **nur als Anzahl je Kunde**, offene Sync-Vorschläge (info), Enrollment-Profile ohne Ablauf (info) und „Rollout-Paket erneuern" |
| `GET /api/internal/search?q=&limit=` | ruft `globalSearch()` — **dieselbe Funktion**, die `GET /api/search` bedient — und redigiert danach |
| `GET /api/internal/reconcile` | `{ unadopted, unadoptedNames, mergedSourcesWithData }` |

`GET /api/search` wurde dafür in eine Funktion `globalSearch(q)` zerlegt; die Route ist jetzt ein
Einzeiler darum. Keine zweite Suchimplementierung (Sicherheitsbericht 3.3).

**Redaktion.** `redactConsoleSearch` prüft den **Rohsatz**, nicht das gemappte Ergebnis: das
Mapping wirft unbekannte Felder ohnehin weg, eine Prüfung danach wäre wirkungslos. Ein Ergebnis
mit `machine_guid`/`smbios_uuid`/`serial`/`passwort`/`token`/`secret` fliegt **komplett** raus
statt bereinigt zu werden; Datensätze vom Typ Zugangsdaten werden gar nicht erst durchgelassen.
`X-Console-Groups` wird entgegengenommen, ändert für doku aber nichts — es gibt keine
Credential-Ergebnisse, aus denen ein `doku-no-secrets`-Nutzer herausgefiltert werden müsste.

**Summary** (`/api/internal/customers/:centralId/summary`) trägt jetzt `kind` je Kachel
(`count`/`alarm`/`license`) und bis zu fünf einzelne offline-Agenten als `kind: "device"`. Alle
URLs tragen `?customer=<uuid>`, keine mehr die lokale ID.

**Deep-Links.** Konvention `?customer=<zentrale uuid>`, gelesen aus der echten Query **und** aus
der Query hinter dem Hash. Kontextrouten: `#/kunde`, `#/geraete`, `#/dokumente`, `#/assets`,
`#/agenten`, `#/alarme`, `#/it-doku`, `#/zugangsdaten` (öffnet den vorhandenen Reiter der
IT-Dokumentation), `#/ablauf`. `kunde=<lokale id>` bleibt gültig. Eine reine **Zahl** in
`?customer=` wird ignoriert statt geraten — sie wäre die lokale ID einer anderen App.
Auflösung über `GET /api/customers/by-central/:centralId`.

Die Auswertung liegt in `doku/public/deep-link.js` (ohne DOM, ohne fetch), damit sie prüfbar ist —
`public/app.js` ist ein 7500-Zeilen-Bundle, das beim Laden sofort ans DOM geht und in `node --test`
nicht ladbar wäre.

---

## 3. Kundenverwaltung

- **„Kunde anbinden" ersetzt „+ Neuer Kunde".** Dialog listet den Kundenstamm
  (`GET /api/customers/anbindbar`, frischt vorher `sync.ensureFresh()`) mit Nummer, Suche und dem
  Hinweis, ob in doku schon etwas dokumentiert ist. `POST /api/customers/anbinden` zieht einen
  Pull und liefert die lokale Zeile (Audit „Aus dem Kundenstamm angebunden"). Ist zum Kunden noch
  nichts dokumentiert, öffnet danach der vorhandene Einrichtungsassistent — derselbe Ablauf, den
  „+ Neuer Kunde" hatte. Link „Neuen Kunden im Kundenstamm anlegen" → `customers.<d>/#/kunden/neu`.
- **Kein stiller lokaler Kunde mehr.** `POST /api/customers` antwortet ohne
  `CUSTOMERS_INTERNAL_SECRET` mit **503 „Kundenstamm nicht konfiguriert — neue Kunden werden im
  Kundenstamm angelegt und hier angebunden."** `openCustomerDialog` kann nur noch bearbeiten.
- **Papierkorb** wanderte aus der Kundenliste in `#/verwaltung/papierkorb`; neue Nav-Ebene
  `#/verwaltung` (Papierkorb, Abgleich, Asset-Typen, Änderungsverlauf).
- **Ein Suchfeld statt zwei.** Auf der Kundenliste wird die Kopfzeilen-Suche ausgeblendet; das
  große Feld filtert die Kundenliste sofort lokal **und** liefert ab zwei Zeichen die
  Volltexttreffer darunter (vorher versteckte es die Liste komplett). Leerer Filter bekommt einen
  „Filter zurücksetzen"-Knopf.
- **Risiken zuerst, dann Bestand.** Jede Kundenzeile hat eine Risikozeile über der Bestandszeile:
  nicht erreichbare Agenten, offene Alarme, Abläufe in 30 Tagen, offene Sync-Vorschläge, nicht
  nachgezogene Zusammenführung — sonst „ohne Befund". Dazu die letzte Aktivität aus dem
  Änderungsverlauf. Daten aus `GET /api/customer-risks`, nachgeladen, damit die Liste sofort steht.
  Jede Angabe trägt Wort **und** Zeichen (✕ / ! / i / ✓), nie nur Farbe.

---

## 4. Sicherheit in `server.js` (AP-7, AP-8, AP-9)

- **AP-7 Reveal-Audit.** `decryptIfAllowed` schreibt bei jedem erfolgreichen Reveal
  `action: "secret-revealed"` mit Tabelle, Feldname und Kunde — **nie** mit dem Wert. Entprellt je
  Anfrage über einen Merker an `req` (eine Listenansicht erzeugt eine Zeile, nicht dreißig); kein
  prozessweiter Speicher. Die Zerlegung der AAD liegt als `aadParts()` in `crypto-fields.js` und
  ist dort unit-getestet. Zusätzlich entschlüsselt die Gerätedetail-Route
  (`GET /api/general-devices/:id`) jetzt über `decryptIfAllowed` statt direkt über `decryptField` —
  das war die eine Stelle, an der ein aufgedecktes Passwort keine Spur hinterlassen hätte.
- **AP-8 Token-Grenzen.** `expiresInDays` ist Pflicht und auf 1–90 begrenzt; `null` wird mit 400
  abgelehnt, als eigener Schritt vor jedem Schreibvorgang (Bauregel 16). Das Formular sagt das.
- **AP-8 Massenwiderruf.** `POST /api/enrollment-profiles/:id/revoke-agents`, Recht
  `rmm.agent.revoke`. Ohne `confirm: true` nur Vorschau („n Agenten betroffen" + bis zu 20
  Rechnernamen), mit `confirm` ist eine **Begründung Pflicht** und landet im Audit-Detail. Die
  Zustandslogik ist `revokeAgentsByProfile()` aus `agent-api.js` (vom RMM-Agenten gebaut) — nur
  aufgerufen, nicht nachgebaut.
- **AP-9 `rmm.view`** an allen sechs genannten Leserouten in `server.js`: `/api/agent/info`,
  `/api/agent/download/:kind`, `/api/customers/:id/agents`, `/api/rmm/flags`,
  `/api/agents/:id/commands`, `/api/rmm/agent-versions`. Heute ohne praktische Wirkung, aber die
  Stelle existiert, bevor `rmm.view` je eingeschränkt wird.
- **know-Aufruf mit Zeitgrenze.** `searchKnow()` bekam einen `AbortController` mit 8 s — das war
  der einzige `fetch()` im Stack ohne Timeout.
- **MSI-Download.** Hinweisleiste mit dem Wortlaut aus Sicherheitsbericht Abschnitt 6 über jedem
  Download (Agent-Karte und Token-Dialog): nicht signiert, SmartScreen, Token im Klartext, nach
  dem Rollout von der Freigabe entfernen, Reifegrad „Pilotbetrieb". **Der Paket-Weg ist jetzt der
  Standardknopf**; dafür gibt es neu `GET /api/locations/:id/agent-paket` und
  `GET /api/customers/:id/agent-paket` (legen den Zugang bei Bedarf über `tokenForLocation` an,
  genau wie der MSI-Knopf es tat). Die MSI mit eingebautem Token bleibt als Zweitweg „nur MSI"
  erreichbar — **bewusst nicht entfernt, das ist eine Eigentümerentscheidung.** Nach dem nächsten
  `agent/build.sh` findet `buildTokenizedMsi` den Platzhalter nicht mehr und dieser Zweitweg
  antwortet mit einem ehrlichen Fehler; der Paket-Weg ist davon nicht betroffen.

### Nachgezogen aus dem Bericht des RMM-Agenten

- Notaus sichtbar: `notausBannerHtml()` zeigt „Befehlsauslieferung angehalten" (Wort + Zeichen) im
  RMM-Überblick und in der Agentenliste, sobald `agent_commands` global oder für einen Bereich aus
  ist. Die Feature-Flag-Ansicht bildet `defaultEnabled: true` jetzt korrekt ab („global an
  (Standard: an)") — vorher zeigte der Schalter „aus" für einen Zustand, in dem Befehle sehr wohl
  ausgeliefert werden. Global ausschalten verlangt eine Bestätigung mit der Zahl der Geräte.
- Status `disabled` heißt in der Agentenliste „abgemeldet (deinstalliert)"; `deregistered`,
  `secret-revealed` und `revoke-agents` haben Klartext-Bezeichnungen im Änderungsverlauf.
- Attention-Item „Rollout-Paket erneuern": Warnung, wenn der Token in < 7 Tagen abläuft **und**
  Agenten daran hängen; Hinweis, wenn das Paket älter als 30 Tage ist.

---

## 5. Assistent

- `GET /api/assistant/profile`: Titel „Dokumentations-Assistent", Einleitung, Platzhalter, die
  fünf geforderten Beispiele, Fähigkeiten mit Risikostufe (die schreibenden nur mit `doku.write`,
  der Neustart-Vorschlag nur mit `rmm.command.reboot`).
- `ASSISTANT_ACTIONS` um lesende Fähigkeiten erweitert: `device_dependencies` (Abhängigkeiten aus
  `device_relations`) und `doku_gaps` (neue Route `GET /api/customers/:id/doku-luecken` — reine
  Zählungen: Geräte ohne Standort/Typ/IP, Zugangsdaten ohne Erneuerungs-Intervall, Dokumente seit
  über einem Jahr unverändert, Standorte ohne Schrank).
- `prepare_reboot` ist ein **Vorschlag** mit Risiko `critical`; `risk` reist mit der Antwort zum
  Widget, damit es die ausgeschriebene Eingabe „AUSFÜHREN" verlangen kann. Ausgeführt wird über
  die reguläre Route mit Recht + Feature Flag + Dienstmodus + Mengenbremse.
- `window.opsAssistantAllowedActions` in `public/app.js` erweitert die Positivliste des Widgets um
  genau diese drei Adressen.
- Kontext: `pageContext.customer` (zentrale uuid) wird über `findLocalId` aufgelöst und begrenzt
  den Assistenten-Kontext auf diesen Kunden. Er ist ausdrücklich **keine Autorisierungsquelle**.

---

## 6. UI / A11y (`doku/public/`)

- Skip-Link als erstes Element (`#view`, bestehende id behalten), `nav aria-label="Kontoaktionen"`,
  `app-shell.css`/`app-shell.js`/`dialog.js` eingebunden (Vertrag 2.5; app-shell vor
  assistant-widget). Fehlen die Dateien noch, lädt der Browser sie einfach nicht.
- **Tabellen**: statt 18 Vorlagen einzeln anzufassen läuft die Ergänzung mechanisch über einen
  MutationObserver: jede Kopfzelle mit Inhalt bekommt `scope="col"`, jede Tabelle eine
  `<caption class="sr-only">` aus `data-caption` oder der nächsten Überschrift darüber. Das deckt
  auch `assets-ui.js`/`documents-ui.js` und jede künftige Tabelle ab.
- **Dialoge**: innere `.dialog-card`-Vorlagen bekommen `role="dialog" aria-modal="true"`, der
  Dialog bekommt `aria-labelledby` auf seine Überschrift. `window.stackDialog.trap()` wird benutzt,
  wenn die Shell sie mitbringt (defensiv: nur wenn sie eine Aufräumfunktion zurückgibt), sonst
  bleibt die vorhandene eigene Fokusfalle — nie beide.
- **Farben**: alle 18 Hex-Rückfälle in `styles.css` entfernt, jetzt reine
  `var(--warning|--success|--accent-contrast|--surface-2|--danger)`; die Alias-Schicht dafür steht
  bereits in `shared/tokens.css:263-268` (geprüft). `#fff` auf Akzentflächen → `--accent-contrast`.
  Das Inline-`style="border-left:3px solid var(--danger,…)"` ist eine Klasse `.is-danger-edge`.
- **Kundenakte**: die fünf gleich aussehenden Bereichsknöpfe sind jetzt eine Gruppe
  `<nav aria-label="Bereiche dieses Kunden">` mit Zählern (Geräte, Standorte, Schränke, Assets,
  Dokumente). Dafür liefert `/api/customers/:id/dashboard` drei zusätzliche Zählungen.
- **Beziehungen**: die Geräteansicht zeigt beide Richtungen als „versorgt" / „hängt ab von"
  (bisher nur die selbst erfassten). Dafür wurde die Relations-Abfrage der Detailroute um ein
  `UNION ALL` mit `direction` ergänzt. Keine Graphbibliothek.
- **Massenaktionen**: Tag- und Standort-Dialog sagen „n Objekte sind betroffen" statt
  „n ausgewählt"; der Standort-Dialog sagt dazu, dass der bisherige überschrieben wird.
- **Mobil**: `.table-wrap` bekommt `max-width:100%` (das `overflow-x` allein reichte nicht — ohne
  die Begrenzung wächst die Tabelle das Raster auf und die Seite wird breiter als der Bildschirm),
  `.view-header` umbricht.

---

## 7. Tests

`node --test` im doku-Verzeichnis (Node 24 lokal, in der CI node:20-alpine):
**236 Tests, 229 bestanden, 0 Fehler, 7 übersprungen** (die DB-/express-gebundenen).

Neu:

| Datei | Prüft |
|---|---|
| `doku/deep-link.test.js` (10) | uuid-Erkennung, beide Parameterquellen, jede Kontextroute, `#/zugangsdaten` → vorhandener Reiter, `#/ablauf` behält `kunde=`, eine reine Zahl wird ignoriert |
| `doku/console-api.test.js` (17 + 6 gated) | Schwellen (Agent 1 h/24 h, Ablauf 7/30 Tage), **Regressionstest: Ergebnis enthält nie einen Zugangsdaten-Treffer**, Hardware-Kennung fliegt komplett raus, uuid-Deep-Links, Limit-Deckel, Summary-`kind`, Attention je Quelle, Zugangsdaten nur als Anzahl (Anwendungsname kommt im ganzen JSON nicht vor), „Rollout-Paket erneuern", Kunde ohne `central_id`, `countRowsFor`, `buildReconcile` (Quelle ohne Datensätze wird nicht gemeldet). Gated (`TEST_DB=1`, braucht express): 404 statt 403, fail-closed bei leerem Secret, **X-Authentik-Header bleiben wirkungslos**, `q < 2`, Limit, Durchfall an die App-Sperre |
| `doku/crypto-fields.test.js` (+4) | `aadParts` — Grundlage des Reveal-Audits: Zerlegung, Entprellungs-Merker, leere/unvollständige AAD, `customerId` wird `null` statt `NaN` |
| `doku/central-customers.test.js` | Fixtures nachgezogen; neue Zusicherungen für `kind` und `?customer=<uuid>` in jeder Summary-URL |

**Was nicht geprüft werden konnte:** der Reveal-Audit-Eintrag selbst (`decryptIfAllowed` lebt in
`server.js`, das beim Import zur echten Datenbank verbindet — geprüft ist die auswertbare Hälfte
`aadParts`); die Übernahme-Transaktion (braucht Postgres, gehört in die CI-DB-Tests); die
Oberfläche (kein lokaler Mock, Playwright-MCP war in dieser Sitzung nicht erreichbar) — deshalb
**keine Screenshots** in `docs/plans/qa/doku/`.

---

## 8. Offen / zu prüfen

1. **Live-Verifikation steht aus.** Alles hier ist statisch und unit-geprüft. Nach dem
   Staging-Deploy zu prüfen: Login end-to-end, „Kunde anbinden", `?customer=<uuid>#/zugangsdaten`,
   der Abgleich-Bildschirm, beide Themes, mobil.
2. **Migration 019 auf der Wegwerf-Kopie** — Anleitung oben, Schritt 7 braucht einen Menschen.
3. **Harter Kopplungspunkt zum Agent-Build**: solange `agent/build.sh` nicht neu gelaufen ist,
   funktioniert der Zweitweg „nur MSI" noch. Danach antwortet er mit einem Fehler. Der
   Standardknopf (ZIP) ist davon unabhängig. Die MSI-mit-Token-Route wurde **nicht entfernt** —
   Eigentümerentscheidung.
4. **Altprofile 15 und 16** sind unbefristet (Betreiberhandlung, kein Code). Sie erscheinen ab
   jetzt in der Attention-Queue und in der Token-Liste mit dem Abzeichen „ohne Ablauf".
5. **`window.stackDialog` und `app-shell.js`** existieren noch nicht (Shell/Design-Agent). Die
   Einbindung ist defensiv: fehlt die Datei, bleibt alles wie bisher. Sobald sie da ist, gehört
   die Signatur `stackDialog.trap(el, {onEscape}) -> release` gegengeprüft — ich habe sie
   angenommen, nicht abgestimmt.
6. **`X-Console-Groups`** wird entgegengenommen, aber für doku nicht ausgewertet, weil die
   Antworten ohnehin keine Credentials enthalten. Sollte `attention` je feinere Sichtbarkeit
   brauchen, ist das die Stelle.
7. **Bestehende `rmm_commands.output`-Einträge** sind nicht nachträglich redigiert (Hinweis des
   RMM-Agenten, Punkt 9) — bei den heutigen vier Befehlstypen entstehen keine Geheimnisse.

---

## 9. Korrekturrunde 1 (2026-09-22, nach Review 1)

### A1 (P1, Sicherheitsreview) — Übernahme zerstörte alle Chiffrate des Quellkunden

Der Befund war richtig und schwer: die AAD jedes verschlüsselten Feldes ist
`table:field:customerId` (`crypto-fields.js`). Ein reines `UPDATE … SET customer_id` ändert damit
den Schlüsselkontext, ohne das Chiffrat anzufassen — jedes Passwort, jeder WLAN-Schlüssel und
`network_overview.domaenen_admin_passwort` des Quellkunden wären nach der Übernahme **dauerhaft**
unlesbar gewesen, auch nach einem Zurücksetzen der `customer_id`.

Umgesetzt:

- **Umschlüsselung als erster Schritt derselben Transaktion**: jedes betroffene Chiffrat wird mit
  der alten AAD entschlüsselt und mit der neuen wieder verschlüsselt, solange die Zeilen noch über
  den Quellkunden auffindbar sind. Logik in `central-customers.js`
  (`rekeyEncryptedForTakeover`/`countEncryptedForTakeover`/`encryptedRowsForCustomer`), weil sie
  dort ohne Datenbank prüfbar ist; die Spaltenliste bleibt in `server.js`, weil sie die
  `RECORD_TYPE_REGISTRY` braucht.
- **Spaltenliste**: die sechs Registry-Typen (`vlans.bemerkung`, `general_devices.passwort`,
  `it_users.passwort`, `providers.passwort`, `access_credentials.passwort`,
  `licenses.bemerkung_user_passwort`) plus `network_overview.domaenen_admin_passwort` (Schlüssel
  ist `location_id`, die Tabelle hat kein `id`), `rmm_enrollment_profiles.token_enc` und
  **`wlans.passwort`**. `wlans` ist der Fall, den die Tabellenliste aus `information_schema`
  nicht gefunden hätte: die Tabelle hat gar kein `customer_id`, ihre AAD hängt am Kunden des
  **Standorts** — sie zieht mit der Location um und wäre unbemerkt zerstört worden.
- **Kein Teilzustand**: ein einziges `DECRYPT_FAILED` wirft mit `rekeyFailed = true`, die
  Transaktion rollt zurück, die Route antwortet **409** mit Klartext („Ein verschlüsseltes Feld
  (`<tabelle>.<spalte>`) ließ sich nicht entschlüsseln … es wurde nichts verändert") und schreibt
  einen Verlaufseintrag mit `result: "error"`.
- **Vorschau** zählt zusätzlich „n verschlüsselte Felder werden umgeschlüsselt" je Spalte; die
  Zeilenzählung enthält jetzt auch `wlans`. Die Erfolgsmeldung nennt beide Zahlen, der
  Audit-Eintrag ebenfalls.
- **Tests mit echten Chiffraten**: `doku/takeover-rekey.test.js` (6 Fälle) verschlüsselt mit
  `crypto-fields`, prüft, dass die Werte **vorher** mit der Ziel-AAD nicht lesbar sind, nach der
  Umschlüsselung lesbar und mit der Quell-AAD nicht mehr; dazu `wlans` über den Standort, der
  Abbruch ohne Teilzustand, leere Felder und der JOIN-Aufbau.

**Ergänzung zur Migrationsprobe** (Abschnitt 1): nach einer Übernahme auf der Wegwerf-Kopie
zusätzlich prüfen, dass kein Chiffrat tot ist — die Zeilenzählung allein hätte den Befund nicht
gesehen. Die Selbstprüfung beim Start macht genau das (`probes` in `initDb`, Log
„FELDVERSCHLUESSELUNG"); ein Containerstart gegen `doku_migtest` ohne diese Warnung ist der
Nachweis.

### B (Staging-500) — `column s.created_at does not exist`

`rmm_sync_suggestions` heißt seine Zeitspalte seit Migration 007 `detected_at`. Der Tippfehler
riss `GET /api/internal/attention` komplett in einen 500. Korrigiert und mit einem Test
festgenagelt, der die erzeugte Abfrage prüft.

**Alle Fan-out-Abfragen gegen die Migrationen geprüft** (nicht geraten), Spalte für Spalte:
`customers` (`central_id`, `deleted_at`, `merged_into_central_id`, `merge_seen_at`),
`rmm_agents` (`service_mode`/`last_heartbeat_at` aus 009, `status`, `profile_id`, `revoked_at`),
`rmm_alerts` (011), `rmm_enrollment_profiles` (`created_at`, `expires_at`, `token_enc` aus 004),
`rmm_sync_suggestions` (007), die zehn Zähltabellen von `countRowsFor`, `licenses.ablaufdatum`
(001:317), `access_credentials.rotation_interval_days`/`last_rotated_at` (016),
`general_devices.location_id` (001:343), `documents.updated_at`/`deleted_at` (014),
`network_overview.location_id` als Primärschlüssel (001:151/190), `audit_log.created_at`.
Kein weiterer Fehltreffer.

### Fachlogik-Review

- **Befund 3 (P1): Sortierung.** `buildAttention()` liefert die Befunde jetzt sortiert zurück —
  erst nach Schwere, dann das Ältere zuerst, zuletzt stabil nach `id`. Vorher standen bis zu 200
  offline gemeldete Agenten vor den Alarmen; die Console kappt, **bevor** sie sortiert, also wäre
  ab 25 (bzw. 50) offline gemeldeten Geräten jeder kritische Alarm aus der Queue verschwunden.
  Test: 30 Agenten vor einem kritischen Alarm — der Alarm steht an Position 1.
- **Befund 2: `owner`.** `AttentionItem` trägt jetzt `owner` (Vergleichswert für `mine=1`) und
  `ownerName` (Anzeigewert), in jedem Befund, auch als `null`.
  **Einschränkung, bewusst nicht geraten:** doku speichert als Handelnden `currentUser(req)`, und
  das ist die **E-Mail-Adresse**, solange Authentik eine liefert. Den Anmeldenamen kennt die Zeile
  nicht. Als Vergleichswert wird deshalb der lokale Teil vor dem `@` benutzt — in dieser
  Installation ist er gleich dem Anmeldenamen, garantiert ist es nicht. Der Anzeigewert bleibt
  unverändert die gespeicherte Angabe. **Sauber wird das erst, wenn die Quittierungsroute den
  Anmeldenamen mitschreibt** (`rmm-routes.js` + Migration — Dateihoheit RMM-Agent, hier bewusst
  nicht angefasst).

### D4 (Review 2, Backend) — zwei handgepflegte Listen verschlüsselter Spalten

Die Stichprobe des Startselbsttests (`probes` in `encryptionSelfTest`) und die
Umschlüsselungsliste der Übernahme waren zwei getrennte, von Hand gepflegte Aufzählungen — und
sie wichen bereits ab: `wlans` stand nur in einer. Eine künftige neue verschlüsselte Spalte wäre
still an der Übernahme vorbeigegangen und hätte ihre Werte beim ersten Merge verloren.

- **Eine Quelle**: `encryptedColumnsFor(recordTypes)` in `central-customers.js` leitet die
  Registry-Typen ab und hängt `ENCRYPTED_SPECIAL_COLUMNS` an (`network_overview` mit
  `key: "location_id"`, `rmm_enrollment_profiles`, `wlans` mit `via: "location"`). Jeder Eintrag
  trägt seinen Schlüsselweg mit.
- **Alle drei Verwender in `server.js`** gehen über `takeoverEncryptedColumns()`, das nur noch
  eine Zeile ist: der Startselbsttest, die Vorschau und die Umschlüsselung. Die alte
  `probes`-Liste ist weg; der Selbsttest liest seine Stichprobe über
  `encryptedSampleRows(pool, spec, 3)`, das für `wlans` über den Standort joint (mit der alten
  Abfrage wäre sie an der fehlenden Spalte `customer_id` gescheitert).
- **Regressionstests** (`takeover-rekey.test.js`, +4): Ableitung aus der Registry inkl.
  Aussortieren unbrauchbarer Einträge, Vollständigkeit und Schlüsselweg der Sonderfälle,
  `encryptedSampleRows` für beide Wege samt Zahl-Limit — und ein Quelltext-Test über `server.js`,
  der festhält, dass `takeoverEncryptedColumns()` genau einmal definiert ist, an die gemeinsame
  Quelle delegiert, von allen drei Stellen benutzt wird und **keine** zweite handgepflegte
  `{table, field}`- oder `{table, column}`-Liste zurückkehrt.

### Tests nach der Korrekturrunde

`node --test` im doku-Verzeichnis: **252 Tests, 245 bestanden, 0 Fehler, 7 übersprungen**
(+16 gegenüber der ersten Abgabe).

---

## 10. Geänderte Dateien

```
doku/migrations/019_customer_merge_reconcile.sql   neu
doku/central-customers.js                          Console-Fan-out, Summary-kind, uuid-Links
doku/server.js                                     Console-Router, globalSearch(), Merge-Notiz,
                                                   anbinden/by-central/risks/doku-luecken,
                                                   Abgleich-Routen, AP-7/8/9, Paket-Routen,
                                                   Assistent-Profil
doku/crypto-fields.js                              aadParts()
doku/public/index.html                             Skip-Link, nav aria-label, Shell-Skripte
doku/public/deep-link.js                           neu
doku/public/app.js                                 Kunde anbinden, Verwaltung, Abgleich, Risiken,
                                                   Tabellen-A11y, Dialoge, Notaus-Banner,
                                                   Paket-Download, Beziehungen
doku/public/styles.css                             Token-Rückfälle entfernt, neue Klassen
doku/deep-link.test.js                             neu
doku/console-api.test.js                           neu (+ Sortierung, owner, detected_at)
doku/takeover-rekey.test.js                        neu (Korrekturrunde 1, echte Chiffrate)
doku/crypto-fields.test.js                         +4 Fälle
doku/central-customers.test.js                     Fixtures + kind/uuid
docs/module/doku.md                                Kunde anbinden, Abgleich, Console-Endpunkte,
                                                   Deep-Links, Assistent, Reifegrad RMM
```
