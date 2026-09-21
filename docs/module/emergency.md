# emergency — IT-Notfallhandbuch und Notfallkarte

## Zweck

`emergency` hält je Kunde fest, wer im IT-Notfall in welcher Reihenfolge anzurufen ist, welche
Systeme kritisch sind und wie sie wieder anlaufen, und was bei Ransomware, Stromausfall,
Internetausfall oder Datenverlust sofort zu tun ist. Daraus entstehen zwei Druckstücke: die
einseitige **Notfallkarte** zum Aushängen (A4 oder DIN lang, große Schrift, angelehnt an das
BSI-Muster „IT-Notfallkarte“) und das mehrseitige **Notfallhandbuch** mit Wiederanlaufplan und
Änderungsprotokoll. Das Modul ist eigenständig — es hat keine Verbindung zu doku, status oder
einem anderen Modul und führt seine Kundenliste selbst.

## Für wen

- **Systemhaus-Techniker und Vertrieb** pflegen die Handbücher und drucken Karte und Handbuch für
  den Kunden.
- **Der Kunde** bekommt nur die Druckstücke; er hat keinen Zugang zur Anwendung.

Zugang: Authentik-Gruppe `tool-emergency` (Administratoren immer). Jeder mit Zugang darf Kunden
anlegen und bearbeiten; **Kunden löschen** (inklusive aller Daten darunter) dürfen nur
Administratoren (Gruppe `admins`).

## Erste Schritte

1. Anwendung öffnen, „Kunde anlegen“: Name, Adresse (erscheint auf der Karte), interne Notizen.
2. Reiter **Kontakte**: mindestens zwei Kontakte, davon einer mit einer Rolle, die „Bereitschaft“
   enthält (z. B. „Systemhaus Bereitschaft“). Reihenfolge = Anrufreihenfolge auf der Karte,
   per Pfeiltasten hoch/runter. Ein Kontakt kann als Hauptkontakt markiert werden.
3. Reiter **Systeme**: kritische Systeme mit Kritikalität (hoch/mittel/niedrig), Standort,
   Abhängigkeiten, Wiederanlaufschritten (eine Zeile je Schritt), RTO/RPO, Sicherungsort.
   Reihenfolge = Wiederanlauf-Reihenfolge.
4. Reiter **Szenarien**: „Standard-Szenarien einfügen“ legt Ransomware, Stromausfall,
   Internetausfall und Datenverlust mit praxistauglichen Sofortmaßnahmen an; danach je Kunde
   anpassen oder eigene Szenarien (Hardwaredefekt, Sonstiges) ergänzen.
5. Reiter **Handbuch**: Version, „Gültig bis“, „Freigegeben durch“, letzte Prüfung („Heute
   geprüft“), Aufbewahrungsort der gedruckten Fassung, Einleitung für das Deckblatt. Die
   Vollständigkeits-Prüfliste zeigt, was noch fehlt.
6. „Notfallkarte drucken“ bzw. „Handbuch drucken“ öffnet die Druckansicht; dort „Drucken“ oder
   Strg+P. Die Karte gibt es als A4 (eine Seite) und DIN lang (Vorderseite Schritte,
   Rückseite Anrufliste — doppelseitig drucken).

## Funktionen

- **Kundenliste** mit Vollständigkeit in Prozent und Wort („vollständig“/„lückenhaft“), letzter
  Prüfung und „Gültig bis“.
- **Vollständigkeits-Prüfliste** (acht Punkte): mindestens zwei Kontakte; ein Bereitschaftskontakt;
  mindestens ein System mit Kritikalität „hoch“ und Wiederanlaufschritten; Szenarien Ransomware,
  Stromausfall und Internetausfall vorhanden; „Gültig bis“ in der Zukunft; „Freigegeben durch“
  gesetzt.
- **Änderungsprotokoll**: jeder Speichervorgang schreibt eine Zeile mit Person (aus dem
  Authentik-Namen) und Zusammenfassung („Kontakt „Hotline“ geändert“). Erscheint im Handbuch als
  Anhang (letzte 50 Einträge) und im Reiter Handbuch (letzte 200).
- **Notfallkarte**: fünf feste Verhaltensschritte („Ruhe bewahren“, „Vom Netz trennen, nicht
  ausschalten“, „Sofort anrufen“, „Festhalten“, „Kein Lösegeld“), Anrufliste mit großen
  Telefonnummern, Fußzeile mit Version/Stand/Gültig bis. Im Druck schwarz auf weiß, Rot nur
  für „Sofort anrufen“ — unabhängig vom gewählten Bildschirm-Thema.
- **Handbuch**: Deckblatt, statisches Inhaltsverzeichnis, Kontakte, Systeme mit Wiederanlaufplan
  (Übersichtstabelle plus Detailblock je System), Szenarien (Sofortmaßnahmen, „Auf keinen
  Fall“, Eskalation), Anhang Änderungsprotokoll.
- **Demo-Daten**: `node seed-demo.js` (siehe unten).

### API (alle Pfade hinter der Internal-Auth-Sperre)

