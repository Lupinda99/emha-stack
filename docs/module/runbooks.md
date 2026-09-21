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
5. „Drucken" öffnet den Browser-Druckdialog mit dem Nachweis (Kopf mit Kunde/Betreff/Vorlage und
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
- **Kunden**: anlegen, umbenennen, löschen (Durchläufe bleiben erhalten und verlieren nur die
  Zuordnung), Sprung zur gefilterten Durchlaufliste.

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

Kein E-Mail-Versand, keine weiteren Dienste.

## Datenhaltung und Backup

SQLite (`better-sqlite3`, WAL, Fremdschlüssel an) in `RUNBOOKS_DATA_DIR/runbooks.sqlite`.
Volume `runbooks_data` → `/data`. Tabellen: `templates`, `template_versions`, `customers`, `runs`,
`run_steps`, `users_seen`, `schema_version` (Migrationsstand). Zeitstempel als Unix-Millisekunden.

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

`cd runbooks && npm install && node --test test/` — 39 Tests: Fortschritts-/Statuslogik
(`lib/progress.js`), Validierung (`lib/validate.js`, inkl. Fälligkeitsfenster 2000–2100),
Migration, HTTP-API (403 ohne Geheimnis, Versionierung samt Normalisierung, Schrittlimits auch per
PUT, Schrittkopie, Pflichtschritt-Regel, Statusübergänge und Schreibschutz, Filter, Dashboard,
Report), Seed-Idempotenz auch bei Teilzustand. Lokal unter Windows mit Node 24 fehlt ein Prebuild für `better-sqlite3`; dann mit
Node 20/22 ausführen (`node --test "test/*.test.js"`).

## Grenzen / nicht enthalten

- Keine E-Mail-Erinnerungen bei Fälligkeit, keine Wiederholungsplanung („jeden Monat automatisch").
- Keine Abhängigkeiten zwischen Schritten (Schritt B erst nach A) und keine Unteraufgaben.
- Keine Anhänge/Dateien an Schritten — Ticket- oder Seriennummern gehören in die Notiz.
- Keine PDF-Erzeugung auf dem Server; der Nachweis entsteht über den Browser-Druck.
- Keine Rechte je Kunde: wer runbooks öffnen darf, sieht alle Durchläufe.
- Vorlagen werden nicht gelöscht, nur archiviert (die Versionshistorie bleibt erhalten).
- Der Assistant sieht dieses Modul über das Widget, es gibt aber keine eigenen Assistant-Aktionen.
