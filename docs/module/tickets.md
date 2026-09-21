# tickets — Service Desk mit Zeiterfassung, Verträgen und Leistungsnachweis

## Zweck

tickets nimmt Störungen und Anfragen der Kunden eines Systemhauses als Tickets auf und
bearbeitet sie mit Reaktions- und Lösungsfristen (SLA). Zu jedem Ticket wird Arbeitszeit erfasst,
die gegen Wartungsverträge mit Stundenkontingent läuft. Daraus entsteht je Kunde und Zeitraum ein
Leistungsnachweis als Tabelle, CSV oder Druckansicht — die Grundfunktionen von Autotask oder
HaloPSA, zugeschnitten auf kleine Systemhäuser.

## Für wen

- **Techniker und Disponenten** legen Tickets an, weisen sie zu, kommentieren, erfassen Zeit.
- **Geschäftsführung / Abrechnung** liest Kontingentstände und zieht den Leistungsnachweis.
- **Kunden** melden Störungen ohne Konto über ein Meldeformular mit geheimem Link.

Alle angemeldeten Nutzer der Gruppe `tool-tickets` (und Superuser) dürfen Tickets, Kunden und
Verträge anlegen und bearbeiten. Nur Mitglieder der Gruppe `admins` dürfen Kunden und Verträge
löschen; Zeiteinträge löscht oder ändert nur der Ersteller oder ein Admin.

## Erste Schritte

1. **Kunden** → „Kunde anlegen“ (Name, Ansprechpartner, E-Mail).
2. **Verträge** → „Vertrag anlegen“: Art (Stundenpaket, Flatrate, Einzelabrechnung), Periode
   (Monat, Quartal, Jahr, einmalig), Periodenbeginn, optional Ablaufdatum, Stundensatz und
   eigene SLA-Stunden je Priorität. Leere SLA-Felder übernehmen den Standard.
3. **Tickets** → „Ticket anlegen“. Der erste aktive Vertrag des Kunden wird automatisch zugeordnet
   (oder im Dialog gewählt) und bestimmt die Fristen.
4. Im Ticket: Status-Knöpfe, Zuständigkeit, Priorität, Kommentar (öffentlich = zählt als erste
   Reaktion, intern = Notiz), „Zeit erfassen“ (Minuten, abrechenbar, Beschreibung, Datum).
5. **Kunden** → „Meldeformular“ → „Aktivieren“ und den Link (maskiert, Auge, Kopieren) an den
   Kunden geben.
6. **Leistungsnachweis** → Kunde und Zeitraum wählen → Anzeigen, CSV, Drucken.

Die Übersicht zeigt Kennzahlen (offen je Status, SLA verletzt, bald fällig, nicht zugewiesen,
gelöst in 7 Tagen) sowie die Listen „SLA verletzt“ und „Mir zugewiesen“ (Listen auf 50 Zeilen
gekappt, die Zähler nicht). Alle Ansichten sind über die Adresse erreichbar (`#/tickets`,
`#/tickets/12`, `#/customers`, `#/contracts`, `#/report`).

## Funktionen

### Tickets
- Fortlaufende Nummer ab **T-1001**. Status `neu` → `offen` → `wartet_kunde` → `geloest` →
  `geschlossen`; jeder Wechsel, jede Zuweisung und jede Prioritätsänderung landet im Verlauf.
- Erste Zuweisung eines neuen Tickets setzt es automatisch auf `offen`.
- `geloest` setzt `resolved_at`, `geschlossen` zusätzlich `closed_at`; Wiedereröffnen löscht beide.
- Liste mit Filtern (Status, Kunde, Zuständig, Priorität, Volltext oder Nummer), Sortierung und
  Seiten zu 50 Einträgen.
- Quelle je Ticket: `intern`, `formular` oder `email` (letztere nur als Wert vorgesehen).
- „Bearbeiten“ kann Kunde und Vertrag wechseln; SLA-Fristen werden aus dem neuen Vertrag ab der
  ursprünglichen Anlagezeit neu berechnet, und die Zeiteinträge des Tickets wandern mit (sonst
  zählten sie beim alten Kunden im Leistungsnachweis und Kontingent weiter).
- Einzeilige Felder (Titel, Betreff, Namen, Kategorie) werden beim Speichern von Zeilenumbrüchen
  und Steuerzeichen bereinigt; die Beschreibung bleibt mehrzeilig.