| Pfad | Zweck |
| --- | --- |
| `GET/POST /api/customers`, `GET/PUT/DELETE /api/customers/:id` | Kunden (DELETE nur Admin) |
| `…/:id/contacts`, `…/:id/systems`, `…/:id/scenarios` (GET/POST, PUT/DELETE mit `/:cid`) | Kontakte, Systeme, Szenarien |
| `PATCH …/:id/{contacts,systems,scenarios}/order` `{ ids: [...] }` | Reihenfolge; die Liste muss genau die vorhandenen Einträge enthalten |
| `POST …/:id/scenarios/from-template` | fehlende Standard-Szenarien anlegen (idempotent) |
| `GET/PUT …/:id/handbook-meta` | Version, Gültig bis, Freigabe, letzte Prüfung, Aufbewahrung, Einleitung |
| `GET …/:id/handbook` | alles zusammen für den Druck |
| `GET …/:id/revisions`, `GET …/:id/completeness` | Protokoll, Prüfliste |
| `GET /api/kinds`, `GET /api/me` | Konstanten für die Oberfläche, aktueller Benutzer |

Untereinträge (Kontakt, System, Szenario) werden immer zusammen mit dem Kunden aus der URL
geladen — ein Eintrag von Kunde A ist über die URL von Kunde B nicht erreichbar (404). Jede
Änderung und ihre Protokollzeile werden in einer Transaktion geschrieben. Unbekannte `/api/*`-
Pfade antworten mit JSON-404, kaputtes JSON mit 400 `{ error: "Ungültige Anfrage" }`.

## Öffentliche Pfade

Keine. Einzig `/healthz` (Docker-Healthcheck, nur im Container-Netz) antwortet ohne
`X-Internal-Auth`; es gibt nichts außer „ok“ preis.

## Umgebungsvariablen

| Variable | Pflicht | Bedeutung |
| --- | --- | --- |
| `INTERNAL_SECRET` | Pflicht | Geheimnis, das Caddy als `X-Internal-Auth` mitschickt; leer = alles 403 |
| `EMERGENCY_DATA_DIR` | optional | Datenverzeichnis, Vorgabe `/data` |
| `DOMAIN` | optional | Basisdomain, Vorgabe `localhost` |
| `BRAND_NAME` | optional | Name des Systemhauses, erscheint als „Erstellt von …“ auf Karte und Deckblatt; Vorgabe `DOMAIN` |
| `PORT` | optional | nur lokale Entwicklung, Vorgabe 3000 |

Kein E-Mail-Versand, keine externen Dienste.

## Datenhaltung und Backup

SQLite (`better-sqlite3`, WAL, Fremdschlüssel an) in `EMERGENCY_DATA_DIR`, Datei
`emergency.sqlite` (+ `-wal`/`-shm`). Docker-Volume `emergency_data` → `/data`. Tabellen:
`customers`, `contacts`, `systems`, `scenarios`, `handbook_meta`, `revisions`, `schema_version`.
Löschen eines Kunden entfernt per `ON DELETE CASCADE` alles darunter. Für das Backup reicht
das Volume; ein konsistenter Stand entsteht mit `sqlite3 emergency.sqlite ".backup …"` oder bei
gestopptem Container.

Die Daten enthalten Namen, Telefonnummern und E-Mail-Adressen von Ansprechpartnern sowie
Standort- und Systembeschreibungen der Kunden — entsprechend schützenswert; keine Passwörter
oder Zugangsdaten vorgesehen (dafür gibt es das Passwort-Tresor-Feld im Wiederanlauf nur als
Verweis, nie als Wert).

## Demo-Daten

`node seed-demo.js [--dry-run] [--help]` (im Container: `docker compose exec emergency node
seed-demo.js`). Legt drei fiktive Kunden an, erkannt am Namen, idempotent:

- **Musterbau GmbH** (Ulm) — vollständig: 5 Kontakte, 7 Systeme, 5 Szenarien, freigegeben, gültig
  bis in einem Jahr → 100 %.
- **Zahnarztpraxis Dr. Beispiel** (Augsburg) — 3 Kontakte, 2 Systeme, 2 Szenarien, keine
  Freigabe → 63 %.
- **Kanzlei Muster & Partner** (Stuttgart) — nur 2 Kontakte → 25 %.

Alle Telefonnummern sind erfunden (0800-/0731-/0821-/0711-Muster), Domains `.example`.

## Grenzen / nicht enthalten

- Keine PDF-Erzeugung auf dem Server; der Druck läuft über den Browser (Strg+P, „Als PDF
  speichern“). Seitenformat kommt aus `@page` (A4 bzw. 99 × 210 mm für DIN lang).
- Die DIN-lang-Karte ist zweiseitig (Vorder-/Rückseite); bei sehr vielen Kontakten läuft die
  Rückseite weiter. Die A4-Karte bleibt bis acht Kontakte (jeweils mit Alternativnummer und
  Erreichbarkeit) eine Seite; ab dem neunten Kontakt läuft sie auf eine zweite Seite.
- Kein Versand an den Kunden, keine Freigabe-Workflows, keine Erinnerung bei ablaufendem
  „Gültig bis“ (die Kundenliste zeigt es, mehr nicht).
- Keine Verknüpfung mit Kunden anderer Module; Kunden werden hier separat gepflegt.
- Kein Import/Export außer über die JSON-API.
