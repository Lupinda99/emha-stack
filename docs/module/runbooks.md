# runbooks — Prozessvorlagen und Durchläufe mit Nachweis

## Zweck

runbooks führt wiederkehrende Abläufe eines Systemhauses als Checkliste durch: Mitarbeiter-Onboarding
und -Offboarding beim Kunden, Neukunden-Aufnahme, monatliche Serverwartung, Notfallübungen. Aus einer
Vorlage wird je Fall ein Durchlauf gestartet, dessen Schritte abgehakt oder begründet übersprungen
werden. Jeder Schritt hält fest, wer ihn wann erledigt hat — der Durchlauf lässt sich als
unterschriftsfähiger Nachweis drucken. Vergleichbar mit Hudu Processes oder IT-Glue-Checklisten.

## Für wen

- **Service Desk und Technik**: Durchläufe abarbeiten, Notizen je Schritt, Nachweis drucken.
- **Teamleitung**: Übersicht offen/in Arbeit/überfällig je Zuständigem, Vorlagen pflegen.
- **Reseller-Admin**: Betrieb, Backup, Demo-Daten.

Alle angemeldeten Benutzer der Gruppe `tool-runbooks` (und Superuser) dürfen alles außer
Durchläufe löschen — das ist Administratoren (Gruppe `admins`) vorbehalten, weil ein gelöschter
Durchlauf seinen Nachweis mitnimmt.

## Erste Schritte

1. **Vorlagen** → „+ Vorlage": Name, Kategorie, Beschreibung und die Schrittliste anlegen. Je
   Schritt: Titel (Pflicht), Beschreibung, Rolle, geschätzte Minuten, Pflicht-Schalter. Reihenfolge
   per Pfeil-Schaltflächen oder Tastatur (`Alt`+`↑`/`↓` verschieben, `Alt`+`Entf` entfernen,
   `Alt`+`N` Schritt darunter einfügen).
2. **Kunden** → Kundennamen anlegen (nur der Name; alles Weitere gehört in die Kundendokumentation).
3. **Durchläufe** → „+ Durchlauf": Vorlage, Kunde, Betreff (z. B. Name der Person oder Monat),
   Zuständige Person, Fälligkeitsdatum. Der Titel entsteht aus Vorlagenname und Betreff.
4. Im Durchlauf Schritte abhaken (großes Ankreuzfeld oder Klick auf den Titel), Notizen je Schritt
   eintragen (werden beim Verlassen des Feldes gespeichert), Pflichtschritte nur mit Begründung
   überspringen. Sind alle Schritte erledigt oder übersprungen, ist der Durchlauf automatisch
   „Erledigt".
5. **Arbeitsmodus** (`#/runs/:id/step/:n`): ein Schritt pro Bildschirm statt der ganzen Liste — für
   Mobil (< 640 px) die Standardansicht laufender Durchläufe, auf breiteren Bildschirmen über den
   Deep-Link erreichbar. Vor/Zurück, „✓ Erledigt"/„Überspringen …", Notiz mit Auto-Save-Anzeige,
   Nachweis-Link je Schritt (`proof_url`, Textfeld statt Datei-Upload — der fehlt im Datenmodell),
   verknüpftes Ticket am Durchlauf (`ticket_ref`), Link zur doku-Kundenakte. Tastatur: `Enter` =
   Erledigt, `←`/`→` = vorheriger/nächster Schritt — beides nur, wenn kein Formularfeld fokussiert
   ist. Die Listenansicht bleibt über „Alle Schritte" erreichbar.
6. „Drucken" öffnet den Browser-Druckdialog mit dem Nachweis (Kopf mit Kunde/Betreff/Vorlage und
   Version, Tabelle Schritt/Status/Wer/Wann/Notiz, Unterschriftszeilen).

Alternativ startet „Durchlauf starten" in der Vorlagenliste den Neu-Dialog mit vorbelegter Vorlage.

## Funktionen

- **Übersicht**: Kacheln Offen / In Arbeit / Überfällig / Erledigt (Klick filtert die Liste),
  Liste der überfälligen Durchläufe, „Meine Durchläufe" (Zuständigkeit = angemeldeter Benutzer),
  offene Durchläufe je Zuständigem.
- **Durchläufe**: Filter nach Status, Kunde, Zuständigem, Vorlage, Freitext und „Überfällig";
  Tabelle mit Fortschrittsbalken inklusive Prozent und „n von m"; Detailansicht mit Schrittliste,
  Zuständigkeit und Fälligkeit änderbar, Notizen, Abbrechen / Wieder aufnehmen, Drucken.