### SLA
- Fristen aus dem Vertrag (Stunden je Priorität, Reaktion und Lösung) oder aus dem Standard:
  kritisch 1 h / 8 h, hoch 4 h / 24 h, normal 8 h / 72 h, niedrig 24 h / 168 h.
- Berechnung ab Anlagezeit; Prioritätswechsel berechnet die Fristen neu.
- Reaktion gilt mit dem ersten **öffentlichen** Kommentar eines Mitarbeiters als erfüllt
  (interne Notizen zählen nicht), Lösung mit `geloest`/`geschlossen`.
- Zustände: `ok`, `bald_faellig` (weniger als 25 % der Frist übrig), `verletzt`, `erfuellt`.
- **Die Uhr pausiert nicht** bei „Wartet auf Kunde“ — bewusst nicht gebaut, weil es für kleine
  Systemhäuser schwer erklärbar ist und Streit mit dem Kunden provoziert. Wer es braucht, setzt
  im Vertrag großzügigere Lösungszeiten.

### Verträge und Kontingent
- Periodenfenster aus Periode + Periodenbeginn (Monatstag bleibt, Ende exklusiv; `einmalig`
  läuft offen).
- Verbrauch = Summe der **abrechenbaren** Minuten im Fenster. Nicht abrechenbare Einträge
  (Kulanz) verbrauchen kein Kontingent.
- Balken mit Prozent als Text, Wort „verfügbar / fast aufgebraucht (ab 80 %) / überschritten“.
- Ablaufdatum als Wort: „gültig“, „läuft bald ab“ (30 Tage), „abgelaufen“.
- Flatrate und Einzelabrechnung haben kein Kontingent; Einzelabrechnung × Stundensatz ergibt im
  Leistungsnachweis einen Betrag.

### Leistungsnachweis
- Kunde + Zeitraum (Tage, inklusive) → Zeiteinträge je Ticket mit Summen gesamt / abrechenbar /
  nicht abrechenbar, dazu je Vertrag der abrechenbare Anteil im Zeitraum und der Stand der
  laufenden Periode.
- CSV (`?format=csv`): UTF-8 mit BOM, Semikolon, Kopfzeile
  `Ticket;Titel;Datum;Mitarbeiter;Beschreibung;Minuten;Abrechenbar`, Summenzeilen am Ende; Werte
  mit `;`, `"` oder Zeilenumbruch stehen in Anführungszeichen. Dateiname
  `leistungsnachweis_<Kunde>_<von>_<bis>.csv` (ASCII-Fallback plus `filename*` in UTF-8).
- Druckansicht über den Knopf „Drucken“ (`@media print` blendet Kopfzeile, Reiter und Formular aus).

### Meldeformular (öffentlich)
- Je Kunde ein Token (24 Byte, base64url), aktivieren / deaktivieren / erneuern in der
  Kundenverwaltung; der volle Link entsteht aus `PUBLIC_BASE_URL`.
- Felder: Name, E-Mail, Betreff, Beschreibung, Dringlichkeit (normal / hoch), Honeypot.
- Ergebnis: Ticket mit Quelle `formular`, Kategorie „Störung“, erster aktiver Vertrag des Kunden;
  der Melder sieht die Ticketnummer.

### E-Mail (optional)
- Bei gesetztem SMTP: Eingangsbestätigung mit Ticketnummer nach Anlage per Formular und
  Lösungsmeldung bei Status `geloest` — jeweils an die Melder-E-Mail des Tickets.
- Ohne SMTP passiert nichts, keine Fehler, keine UI-Elemente.

## Öffentliche Pfade und was sie preisgeben

Alle ohne Anmeldung erreichbar, alle rate-limitiert (in-memory, je IP):

| Pfad | Limit | Preisgabe |
|---|---|---|
| `GET /f/<token>` | 60/min | Statische Formularseite, ohne Daten |
| `GET /form.css`, `GET /form.js` | – | Assets der Formularseite |
| `GET /api/public/form/<token>` | 60/min | Nur bei gültigem, aktivem Token: **Kundenname** und `BRAND_NAME`; sonst 404 ohne Unterscheidung |
| `POST /api/public/form/<token>` | 10/min | Legt ein Ticket an, antwortet mit der Ticketnummer. Honeypot gefüllt → 200 ohne Ticket und ohne Nummer |