- **Vorlagen**: Liste (Schritte, Pflichtschritte, geschätzte Dauer, Version, Anzahl Durchläufe),
  Editor mit Schritt-Tabelle, Versionshistorie, Duplizieren, Archivieren/Reaktivieren.
- **Kunden**: Stammdaten kommen aus dem zentralen Kundenstamm (`customers`); runbooks hält davon
  nur einen Cache. Anlegen (nur Name — Adresse und Ansprechpartner gehören in den Kundenstamm),
  umbenennen, löschen (Soft-Delete: der Kunde landet im ganzen Stack im Papierkorb — 30 Tage,
  dann entfernt der Kundenstamm ihn endgültig), Sprung zur gefilterten Durchlaufliste, Link „Im
  Kundenstamm öffnen“ (Wiederherstellen passiert dort). Kunden im Papierkorb sind in
  Auswahlfeldern ausgeblendet (eigener Filter „Auch inaktive anzeigen“ blendet sie im Kunden-Reiter
  wieder ein) und tragen das Wort „im Papierkorb“.

### Kunde im Papierkorb

Ein Kunde mit `active = 0` (Soft-Delete im Kundenstamm) gilt für runbooks überall als nicht
vorhanden — nur der Kunden-Reiter selbst zeigt ihn unter „Auch inaktive anzeigen“ weiter an, mit
Link zum Kundenstamm (dort passiert das Wiederherstellen). Ein zentrales SQL-Fragment
(`VISIBLE_CUSTOMER_SQL` in `server.js`, `(r.customer_id IS NULL OR c.active = 1)`) filtert
Durchlaufliste, Dashboard-Kennzahlen und die Kennzahl „Durchläufe“ je Vorlage; ein neuer Durchlauf
lässt sich einem Kunden im Papierkorb nicht mehr zuordnen. Direktaufruf eines Durchlaufs per ID
(GET/PATCH/DELETE, Schritt-PATCH, Report), dessen Kunde im Papierkorb liegt, antwortet `404` mit
„Kunde im Papierkorb“ statt der generischen „Nicht gefunden“ (`loadVisibleRun()` in `server.js`).
Wird der Kunde im Kundenstamm wiederhergestellt (`active = 1`), sind Durchlauf und Kennzahlen beim
nächsten Abgleich wieder da — nichts wurde entfernt.

Nach 30 Tagen löscht der Kundenstamm den Kunden endgültig (`purgedAt` im Pull). Der Adapter
(`lib/customers-sync.js`, `refs: [["runs", "customer_id"]]`) entfernt dann in einer Transaktion
erst alle `runs`-Zeilen des Kunden, dann den Kunden selbst; `run_steps` hat keine eigene
`customer_id` und hängt per `ON DELETE CASCADE` an `runs.id` — die Schritte verschwinden mit den
Durchläufen, ohne in `refs` zu stehen. Da `runs` die einzige Tabelle mit `customer_id` ist
(`grep -n customer_id lib/db.js`), ist `refs` vollständig.

### Regeln

- Ein Durchlauf **kopiert** die Schritte der Vorlage. Spätere Änderungen an der Vorlage ändern
  laufende Durchläufe nicht; der Durchlauf merkt sich die Vorlagenversion.
- Jede Änderung an den **Schritten** einer Vorlage erhöht die Version und legt eine Kopie in der
  Versionshistorie ab. Änderungen nur an Name, Kategorie oder Beschreibung erhöhen die Version nicht.
- **Pflichtschritte** lassen sich nur mit Begründung (mindestens 5 Zeichen) als übersprungen
  markieren; optionale Schritte auch ohne. Die Begründung erscheint im Nachweis.
- Status: `offen` → `in_arbeit` (sobald ein Schritt abgeschlossen ist) → `erledigt` (alle Schritte
  abgeschlossen). Das Wiederöffnen eines Schritts setzt einen erledigten Durchlauf auf
  `in_arbeit`. `abgebrochen` wird nur von Hand gesetzt und wieder aufgehoben; abgebrochene
  Durchläufe sind schreibgeschützt (Schritte wie Kopfdaten — auch über die API), erledigte lassen
  sich nicht mehr abbrechen. „Erledigt" kann nicht von Hand gesetzt werden.
- **Überfällig** = Fälligkeitsdatum überschritten und Status offen oder in Arbeit.
- Erledigt-von/wann kommt aus der Anmeldung (Anzeigename aus Authentik), nie aus der Eingabe.
- Archivierte Vorlagen sind schreibgeschützt und starten keine neuen Durchläufe.

### Zuständigen-Liste

Die Auswahl „Zuständig" speist sich aus allen Benutzern, die runbooks schon einmal geöffnet haben
(Tabelle `users_seen`, gefüllt über `/api/me`). Neue Kolleginnen und Kollegen erscheinen, sobald sie
die App einmal aufgerufen haben.

## Öffentliche Pfade

Keine. Jeder Pfad (auch `/api/*`) liegt hinter der Authentik-Anmeldung und dem internen Geheimnis.
`/healthz` und `/readyz` antworten ohne Geheimnis, aber nur mit „ok"/„ready" und sind nur im
Container-Netz erreichbar.

## Umgebungsvariablen

| Variable | Pflicht | Bedeutung |
|---|---|---|
| `INTERNAL_SECRET` | Pflicht | Gemeinsames Geheimnis mit Caddy (`X-Internal-Auth`). Leer = alles wird abgelehnt. |
| `RUNBOOKS_DATA_DIR` | optional | Datenverzeichnis, Vorgabe `/data`. |
| `DOMAIN` | optional | Basisdomain des Stacks (nur für Log-Ausgabe der Basis-URL). |
| `BRAND_NAME` | optional | Markenname, erscheint in der Fußzeile des gedruckten Nachweises. Vorgabe `DOMAIN`. |
| `PUBLIC_BASE_URL` | optional | Absolute Basis-URL, Vorgabe `https://runbooks.<DOMAIN>`. |
| `PORT` | optional | Nur für die lokale Prüfung neben anderen Apps; im Container immer 3000. |
| `CUSTOMERS_URL` | optional | Basis-URL des zentralen Kundenstamms, Vorgabe `http://customers:3000`. |
| `CUSTOMERS_INTERNAL_SECRET` | optional | Geheimnis für den Kundenstamm (`X-Internal-Auth` dort). Fehlt es, ist der Sync aus: Kunden anlegen/umbenennen/löschen antwortet `503`, die lokale Liste bleibt lesbar, Tests brauchen keinen Kundenstamm. |

Kein E-Mail-Versand, keine weiteren Dienste.

### Zentraler Kundenstamm

Die Tabelle `customers` ist der Cache des Dienstes `customers` (`customers/client/customers-sync.js`,
byteweise identische Kopie unter `lib/customers-sync.js`). Gelesen wird lokal (`ensureFresh()` holt
bei Bedarf nach, spätestens alle 60 s im Hintergrund), geschrieben wird immer zuerst zentral. Beim
Start ordnet die Adoption vorhandene Zeilen ohne `central_id` (z. B. aus `seed-demo.js`) dem
Kundenstamm zu oder legt sie dort an. Fremdschlüssel: `runs.customer_id`.

`GET /api/internal/customers/:centralId/summary` liefert dem Kunden-Cockpit im Kundenstamm die
Zahlen „Laufende“ (`x/y`) und „Überfällige Durchläufe“ (`kind: "runbook"`, Deep-Link
`#/runs?customer=<centralId>`, `&overdue=true` bei den überfälligen — verbindliche
Deep-Link-Konvention der Console-Runde, uuid statt lokaler ID). Eigene Middleware vor der normalen
Internal-Auth-Sperre, geprüft ausschließlich gegen `CUSTOMERS_INTERNAL_SECRET`; ohne dieses Secret,
mit falschem Header oder bei unbekannter `central_id` antwortet die Route `404`.

Dieselbe Middleware schützt `GET /api/internal/attention` (überfällige Durchläufe: `warning`, ab
7 Tagen überfällig `critical`; fällige Wartungs-Runbooks — Vorlagenkategorie „Wartung“, fällig
innerhalb 7 Tagen — `info`; Pflichtschritt übersprungen ohne Nachweis-Link `info`) und
`GET /api/internal/search?q=&limit=` (Vorlagen + laufende Durchläufe, `q` ab 2 Zeichen).

Deep-Links akzeptieren neben der lokalen ID (`#/runs?customerId=<id>`, `#/runs/:id`) auch die
zentrale ID: `#/runs?customer=<centralId>` und `#/runs/new?customer=<centralId>&template=<id>`
(vorbelegter Neu-Dialog). Die Kundenchip-Aktion „Runbook starten" ruft die Wurzel-URL
`https://runbooks.<domain>/?customer=<centralId>` auf, die vor dem ersten Rendern in
`#/runs/new?customer=…` übersetzt wird (Kunde vorbelegt, Vorlage wählt man im Dialog).

## Datenhaltung und Backup

SQLite (`better-sqlite3`, WAL, Fremdschlüssel an) in `RUNBOOKS_DATA_DIR/runbooks.sqlite`.
Volume `runbooks_data` → `/data`. Tabellen: `templates`, `template_versions`, `customers`, `runs`
(inkl. `ticket_ref`, seit der Console-Runde), `run_steps` (inkl. `proof_url`), `users_seen`,
`schema_version` (Migrationsstand). Zeitstempel als Unix-Millisekunden.