Token-Vergleich per Datenbank-Lookup (`form_token = ? AND form_enabled = 1`), keine Enumeration,
keine Nutzerdaten in Fehlermeldungen. Der Caddy-Block braucht dafür einen `@public`-Matcher auf
`/f/* /form.css /form.js /api/public/*`.

## Umgebungsvariablen

| Variable | Pflicht | Bedeutung |
|---|---|---|
| `INTERNAL_SECRET` | ja | Geheimnis, das Caddy als `X-Internal-Auth` mitschickt; leer = alles 403 |
| `PUBLIC_BASE_URL` | ja (Compose setzt `https://tickets.${DOMAIN}`) | Basis für Meldeformular-Links |
| `DOMAIN` | optional | Fallback für `PUBLIC_BASE_URL` und `BRAND_NAME` |
| `BRAND_NAME` | optional | Absender-/Betreffname in E-Mails, Name auf der Formularseite |
| `TICKETS_DATA_DIR` | optional (Standard `/data`) | Ablage der SQLite-Datei |
| `TICKETS_SMTP_HOST` | optional | SMTP-Server; nur zusammen mit PORT und FROM aktiv |
| `TICKETS_SMTP_PORT` | optional | 465 = TLS, sonst STARTTLS/klar |
| `TICKETS_SMTP_FROM` | optional | Absenderadresse |
| `TICKETS_SMTP_USER` / `TICKETS_SMTP_PASS` | optional | Anmeldung am SMTP-Server |
| `PORT` | nur lokal | Abweichender Port für die lokale Prüfung (im Stack immer 3000) |

## Datenhaltung und Backup

- SQLite (`better-sqlite3`, WAL, Fremdschlüssel an) in `TICKETS_DATA_DIR/tickets.sqlite`;
  Volume `tickets_data` → `/data`. Sichern heißt: das Volume sichern (WAL-Dateien `-wal`/`-shm`
  mit).
- Tabellen: `customers`, `contracts`, `tickets`, `ticket_comments`, `time_entries`,
  `ticket_events`, `users_seen`, `schema_version`. Zeitstempel in Unix-Millisekunden, Datumsfelder
  als `JJJJ-MM-TT`.
- `users_seen` füllt sich bei jedem Aufruf von `/api/me` und liefert die Zuweisungsliste — ein
  Kollege erscheint dort erst, nachdem er die App einmal geöffnet hat.
- Schema per `CREATE TABLE IF NOT EXISTS`, spätere Änderungen als nummerierte Schritte in
  `lib/db.js` (`MIGRATIONS`).
- Kunden mit Tickets lassen sich nicht löschen (409). Löschen eines Vertrags setzt in Tickets und
  Zeiteinträgen die Vertragszuordnung auf leer.

## Demo-Daten

`node seed-demo.js [--dry-run] [--help]` (im Image enthalten, `npm run seed:demo`): die drei
Demo-Kunden Musterbau GmbH (Stundenpaket 10 h/Monat, Meldeformular aktiv), Zahnarztpraxis
Dr. Beispiel (Flatrate, läuft bald ab) und Kanzlei Muster & Partner (Einzelabrechnung), zehn
Tickets in allen Status und Prioritäten mit Kommentaren, Zeiteinträgen, Verlauf, einem
SLA-verletzten und einem bald fälligen Ticket, dazu zwei Demo-Mitarbeiter in `users_seen`.
Idempotent über Kundenname und Tickettitel.

## Grenzen / nicht enthalten

- **Kein E-Mail-Eingang (IMAP)**: Tickets entstehen intern oder per Formular; der Quellwert
  `email` ist nur vorgesehen.
- **Kein Pausieren der SLA-Uhr** bei „Wartet auf Kunde“ (siehe oben).
- Keine Geschäftszeiten-Kalender: SLA-Stunden sind Kalenderstunden.
- Keine Anhänge an Tickets oder Kommentaren.
- Keine Kundenansicht des Ticketstatus (der Melder bekommt nur Nummer und optional E-Mails).
- Keine Rechnungserstellung — der Leistungsnachweis ist die Vorlage dafür.
- Rate-Limits sind prozesslokal (ein Container), nach Neustart zurückgesetzt.