Backup: das Volume sichern (WAL-Datei `runbooks.sqlite-wal` gehört dazu, oder vorher
`PRAGMA wal_checkpoint`). Keine Geheimnisse in der Datenbank.

## Demo-Daten

`node seed-demo.js` (im Container) legt an: fünf Vorlagen (Mitarbeiter-Onboarding 12 Schritte,
Mitarbeiter-Offboarding 10, Neukunden-Aufnahme 9, Monatliche Serverwartung 8, Notfallübung
Ransomware 7), die drei Demo-Kunden Musterbau GmbH, Zahnarztpraxis Dr. Beispiel, Kanzlei Muster &
Partner, drei fiktive Kolleginnen/Kollegen für die Zuständigen-Liste und sechs Durchläufe (zwei in
Arbeit, zwei offen — einer überfällig —, einer erledigt mit vollständigem Nachweis, einer
abgebrochen). Idempotent: erkennt Vorhandenes am Namen bzw. Titel. `--dry-run` zeigt nur an,
`--help` erklärt.

## Tests

`cd runbooks && npm install && node --test "test/*.test.js"` — Fortschritts-/Statuslogik
(`lib/progress.js`), Validierung (`lib/validate.js`, inkl. Fälligkeitsfenster 2000–2100),
Migration (auch central_id/number/active/central_version sowie der Adapter-Insert mit `defaults`
für das weiterhin NOT-NULL-ohne-DEFAULT gebliebene created_at),
HTTP-API (403 ohne Geheimnis, Versionierung samt Normalisierung, Schrittlimits auch per PUT,
Schrittkopie, Pflichtschritt-Regel, Statusübergänge und Schreibschutz, Filter, Dashboard, Report),
Kunde im Papierkorb (verschwindet aus Liste/Dashboard-Kennzahlen/Vorlagen-Kennzahl, lässt sich
nicht mehr als Ziel eines neuen Durchlaufs wählen, 404 „Kunde im Papierkorb“ bei Direktaufruf per
ID über GET/PATCH/Schritt-PATCH/Report, Restore macht alles wieder sichtbar), Seed-Idempotenz auch
bei Teilzustand, sowie das Zusammenspiel mit dem Kundenstamm (`test/customers-sync.test.js`, mit
einem HTTP-Stub für `/api/internal/customers/*`): Adoption der Seed-Kunden, Anlegen mit
central_id/number, 409-Dublette, Umbenennen, Soft-Delete, 503 bei nicht erreichbarem Dienst,
Cockpit-Summary (404 ohne/mit falschem Secret, 404 bei unbekannter central_id, 200 mit Zahlen),
endgültiges Löschen über den Pull (`purgedAt`): entfernt Kunde, seine `runs` und deren `run_steps`
in einer Transaktion (Zähler vorher/nachher je Tabelle), sowie `test/internal-attention.test.js`
(Console-Runde: `/api/internal/attention` — Secret-Gate, überfällig/kritisch, fälliges
Wartungs-Runbook, übersprungener Pflichtschritt ohne Nachweis-Link, verschwindet mit Nachweis-Link;
`/api/internal/search`; `summary` mit `kind: "runbook"` und `?customer=<centralId>`-URL). Lokal
unter Windows mit Node 24 fehlt ein Prebuild für `better-sqlite3`; dann mit Node 20/22 ausführen
(`node --test "test/*.test.js"`).

## Grenzen / nicht enthalten

- Keine E-Mail-Erinnerungen bei Fälligkeit, keine Wiederholungsplanung („jeden Monat automatisch").
- Keine Abhängigkeiten zwischen Schritten (Schritt B erst nach A) und keine Unteraufgaben.
- Keine echten Datei-Anhänge an Schritten (kein Upload) — nur ein Nachweis-Link (`proof_url`) plus
  Notiz; Seriennummern o. Ä. ohne eigenen Link gehören weiter in die Notiz.
- Keine PDF-Erzeugung auf dem Server; der Nachweis entsteht über den Browser-Druck.
- Keine Rechte je Kunde: wer runbooks öffnen darf, sieht alle Durchläufe.
- Vorlagen werden nicht gelöscht, nur archiviert (die Versionshistorie bleibt erhalten).
- `GET /api/assistant/profile` liefert Titel/Beispiele („Runbook-Assistent") für das gemeinsame
  Assistent-Widget; eigene, ausführende Assistant-Aktionen gibt es (noch) nicht.
