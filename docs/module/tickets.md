# tickets — Service Desk mit Zeiterfassung, Verträgen und Leistungsnachweis

## Zweck

tickets nimmt Störungen und Anfragen der Kunden eines Systemhauses als Tickets auf und
bearbeitet sie mit Reaktions- und Lösungsfristen (SLA). Zu jedem Ticket wird Arbeitszeit erfasst,
die gegen Wartungsverträge mit Stundenkontingent läuft. Daraus entsteht je Kunde und Zeitraum ein
Leistungsnachweis als Tabelle, CSV, PDF, Rechnungsexport oder Druckansicht — die Grundfunktionen
von Autotask oder HaloPSA, zugeschnitten auf kleine Systemhäuser. Dazu ein Board, Massenaktionen,
Wartungspläne, eine Stoppuhr, Berichte und ein Statuslink für den Melder.

## Für wen

- **Techniker und Disponenten** legen Tickets an, weisen sie zu, kommentieren, erfassen Zeit.
- **Geschäftsführung / Abrechnung** liest Kontingentstände und zieht den Leistungsnachweis.
- **Kunden** melden Störungen ohne Konto über ein Meldeformular mit geheimem Link und verfolgen
  den Stand über einen Statuslink, den sie mit der Eingangsbestätigung bekommen.

Alle angemeldeten Nutzer der Gruppe `tool-tickets` (und Superuser) dürfen Tickets, Kunden und
Verträge anlegen und bearbeiten, Tags vergeben, Checklisten führen und Dateien anhängen. Nur
Mitglieder der Gruppe `admins` dürfen Kunden und Verträge löschen und die Verwaltungsseiten in den
Einstellungen öffnen (Kategorien/Gruppen/Tags/Vorlagen, Wartungspläne, Automatisierungsregeln,
Einstellungen mit SLA-Standard/E-Mail-Konto/Signatur); Zeiteinträge und Anhänge löscht oder ändert
nur der Ersteller oder ein Admin. Fein einstellbar über Rollen (`stammdaten.verwalten`,
`wartungsplaene.verwalten`, `automatisierungen.verwalten`, `einstellungen.verwalten` …) statt nur
über die Gruppe `admins` (`lib/permissions.js`, Katalog in `lib/stack-perms.js`).

Kunden kommen aus dem zentralen Kundenstamm (App `customers`) — tickets hält davon einen lokalen
Zwischenspeicher (Cache), damit Tickets, Verträge und Zeiteinträge auch dann funktionieren, wenn
der Kundenstamm gerade nicht erreichbar ist. Näheres im Abschnitt „Kundenstamm“ unten.

## Erste Schritte

1. **Kunden** → „Kunde anlegen“ (nur der Name geht an den Kundenstamm; Ansprechpartner-E-Mail und
   Notizen bleiben App-eigene, lokale Felder).
2. **Serviceverträge** → „Vertrag anlegen“: Art (Stundenpaket, Flatrate, Einzelabrechnung), Periode
   (Monat, Quartal, Jahr, einmalig), Periodenbeginn, optional Ablaufdatum, Stundensatz und
   eigene SLA-Stunden je Priorität. Leere SLA-Felder übernehmen den Standard.
3. **Tickets** → „Ticket anlegen“. Der erste aktive Vertrag des Kunden wird automatisch zugeordnet
   (oder im Dialog gewählt) und bestimmt die Fristen.
4. Im Ticket: Status-Knöpfe, Zuständigkeit, Priorität, Tags, Checkliste, Anhänge, Verknüpfungen,
   Kommentar (öffentlich = zählt als erste Reaktion, intern = Notiz, wahlweise „An Melder
   senden“), „Zeit erfassen“ (Minuten, abrechenbar, Beschreibung, Datum), „Zeit messen“
   (Stoppuhr) und „Beobachten“.
5. **Board** → dieselben Tickets nach Status sortiert; verschieben mit Maus, Tastatur oder Menü.
6. **Kunden** → „Meldeformular“ → „Aktivieren“ und den Link (maskiert, Auge, Kopieren) an den
   Kunden geben. Den Statuslink je Ticket bekommt der Melder automatisch mit der Bestätigungsmail.
7. **Leistungsnachweis** → Kunde und Zeitraum wählen → Anzeigen, CSV, PDF, Rechnungsexport,
   Drucken.
8. **Berichte** → Zeitraum wählen → Tickets je Kunde und Monat, Durchlaufzeit, SLA-Quote,
   Auslastung, Top-Kategorien, jede Tabelle einzeln als CSV.
9. **Seitenleiste links** (Tickets-Leiste, 2026-09-30; gemeinsamer Motor `shared/work-shell.js` mit doku) → das
   Mehr-Menü des Moduls gibt es nicht mehr. Die Leiste sagt „wo“: **Mir zugewiesen · Meine Gruppen · Alle Tickets ·
   Nicht zugewiesen · SLA gerissen** (je mit Zahl; dieselbe Quelle und derselbe Kundenfilter wie die Liste,
   `/api/dashboard?counts=1`, höchstens einmal je 30 s und nach eigenen Änderungen; neutral grau, nur „SLA gerissen“
   > 0 rot mit ✕), dann **Projekte · Angebote · Serviceverträge · Auswertung** (je Recht) und unten **Einstellungen**.
   Dazu die Gruppen **Ansichten** (eingebaute und eigene gespeicherte Ansichten, nur wenn `sidebarViewItems()` aus
   `saved-views.js` sie liefert), **Favoriten** (Tickets mit Stern, Stern im Kopf der Akte, `ticket:<id>`) und
   **Zuletzt besucht** (die zehn zuletzt geöffneten Tickets, gespeichert werden bis zu 50; es zählen nur
   sichtbare). Einklappbar (bis 1319 px ohne eigene Wahl eingeklappt; eingeklappt sind die Gruppenköpfe Symbolknöpfe, ein
   Klick klappt die Leiste aus und öffnet die Gruppe), unter 900 px eine Schublade. Zustand, Favoriten und Verlauf liegen je Benutzer auf dem Server
   (Migration 46: `user_favorites`, `user_recent`, `user_prefs`; `lib/user-nav.js`: `GET/POST /api/me/favorites`,
   `DELETE /api/me/favorites/ticket/:id`, `GET/POST /api/me/recent`, `GET/PUT /api/me/prefs/:key` mit
   `work-side-collapsed` und `ticket-table-columns`, JSON bis 4 KB; Gelöschtes, Papierkorb und nicht sichtbare
   Tickets fehlen, auch Lesende dürfen Stern und Verlauf setzen).
   Die Reiter unter dem Kopf sagen „wie“: **Liste · Board · Planung** (nehmen den Query-Teil der Auswahl mit; Kopf =
   Name des Umfangs, Statuszeile „Heute geplant · Heute erfasst“ mit denselben Zielen wie die früheren Kacheln) und in
   der **Auswertung** **Abrechnung · Leistungsnachweis · Berichte · Monatsberichte** (Recht je Reiter; der
   Rechnungs-Export ist ein Knopf im Kopf des Leistungsnachweises, Adresse `#/report?export=invoice`). Die
   **Einstellungen** haben links eine Unternavigation (`.side-nav`): **Allgemein** (Einstellungen, E-Mail-Eingang,
   Telefonie, API & Webhooks), **Abläufe** (Automationen, Wartungspläne), **Stammdaten** (Kategorien/Gruppen/
   Tags/Vorlagen, Zeitarten, Textbausteine, Kunden-Meldeformulare) und „Papierkorb ↗“ im Kundenstamm. Jede Seite hat
   ihre alte Adresse behalten. Der Kopf jeder Ansicht ist `setHeader({ crumbs, title, icon, stripe, fav, quick,
   intro, status, actions, menuHtml, tabs })` in `public/app.js` (kompakte Form `.view-header.page-head`,
   `shared/tokens.css` 11.2); Logik der Leiste in `public/work-shell-map.js`.

Start ist die Ticketliste. Die frühere Kennzahlen-Leiste ist in die Seitenleiste (Zahlen an den Einträgen) und die
Statuszeile des Kopfes (**Heute geplant** → `#/planung?umfang=alle`, **Heute erfasst** →
`?umfang=alle&timeDay=<heute>&timeAuthor=me`, derselbe Filter wie der Chip „Tätigkeit am“ unter „Weitere Filter“)
umgezogen; „N bald fällig“ steht im Hinweistext von „SLA gerissen“. Der Umfang (`?umfang=mir|gruppen|alle`, Vorgabe
„mir“) ist der Eintrag der Leiste — „Meine Gruppen“ sind die Gruppen, in denen der Angemeldete Mitglied ist (siehe
„Gruppenmitglieder“ unten); ohne Mitgliedschaft zeigt die Ansicht einen Hinweis mit Link zur Gruppenpflege statt einer
leeren Liste.

### Ansichten und Adressen

Liste, Board und Planung sind **Ansichten derselben Auswahl**: die Reiter **Liste · Board · Planung** unter dem Kopf
wechseln zwischen ihnen und nehmen Umfang/Filter dabei mit. Unter 640 px wird die Ticketliste zur Kartenliste (Nr., Titel,
Kunde, Status, Priorität, SLA-Rest — die übrigen Spalten sind dort ausgeblendet).

| Adresse | Ansicht |
|---|---|
| `#/tickets` (leer) | Liste, Umfang „mir“ (Startumleitung) |
| `#/tickets?umfang=mir\|gruppen\|alle` | Liste mit dem gewählten Umfang |
| `#/tickets/12` | Ticketakte |
| `#/new?customer=&title=&source=` | Anlegen-Formular mit vorbelegten Feldern (s. u.) |
| `#/board` | Board (Kanban), derselbe Umfang |
| `#/planung` | Planung (Wochenansicht je Techniker/Gruppe), derselbe Umfang |
| `#/planung?wartungen=1` | Planung mit eingeblendeten Wartungen (Ebene, ersetzt die frühere Kalenderseite) |
| `#/planung?ansicht=monat` | Planung als Monatsraster statt Wochentabelle (F5, kombinierbar mit `wartungen=1`/`umfang=`) |
| `#/wartungsplaene?plan=<id>` | Wartungspläne, öffnet direkt den Bearbeiten-Dialog dieses Plans (F5) |
| `#/contracts` | Serviceverträge |
| `#/customers` | Kunden-Meldeformulare |
| `#/report` | Leistungsnachweis |
| `#/stats` | Berichte |
| `#/admin` | Einstellungen (nur Administratoren) |

Alte Adressen leiten billig um statt auf eine Fehlerseite zu laufen: `#/overview` und ein leerer
Aufruf → `#/tickets?umfang=mir`; `#/tickets?view=mine` → `?umfang=mir`;
`#/tickets?view=unassigned` → `?umfang=alle&unassigned=1`; `#/kalender` (auch mit `?customer=…`)
→ `#/planung?wartungen=1`, Query bleibt erhalten; `#/verwaltung` → `#/report` (`PAGE_ALIASES`,
unverändert). `#/customers`, `#/report`, `#/stats` und `#/admin` bleiben ohnehin gültig — sie sind
jetzt reguläre, direkte Adressen, kein Sammelreiter mit Pillen mehr dahinter.

**Kundenparameter**: jede Ansicht mit Kundenbezug akzeptiert `?customer=` — sowohl im Hash
(`#/tickets?customer=…`) als auch vor dem Rautezeichen (`/?customer=…`, so hängt die App-Shell ihn
an). Als Wert gilt die **zentrale Kundenkennung (uuid)** aus dem Kundenstamm; eine reine Zahl wird
weiterhin als lokale Kennung verstanden (Kompatibilität mit alten Links). Eine uuid, zu der es hier
keinen Kunden gibt, setzt keinen Filter statt einen falschen. Wechselt der Kunde in der App-Shell
(Ereignis `stack:customer`), zieht die Liste mit — steht schon derselbe Kunde im Filter, passiert
nichts.

**`#/new`** öffnet das Anlegen-Formular vorbelegt: `customer=<uuid|id>` setzt den Kunden,
`title=<Text>` den Titel, `source=<monitoring|manual|…>` zeigt eine Herkunftszeile an und setzt bei
`monitoring` die Kategorie „Störung“. Angelegt wird das Ticket erst beim Absenden, mit den Rechten
des angemeldeten Nutzers — eine andere App kann darüber also kein Ticket erzeugen, nur eines
vorschlagen. Die Spalte `source` des Tickets bleibt dabei `intern`; sie beschreibt, wie das Ticket
technisch entstand (Oberfläche, Formular, E-Mail, Wartungsplan), nicht, wer den Link geschickt hat.

Die Glocke in der Kopfzeile sammelt Benachrichtigungen zu beobachteten Tickets — seit Re-Audit R4
(Paket `shell-ux`) ist das die Shell-Glocke (Posteingang), nicht mehr eine eigene zweite Glocke:
`#notif-btn`/`.notif-dropdown` sind entfernt, Zuweisung/Kundenantwort/Kommentar laufen über
`settings` `/api/internal/notify` (Kanal „In-App") in denselben Posteingang.

### Filter, gespeicherte Ansichten, Spalten

Sichtbar in der Leiste stehen **Status, Kunde, Zuständig und Suche**. „Weitere Filter“ klappt ein
Panel mit **Priorität, Tag, Kategorie, Vertrag, Quelle, Zeitraum (angelegt ab/bis), Sortierung und
Richtung** auf; jeder gesetzte weitere Filter erscheint darunter als entfernbarer Chip.
„Zurücksetzen“ räumt alles ab.

Im Auswahlfeld „Ansicht“ stehen die **eingebauten Ansichten** (`mine`/`unassigned` gehen seit
Navigation Welle 3 im Umfang-Umschalter und der Kennzahlen-Leiste auf, siehe oben):

| Ansicht | Filter |
|---|---|
| SLA in Gefahr | mindestens eine Frist bald fällig oder verletzt |
| Wartet auf Kunde > 3 Tage | Status „Wartet auf Kunde“, seither mindestens 3 Tage |
| Heute fällig | offen, Fälligkeitsdatum heute |
| Gelöst, nicht abgerechnet | gelöst und mit abrechenbarer Zeit daran |
| Werkstatt | offen, Gruppe „Werkstatt“ (nur, wenn diese Gruppe gepflegt ist) |

„Ansicht speichern“ legt eine eigene Ansicht (Name + aktueller Filter) an. Gespeichert wird in den
Console-Prefs (`PUT /api/console/prefs`, Feld `savedFilters.tickets`); gibt es die Console-API auf
diesem Host nicht, fällt die Ansicht auf den lokalen Browserspeicher zurück und sagt das auch
(„nur in diesem Browser gespeichert“).

„Spalten & Dichte“ blendet optionale Spalten ein und aus (Nr., Titel und Status bleiben immer
sichtbar) und schaltet zwischen komfortabler und kompakter Zeilenhöhe. Beides gilt je Browser.

### Ticketakte

Der Kopf trägt Nummer, Titel, Status und Priorität, darunter die vier Kernangaben **Kunde
(verlinkt in die Kundenakte), Gerät, Vertrag mit Restkontingent und SLA-Rest**. Aktionen sind nach
Gewicht gestaffelt:

- **primär**: „Lösen“ — erscheint, solange das Ticket offen ist;
- **sekundär**: Zeit messen, Beobachten, Bearbeiten;
- **kritisch**: „⋯“-Menü mit „Aus Ticket dokumentieren“ (öffnet `know` mit vorbelegtem Titel,
  Kunde und Ticketnummer), „Runbook empfehlen“ (öffnet `runbooks` mit dem Kunden) und — hinter
  einer Trennlinie — „Zusammenführen …“.

Statuswechsel, Zuständigkeit und Priorität werden sofort gespeichert; eine Anzeige am Status-Kasten
sagt „Speichert …“ bzw. „Gespeichert hh:mm“. Ein nicht abgeschickter Kommentar wird je Ticket im
Browser gesichert und beim nächsten Öffnen mit Hinweis wiederhergestellt („Entwurf verwerfen“
räumt ihn weg). Der Verlauf lässt sich auf **Technische Aktivität** (Status, Zeit, Zuweisung,
Verknüpfungen, interne Notizen) oder **Kundenkommunikation** (Kommentare an den Melder, E-Mails)
einschränken. Die Karte „Passendes Wissen“ zeigt Vorschläge aus `know`.

**Zusammenführen** zeigt eine Vorschau, sobald die Zielnummer steht (wie viele Kommentare,
Zeiteinträge, Minuten, Anhänge, Tags und Beobachter wandern, und ob der Kunde wechselt), und danach
eine Bestätigung, die Objekt und Auswirkung benennt. **Massenaktionen** nennen vor der Ausführung
die Zahl der betroffenen Tickets und die genaue Änderung; mehr als 200 Tickets auf einmal lehnt der
Server ab. **Eine gelöschte Zeitbuchung** verlangt eine Bestätigung mit Minuten, Tag und
Mitarbeiter und steht danach im Verlauf des Tickets (`time_deleted`); ebenso das Anlegen
(`time_added`). Änderungen, die über den Assistenten bestätigt wurden, tragen einen eigenen
Verlaufseintrag.

## Funktionen

### Kundenstamm
- tickets ist eine „App mit eigener Kundentabelle“ (Variante A der Kundenstamm-Integration):
  `customers` bleibt die alleinige Quelle für Name, Kundennummer und Status; tickets' Tabelle
  `customers` ist nur noch ein Cache mit den Zusatzspalten `central_id`, `number`, `active`,
  `central_version` (additiv, `lib/db.js`-Migration Version 3) und behält daneben ihre eigenen
  Felder `contact_name`, `contact_email`, `notes`, `form_token`/`form_enabled` — die bleiben lokal
  (siehe „Grenzen“).
- **Lesen**: lokal, aus dem Cache — tickets läuft also weiter, wenn `customers` gerade steht. Vor
  jeder Kundenliste wird nachgezogen, wenn der letzte Abgleich älter als 30 s ist (alle 60 s
  sowieso automatisch im Hintergrund).
- **Schreiben** (anlegen, umbenennen, deaktivieren) geht immer zuerst über den Kundenstamm; erst
  danach die lokale Zeile. Ist `customers` nicht erreichbar, antwortet tickets mit 503 statt
  einen stillen lokalen Kunden anzulegen. Eine Namensdublette im Kundenstamm ergibt 409.
  „Deaktivieren“ ist seither ein Soft-Delete (die Zeile bleibt mit ihren Verträgen erhalten,
  `active` wird 0) statt eines harten Löschens — weiterhin nur ohne offene Tickets und nur als
  Administrator.
- **Ohne `CUSTOMERS_INTERNAL_SECRET`** ist der Abgleich komplett aus (eine Warnung im Log beim
  Start): Kunden anlegen/umbenennen/deaktivieren läuft dann rein lokal wie vor der Anbindung —
  so bleiben lokale Entwicklung und die bestehenden Tests ohne den Kundenstamm-Dienst lauffähig.
- **Übernahme (Adoption)** beim Start: lokale Kunden ohne `central_id` (Alt-Daten, Demo-Seed)
  werden dem Kundenstamm über den normalisierten Namen zugeordnet oder dort neu angelegt —
  idempotent, additiv, löscht nie etwas.
- **Auswahlfelder** (Ticket/Vertrag anlegen, Filter, Leistungsnachweis) zeigen Kundennummer vor
  dem Namen und blenden deaktivierte Kunden aus — außer es ist gerade der an einem bestehenden
  Datensatz eingetragene Wert, der bleibt sichtbar. Die Kundenliste zeigt deaktivierte Kunden mit
  dem Wort „inaktiv“ und einem eigenen Filter „Inaktive einblenden“.
- **Sammelkunde „Unzugeordnet“**: bleibt in tickets ein normaler, benutzbarer Kunde (der
  E-Mail-Eingang braucht ihn als Ziel für nicht zuordenbare Mails). Im Kundenstamm bekommt er nach
  der Übernahme den Status „inaktiv“ gesetzt, damit er in den Auswahlfeldern anderer Apps nicht
  auftaucht (`lib/db.js`, `deactivateUnassignedCentrally()`).
- **E-Mail-Zuordnung** (`lib/customer-lookup.js`) fragt seit der Anbindung zuerst den Kundenstamm
  (`GET /api/internal/lookup?email=`, kennt auch dort gepflegte Ansprechpartner-Adressen; ein noch
  nie gepullter Treffer wird einmal nachgezogen) und fällt erst danach auf die lokale Suche
  zurück (Kontakt-E-Mail → Ticket-Historie → eindeutige Firmendomain), unverändert falls kein
  Secret gesetzt oder der Kundenstamm nicht erreichbar ist.
- **Interne Endpunkte für die Operations Console** (`lib/console.js`). Alle drei prüfen
  ausschließlich `CUSTOMERS_INTERNAL_SECRET` (nicht `INTERNAL_SECRET`) in einer eigenen, früh
  registrierten Route und antworten einheitlich **404** — bei falschem oder fehlendem Header, bei
  unbekannter `central_id` und wenn das Secret gar nicht gesetzt ist. Nie 403, nie eine
  unterscheidbare Fehlermeldung. `X-Authentik-*`-Header werden dort **nicht** ausgewertet. Reicht
  der Kundenstamm den Aufrufer per `X-Console-Actor`/`X-Console-Groups` durch, wird das nur
  protokolliert: tickets hat keine feinere Sichtbarkeit als „darf die App sehen“.
  - `GET /api/internal/customers/:centralId/summary` → Elemente mit `kind`, **in dieser
    Reihenfolge**: die drei Zähler „Offene Tickets“, „Tickets gesamt“, „Aktive Verträge“
    (`count`), danach bis zu drei offene Tickets einzeln (`ticket`, Status als Wort, `severity`
    bei verletzter oder bald fälliger Frist), zuletzt jeder aktive Vertrag mit Restkontingent
    (`contract`). Die Reihenfolge ist Absicht: das Cockpit kappt die Kachel bei acht Elementen,
    und die Zähler sind ihre Kernaussage.
  - `GET /api/internal/attention` → offene Tickets, die Aufmerksamkeit brauchen, höchstens ein
    Element je Ticket (die dringlichste zutreffende Regel gewinnt): SLA verletzt = `critical`;
    SLA-Frist in unter zwei Stunden = `warning`; seit über einer Stunde niemandem zugewiesen =
    `warning`; Fälligkeitsdatum überschritten = `warning`; wartet seit über drei Tagen auf den
    Kunden = `info`; heute fällig = `info`.
    `owner` ist der **Benutzername** des Zuständigen (oder `null`) — die Console filtert „Meine
    Arbeit“ damit gegen `X-Authentik-Username`; der Anzeigename steht daneben in `ownerName`.
    `action` ist „Ticket öffnen“.
  - `GET /api/internal/search?q=&limit=` → Tickets (Nummer, Titel, Melder; `type: "ticket"`) und
    Verträge (`type: "contract"`), ab zwei Zeichen, höchstens 20 Treffer. `%` und `_` aus der
    Eingabe sind maskiert und wirken nicht als Platzhalter.
  - In keiner dieser Antworten stehen Beschreibungstexte, Melder-Adressen, Kommentare oder
    Anhänge — nur, was auf einer Ticketliste ohnehin sichtbar ist.
  - **Alle URLs sind absolut** (`PUBLIC_BASE_URL`) und tragen `?customer=<centralId>` als uuid;
    Kunden ohne zentrale Kennung bekommen keinen Parameter statt einer lokalen Zahl.
- Link „Im Kundenstamm öffnen“ im Bearbeiten-Dialog eines Kunden (sobald er eine `central_id`
  hat) führt zur Kundenakte in `customers`.

### Papierkorb: gelöschte Kunden verschwinden überall
Was im Kundenstamm gelöscht wird, ist hier sofort weg — auch während der 30 Tage, die es dort im
Papierkorb liegt (`active = 0`), und erst recht danach (endgültiges Löschen).

- **Ausgeblendet** sind alle Datensätze eines Kunden mit `active = 0`: Tickets (Liste, Board,
  Planung, Kennzahlen-Leiste), Verträge, Zeiteinträge, Wartungspläne, Berichte, die Glocke und die
  Auswahlfelder. Der Kunde selbst zählt in jeder Kachel als 0.
- **Ein zentraler Helfer** statt verstreuter Bedingungen: `lib/visibility.js` liefert das
  SQL-Fragment `activeCustomerSql(<Spalte>)` und die Prüffunktion `guardCustomer()`. Jede
  gefilterte Abfrage baut dasselbe Fragment ein.
- **Direktaufruf per Kennung** (`GET /api/tickets/:id`, `GET /api/contracts/:id`, der
  Leistungsnachweis) antwortet mit **404 „Kunde im Papierkorb“** — nicht 403: für den Aufrufer ist
  der Datensatz schlicht nicht mehr da, und die Meldung sagt, warum. Neue Tickets, Verträge oder
  Wartungspläne lassen sich für so einen Kunden nicht mehr anlegen.
- **Hintergrundjobs**: Wartungspläne eines Kunden im Papierkorb laufen nicht mehr, und
  Automatisierungsregeln greifen auf seinen Tickets nicht. Eine E-Mail, deren Absender zu einem
  Kunden im Papierkorb gehört (oder die auf eines seiner Tickets antwortet), landet beim
  Sammelkunden „Unzugeordnet“ statt den gelöschten Kunden stillschweigend weiterzuführen.
- **Öffentliche Seiten** (`/f/<token>`, `/t/<token>` und ihre API-Pfade) antworten mit 404.
- **Der Kunden-Reiter** zeigt ihn weiterhin unter „Inaktive einblenden (n im Papierkorb)“ mit dem
  Wort **„im Papierkorb“** und dem Hinweis „Daten ausgeblendet · im Kundenstamm wiederherstellen“
  samt Link dorthin. **Wiederhergestellt wird ausschließlich im Kundenstamm**; sobald `active`
  dort wieder 1 ist, ist hier alles unverändert zurück — es wird nichts gelöscht und nichts
  umgeschrieben.
- **Endgültiges Löschen** macht der Pull: liefert der Kundenstamm einen Kunden mit `purgedAt`,
  löscht `adapter.purge()` in einer Transaktion alle Zeilen der `refs`-Tabellen und danach den
  Kunden. `refs` ist vollständig — jede Tabelle mit einer `customer_id` steht drin:
  **`tickets`, `contracts`, `time_entries`, `recurring_tickets`** (ein Test liest die
  Spaltenlisten aus `sqlite_master` und vergleicht sie damit). Alle Kindtabellen ohne eigene
  `customer_id` (`ticket_comments`, `ticket_events`, `ticket_tags`, `ticket_checklist`,
  `attachments`, `ticket_watchers`, `notifications`, `ticket_links`, `time_timers`,
  `automation_runs`) hängen mit `ON DELETE CASCADE` an `tickets` und gehen dabei mit;
  `mail_messages` hängt mit `ON DELETE SET NULL` daran und behält nur noch die Message-ID zur
  Dublettenerkennung. Die **Anhangdateien** auf der Platte räumt eine Hülle um den Adapter in
  `server.js` mit weg (`lib/customers-sync.js` bleibt byteidentisch unangetastet).

### Tickets
- Fortlaufende Nummer ab **T-1001**. Status `neu` → `offen` → `wartet_kunde` → `geloest` →
  `geschlossen`; jeder Wechsel, jede Zuweisung und jede Prioritätsänderung landet im Verlauf.
- Erste Zuweisung eines neuen Tickets setzt es automatisch auf `offen`.
- `geloest` setzt `resolved_at`, `geschlossen` zusätzlich `closed_at`; Wiedereröffnen löscht beide.
- **Kundenantwort** (Mail-Eingang, Statuslink, Kundenportal) läuft an EINER Stelle,
  `onCustomerReply()` in `server.js`, über `setStatus()` (Tiefe-Audit A3 Paket 4):
  `wartet_kunde` → `offen`, `geloest` → `offen`; `geschlossen` → wieder `offen`, solange das
  Schließen höchstens N Tage zurückliegt (Einstellungen, „Kundenantwort auf erledigte Tickets",
  Schlüssel `reopen_window_days`, Vorgabe 14, 0 = immer), sonst ein **Folgevorgang**
  („Folgevorgang zu T-…", Verknüpfung `bezug`, Quelle nach Kanal, gleicher Kunde/Vertrag/Zuständiger,
  Ereignis `folgevorgang` an beiden Tickets); die Antwort und ihre Anhänge hängen dann am
  Folgevorgang. Beim Wiedereröffnen eines erledigten Tickets läuft die **Lösungsfrist ab jetzt neu**
  (Ereignis `sla_reset`, die alte Verletzung bleibt im Verlauf); hatte das Ticket keine erste
  Reaktion, gilt die Lösung als Reaktion. Eine Kundenantwort ist sonst keine Reaktion im SLA-Sinn.
- Liste mit Filtern (Status, Kunde, Zuständig, Priorität, **Tag**, Volltext oder Nummer),
  Sortierung und Seiten zu 50 Einträgen.
- Quelle je Ticket: `intern`, `formular` oder `email`.
- Am Ticket hängen außerdem: **Tags** (Etiketten mit Farbe), eine **Checkliste**, **Anhänge**,
  **Beobachter**, **Verknüpfungen** zu anderen Tickets und optional ein **Gerät** aus der
  IT-Dokumentation.
- Quelle `wartungsplan` kommt dazu, sobald Wartungspläne benutzt werden (siehe unten).
- „Bearbeiten“ kann Kunde und Vertrag wechseln; SLA-Fristen werden aus dem neuen Vertrag ab der
  ursprünglichen Anlagezeit neu berechnet, und die Zeiteinträge des Tickets wandern mit (sonst
  zählten sie beim alten Kunden im Leistungsnachweis und Kontingent weiter).
- Einzeilige Felder (Titel, Betreff, Namen, Kategorie) werden beim Speichern von Zeilenumbrüchen
  und Steuerzeichen bereinigt; die Beschreibung bleibt mehrzeilig.

### Board (Kanban)
- Eigener Reiter „Board“: eine Spalte je Status mit Zähler, Karten mit Nummer, Titel, Kunde,
  Priorität **als Wort**, Zuständigem, SLA-Rest und Tags. Dieselben Filter wie die Liste (Kunde,
  Zuständig, Priorität, Tag, Volltext).
- Verschieben auf drei Wegen, alle mit demselben Ergebnis (Statuswechsel mit Verlaufseintrag):
  1. **Maus**: Karte in eine andere Spalte ziehen.
  2. **Tastatur**: Karte mit Tab ansteuern, mit **Pfeil links/rechts** die Zielspalte wählen
     (die Karte sagt dann als Text, wohin Enter verschiebt), mit **Enter** verschieben, mit
     **Escape** abbrechen. Enter ohne vorherige Pfeiltaste öffnet das Ticket.
  3. **Menü** „Verschieben nach …“ auf jeder Karte — ein Dialog mit Auswahlliste.
- Je Spalte werden höchstens 50 Karten gezeigt; der Zähler nennt trotzdem die volle Zahl, und
  unter der Spalte steht „erste 50 von N angezeigt“.

### Massenaktionen
- In der Ticketliste hat jede Zeile ein Auswahlkästchen (24 px), im Kopf eines für „alle auf
  dieser Seite“. Sobald etwas ausgewählt ist, erscheint die Aktionsleiste mit der Zahl im
  Klartext.
- Änderbar in einem Zug: **Status**, **Zuständiger** (auch „niemand“), **Priorität**, **Tag
  hinzufügen**, **Tag entfernen**, **Kunde**. Leere Felder bedeuten „nicht ändern“.
- Ein Aufruf (`POST /api/tickets/bulk`), **eine Transaktion**, höchstens **200 Tickets**. Ist auch
  nur ein Ticket nicht auffindbar (oder gehört es zu einem Kunden im Papierkorb), scheitert die
  ganze Aktion — es gibt kein halb geändertes Ergebnis.
- Je Ticket entsteht derselbe Verlaufseintrag wie bei der Einzeländerung, zusätzlich mit dem
  Vermerk, dass es eine Massenaktion war. Benachrichtigungen und Lösungsmails gehen erst nach der
  Transaktion raus.
- Ein Kundenwechsel per Massenaktion entfernt die Vertragszuordnung (der Vertrag gehört dem alten
  Kunden), rechnet die SLA-Fristen aus dem Standard neu und zieht die Zeiteinträge mit.

### Verknüpfen und Zusammenführen
- **Verknüpfung** zwischen zwei Tickets mit einer Art: `bezug`, `duplikat` oder `blockiert`. Die
  Richtung steckt in der Zeile; die Gegenseite liest sie umgekehrt („blockiert“ ↔ „wird blockiert
  von“). Angelegt wird sie im Ticketdetail über die Ticketnummer, gelöst über das Papierkorbsymbol.
- **Zusammenführen** (Knopf „Zusammenführen“ im Ticketkopf): die **Quelle** geht im **Ziel** auf.
  Kommentare, Zeiteinträge und Anhänge wandern in das Ziel (Zeiteinträge übernehmen dabei Kunde
  und Vertrag des Ziels), die Tags des Quelltickets ergänzen das Ziel, die Beobachter der Quelle
  beobachten künftig das Ziel, und der Melder der Quelle kommt als Beobachter dazu, sofern es zu
  seiner Adresse einen bekannten Benutzer gibt.
- Die Quelle wird auf `geschlossen` gesetzt und bleibt als Verknüpfung „duplikat“ sichtbar —
  gelöscht wird nichts, eine Zusammenführung bleibt nachvollziehbar. Ein zweiter Versuch auf
  derselben Quelle ist 409.

### Wartungspläne (wiederkehrende Tickets)
- Auf der Seite „Wartungspläne“ (Einstellungen › Abläufe): Titel, Beschreibung, Kunde, Vertrag, Priorität, Kategorie, Zuständiger, Tags
  und Checkliste, dazu ein Takt — **wöchentlich** (Wochentag) oder **monatlich / alle drei Monate
  / jährlich** (Tag im Monat).
- Fälligkeit liegt immer auf **07:00 UTC**; ein Tag über der Monatslänge rutscht auf den letzten
  Tag des Monats (31. Januar → 28./29. Februar) und kehrt danach zurück.
- Ein Minutenjob im Dienst legt fällige Tickets an (Quelle `wartungsplan`, Verlaufseintrag „Aus
  Wartungsplan …“). Ein Plan, dessen Termin mehrfach überfällig ist (Dienst war länger aus),
  erzeugt trotzdem **genau ein** Ticket; der nächste Termin wird bis in die Zukunft weitergeschoben.
- „Ausführen“ legt sofort ein Ticket an — für den Probelauf nach dem Anlegen. Pausierte Pläne
  (`aktiv` aus) laufen nicht mit, lassen sich aber weiterhin von Hand ausführen.
- Eine Änderung am Takt setzt den nächsten Termin neu; eine Änderung nur am Titel lässt ihn stehen.

### Wartungen in der Planung (Navigation Welle 3, 2026-09-28, Fix-Runde F5; ersetzt die frühere eigene Kalenderseite)
- Keine eigene Seite mehr: die **Planung** (`#/planung`) bekommt den Schalter „Wartungen
  einblenden“ (`<label class="switch-line">`, Zustand `?wartungen=1`), der dieselbe Quelle wie
  früher `#/kalender` lädt (`GET /api/recurring/calendar?from=&to=&customer=`, ISO-Tage des
  angezeigten Zeitraums; kein `assignee=` von hier aus — die Route unterstützt es weiterhin für
  andere Aufrufer). Die Rechnung bleibt die reine Funktion `lib/recurring.js#occurrencesInRange`
  (wiederverwendet `firstRunAt()`/`advance()`, unabhängig vom gespeicherten `next_run_at`) mit
  **allen** Terminen der Wartungspläne im Zeitraum, nicht nur dem je Plan nächsten.
- **Woche/Monat-Umschalter** (`?ansicht=woche|monat`, Vorgabe Woche — Fix-Runde F5, „nichts vom
  alten Wartungskalender darf fehlen“, der hatte beides): die Wochenansicht bleibt die
  Technikertabelle (Zeile je Person/Gruppe, Spalte je Tag, ziehbar); die Monatsansicht ist ein
  klassisches 6-Wochen-Kalenderraster (Montag zuerst, Tage aus dem Nachbarmonat gedimmt,
  `.plan-month-*`) mit Terminen und Wartungen als kompakter, klickbarer Zeile je Tag — ohne Ziehen.
  Beide Ansichten teilen sich Kundenfilter, „Zeigen“-Personenfilter und die Wartungen-Ebene; nur
  der Zeitraum (Woche/Monat) und die Darstellung unterscheiden sich.
- **Zuständig-Filter gilt auch für Wartungen**: eine Wartung mit eingetragenem Zuständigen
  (`recurring_tickets.assignee`) erscheint in dessen Zeile wie ein normaler Termin — wählt „Zeigen“
  nur eine Person, verschwinden fremde Wartungen mit. Nur Wartungen **ohne** Zuständigen landen in
  der Sammelzeile „Wartungen ohne Zuständigen“ (unterliegt derselben Auswahl wie „Ohne Zuordnung“
  bei Terminen). Karten mit gestricheltem statt farbigem Rand (`.plan-card.is-wartung` in der
  Woche, `.plan-month-event.is-wartung` im Monat) — eine eigene Terminart, kein Ziehen.
- **Klick auf eine Wartung öffnet den konkreten Plan**: die Karte verlinkt
  `#/wartungsplaene?plan=<recurringId>`; die Seite **Wartungspläne** (Einstellungen › Abläufe) öffnet
  bei `?plan=` automatisch den Bearbeiten-Dialog dieses Plans (wie früher
  `openPlanFromCalendar()`). Nur erreichbar mit dem Recht `wartungsplaene.verwalten` — ohne das
  Recht zeigt schon die Seite selbst „Kein Zugriff“ (gilt für jede Seite der Leiste gleich, seit die
  frühere „Verwaltung“ kein gemeinsamer Reiter mehr ist).
- Kunde oben in der Shell filtert die Ebene mit (`?customer=` reicht in `customer=` an die Route
  durch); pausierte Pläne und Pläne von Kunden im Papierkorb bleiben aus, wie überall sonst
  (`lib/visibility.js`).
- Alte Adresse `#/kalender` (auch mit `?customer=…`) leitet auf `#/planung?wartungen=1` um, Query
  bleibt erhalten (`render()` prüft das vor `parseHash()`, da „kalender“ nicht mehr zu den
  bekannten Adressen zählt).
- **Nicht enthalten**: runbooks' automatisch gestartete Zeitpläne desselben Kunden — unverändert
  gegenüber der früheren Kalenderseite (siehe Auftrag „sonst weglassen und im Bericht nennen“).

### Disposition: Dispositionstafel und Outlook-Abo (Welle 3, 2026-09-30, Migration 39)
Paket „Disposition mit Drag&Drop und Outlook-Abgleich“ der Lückenanalyse. Termine legt und
verschiebt weiterhin `lib/appointments.js` an (POST/PATCH mit `tickets.planen`, Verlauf,
Benachrichtigung); neu sind `lib/dispatch.js`, `lib/ical.js`, `public/dispatch.js`,
`public/dispatch-core.js`, `public/dispatch.css`.

- **Ansicht „Tafel“** in der Planung (`#/planung?ansicht=tafel`, Schalter Woche · Monat · Tafel;
  darin Tag · Woche). Zeilen = Techniker (`GET /api/dispatch/board?from=&to=`: wer Tickets,
  Tätigkeiten, Kommentare oder Termine im Zeitraum hat oder man selbst ist; ein ausdrücklich
  ohne `tickets.bearbeiten`/`tickets.planen` bestätigtes Konto ohne Termine fällt heraus, eine
  gesperrte Rechteverwaltung lässt alle drin), dazu eine Zeile „Gruppentermine“. Tag: Zeitachse
  (Standard 7–19 Uhr, weitet sich auf Geschäftszeit und Termine, Bahnen für Überlappungen);
  Woche: Tage nebeneinander, Termine gestapelt. Filter „Zeigen“ teilt sich den Merker mit der
  Wochenansicht; Kunde in der Shell und „Mir zugewiesen“ gelten wie dort.
- **Zu planende Tickets** (`GET /api/dispatch/unplanned?q=&wartend=1&customerId=`, dieselbe Liste
  steckt im Board): Status neu/offen (mit „wartend“ auch `wartet_kunde`), kein geplanter Termin
  mit Ende in der Zukunft, Sichtbarkeit wie die Liste. Sortierung nach der laufenden SLA-Frist
  (Reaktions-, dann Lösungsfrist; ohne Frist zuletzt), dann Alter. `dueWord`: „Überfällig seit …“,
  „Fällig in … (Geschäftszeit)“, „Frist pausiert“, „Keine Frist“ (Zeichen `!` `◔` `○` `‖` `–`).
  Suche nach Nummer, Titel, Kunde (LIKE-Platzhalter maskiert), höchstens 100.
- **Ziehen** (Zeigerereignisse, gleich für Maus, Stift, Finger; Finger nach 350 ms Halten): Ticket →
  Zelle öffnet den Termindialog (`openAppointmentDialog({ prefill })`: Techniker, Zeit, 60 Minuten;
  Dialog um Dauer-Knöpfe und Live-Hinweise erweitert); Termin → Zelle oder Länge über den Griff
  ändert per **einem** `PATCH /api/appointments/:id` beim Loslassen — also eine Glocke/Mail und
  ein Verlaufseintrag (kein `X-Autosave`). Zeitraster 15 Minuten. Tastatur: Leertaste nimmt auf,
  Pfeile verschieben (Umschalt+links/rechts Länge), Enter legt ab, Esc bricht ab, `M` = Dialog
  „Verschieben nach…“; Ansagen über eine `aria-live`-Region. Auswahl (Enter/Klick) zeigt eine
  Aktionsleiste (Verschieben nach…, Bearbeiten, Ticket öffnen). Unter 640 px statt der Tafel eine
  Tagesliste je Techniker (kein Querscroll).
- **Hinweise** (`public/dispatch-core.js#analyze`, eine Datei für Server und Browser, nie
  blockierend): `ueberschneidung` (andere nicht abgesagte Termine derselben Person),
  `abwesend` (Abwesenheit aus profile `/api/internal/absences`, mit Vertretung),
  `ausserhalb` (Geschäftsfenster des SLA-Kalenders je Tag aus `settings.slaCalendar`; Mittagspause,
  Feiertag, freier Tag, Wochenende; ohne bekannte Tage oder ohne jede Geschäftszeit wird nichts
  behauptet). `POST /api/dispatch/check` {username, startsAt, endsAt, excludeId} liefert dieselben
  Hinweise für Dialoge; Termine an nicht sichtbaren Tickets zählen mit, ohne Ticketnummer.
- **Outlook-Abgleich ohne M365-Registrierung** (Tabelle `ical_feeds`, Migration 39: je Person
  höchstens ein Link, nur `key_hash` = SHA-256 und `key_hint`): `GET|POST|DELETE /api/ical/feed`
  (eigener Link: Stand ohne Schlüssel / neu erzeugen — Klartext genau einmal, alter Link sofort
  ungültig / widerrufen). Der Kalender selbst: `GET /api/public/ical/ics_<43 Zeichen>.ics` (auch
  ohne `.ics`), **ohne SSO** über den bestehenden Caddy-Zweig `@public` (`/api/public/*`, wie
  3CX) — geschützt allein durch den Schlüssel im Pfad (256 Bit). Bremsen: 60 Anfragen/min je
  Adresse (`ICAL_RATE_MAX`) und Sperre nach 20 falschen Schlüsseln in 10 Minuten
  (`ICAL_FAIL_MAX`, dann 429 nur für diese Adresse). Antwort `text/calendar`, `Cache-Control:
  private, max-age=300`, `X-Robots-Tag: noindex`, `Referrer-Policy: no-referrer` (am Ursprung
  gesetzt). Inhalt: geplante und erledigte Termine der Person, 14 Tage zurück bis 180 voraus, nur
  Ticketnummer + Titel + Kunde (SUMMARY), „Remote“ / „Vor Ort: Kunde“ (LOCATION), Ticketlink
  (URL, DESCRIPTION) — **nie die Notiz** des Termins. Format RFC 5545: CRLF, Zeilen auf 75 Oktette
  gefaltet (nie im UTF-8-Zeichen), Backslash, Semikolon, Komma und Zeilenumbruch maskiert,
  `VTIMEZONE Europe/Berlin` mit Sommer-/Winterzeit-Regeln, `DTSTART;TZID=Europe/Berlin`,
  `UID appt-<id>@<host>`, `SEQUENCE` aus der Änderungszeit, `REFRESH-INTERVAL PT1H`. Ein
  Widerruf oder Erneuern wirkt sofort; der Schlüssel steht im Caddy-Zugriffslog gekürzt
  (`request>uri`-Filter in `caddy/Caddyfile`, dritte Alternative). Nur lesend, eine Richtung;
  Termine aus Outlook kommen **nicht** zurück (Grenze; ein Zwei-Wege-Abgleich bräuchte die
  M365-Registrierung und Graph-Rechte).
- **Kundenkreis und Abo** (2026-12-08): `/api/ical/feed` steht in `lib/scope-map.js` auf „persönlich“ — auch Konten mit
  Kundenkreis legen ihren eigenen Link an, erneuern und widerrufen ihn (kein Parameter nennt ein anderes Konto). Der
  öffentliche Feed filtert die Termine nach dem Kreis des Besitzers (`activeCustomerSql` in `ICAL.eventsFor`, nur dem
  Besitzer zugewiesene Termine) und bestimmt den Kreis bei jedem Abruf neu (60-s-Zwischenspeicher von stack-perms).
  Bei `SCOPE_ENFORCE=on` prüft `lib/dispatch.js` zusätzlich den Besitzer über `apiOwnerActive.check`: Konto gelöscht,
  deaktiviert oder ersetzt → 404, nicht prüfbar → 200 mit leerem Kalender, `scopeFallback` → leer; bei `log` nur die Meldung
  `stack-scope[tickets]: würde verweigern …`, bei `off` unverändert. `GET /api/ical/feed` liefert `scopeRestricted`
  (nur bei `on` und beschränktem Kreis), der Dialog „Kalender abonnieren (Outlook)“ zeigt dann einen Absatz.
  **Bindung an die Authentik-Kennung** (Migration `202612081300_ical_feed_owner_uid`, `ical_feeds.owner_uid` TEXT,
  nullable): `createFeed` speichert die normierte `X-Authentik-Uid` beim Anlegen und Erneuern, `ownerForKey` liefert
  Person und Kennung zum Schlüssel. Bei `on` ruft `feedOwner(username, uid)` den Besitzer-Check mit der erwarteten
  Kennung; weicht die heutige ab („replaced“), antwortet der Feed 404 und `revokeFeed` entfernt den toten Link;
  `feedStatus(db, username, uid)` zeigt einen an eine andere Kennung gebundenen Link sofort als „nicht vorhanden“.
  **Altlinks ohne Kennung** liefern bei `on` für jedes Konto nur `ICAL.renewNotice` („Kalender-Abo bitte neu erzeugen“,
  ohne Kunde und Ticket); `GET /api/ical/feed` meldet `bound: false`, der Dialog warnt. Gebunden wird nur durch
  Erneuern des Besitzers in dessen Sitzung (kein Binden beim ersten Abruf). Kennung des Kontos nicht prüfbar → leerer
  Kalender. Bei `log` nur Meldungen (`konto-replaced`, `link-ohne-kennung`), bei `off` unverändert. Folge beim
  Einschalten: alle Abonnenten müssen einmal neu erzeugen und neu abonnieren. Ein selbst angelegter, aber anderen
  zugewiesener Termin steht nicht im Feed (war nie so). Test `test/kke-ical-scope.test.js` (22 Tests).
- **Demo** (`seed-demo.js`, `DEMO_DISPO_APPOINTMENTS`): sieben Termine von a.schmidt/b.keller in der
  **aktuellen** Woche (`weekday` 0–4, unabhängig vom Tag des Laufs), Mittwoch bei b.keller mit
  absichtlicher Überschneidung; die Tickets der Zahnarztpraxis und der Kanzlei bleiben in der Liste
  „Zu planende Tickets“. Idempotent über die Notiz „Demo-Dispo: …“.
- **Tests** `test/dispatch.test.js`: Konfliktlogik (Überschneidung, Abwesenheit, Geschäftszeit,
  Bahnen, Raster), Tage des Betriebs, Techniker-Filter, ICS-Format (VTIMEZONE, Ortszeit über die
  Zeitumstellung, Escaping, Faltung), Schlüssel (Hash, Ersetzen, Widerruf, Format), Abo über HTTP
  (ohne SSO, nur eigene Termine, keine Notiz, 404/429), Tafel-API, zu planende Tickets, Prüfung,
  Verschieben mit Rechten (403, eine Glocke, ein Verlaufseintrag), Demo.

### Timer (Stoppuhr)
- Im Ticketkopf „Zeit messen“. Je Nutzer läuft höchstens **eine** Uhr; ein Start auf einem anderen
  Ticket löst die vorige ab und sagt das in der Antwort, statt sie stillschweigend zu verwerfen.
- Solange eine Uhr läuft, steht am unteren Rand eine Leiste mit Ticket und mm:ss. Die Ziffern
  laufen jede Sekunde, die Ansage für Screenreader (`aria-live="polite"`) nennt nur die volle
  Minute — eine Sekundenansage wäre unbenutzbar.
- „Stoppen und erfassen“ erfasst **noch keine** Zeit: es öffnet den Zeiteintrag-Dialog mit den
  gelaufenen Minuten (aufgerundet, mindestens 1). Erst das Absenden dort schreibt den Eintrag.
  So wird aus einer vergessenen Uhr keine abgerechnete Nachtpause.

### Berichte
- Eigener Reiter „Berichte“ mit frei wählbarem Zeitraum (Schnellwahl laufender Monat / laufendes
  Jahr) und fünf Auswertungen; jede Zahl steht mit ihrem Wort, jede Tabelle hat einen eigenen
  CSV-Export (`?format=csv&table=…`), die Seite hat eine Druckansicht.
  1. **Tickets je Kunde und Monat** — Kreuztabelle, Monatsspalten, Summe.
  2. **Durchlaufzeit (Median)** von der Anlage bis zur Lösung, gesamt und je Priorität; gezählt
     werden die im Zeitraum **gelösten** Tickets. Ohne Daten steht „keine Daten“, nicht 0.
  3. **SLA-Quote** für Reaktion und Lösung in Prozent; gezählt werden nur **entschiedene**
     Fristen (erfüllt oder verletzt), noch laufende bleiben außen vor.
  4. **Auslastung je Techniker**: Einträge, Minuten gesamt / abrechenbar / nicht abrechenbar und
     der abrechenbare Anteil.
  5. **Häufigste Kategorien** mit Anteil in Prozent; Tickets ohne Kategorie stehen als „ohne
     Kategorie“.
- Die Berechnung liegt als reine Funktion in `lib/reports.js`. Tickets werden gegen das Fenster
  [von 00:00 UTC, bis 24:00 UTC) gestellt, Zeiteinträge über ihren ISO-Tag — damit dieselbe
  Auswertung auf jedem Rechner dieselbe Zahl ergibt.

### SLA
- Fristen aus dem Vertrag (Stunden je Priorität, Reaktion und Lösung) oder aus dem Standard, der
  auf der Seite „Einstellungen“ gepflegt wird; ab Werk kritisch 1 h / 8 h, hoch 4 h / 24 h,
  normal 8 h / 72 h, niedrig 24 h / 168 h.
- Berechnung ab Anlagezeit; Prioritätswechsel berechnet die Fristen neu.
- **Basiszeit** (Re-Audit R2, R-T1, Migration 25): öffnet der Kunde ein erledigtes Ticket wieder,
  läuft die Lösungsfrist ab dann (`tickets.sla_base_at`, die bis dahin angesammelte Pausenzeit in
  `sla_base_paused_ms` zählt nicht mehr). JEDE spätere Neuberechnung — Priorität, Vertrag, Kunde,
  Regel „inaktiv“, Massenaktion — nimmt diese Basis (`lib/sla.js` `slaBaseOf`); die
  Reaktionsfrist rechnet weiter ab der Anlage. PATCH und Massenaktion lesen die Zeile nach einem
  Statuswechsel neu, damit eine gerade beendete SLA-Pause in der neuen Frist bleibt.
- Reaktion gilt mit dem ersten **öffentlichen** Kommentar eines Mitarbeiters als erfüllt
  (interne Notizen zählen nicht), Lösung mit `geloest`/`geschlossen`.
- Zustände: `ok`, `bald_faellig` (weniger als 25 % der Frist übrig), `verletzt`, `erfuellt`.
- **SLA-Pause** (Tiefe-Audit A3, Paket 5): Standard ist, dass die Uhr bei „Wartet auf Kunde“
  weiterläuft. Pro Vertrag lässt sie sich anhalten (`contracts.sla_pause_waiting`, Vorgabe aus).
  Der Schalter wird beim **Pausenbeginn** aus dem aktuellen Vertrag gelesen (`setStatus`):
  `tickets.sla_paused_at` = Beginn, Ereignis `sla_pause`. Beim Verlassen (auch über die
  Kundenantwort) verschiebt `endSlaPause` die Fristen, die bei Pausenbeginn weder erfüllt noch
  überschritten waren, um die Dauer, **speichert** sie, addiert `sla_paused_ms` und schreibt
  `sla_resume` (Dauer, neue Fristen). Liste, Console, Portal, Berichte und Wachen rechnen danach
  ohne Sonderlogik. Während der Pause meldet `ticketSla()` den Zustand `pausiert` mit
  eingefrorenem Rest; SLA-Wachen und die Console-Regel „läuft bald ab“ überspringen das Ticket.
  Neuberechnungen (Priorität, Vertrag, Automationen) rechnen `sla_paused_ms` mit ein; ein
  Vertrags- oder Kundenwechsel beendet eine laufende Pause sauber. Offen: Obergrenze
  `sla_pause_max_days`, Spalte „davon pausiert“ im Monatsbericht.

- **Geschäftszeiten und Feiertage** (2026-09-30, Migration 35; `lib/business-calendar.js`):
  - Kalender je Vertrag: `contracts.sla_calendar` = `business` | `24x7`, dazu
    `contracts.sla_24x7_priorities` (JSON-Liste, z. B. `["kritisch"]`: diese Prioritäten laufen
    trotz Geschäftszeiten rund um die Uhr). Die Migration setzt **alle bestehenden Verträge
    ausdrücklich auf `24x7`** (Spaltenvorgabe + `UPDATE`), sonst änderten sich laufende Fristen still.
    Die Oberfläche legt NEUE Verträge mit „Geschäftszeiten“ vor; die API ohne Feld `slaCalendar`
    (Assistent, ältere Clients) legt `24x7` an, ein PUT ohne das Feld lässt den Wert stehen.
  - Der Modus wird beim Berechnen der Fristen am Ticket festgehalten: `tickets.sla_calendar`
    (`business` | `24x7`, NULL = `24x7`, Altbestand). Fristen bestehender Tickets ändern sich nicht;
    neu gerechnet wird nur bei Anlage, Prioritäts-, Vertrags-, Kundenwechsel, Regel, Massenaktion,
    Wiedereröffnung. Änderungen am Vertragskalender oder an den Geschäftszeiten wirken also nicht
    rückwirkend auf berechnete Fristen (nur auf die Restzeit-Anzeige, weil sie den Kalender liest).
  - Kalender der Verwaltung (Schlüssel `sla_calendar` in `settings`, Route
    `PUT /api/settings/sla-calendar`, Recht `einstellungen.verwalten`; `GET /api/settings` liefert
    `slaCalendar` mit Länderliste und den Feiertagen dieses und des nächsten Jahres): Zeitblöcke je
    Wochentag (`"HH:MM"`, Ende bis `24:00`, mehrere Blöcke, keine Überschneidung, mindestens ein
    Wochentag offen), Bundesland (Vorgabe `BW`), eigene freie Tage (`from`/`to`/`label`) und
    `defaultMode` für Tickets **ohne** Vertrag (Vorgabe `24x7`). Kaputte Werte fallen auf Mo–Fr
    08–17 BW zurück. `settings.slaDefaults(db).calendar` trägt den kompilierten Kalender in jede
    `computeDueDates()`-Rechnung; `settings.slaCalendar(db)` (3 s zwischengespeichert, jedes Schreiben
    leert) geht an `ticketSla()`.
  - Rechnung (`lib/business-calendar.js`, reine Funktionen, keine externen Dienste):
    `addBusinessMs(start, ms, cal)` = Start + ms Geschäftszeit (Start außerhalb der Zeiten → ab dem
    nächsten Blockbeginn; endet die Zeit genau am Blockende, gilt das Blockende),
    `businessMsBetween(a, b, cal)`. Zeitzone Europe/Berlin aus der EU-Regel (letzter Sonntag März/
    Oktober, 01:00 UTC), Rechnung in **echter** Zeit (Umstellungstag hat 23 bzw. 25 Stunden).
    Feiertage je Bundesland: feste Termine plus Osterformel (Karfreitag, Ostermontag, Himmelfahrt,
    Pfingstmontag, Fronleichnam BW/BY/HE/NW/RP/SL, Ostern-/Pfingstsonntag BB, Buß- und Bettag SN, …),
    alle 16 Länder. Nicht enthalten: gemeindeweite Sonderfälle (Mariä Himmelfahrt in Bayern,
    Friedensfest Augsburg, Fronleichnam in Teilen Sachsens/Thüringens) — als eigener freier Tag eintragen.
  - Anzeige: `sla.calendar` (`business`|`24x7`) an jedem Ticket; `sla.remainingMs` zählt bei
    `business` nur Geschäftszeit (überschritten: negativ), `sla.openDueAt` ist die offene Frist;
    „bald fällig“ = unter 25 % der Geschäftszeit zwischen Start und Frist. Ticketansicht: Frist mit
    Datum/Uhrzeit und „(Geschäftszeit)“. Dieselbe Rechnung in Liste, Board, Dashboard, Console
    (`classify`/`dueFor` bekommen den Kalender, `sla_bald` nennt die Frist selbst), Wachen
    (`runSlaWatch`: „wird knapp“ misst Geschäftszeit) und Berichten. Portal und Mails nennen keine
    SLA-Fristen (nur die Warn-/Verletzungsmails der Wachen, dort mit der Restzeit der Wache).
  - **SLA-Pause in Geschäftszeit**: bei `business`-Tickets ist `sla_paused_ms` die pausierte
    GESCHÄFTSZEIT; `endSlaPause` verschiebt die offenen Fristen per `addBusinessMs` um genau sie,
    `computeDueDates` addiert sie als Geschäftszeit (Neuberechnung kommt auf dieselbe Frist). Das
    Ereignis `sla_resume` nennt zusätzlich `geschaeftszeitMinuten`. 24/7-Tickets bleiben Wanduhr.

### Serviceverträge und Kontingent
- Periodenfenster aus Periode + Periodenbeginn (Monatstag bleibt, Ende exklusiv; `einmalig`
  läuft offen).
- Verbrauch = Summe der Minuten mit Zeitart „zählt aufs Kontingent“ im Fenster. Nicht
  abrechenbare Einträge (Kulanz) verbrauchen kein Kontingent.
- **Kontingent-Übertrag** (`quota_carryover`, Vorgabe aus): ungenutzte Minuten der unmittelbar
  vorigen Periode kommen dazu (eine Periode, keine Kette, nicht bei `einmalig`).
- Balken mit Prozent als Text, Wort „verfügbar / fast aufgebraucht (ab 80 %) / überschritten“.
- Ablaufdatum als Wort: „gültig“, „läuft bald ab“ (30 Tage), „abgelaufen“. Automatisch zugeordnet
  wird einem neuen Ticket nur der älteste **gültige** aktive Vertrag (kein oder künftiges
  Ablaufdatum); ausdrücklich gewählt geht auch ein abgelaufener.
- **Geld in Cent** (Migration 20): `hourly_rate_cents` (aus `hourly_rate` übernommen, die alte
  Spalte bleibt als Abbild), `period_fee_cents` (Pauschale je Periode), `overage_rate_cents`
  (Mehrstundensatz), `tax_rate_bp` (1900 = 19 %), `billing_article`. Gerechnet wird an EINER
  Stelle, `lib/pricing.js`: Einzelabrechnung bepreist jede abgerechnete Minute (Cent je Position);
  Stundenpaket und Flatrate sind „im Vertrag enthalten“ (Betrag 0, früher Doppelabrechnung);
  Pauschale je Periodenfenster, dessen Beginn im Zeitraum liegt (nur aktiv, nicht abgelaufen);
  Mehrstunden je Periode, deren letzter Tag im Zeitraum liegt, zum Mehrstundensatz (sonst
  Stundensatz). Beträge fallen ohne „Preise sehen“ aus allen Antworten (`stripPrices`).
- **Kunden-/Vertragswechsel am Ticket** (`PUT /api/tickets/:id`, Massenaktion): gilt für neue
  Einträge. Bestehende Zeiten/Material ziehen nur mit `moveEntries: true` mit und nur, wenn sie
  nicht abgerechnet sind. Der Verlauf (`ticket_changed` bzw. `customer`) nennt, was mitging und
  was blieb. `PUT` protokolliert außerdem Titel, Beschreibung (nur „geändert“), Kategorie, Melder
  und Fälligkeit.

### Leistungsnachweis
- Kunde + Zeitraum (Tage, inklusive) → Zeiteinträge je Ticket mit Summen gesamt / abrechenbar /
  nicht abrechenbar, dazu je Vertrag der abrechenbare Anteil im Zeitraum und der Stand der
  laufenden Periode.
- CSV (`?format=csv`): UTF-8 mit BOM, Semikolon, Kopfzeile
  `Ticket;Titel;Datum;Mitarbeiter;Beschreibung;Minuten;Abrechenbar`, Summenzeilen am Ende; Werte
  mit `;`, `"` oder Zeilenumbruch stehen in Anführungszeichen. Dateiname
  `leistungsnachweis_<Kunde>_<von>_<bis>.csv` (ASCII-Fallback plus `filename*` in UTF-8).
- **PDF** (`?format=pdf`): A4 hoch, Kopf mit `BRAND_NAME`, Kunde, Ansprechpartner und Zeitraum,
  Tabelle je Ticket mit Einzelnachweisen, Summen in Minuten **und** Stunden, Verträge mit
  Stundensatz und Betrag, Seitenzahlen „Seite x von y“. Erzeugt mit `pdfkit` und dessen
  eingebauten Kernschriften Helvetica/Helvetica-Bold (WinAnsi — deckt Umlaute, ß und € ab); eine
  eigene Schriftdatei liegt bewusst nicht im Image, genau wie in `labels`, `know` und `doku`.
  Typografiezeichen außerhalb von Latin-1 („ – …) werden vorher durch ihre ASCII-Entsprechung
  ersetzt.
- **Rechnungsexport** (`?format=invoice-csv`): Kopfzeile
  `Zeitart;Vertrag;Ticket;Datum;Beschreibung;Betrifft;Ort;Minuten erfasst;Minuten abgerechnet;Stunden abgerechnet;Stundensatz;Betrag;Kilometer;Typ`,
  eine Zeile je Tätigkeit, gruppiert nach Zeitart mit **Sammelzeile**; dann Pauschalen
  (`Typ=pauschale`), Mehrstunden (`Typ=mehrstunden`), Material (`Typ=material`) und die
  Gesamtzeile. Nicht abrechenbare Positionen stehen mit Betrag 0 und „(ohne Berechnung)“ drin,
  Zeit unter Stundenpaket/Flatrate mit 0 und „(im Vertrag enthalten)“. Gerechnet in Cent.
- Druckansicht über den Knopf „Drucken“ (`@media print` blendet Kopfzeile, Reiter und Formular aus).

### Abrechnungslauf (Tiefe-Audit A3, Pakete 1 und 2)
Seite **Abrechnung** (`#/abrechnung`, Auswertung → Abrechnung; Rechte `abrechnung.laeufe` und
`preise.sehen`, Storno zusätzlich `abrechnung.storno`, beide ab Werk aus).
- Tabellen (Migration 22): `billing_runs` (Laufnummer, `customer_ref` **ohne** Fremdschlüssel und
  bewusst nicht in `CUSTOMER_REFS`, Kunde zusätzlich als `customer_json`, Zeitraum, Status
  `entwurf|festgeschrieben|uebertragen|storniert`, Summen, Hinweise, `content_sha256`,
  `snapshot_json`, Vorlage, externe Kennung, wer/wann je Schritt, Stornogrund),
  `billing_run_items` (Positionen), `time_entries.billing_run_id`, `ticket_materials.billing_run_id`.
- **Entwurf** (`lib/billing.js` `computeDraft`): offene abrechenbare Zeiten und Material des
  Kunden bis Zeitraumende, Pauschalen und Mehrstunden-Rest je Vertragsschlüssel
  (`pauschale:<vertrag>:<periode>`, `mehrstunden:…`; schon festgeschriebene zählen nicht doppelt).
  Nachzügler (Datum vor dem Zeitraum) nur ab dem ersten festgeschriebenen Lauf des Kunden.
  Hinweise: blockierend `preis_offen`, `ohne_vertrag`; nicht blockierend `ticket_offen`,
  `timer_laeuft`, `nachzuegler`. Markiert nichts.
- **Festschreiben**: in einer Transaktion neu rechnen und mit der Prüfsumme des Entwurfs
  vergleichen (409 `geaendert`), Quellen sperren (`billing_run_id`), Laufnummer
  `AB-<Monat des Zeitraumendes>-nnnn`, Snapshot (Kopf, Positionen, Summen je Steuersatz, gewählte
  Vorlage) mit eigener SHA-256 (`intact` in der Antwort), Verlaufseintrag `abgerechnet` je Ticket.
- **Sperre**: Tätigkeit/Material ändern oder löschen → 409 mit Laufnummer; Mitnahme bei Kunden-/
  Vertragswechsel und Zusammenführen lässt Kunde/Vertrag abgerechneter Zeilen stehen; Badge
  „✓ festgeschrieben“ in der Akte. „Gelöst, nicht abgerechnet“ = `billing_run_id IS NULL`.
- **Export** aus dem Snapshot: PDF-Beleg (`lib/billing-pdf.js`), CSV und DATEV über die
  Exportvorlagen aus settings (`lib/billing-templates.js`, gemeinsamer Baustein
  `lib/billing-formats.js` = Kopie von `packages/stack-core/billing-formats.js`). Ohne settings gilt die
  zuletzt bekannte Vorlagenliste (Tabelle `settings`, Schlüssel `billing.templates.cache`); CSV hat
  eine eingebaute Vorgabe, DATEV braucht eine Vorlage. Dateien sind deterministisch (Zeitstempel
  = Festschreiben).
- **Übertragen** (P2): `POST /api/billing/runs/:id/push {templateId}` → settings legt den
  Rechnungsentwurf an; Status `uebertragen`, externe Kennung. Demo-Modus ohne API-Schlüssel.
  Seit Re-Audit R2 (R-T2, R-S1): Aufruf an settings nur mit `BILLING_PUSH_SECRET` (fehlt es:
  503 „nicht eingerichtet“). Vor dem Aufruf setzt die Route atomar die Sperre
  `billing_runs.push_started_at` (5 min, `B.PUSH_LOCK_MS`); solange sind Storno und ein zweites
  Übertragen 409 (`code: wird_uebertragen`), die Laufakte zeigt „↻ Wird gerade übertragen“.
  Eindeutiger Fehler löst die Sperre, ein unklarer Ausgang (Zeitüberschreitung/5xx, Aufruf wartet
  45 s) hält sie bis zum Ablauf. Kommt die Antwort erst nach einem Storno: externe Kennung wird
  gespeichert und der Entwurf drüben sofort zurückgenommen (409 `storniert_waehrend_uebertragung`
  mit Hinweis). Meldet settings „bereits übertragen“ mit Kennung, wird sie übernommen.
- **Storno**: Grund Pflicht (≥ 5 Zeichen), Quellen frei, Lauf bleibt `storniert`, Verlauf
  `abrechnung_storniert`; übertragen (oder Übertragung mit unklarem Ausgang) → settings löscht
  einen sevDesk-Entwurf oder nennt den Handgriff. Entwürfe lassen sich löschen, festgeschriebene
  Läufe nie.
- **Export**: Recht `abrechnung.export` zusätzlich; `last_export_format` merkt das Format — die
  Oberfläche fragt vor einem zweiten CSV/DATEV-Export nach und warnt, wenn beim Festschreiben kein
  Abrechnungsstamm vorlag (`billingMissing`).
- **Steuerfall** (R-C1): Entwurf und Festschreiben holen den Abrechnungsstamm (`vatTreatment`,
  `vatId`); `eu_reverse_charge`/`drittland` setzen jede Position auf 0 % (`lib/pricing.js`
  `VAT_TREATMENTS`), der Snapshot trägt `vat` {treatment, label, note, vatId}, der PDF-Beleg den
  Hinweistext, DATEV das Erlöskonto des Steuerfalls. EU ohne gültige USt-ID eines anderen EU-Staats rechnet wie Inland und blockiert (keine 0-%-Rechnung);
  DATEV-Datei füllt dann Feld 40 „EU-Land u. UStID (Bestimmung)“; ein seit dem Entwurf
  geänderter Steuerfall ändert die Prüfsumme (409 `geaendert`). Kundenstamm beim Entwurf nicht
  erreichbar: Hinweis `steuerfall_unbekannt`, geprüft wird beim Festschreiben.
- **Zusammenführen von Kunden** (R-T2): die Adapter-Hülle in server.js zieht `billing_runs` des
  Quellkunden zum Ziel (`B.remapCustomer`; Entwürfe der Quelle entfallen, Snapshots bleiben
  unverändert) — damit kennt `billingStart` des Ziels die Läufe und Nachzügler der Quelle.
- **Endgültiges Löschen** eines Kunden (Purge): Entwürfe gehen mit, festgeschriebene und
  stornierte Läufe bleiben als Snapshot (GoBD, Nutzerentscheidung 2026-09-26); nur die Rohdaten
  verschwinden. Die Laufakte zeigt dann „Kunde gelöscht, Snapshot bleibt“.
- Routen: `GET /api/billing/overview?month=`, `GET|POST /api/billing/runs`,
  `GET /api/billing/runs/:id`, `POST …/refresh|finalize|push|cancel`, `DELETE …` (Entwurf),
  `GET …/export?format=pdf|csv|datev&templateId=`, `GET /api/billing/templates`,
  `GET …/zaehlliste`, `GET|PUT /api/billing/unit-classes`.

### Pauschalen je Gerät/Benutzer (Welle 3, 2026-09-30, Migration 40)
MSP-Modell: Monatspreis je Geräteklasse (Server, Arbeitsplatz, Netzwerkgerät, sonstige) und je
Benutzer. Logik `lib/unit-pricing.js`, Oberfläche `public/unit-pricing.js` (Vertragsdialog,
Vertragsliste, Abrechnung → Geräteklassen).
- **Konfiguration** `contracts.unit_pricing` (JSON oder NULL): `countDay` (`monatsletzter`,
  `monatserster`, `tag-2`…`tag-28`), `basis` (`agenten` | `agenten_doku`), `userSource` (`doku` |
  `m365` | `manuell`), `manualUsers`, `lines.<klasse>.{priceCents, minQty, tiers[{from, priceCents}],
  article}`. Geprüft ablehnend in `UP.validate` vor dem Speichern (POST/PUT `/api/contracts`).
  Ohne `preise.sehen` bleibt die gespeicherte Konfiguration (wie die übrigen Beträge); in Antworten
  fällt `unitPricing` über `PRICE_KEYS` heraus. Im Dialog deferred (`[id^="co-up-"]` im HOLD).
- **Zählung** `device_counts` (je Vertrag und Kalendermonat höchstens eine offene Zeile, Teilindex):
  aus doku `GET /api/internal/customers/:centralId/billing-counts` (`lib/doku-devices.js
  fetchBillingCounts`, Secret wie `/devices`): aktive, freigegebene, nicht ausgemusterte Agenten und
  (Basis `agenten_doku`) dokumentierte Geräte ohne aktiven Agenten, Benutzerzahlen (`it_users`,
  M365 lizenzierte aktive Mitglieder; ohne verbundenen Tenant `null`) und `demo`. Klasse über
  Suchbegriffe (`settings.unit_class_terms`, `GET|PUT /api/billing/unit-classes`). Vor dem Stichtag
  `provisional = 1` (bei jeder Vorschau, jedem Entwurf und im Tageslauf aufgefrischt, blockiert das
  Festschreiben), ab dem Stichtag einmal genommen und fest. `UP.ensureCounts` läuft vor Vorschau,
  Entwurf und „Neu rechnen“ (nicht vor dem Festschreiben) und im Tageslauf
  (`app.runUnitCountJob`, stündlicher Takt, einmal je Tag, Demo-Kunden nie; Kunden, bei denen
  doku nicht erreichbar war, kommen stündlich erneut dran, bis es klappt). Eine feste Zählung mit
  Zähltag nach dem Stichtag heißt „nachträglich“ (`UP.lateOf`): nicht blockierender Hinweis
  `zaehlung_nachtraeglich` im Entwurf, Spalte „Hinweis“ in der Zählliste, Kennzeichen im Zähldialog.
  Eine nach Storno übernommene Zählung behält den Zähltag ihrer Vorlage.
- **Positionen** `kind` `geraete`/`benutzer` (nach der Pauschale): je Monat, dessen Beginn im
  Zeitraum liegt, ab Monat des Vertragsbeginns, nicht nach Ablauf. Menge = max(Zählung,
  Mindestmenge), Einzelpreis = Stufe der Mengenstaffel, Betrag = Menge × Einzelpreis (centgenau für
  lexoffice/sevDesk). `detail` trägt `cls`, `counted`, `countId`, `countSha`. Doppelt
  ausgeschlossen über Vertrag + Klasse + Monat festgeschriebener Läufe. Blockierende Hinweise:
  `zaehlung_fehlt`, `zaehlung_vorlaeufig`, `zaehlung_demo`, `benutzer_fehlt`.
- **Festschreiben** bindet die Zählungen (`billing_run_id`, `UP.lockCounts` in der Transaktion von
  `finalize`); Trigger verbieten danach UPDATE und DELETE. **Storno** unverändert: die Zählung
  bleibt am stornierten Lauf; der nächste Entwurf kopiert sie (`source = 'uebernommen'`,
  `copied_from`) statt neu zu zählen. Nummernkreis, Snapshot und Storno-Ablauf sind unverändert.
- **Export**: CSV (Art „Geräte-Pauschale“/„Benutzer-Pauschale“, Artikel je Klasse), DATEV (über die
  Steuersatz-Summen), lexoffice/sevDesk (Positionen) ohne Sonderfall. `KIND_WORDS` in
  `packages/stack-core/billing-formats.js` (Kopie in `tickets/lib/`).
- **Zählliste**: `GET /api/billing/runs/:id/zaehlliste` (CSV: Gerätename, Klasse, Quelle, Typ),
  am Vertrag `GET /api/contracts/:id/unit-count` (JSON mit Liste), `POST …/unit-count` zählt den
  laufenden Monat neu (`vertraege.verwalten`, nur offene Zählungen).
- **Kundenakte**: `GET /api/internal/customers/:centralId/summary` hängt je Vertrag ein Element
  „<Vertrag>: Pauschalen je Gerät/Benutzer“ direkt hinter die Verträge; Betrag nur, wenn der
  Aufrufer (`X-Console-Actor`) `preise.sehen` hat.
- `device_counts` hat `customer_ref` (nicht in `VIS.CUSTOMER_REFS`, GoBD wie `billing_runs`);
  Purge löscht nur offene Zählungen, Zusammenführen zieht offene mit.
- Demo: der Musterbau-Vertrag bekommt Preise (Server 49 €, Arbeitsplatz 19 € mit Mindestmenge 10
  und Staffel ab 25: 17 €, Netzwerk 9 €, Benutzer 4,50 €) und eine Demo-Zählung
  (`source = 'demo'`) für den laufenden Monat — die Vorschau zeigt Beträge, festschreiben geht nie.

### Projekte light (Welle 4, 2026-09-30, Migration 43, `lib/projects.js`, `public/projects.js`)

Ein Projekt bündelt die Tickets **eines** Kunden mit Budget, einfacher Aufgabenliste und Fortschritt.
Abgerechnet wird unverändert an Ticket und Vertrag; das Projekt ist Zuordnung und Anzeige (keine
Änderung an Abrechnungsläufen, Belegen oder Prüfsummen, GoBD unberührt).

- **Datenmodell** (Migration 43, rein additiv): `projects` (`customer_id`, `name`, `description`,
  `owner`, `status` ∈ geplant/aktiv/pausiert/abgeschlossen, `start_date`, `end_date`,
  `budget_minutes`, `budget_cents`, `quote_id`, `demo`), `project_tasks` (`title`, `assignee`,
  `due_date`, `done`, `done_at`, `done_by`, `sort_order`, Kaskade mit dem Projekt) und
  `tickets.project_id` (`ON DELETE SET NULL`). `quote_id` ist der **optionale** Verweis auf ein
  angenommenes Angebot (ohne Fremdschlüssel; das Angebote-Paket füllt ihn, die Oberfläche zeigt die
  Nummer nur an, wenn sie gesetzt ist). `projects` steht in `VIS.CUSTOMER_REFS`: beim endgültigen
  Löschen eines Kunden gehen die Projekte mit, beim Zusammenführen ziehen sie zum Zielkunden; Kunden im
  Papierkorb blenden ihre Projekte überall aus (Liste, Seite, Aufgaben).
- **Rechte** (Katalog `stack-perms.js`, Gruppe „Projekte“, beide Standard): `projekte.sehen`
  (lesend, `read: true`) für alle GET unter `/api/projects`, `projekte.bearbeiten` für Anlegen, Ändern,
  Löschen und Aufgaben (`/api/projects…`, `/api/project-tasks/:id`). Die **Zuordnung eines Tickets**
  (`PATCH /api/tickets/:id { projectId }`) braucht `tickets.bearbeiten` (Regeltabelle) und im Handler
  zusätzlich `projekte.bearbeiten` (403 „Dafür fehlt das Recht …“); andere PATCH-Felder bleiben davon
  unberührt. Vorlagen: Buchhaltung, Azubi und „Nur lesen“ bekommen `projekte.sehen`; Techniker und
  Werkstatt haben beide über den Standard. **Beträge nur mit `preise.sehen`**: `budgetCents` und
  `usedCents` stehen in `PRICE_KEYS` (fallen aus jeder JSON-Antwort), ein Betragsbudget im Body ohne
  das Recht lehnt der Server mit 403 ab (Validierung `validateProject({ canPrice })`), Stunden sind
  kein Preis. Ohne Preisrecht liefert `progress({ withPrices: false })` `euro: null` und rechnet Prozent
  und Stufe nur aus den Stunden (sonst verriete das Betragsprozent das Verhältnis in €); nur ein
  Betragsbudget → `state: none`, `amountHidden: true`. Kundenakte (`/api/internal/customers/:id/summary`):
  Projektzeilen nur mit `projekte.sehen` des Console-Aufrufers, Betragsprozent nur zusätzlich mit
  `preise.sehen` (Nachprüfung Welle 4).
- **Budgetrechnung** (`progress()`, rein, getestet): Prozent = abgerundet (`floor(verbraucht * 100 /
  Budget)`), damit „80 %“ wirklich ≥ 80,0 heißt. Stufe `ok` < 80, `warn` ab 80, `over` ab 100, `none`
  ohne Budget; Wort und Zeichen immer dabei („✓ im Rahmen“, „! Warnung: über 80 % verbraucht“, „✕
  Budget überschritten“). Sind Stunden und Betrag gesetzt, entscheidet der höhere Prozentwert
  (`driver`). **Verbrauch** (`usageFor()`): alle `time_entries` der Tickets mit `project_id`, auch
  abgerechnete. Minuten = erfasste Minuten (auch nicht abrechenbare); Betrag = `PRICING.timeAmount()`
  mit dem Vertrag **des Eintrags** und den abgerechneten Minuten der Zeitart (Stundenpaket/Flatrate = 0,
  Eintrag ohne Stundensatz = „Preis offen“, wird gezählt, aber nicht summiert).
- **API**: `GET /api/projects?customerId=&status=&q=` (`status=offen` = nicht abgeschlossen; Suche
  maskiert `%`/`_`), `POST`, `GET /api/projects/:id` (Kopf, Fortschritt, `taskList`, `tickets` gemäß
  „Alle Tickets sehen“, `appointments` = nächste fünf geplante Termine der sichtbaren Projekt-Tickets),
  `PUT` (nur mitgeschickte Felder; der Kunde ändert sich nur ohne zugeordnete Tickets),
  `DELETE` (Tickets bleiben, Verlauf „Projekt … gelöscht“), `GET /api/projects/:id/ticket-candidates?q=`,
  `POST /api/projects/:id/tasks`, `PUT`/`DELETE /api/project-tasks/:id` (Erledigen setzt `done_at`/
  `done_by`, Wieder-Öffnen löscht sie; überfällig = offen und Fälligkeit vor heute).
- **Ticketakte**: Feld „Projekt“ in der Faktenzeile (`projectFactHtml`, Auswahl `#td-project`,
  speichert sofort über PATCH wie Zuständig/Gruppe; bei Fehler springt die Auswahl zurück). Der
  Server liefert `project` und `projectChoices` (nicht abgeschlossene Projekte des Kunden plus das
  aktuelle) nur mit `projekte.sehen`. Verlauf: Ereignis `project` (`from`/`to`, `deleted`,
  `customerChanged`). **Prüfung vor dem Schreiben** (`checkAssignment`): Projekt existiert, gleicher
  Kunde, nicht abgeschlossen (außer es ist schon das aktuelle). Wechselt ein Ticket den Kunden (PUT,
  Massenaktion), fällt `project_id` weg.
- **Oberfläche** (`#/projekte`, Seitenleiste → Projekte, `?customer=`/`?status=` gelten):
  Liste mit Filtern Kunde/Status/Suche und Balken je Zeile; Projektseite `#/projekte/<id>` mit
  Fortschritt, Projektdaten, Aufgaben (Häkchen/Auswahl/Datum sofort, Titel entprellt über
  `createAutosave`, „Aufgabe hinzufügen“), Tickets („Ticket zuordnen …“ mit Mehrfachauswahl,
  „Herauslösen“) und nächsten Terminen. Anlegen/Bearbeiten im Rasterdialog; bestehende Projekte
  speichern sich selbst (`wireAutosaveDialog`, „Fertig“). Der Balken ist die vorhandene `.quota`
  mit Breite über `--pct` (`.quota-fill.is-pct`), kein `style="width"`.
- **Kundenakte**: die Kachel des Service Desks (`summaryItems`) bekommt hinter „Aktive Verträge“ den
  Zähler „Laufende Projekte“ und bis zu zwei Zeilen „Projekt: Name“ mit „✓/!/✕ n % vom Budget (Wort)“ —
  nur wenn der Kunde laufende Projekte hat, nie mit Beträgen (kind `count`, `severity` bei Warnung/
  Überschreitung). Der Link führt zu `#/projekte?customer=<uuid>`.
- **Abrechnung (nur Anzeige)**: `GET /api/billing/preview` und `GET /api/billing/runs/:id` ergänzen je
  Position mit `ticketId` `projectId`/`projectName` aus dem **aktuellen** Ticket
  (`PROJECTS.annotateItems`). Nichts davon gelangt in Snapshot, Positionen oder Prüfsumme. Vorschau und
  Laufakte zeigen das Etikett „Projekt: Name“ und unter der Tabelle „Nach Projekt“ (Stunden aus
  Tätigkeiten, Betrag aller Positionen, „Preis offen“ gezählt).
- **Demo**: `seed-demo.js` legt für die Musterbau GmbH das Projekt „Serverumzug“ an (aktiv, Budget
  40 h, vier Aufgaben, davon zwei erledigt) mit zwei zugeordneten Demo-Tickets (Demo-Beschreibung,
  Zeiten 9 h + 15 h = 24 h = **60 %**, ein Termin in drei Tagen). Die Tickets entstehen nach dem
  Demo-Abrechnungslauf und bleiben offen; sie geben sich im Kundenportal frei wie die Standard-Tickets.
  Zähler `projectsCreated`/`projectTicketsCreated` im Bericht, `ticketsCreated` zählt weiter die zwölf
  Standard-Tickets. Idempotent über Kunde + Projektname bzw. Tickettitel.
- **Tests**: `test/projects.test.js` (Budgetrechnung, Validierung, Migration, Zuordnung, Autosave-Feld,
  Aufgaben, Termine, Rechte inkl. Preise, Filter, Kundenakte, Abrechnungsanzeige, Löschen,
  Papierkorb), `test/seed.test.js` (Demo-Projekt).

### Angebote und Beschaffung (Welle 4, 2026-09-30, Migration 42)

Angebot mit Positionen, PDF, Versand, Annahme (Portal oder intern) und Übergang in Ticket und Material
(Lückenanalyse P11). Code: `lib/quotes.js` (Fachlogik, Schema, Nummernkreis, Summen, Versionen,
Annahme, Auftrag, Beschaffung), `lib/quotes-routes.js` (Mitarbeiter- und Portal-Routen, Mailversand),
`lib/quote-pdf.js` (PDF), `lib/quotes-seed.js` (Demo), `public/quotes.js` (Oberfläche `#/angebote`),
Portal `portal/public/angebote.{html,js}`. Handbuch: Kapitel „Angebote und Beschaffung“.

- **Tabellen** (Migration 42, rein additiv): `quotes` (Kopf und Zustand; `customer_ref` ohne
  Fremdschlüssel wie bei `billing_runs`, `portal_ref` opak für das Portal, `demo`),
  `quote_versions` (Positionen als `items_json`, Texte, Gültigkeit, Ansprechpartner, `company_json` =
  Firmenstand zum Versand, `content_sha256`, `locked_at`), `quote_events` (Verlauf inkl. Mailkopie),
  `quote_lines` (Beschaffungsstand je angenommener Position, Verweis auf das Material),
  `quote_counters` (Nummernkreis je Jahr). Trigger: eine festgeschriebene Version (`locked_at` gesetzt)
  lässt sich weder ändern noch löschen; die Angebotsnummer ist unveränderlich.
- **Nummernkreis** `AN-JJJJ-####`: vergeben erst beim **ersten Versand** (`lockAndMarkSent`, Zähler je
  Jahr in derselben `BEGIN IMMEDIATE`-Transaktion wie das Festschreiben) — lückenlos auch bei
  parallelen Prozessen (Test mit vier Prozessen), ein gescheiterter Versand verbraucht nichts,
  verworfene/stornierte Entwürfe reißen keine Lücke. Bis dahin trägt `quotes.number` den internen
  Platzhalter `ENTWURF-<uuid>` (API: `number: null`, `label: "Entwurf"`; Suche ignoriert ihn);
  Migration 45 lässt ihn per Trigger genau einmal durch eine echte Nummer ersetzen. Mail-Vorschau
  eines Entwurfs: Platzhalter `[Angebotsnummer]` in Betreff/Text/Dateiname, `send` ersetzt ihn.
  Anlegen/Ansehen mit `ticketId`: nur bei Sichtrecht auf das Ticket (`PERMISSIONS.ticketVisible`,
  sonst 404 bzw. `ticket: null`). Angebote werden nie gelöscht (nur storniert). Entwürfe eines endgültig
  gelöschten Kunden gehen mit (`purgeDraftsOf`), versendete bleiben; beim Zusammenführen ziehen alle mit.
- **Geld**: Cent (ganze Zahlen), Menge in Tausendsteln, Rabatt/Steuersatz in Basispunkten;
  Zeilenbetrag und Rabatt kaufmännisch gerundet (BigInt, keine Fließkomma-Fehler), Steuer je Steuersatz
  aus der Netto-Summe. Optionale Positionen zählen nur, wenn der Kunde sie bei der Annahme wählt.
  Einheiten wie beim Material (`Stk, m, h, Pausch., kg, l, Pkg.`).
- **Status** `entwurf → versendet → angenommen | abgelehnt | abgelaufen | storniert`. `abgelaufen`
  wird beim Lesen nachgezogen (`expireDue`) und gilt auch schon ohne diesen Lauf (Anzeige und
  Portal). Neue Version aus `versendet | abgelehnt | abgelaufen` (Status zurück auf `entwurf`,
  `revision_from` merkt den Stand, „Überarbeitung verwerfen“ stellt ihn wieder her); `angenommen` und
  `storniert` sind endgültig.
- **Routen** (`/api/quotes`, hinter Anmeldung und Rechtetabelle): `GET /` (Filter `status`, `customerId`,
  `ticketId`, `q`; Zähler je Status), `POST /` (auch aus `ticketId`), `GET|PUT /:id` (Teiländerung, Autosave;
  `?version=n` liest eine ältere Version), `POST /:id/new-version`, `DELETE /:id/revision`,
  `GET /:id/pdf?version=`, `GET /:id/mail-preview`, `POST /:id/send` (verlangt `confirm: true`),
  `POST /:id/decision` (intern annehmen/ablehnen), `POST /:id/cancel`, `POST /:id/order` (Auftrag
  idempotent wiederholen), `PUT /:id/procurement`.
- **Rechte** (Katalog in `packages/stack-core/stack-perms.js`, Kopien in allen Apps): `angebote.sehen`
  (Standard, lesend), `angebote.bearbeiten` (Standard), `angebote.versenden` (kein Standard).
  Schreiben, Versenden, PDF und Mailvorschau zusätzlich mit `preise.sehen`; ohne `preise.sehen`
  fallen alle Beträge aus den JSON-Antworten (`stripPrices`, neue Schlüssel `grossCents`, `taxCents`,
  `taxLines`, `lineNetCents`, `lineGrossCents`, `discountCents`, `discountBp`, `optionalNetCents`).
  Rollenvorlagen: Buchhaltung bekommt alle drei, Techniker mit RMM-Vollzugriff zusätzlich Versenden,
  Werkstatt ohne Bearbeiten.
- **Versand**: Vorschau (`mail-preview`) und `send` mit `confirm: true` sind die Rückfrage; das
  Angebot wird in einer Transaktion festgeschrieben und auf `versendet` gesetzt, danach geht die Mail mit PDF
  (Firmenstand aus settings `GET /api/internal/company`, Absendername und Signatur eingeschlossen)
  über den vorhandenen Mailweg. Scheitert die Mail, bleibt die Version festgeschrieben, Ereignis
  `mail_fehler`, „Erneut senden“ wiederholt dieselbe Version. Mailtext und PDF-Prüfsumme stehen als
  Kopie in `quote_events`; am Ursprungsticket steht ein Verlaufsereignis `quote_sent`.
- **Portal** (`/api/internal/portal/quotes`, `…/:ref`, `…/:ref/pdf`, `POST …/:ref/decision`, angehängt
  über `extend` in `lib/portal-internal.js`): nur Angebote des Kunden aus dem signierten Kontext, nie
  Entwürfe (auch nicht eine laufende Überarbeitung); Zugang „eigene“ sieht nur an ihn adressierte
  (`contact_central_id` der versendeten Version). Annahme: Name (mindestens 2 Zeichen), ausdrückliche
  Bestätigung, gewählte optionale Positionen, `version` (veraltete Version wird abgelehnt), IP-Adresse
  aus dem Portal; nur im Status `versendet` und nicht abgelaufen; Zeitstempel und Kontakt stehen am
  Angebot und im Verlauf. Gleichzeitige Annahmen: genau eine gewinnt (`BEGIN IMMEDIATE`).
- **Auftrag**: `createOrder` (idempotent) nutzt das Ursprungsticket, wenn es offen ist und demselben Kunden
  gehört, sonst wird „Auftrag AN-…: Betreff“ angelegt (zuständig: Ersteller). Jede Position wird als
  `ticket_materials` erfasst (`billing_run_id` leer, `used_on` = Tag der Annahme); Positionen mit
  Rabatt als eine Pauschale (`Pausch.`, Menge 1) zum Netto-Zeilenbetrag. Fehler landen in
  `quotes.order_error`; die Akte zeigt „Auftrag anlegen“. Die Abrechnung nutzt für Material den
  Steuersatz des Vertrags. Beschaffung: `quote_lines.procurement` `offen|bestellt|geliefert`, sperrt nichts.
- **Kundenakte**: `GET /api/internal/customers/:centralId/summary` liefert den Zähler „Offene
  Angebote“ (Entwurf + versendet) hinter den drei Zählern, nur für Aufrufer mit `angebote.sehen`
  und nur, wenn der Kunde Angebote hat.
- **Ticket-Verlauf**: Ereignisarten `quote_created`, `quote_sent`, `quote_accepted`, `quote_declined`,
  `quote_cancelled`, `quote_order` (Text in `payload.text`, Präfix `quote_` in `eventTextFor`).
- **Grenzen**: keine Rechnung, keine Übergabe als Angebot an sevDesk/lexoffice, kein eigener
  Artikelstamm (Vorschläge aus dem bisherigen Material), keine Lieferantenbestellung, keine
  Unterschriftsfunktion über Name und Bestätigung hinaus.

### Monatsbericht (Paket Q, Ausbau-Runde 2026-09-24)
- SLA-/Leistungsbericht **je Kunde und Kalendermonat** (`JJJJ-MM`, Europe/Berlin — anders als die
  „Berichte“ oben, die reine UTC-Tage nehmen: ein Monatsbericht muss zur Ortszeit des Kunden
  passen, siehe `lib/monthly-report.js#monthBounds`, das auch die Zeitumstellung im März/Oktober
  richtig rechnet). Rechte wie der Leistungsnachweis: kein `requireAdmin`, jeder angemeldete
  Nutzer von tickets darf ihn sehen; ein Kunde im Papierkorb ist 404.
- **Deckblatt**: Kunde, Ansprechpartner, Zeitraum, Erstellungszeitpunkt.
- **Kennzahlen**: Tickets neu / gelöst / zurzeit offen (Schnappschuss zur Berichtserstellung, kein
  rückwirkender Monatswert — es gibt keine Statushistorie, aus der sich der Bestand an einem
  vergangenen Tag rekonstruieren ließe), Reaktions- und Lösungszeit als Median **und**
  90.-Perzentil (`lib/reports.js#percentile`, „keine Daten“ statt 0 bei leerer Liste), SLA-
  Einhaltung in Prozent je Frist mit erfüllt/verletzt **als Wort** (im PDF kein ✓/✕ — außerhalb
  WinAnsi, siehe unten; in der Oberfläche die gewohnten Zeichen), Kontingentverbrauch je Vertrag
  **im Berichtsmonat** (nicht die laufende Vertragsperiode), abrechenbar vs. nicht abrechenbar je
  Zeitart.
- **Ticketliste**: jedes Ticket, das im Monat angelegt **oder** gelöst wurde **oder** eine
  Tätigkeit im Monat hat (weiter gearbeitet an einem älteren Fall) — mit Kategorie, Priorität,
  Status, im Monat erfasster und abgerechneter Zeit.
- **Tätigkeiten-Summen je Mitarbeiter und Zeitart** — dieselbe Funktion wie im Reiter „Berichte“
  (`lib/reports.js#activityBreakdown`, jetzt mit optionalem `customerId`), damit beide Ansichten
  für denselben Kunden und Zeitraum dieselben Zahlen zeigen.
- Aufruf: „Monatsbericht“ an jedem Kunden in den Kunden-Meldeformularen
  (`#/monatsbericht?customer=<id>`) oder über Auswertung → „Monatsberichte“; Monat wählbar
  (`<input type="month">`), Vorgabe **Vormonat**. Sammel-ZIP über „Alle als ZIP“ — nur Kunden mit
  Aktivität im Monat bekommen ein PDF, sonst wäre die Datei nur leeres Papier.
- **PDF** (`?format=pdf`): dasselbe Kopfband wie der Leistungsnachweis (Logos, Titel, Markenname),
  jetzt als gemeinsamer Baustein in `lib/nachweis-pdf.js` (`headerBand`/`tableHead`/`tableRow`/
  `ensureSpace`/`winAnsi`, parametrisiert statt kopiert) — Zeichenlogik in
  `lib/monthly-report-pdf.js`. Das ZIP baut `lib/simple-zip.js` (Methode „store“, keine
  Kompression) — bewusst ohne die npm-Abhängigkeit `archiver`, die anderen PDF-Berichte im Stack
  kommen ebenfalls ohne zusätzliche Pakete aus.
- **Optionaler monatlicher Versand**: Einstellungen → Schalter „Monatsbericht automatisch versenden“
  (Vorgabe **aus**, `lib/settings.js#reportMonthlyAuto`). Eingeschaltet verschickt der Minutenjob
  am 1. jedes Monats, 06:00–07:59 Uhr Ortszeit, an `tool-tickets` je Kunde mit Aktivität im
  Vormonat ein Ereignis `tickets.report_monthly` mit dem PDF als Anhang (settings-notify kann seit
  2026-09-24 Anhänge, Vertrag Einstellungen 5.3). Gegen Doppelversand schützen die Tabelle
  `report_runs` (Migration 50, siehe „Kundenbericht“ unten; vorher ein Merker im Speicher) plus
  settings' `dedupeKey`, wie beim RMM-Monatsbericht in `doku`
  (`rmm-monthly-report-routes.js#createMonthlyReportJob`, dasselbe Muster).
- Die Auswertung selbst braucht keine Migration (`tickets`, `time_entries`, `contracts`); die
  Tabelle `report_runs` kam mit dem Kundenbericht.

### Kundenbericht (P10 monatsbericht, Nachtlauf „Verbundenheit“ 2026-10-01)
- Der Monatsbericht ist der **eine Kundenbericht**: `lib/customer-report.js#enrich` ergänzt den Bericht
  aus `lib/monthly-report.js` um `availability` (status), `security` (doku), `deadlines` (doku +
  eigene Verträge), `csat` und `notes`. Die Quellen holt `lib/report-sources.js` mit
  `CUSTOMERS_INTERNAL_SECRET` (`X-Origin-App: tickets`, 5 s Zeitlimit); jeder Fehler ist
  `{ available: false, reason }` und wird im PDF/auf dem Bildschirm zu „Keine Daten verfügbar“ mit
  Grund — der Bericht entsteht immer. Ohne zentrale Kundenkennung wird gar nicht erst angefragt.
  - status `GET /api/internal/report/monthly?customer=<central>&month=JJJJ-MM`: Verfügbarkeit %,
    Störungen und Ausfallminuten je Monitor (nur http/tcp/ping/dns/smtp) und gesamt, nach Prüfungen
    gewichtet (`status/lib/monthly-report.js`).
  - doku `GET /api/internal/report/monthly?customer=&month=`: Geräte, Patch-Compliance, Backup,
    Virenschutz, Alarme am Monatsende, verdichtet aus dem RMM-Monatsbericht
    (`doku/lib/customer-report.js`).
  - doku `GET /api/internal/deadlines?customer=&days=90` (P17, Normalform `{kind, title, due,
    daysLeft, url, severity}`) und `GET /api/csat/summary` (P16, über `app.publicApi.dispatcher`,
    404/403 = Abschnitt entfällt). Beide werden nur **aufgerufen**; ihre Routen stehen in den
    Paketen P17/P16.
  - Fristen der eigenen Verträge: aktive Verträge mit `renews_at` in den nächsten 90 Tagen oder
    bereits verstrichen, direkt aus `contracts`.
- PDF-Reihenfolge: Zusammenfassung, Tickets und SLA, Zeiten, Verfügbarkeit, Geräte und Sicherheit,
  Fristen, Zufriedenheit, Hinweise. Bildschirm: dieselben Karten (`monthlyExtraHtml` in `app.js`).
- **Management-CSV** `GET /api/reports/monatsuebersicht.csv?month=`: eine Zeile je aktivem Kunde
  (`CSV_COLUMNS` in `lib/customer-report.js`), BOM/Semikolon/CRLF, Dezimalkomma, leer statt 0 bei
  fehlenden Daten, keine Beträge. Rechte wie alle `GET /api/reports/…` (`abrechnung.sehen`).
- **Migration 50** `report_runs(month, kind, sent_at, sent_by, detail)`, `UNIQUE(month, kind)`:
  `runMonthlyReportSend` prüft und schreibt dort (erst nach vollständigem Erfolg), ein Lauf zur
  Zeit. Ablage der freigegebenen PDFs seit Migration 55 (Paket H1) als Datei, siehe „Datenhaltung“.

### Meldeformular (öffentlich)
- Je Kunde ein Token (24 Byte, base64url), aktivieren / deaktivieren / erneuern in der
  Kundenverwaltung; der volle Link entsteht aus `PUBLIC_BASE_URL`.
- Felder: Name, E-Mail, Betreff, Beschreibung, Dringlichkeit (normal / hoch), Honeypot.
- Ergebnis: Ticket mit Quelle `formular`, Kategorie „Störung“, erster aktiver Vertrag des Kunden;
  der Melder sieht die Ticketnummer.

### Statusseite für den Melder (öffentlich)
- Jedes Ticket bekommt beim Anlegen ein eigenes Token (24 Byte = 192 Bit, base64url). Der daraus
  gebaute Link `PUBLIC_BASE_URL/t/<token>` steht in der **Eingangsbestätigung** und in der
  **Lösungsmeldung** und im Ticketdetail (maskiert, mit Aufdecken und Kopieren).
- Die Seite zeigt: Nummer, Titel, **Status als Wort**, Eingang, letzte Bearbeitung, die eigene
  Meldung und die **öffentlichen** Kommentare. Sie zeigt **nicht**: interne Notizen, Zeiteinträge,
  Anhänge, Zuständige, Benutzernamen oder irgendetwas eines anderen Kunden.
- „Antwort schreiben“ legt einen öffentlichen Kommentar mit Autor `melder` und Verlaufseintrag
  `public_reply` an. Der Status folgt der Kundenantwort-Regel (`onCustomerReply`, siehe
  „Tickets“) — genau wie eine Antwort per E-Mail. Beobachter werden benachrichtigt.
- Honeypot wie beim Meldeformular (gefüllt → 200, aber ohne Kommentar), Rate-Limit 60/min für die
  Seite und 10/min für Antworten.
- Ältere Tickets (aus der Zeit vor dieser Erweiterung) bekommen ihr Token einmalig durch die
  Migration nachgetragen.

### Tags, Kategorien, Vorlagen und Checklisten
- **Tags** sind frei vergebbare Etiketten (Name + Farbe aus einer festen Palette: grau, blau,
  grün, gelb, rot). Angelegt werden sie auf der Seite „Kategorien, Gruppen, Tags & Vorlagen“ (Einstellungen › Stammdaten), vergeben im Ticket (Auswahlliste +
  „Hinzufügen“, Entfernen über das ✕ am Etikett, beides mit der Tastatur bedienbar). Die
  Ticketliste filtert nach Tag; in jeder Zeile stehen die Tags unter dem Titel. Die Farbe ist
  immer nur Verstärkung — der Name steht überall dabei. Höchstens 20 Tags je Ticket.
- **Kategorien** ordnen Tickets grob ein (Störung, Anfrage, Änderung, Projekt sind vorbelegt).
  Umbenennen zieht bestehende Tickets mit; Deaktivieren nimmt die Kategorie aus der Auswahl,
  lässt sie an bestehenden Tickets aber stehen. Löschen einer benutzten Kategorie verlangt eine
  ausdrückliche Bestätigung (die Tickets behalten den Text).
- **Ticket-Vorlagen** (`ticket_templates`) füllen Titel, Beschreibung, Priorität, Kategorie, Gruppe,
  Tags und eine Liste von Aufgaben vor (Paket D3, Migration 54). Im Dialog „Ticket anlegen“ steht
  „Vorlage“ direkt unter dem Kunden; danach lässt sich noch alles ändern. Höchstens 50 Aufgaben je
  Vorlage. Eine Vorlage kann **stillgelegt** werden (nicht mehr wählbar) und „Aufgaben vor dem
  Schließen erledigen“ verlangen: der Wert wandert beim Anlegen nach `tickets.require_checklist_before_close`.
  Pflegen darf nur, wer „Stammdaten verwalten“ hat; Demo: „Neuer Mitarbeiter einrichten“, „Gerät austauschen“,
  „Störung Drucker“.
- **Aufgaben** am Ticket (Tabelle `ticket_checklist`, Karte „Aufgaben“): hinzufügen, abhaken (mit Name und
  Zeitpunkt; Verlaufseintrag `task`, nur bei echter Änderung), umbenennen, löschen, per Pfeilknopf umordnen
  (`PATCH /api/checklist/:id {move}`), nachträglich aus einer Vorlage anhängen
  (`POST /api/tickets/:id/checklist/from-template`, Verlaufseintrag `tasks_template`). Das Kästchen ist
  24 × 24 px groß (`label.check`), der Fortschritt steht als „x von y erledigt“ dabei. Offene Pflicht-Aufgaben
  sperren das Lösen/Schließen ohne Bestätigung (409 `tasks_open`, Bestätigung `confirmOpenTasks` mit dem
  Recht „Tickets bearbeiten“; Massenaktion, API und „sofort erledigt“ beim Anlegen lehnen ab; Automatik,
  Mail-Eingang, Zusammenführen und Portal nicht betroffen). Aufgaben sind nie im Kundenportal oder
  Statuslink sichtbar. API v1: `GET /tickets/:id/tasks`, `POST /tickets/:id/tasks/:taskId/done`.
- **Textbausteine** (`text_templates`, Routen `/api/text-templates`): Antworten und Tätigkeitsbeschreibungen mit
  Bereich Team/persönlich, Kürzel (`/kurz` + Tab im Textfeld), Kategorie, aktiv und Einfüge-Zähler. Team-Bausteine
  pflegt nur „Stammdaten verwalten“; persönliche sieht niemand sonst (404, auch nicht Administratoren).
  Variablen `{{kunde}}`, `{{ansprechpartner.vorname|name|anrede}}`, `{{ticket.nummer|betreff}}`,
  `{{techniker.name|vorname}}`, `{{firma}}`, `{{heute}}`, `{{frist}}` löst der Server auf
  (`lib/reply-templates.js`, Kern `public/reply-template-core.js`); Unbekanntes bleibt als `[?name]` stehen, die
  Vorschau (`POST /api/text-templates/:id/render`) zeigt es vor dem Einfügen, `…/:id/use` zählt. Automatisierungs-
  regeln verwenden nur Team-Bausteine.

### Anhänge
- Upload am Ticket und an einem Kommentar (dort gehen die Dateien bei „An Melder senden“ als
  E-Mail-Anhang mit). Höchstens **5 Dateien je Vorgang**, **10 MB je Datei**.
- Erlaubt sind Bilder (.jpg, .jpeg, .png, .gif, .webp), .pdf, Office (.doc, .docx, .xls, .xlsx,
  .ppt, .pptx, .odt, .ods), .txt, .log, .csv und .zip. Geprüft werden Endung, behaupteter
  Inhaltstyp **und** die tatsächlichen ersten Bytes der Datei (Magic Bytes, `lib/attachments.js
  checkMagicBytes()`) — eine als `.pdf` getarnte andere Datei kommt nicht durch, egal was Endung
  oder MIME-Typ behaupten. Das gilt seit der Nachrunde 2026-09-24 für **alle drei** Wege gleich:
  Mitarbeiter-Upload am Ticket, Mail-Eingang und Kundenportal (vorher nur das Portal). Bewusst
  nicht erlaubt sind .svg (kann Skript enthalten) und ausführbare Formate.
  - Mitarbeiter-Upload: eine inhaltlich nicht passende Datei wird abgelehnt (verständliche
    Meldung, keine Entwicklerbegriffe), Datei kommt gar nicht erst an.
  - Mail-Eingang: ein nicht passender Anhang wird weggelassen, ohne die ganze Mail zu verwerfen —
    ein Hinweis dazu steht im Verlauf des Tickets („Anhang „x“ nicht übernommen: Inhalt passt
    nicht zur Dateiendung“).
  - Kundenportal: wie bisher — die ganze Anfrage wird abgelehnt (siehe „Kundenportal“ unten).
- Ablage unter `TICKETS_DATA_DIR/attachments/<Ticket-ID>/<UUID>` — der Dateiname des Clients
  landet nur in der Datenbank und im Download-Kopf, nie im Pfad.
- Download immer als Datei (`Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`),
  nie im Browser dargestellt.
- Löschen darf nur, wer die Datei hochgeladen hat, oder ein Administrator; die Datei verschwindet
  dabei auch von der Platte.

### E-Mail-Versand (optional)
- Bei gesetztem SMTP: Eingangsbestätigung mit Ticketnummer nach Anlage per Formular oder per
  E-Mail, Lösungsmeldung bei Status `geloest`, und **Antworten aus dem Ticket heraus**.
- Antworten: öffentlicher Kommentar mit dem Schalter „An Melder senden“. Betreff
  `[T-1234] <Titel>` (die Nummer in Klammern ist der Anker, an dem eine Antwort des Kunden wieder
  dem Ticket zugeordnet wird), Signatur aus den Einstellungen, Anhänge des Kommentars bis zu einer
  Summe von 10 MB; `In-Reply-To`/`References` aus der letzten Mail des Ticketstrangs, damit die
  Antwort im Postfach des Kunden im selben Strang landet.
- Eine interne Notiz lässt sich nicht an den Melder senden — der Versuch wird mit einer Meldung
  abgelehnt statt stillschweigend ignoriert. Ohne Melder-Adresse oder ohne SMTP ist der Schalter
  ausgegraut und nennt den Grund.
- Ohne SMTP passiert nichts, keine Fehler, keine UI-Elemente.

### E-Mail-Eingang (IMAP, optional)
- Ist `TICKETS_IMAP_HOST` gesetzt, ruft der Dienst **alle 60 Sekunden** ungelesene Nachrichten ab,
  verarbeitet sie und markiert sie als gelesen. **Gelöscht wird nie** — das Postfach bleibt die
  Quelle der Wahrheit.
- Betreff enthält `[T-1234]` → öffentlicher Kommentar am Ticket, **aber nur, wenn der Absender zu
  diesem Ticket gehört** (Melder-Adresse, ein Kontakt des Ticket-Kunden, oder dieselbe Domain wie
  ein Kontakt des Kunden — Sicherheitsreview 2026-09-24, §12 Befund 3). Ohne diese Zugehörigkeit
  entsteht statt eines Kommentars ein **neues, nicht zugeordnetes** Ticket, die im Betreff genannte
  Nummer bleibt als Verlaufseintrag stehen — sonst könnte jeder mit einer erratenen oder aus einer
  weitergeleiteten Mail abgelesenen Ticketnummer einem fremden Kunden eine Nachricht
  „unterschieben“, sichtbar über den Statuslink oder das Kundenportal. „Dieselbe Domain“ zählt nur
  bei einer Firmendomain, nie bei Freemail (`GENERIC_DOMAINS` aus `lib/customer-lookup.js`). Hat
  der eigene Mail-Eingang den Absender **nicht** authentifiziert (`mxAuthenticated`), hängt die
  Mail nur als markierter Kommentar an (`origin='mail_unverified'`, Wort „Absender nicht
  verifiziert“, Ereignis `mail_unverified`, nach außen „Absender nicht bestätigt“) — ohne
  Statusänderung, Wiedereröffnung, Folgevorgang oder Friständerung. Sonst folgt der
  Kundenantwort-Regel (`onCustomerReply`, siehe „Tickets“); bei einem Folgevorgang hängen Kommentar
  und Anhänge dort. Eine Antwort des Kunden zählt **nicht** als Reaktion im SLA-Sinn.
- Sonst entsteht ein neues Ticket (Quelle `email`, Priorität normal, Kategorie „Störung“). Der
  Kunde wird über die Absenderadresse gesucht: exakte Kontakt-E-Mail → Melder-Adresse aus der
  Ticket-Historie → eindeutige Firmendomain. Findet sich nichts, gehört das Ticket dem
  Sammelkunden **„Unzugeordnet“** und wird von Hand umgehängt. (Freemail-Domains wie gmail.com
  und mehrdeutige Domains gelten ausdrücklich als „nicht gefunden“.) Der **Ansprechpartner**
  (`contact_central_id`, steuert u. a. die Portal-Sichtweite „eigene Tickets“) wird dabei nur
  automatisch gesetzt, wenn der eigene Mail-Eingang die Echtheit des Absenders über den Header
  `Authentication-Results` bestätigt (`dmarc=pass`, oder `dkim=pass` mit zur Absenderdomain
  passender Signatur). **Fehlt dieser Header oder bestätigt er nichts, bleibt der Ansprechpartner
  leer — ein Techniker ordnet ihn dann von Hand über das Feld „Ansprechpartner“ in der Ticketakte
  zu.** Beim zentralen Mail-Eingang über settings (Microsoft 365/IMAP-Weiterleitung) hängt das
  davon ab, ob der vorgeschaltete Mailserver diesen Header setzt.
- Anhänge der Mail werden übernommen — dieselben Grenzen wie beim Upload, inklusive Magic-Bytes-
  Prüfung (siehe „Anhänge“ oben); nicht erlaubte oder inhaltlich nicht passende Dateien fallen
  weg, die Mail wird trotzdem zum Ticket — ein inhaltlich abgelehnter Anhang hinterlässt zusätzlich
  einen Hinweis im Verlauf des Tickets.
- **Nicht** zu Tickets werden: Auto-Antworten und Abwesenheitsnotizen (`Auto-Submitted`,
  `Precedence: bulk/list/junk`, `X-Auto-Response-Suppress`, Verteilerlisten, typische Betreffe),
  Bounces (leerer `Return-Path`, Absender `MAILER-DAEMON`/`postmaster`) und Mails von der eigenen
  Absenderadresse (Schleifenschutz). Sie werden vermerkt und beim nächsten Durchlauf nicht erneut
  geprüft.
- Jede Nachricht wird über ihre `Message-ID` genau einmal verarbeitet; fehlt sie, entsteht eine
  stabile Ersatzkennung aus Absender, Betreff, Datum und Textanfang.
- HTML-Mails werden zu Text (bevorzugt der Textteil der Mail, sonst die von Tags befreite
  HTML-Fassung). Mails über 20 MB werden übersprungen.
- Bei Anlage per Mail bekommt der Absender eine Bestätigung mit Ticketnummer — nur, wenn SMTP
  eingerichtet ist.

### Mehrere Postfächer, Routing-Regeln, gekürzte Zitate (Migration 36)
Verwaltung → **E-Mail-Eingang** (Recht `einstellungen.verwalten`, Routen `/api/settings/mailboxes`,
`/api/settings/mail-rules`). Code: `lib/mailboxes.js` (Daten, Regeln, Verbindung prüfen),
`lib/mailbox-poll.js` (Abruf), `lib/mailbox-secrets.js` (Zugangsdaten), `lib/mail-quote.js`
(Zitate/Signaturen), `public/mailboxes.js` (Oberfläche). **Ohne Postfach-Zeile ändert sich nichts:**
der Eingang über `TICKETS_IMAP_*` bzw. den zentralen Konnektor, Priorität normal, Kategorie
„Störung“, Sammelkunde „Unzugeordnet“, Antworten über den bisherigen Versandweg.
- **Postfach** (Tabelle `mailboxes`): Name, Adresse, Art `imap` (tickets ruft es selbst ab: Server,
  Port, TLS, Benutzer, Passwort, Ordner; alle 60 s, nur ungelesene, `Seen` setzen, nie löschen —
  dieselbe Technik wie der Umgebungs-Abruf, `mail-inbound.js pollOnce`) oder `central` (höchstens
  eines; die Mails liefert der Konnektor in settings, das Postfach trägt nur Vorgaben/Adresse/Signatur),
  Zielgruppe (`team_id`), Vorgabe-Kategorie und -Priorität, optional eigener SMTP-Zugang und eigene
  Signatur, Aktiv-Schalter. Ein Postfach löschen geht nur ohne Tickets daran (sonst deaktivieren).
- **Zuordnung einer Mail zum Postfach:** beim eigenen Abruf das abgerufene Postfach; beim zentralen
  Eingang (und als Rückfall) über die Empfängeradressen An/Cc/`Delivered-To`/`X-Original-To` gegen
  die Adressen aktiver Postfächer. Das Ticket merkt sich `mailbox_id`; der Verlauf nennt Postfach und
  Regel („Aus einer E-Mail angelegt (Postfach …)“).
- **Routing-Regeln** (Tabelle `mail_rules`, Reihenfolge = `sort_order`, **erste passende gewinnt**,
  Umsortieren über „Nach oben/unten“ bzw. `POST /mail-rules/order`): Bedingung `sender_domain` (Domain
  oder Unterdomain) oder `subject_contains` (ohne Groß-/Kleinschreibung), optional auf ein Postfach
  beschränkt; Wirkung Kunde (nur bei Absender-Domain), Gruppe, Kategorie, Priorität. Felder, die die
  Regel offen lässt, kommen aus den Vorgaben des Postfachs. **Kunde:** der bestehende Abgleich
  (Kontakt-E-Mail, Ticket-Historie, eindeutige Firmendomain) hat Vorrang; nur wenn er nichts findet,
  greift die Regel („Absender-Domain → Kunde“, Quelle `regel`), sonst „Unzugeordnet“. Eine Regel, die
  auf einen inzwischen gelöschten Kunden oder eine deaktivierte Gruppe/Kategorie zeigt, lässt das
  Ticket nie scheitern — die betroffene Vorgabe entfällt. `mail_rules.customer_id` steht in
  `VIS.CUSTOMER_REFS` (Purge löscht, Zusammenführen zieht um). „Regel probieren“ zeigt die Wirkung für
  Absender/Betreff/Postfach, ohne etwas anzulegen.
- **Antworten** gehen über das Postfach, über das das Ticket kam: mit eigenem SMTP-Zugang von dessen
  Adresse (Absendername = Postfachname), sonst über den allgemeinen Weg (Umgebung/zentraler
  Konnektor) mit der Postfach-Adresse als `Reply-To`. Die Signatur des Postfachs ersetzt die
  allgemeine (Platzhalter `{{techniker.*}}` gelten weiter). Ist das Postfach deaktiviert oder gelöscht,
  gilt der bisherige Weg.
- **Zugangsdaten** (IMAP-/SMTP-Passwort) liegen nur verschlüsselt (AES-256-GCM, Schlüssel per HKDF aus
  `TICKETS_MAILBOX_KEY`, kein Ersatzschlüssel; das Feld geht als AAD ein). Sie gehen nie an
  den Browser (nur „gespeichert“); ohne Schlüssel lehnt der Server Passwörter ab. Wird der Schlüssel
  gewechselt, gilt das Passwort als nicht gesetzt („Passwort fehlt oder ist nicht lesbar“) und wird
  neu eingegeben. Server müssen ein Rechnername mit Punkt oder eine IPv4 sein — nie `localhost`,
  Loopback, Link-Local oder ein Docker-Dienstname.
- **Verbindung prüfen** (Knopf im Dialog, auch für ungespeicherte Angaben; leeres Passwort = das
  gespeicherte): Anmeldung, Ordner und Zahl ungelesener Mails, bei eigenem SMTP dessen Anmeldung;
  Antwort immer mit Ergebnis in Worten (`Verbindung in Ordnung` / `Verbindung fehlgeschlagen` und je
  Teil ein Satz: Anmeldung abgelehnt, Server nicht gefunden, Verbindung verweigert, Zeitüberschreitung,
  Zertifikat, Ordner nicht gefunden). Ergebnis und letzter Abruf stehen am Postfach.
- **Zitate und Signaturen kürzen** (`lib/mail-quote.js`, beim Eingang jeder Mail): Erkannt werden
  Outlook (`Von:/Gesendet:/An:`-Kopfblock deutsch/englisch mit oder ohne Trennlinie,
  `-----Original Message-----`), Gmail/Thunderbird/Apple Mail (`Am … schrieb …:` / `On … wrote:`, auch
  zweizeilig, mit `>`-Zeilen), Signaturen (`-- `, Grußformeln am Ende, Handy-Fußzeilen), bei Mails
  ohne Textteil die Zitatbehälter im HTML. Der sichtbare neue Text steht in `description` bzw. im
  Kommentar; der abgetrennte Teil in `description_folded`/`body_folded` (in der Akte hinter „Zitat und
  Signatur anzeigen“), der **unveränderte Originaltext in `description_full`/`body_full`** (nur gesetzt,
  wenn etwas abgetrennt wurde). Im Zweifel wird nicht gekürzt: nur Zitat/leerer Rest, Inline-Antworten
  zwischen Zitatzeilen und Weiterleitungen (Betreff `Fwd:`/`WG:`) bleiben ungekürzt.
- **Schleifenschutz:** Auto-Antworten (`Auto-Submitted` ≠ `no`, `X-Auto-Response-Suppress`,
  `Precedence: bulk/list/junk`, Verteilerlisten, Bounces, typische Betreffe) erzeugen weder Ticket
  noch Kommentar noch Antwort; Mails von eigenen Adressen (alle Postfach-Adressen samt Benutzernamen,
  `TICKETS_SMTP_FROM`, Absender des zentralen Konnektors) werden ignoriert. Automatische Mails von tickets
  (Bestätigung, Gelöst) tragen `Auto-Submitted: auto-generated` und `X-Auto-Response-Suppress: All` (nur
  über SMTP direkt; der zentrale Konnektor kennt keine freien Kopfzeilen).
- **Demo:** `seed-demo.js` legt zwei inaktive Demo-Postfächer (`example.invalid`, ohne Zugangsdaten,
  werden nie abgerufen) und zwei ausgeschaltete Regeln an.
- **Nicht enthalten:** Postfächer über Microsoft Graph in tickets (das läuft weiter über den zentralen
  Konnektor in settings), IMAP IDLE, Regeln mit mehreren Bedingungen (UND/ODER), Inline-Bilder als
  Anhang, Absenderadresse pro Postfach über den zentralen Konnektor (dort gilt dessen Konto,
  Antwortadresse via `Reply-To`).

### Beobachter und Benachrichtigungen
- Jedes Ticket hat einen Schalter „Beobachten“. Wer ein Ticket anlegt, kommentiert oder zugewiesen
  bekommt, beobachtet es automatisch.
- Beobachter bekommen bei Kommentaren, Statuswechseln, Zuweisungen, Prioritätsänderungen und
  eingegangenen E-Mails einen Eintrag in der **Glocke** in der Kopfzeile (mit Zähler; neue
  Einträge werden zusätzlich als Text angesagt). Der Auslöser selbst bekommt nie eine Meldung
  über seine eigene Eingabe. Intern (`notifications`-Tabelle, `tickets/lib/notify.js`) bleibt der
  Eintrag unverändert bestehen; sichtbar ist er seit Re-Audit R4 nur noch in der Shell-Glocke
  (Posteingang), nicht mehr in einem eigenen Kopfleisten-Knopf.
- Zusätzlich eine E-Mail an den Techniker — aber nur, wenn seine Adresse in `users_seen` steht
  (also nachdem er die App einmal geöffnet hat) **und** SMTP eingerichtet ist, und höchstens
  **eine Mail je Nutzer, Ticket und 10 Minuten**. Ohne eigenes SMTP läuft Zuweisung/Kundenantwort/
  Kommentar stattdessen über `settings` `/api/internal/notify` (Kanal „In-App", `tickets.assigned`/
  `tickets.customer_reply`/`tickets.watch_update`) in den Posteingang der Shell-Glocke.
- **Neue Tickets ohne Zuständigen** (`tickets.new_unassigned`) gehen an dieselben Empfänger wie die Mail
  (`lib/staff-recipients.js`) und stehen seit 2026-09-30 auch in der Glocke: Werkseinstellung im
  settings-Ereigniskatalog (`settings/lib/events.js`) `inapp: true` (vorher `false`, deshalb kam nur
  die Mail). Wer sie nicht will, schaltet den Kanal unter „Mein Konto“ ab; eine vom Admin gesetzte
  Vorgabe (`notification_inapp_defaults`) hat Vorrang vor der Werkseinstellung.
- **Ansprechpartner-Cache** (`lib/customers-sync.js`, in allen Apps byte-identisch): Kontakte liegen nur
  im Arbeitsspeicher. Der erste Abgleich nach dem Start holt deshalb alles (`since=0`), erst danach
  Deltas; `sync.ensureContacts()` wartet darauf (Middleware auf `/api`, Mail-Abruf `ready`), höchstens
  ein Wiederholversuch je 10 s. Ohne das fanden 3CX-Suche, Popup und Mail-Zuordnung nach jedem Neustart
  bekannte Kontakte nicht (Live-Test 2026-09-30, B1).
- **KI-Karte**: Kopfzeile „Vorschlag · teilweise übernommen“, sobald ein Feld übernommen ist
  (`aiSuggestion.applied`); Ist-Werte von Gruppe/Kunde live aus dem Ticket (`pendingFields(..., names)`).
  Demo-Seed: Kontakt-Verknüpfung der Demo-Tickets/-Anrufe (`linkDemoContacts`, holt die Kontaktliste aus
  dem Kundenstamm) und ein Beispiel-Vorschlag mit abweichender Kategorie („Änderung“).

### Gerät und Wissenseinträge (optional, aus anderen Apps)
- **Betroffenes Gerät**: im Ticketdetail lässt sich ein Gerät aus der IT-Dokumentation (`doku`)
  zuordnen. Am Ticket bleibt nur ein Verweis (`{app, customerCentralId, deviceId, name}`),
  Gerätedaten werden nicht kopiert. Die Auswahlliste kommt über
  `GET http://doku:3000/api/internal/customers/<centralId>/devices` mit dem Header
  `X-Internal-Auth: CUSTOMERS_INTERNAL_SECRET`. Der Baustein erscheint nur, wenn der Kunde eine
  zentrale Kennung hat; ist doku nicht erreichbar oder kennt es den Kunden nicht, sagt der Dialog
  das in einem Satz, und das Ticket bleibt unverändert.
- **Passende Wissenseinträge**: ein Kasten in der Seitenspalte holt zum Tickettitel bis zu fünf
  Treffer über `GET http://know:3000/api/internal/search?q=<Titel>` (gleicher Header). Solange
  know diesen Endpunkt nicht hat (404) oder nichts passt, **bleibt der Kasten ganz aus** — ein
  Kasten, der immer „nicht verfügbar“ sagt, hilft niemandem.
- **Aus doku heraus anlegen (Geräteakte, seit 24.09.2026)**: „Ticket anlegen“ in doku's Geräteakte
  öffnet `#/new?customer=<uuid>&device=<key>&…` — `device` ist der Geräteakte-Schlüssel
  (`g<id>`/`r<id>`, `lib/doku-devices.js`). Der Anlegen-Dialog lädt die Geräteliste des
  vorbelegten Kunden wie sonst auch (`GET /api/customers/:id/devices`) und wählt darin den
  passenden Eintrag automatisch vor (Feld „Gerät“ im aufgeklappten „Erweitert“-Bereich) — genau
  dieselbe Zuordnung, die auch über „Gerät zuordnen“ von Hand entstünde.
- **Karte „Gerät“ (Paket rmm-im-ticket)**: bei Gerätebezug steht oben in der rechten Spalte der Akte eine Karte mit dem
  Zustand des Geräts aus doku (`GET /api/tickets/:id/device-brief` → `lib/device-brief.js` → doku `GET
  /api/internal/devices/:key/brief`; Nutzer als `?user=`, Gruppen als `X-Console-Groups`, Antwort bereinigt, 30 s Zwischenspeicher
  je Gerät und Nutzer, Ausfall 10 s, bei doku-Ausfall „Gerätedaten gerade nicht verfügbar“). Die Knöpfe „Fernzugriff“ (nur
  mit Recht und online), „Neustart anfragen“, „Skript ausführen“ und „Zur Geräteakte“ sind Übergabe-Links nach doku
  (`public/device-card.js`; `from=tickets:T-<Nr>&ticket=<id>&action=…`) — ausgeführt wird dort. **Rückkanal:** doku meldet
  die Handlung nach Erfolg mit `POST /api/internal/tickets/:id/rmm-note` (Dienst-Token nur von doku; Übergang
  `CUSTOMERS_INTERNAL_SECRET`; `kind` reboot|script|remote, `outcome` done|held, `detail`, `deviceKey`, `customer`, `actor`):
  interne Notiz (Autor `doku`, Wortlaut baut tickets), nur wenn Gerät und Kunde zum Ticket passen (409), 410 bei unbekanntem
  Ticket, höchstens 40 je Ticket und Stunde (429), ohne Wirkung auf Status, Reaktionszeit und Benachrichtigungen.
  **Gerät zuordnen/wechseln:** `PUT /api/tickets/:id/device` prüft, dass das Gerät zum Kunden des Tickets gehört (400), und
  schreibt Verlauf (`device`: zugeordnet / gewechselt mit vorherigem Namen / entfernt).
- **Geräteliste (Sammelaufruf)**: `GET /api/internal/devices/tickets-by-device?customer=&devices=`
  liefert die Zahl offener Tickets zu bis zu 200 Geräteschlüsseln in einem Aufruf — für die
  Spalte „Tickets offen“ von doku's Geräteliste, dieselbe Auth wie oben. Anders als
  `…/devices/tickets` (ein Gerät, offene UND erledigte Tickets) nur die offene Anzahl, ohne
  Titel/Nummern.
- **Runbook** (Paket J, Ausbau-Runde 2026-09-24): dieselbe Karte „Hilfen“ zeigt die mit dem Ticket
  verknüpften Durchläufe aus `runbooks` samt Fortschritt und Status (`GET
  http://runbooks:3000/api/internal/tickets/<id>/runs`, gleicher Header). Passt die Kategorie des
  Tickets zu einer Regel in runbooks (`GET .../api/internal/rules?category=<K>`), erscheint dort
  zusätzlich der Knopf „Runbook ‚R‘ starten“ — **ausschließlich auf diesen Klick**, tickets startet
  nie von selbst einen Durchlauf. Der Klick ruft `POST .../api/internal/runs` mit Ticketnummer,
  -titel und der absoluten Ticket-URL auf; runbooks legt den Durchlauf für den Kunden des Tickets
  an und verknüpft ihn (die Verknüpfung lebt in runbooks, `runs.ticket_id` — keine eigene Spalte in
  tickets nötig). Ohne zentrale Kundenkennung am Kunden bleibt der Baustein aus (runbooks könnte
  den Durchlauf sonst keinem Kunden zuordnen); ist runbooks nicht erreichbar, meldet der Start
  einen Fehler statt eines halb angelegten Durchlaufs. Der Start trägt sich in den Verlauf ein
  (`runbook`).
  **Rückkanal (Tiefe-Runde runbooks-tiefe, R3)**: der Start gibt Zuständigen, Frist (`due_at`, sonst
  SLA-Lösungsfrist) und Gerät (`device_ref_json`) mit; das Häkchen „Bei Abschluss Ticket auf
  ‚gelöst‘ setzen“ (Vorgabe aus) schickt `ticketStatusOnComplete: "geloest"`. runbooks meldet
  Beginn, Abschluss, erneutes Öffnen, Wiederaufnahme und Abbruch über `POST
  /api/internal/tickets/:id/runbook-note` (eigenes Geheimnis `TICKETS_RUNBOOKS_SECRET`, kennen nur
  tickets und runbooks; ohne Secret 404, unbekanntes Ticket 410). Jede Meldung wird ein
  **interner** Kommentar (Autor `runbooks`) plus Verlaufseintrag `runbook_update`; Wiederholungen
  mit demselben `key` sind ein No-op. Beim Abschluss mit Option setzt tickets den Status auf
  gelöst/geschlossen — nur vorwärts (schon gelöst/geschlossen bleibt), mit denselben Folgen wie
  von Hand (Melder-Mail „gelöst“, Hinweis an Beobachter). Die Karte zeigt je Durchlauf Zeichen +
  Status, „! Überfällig“, Zuständigen und Frist.
- **Wissensdatenbank — Rückverweis (Ausbau-Runde 2026-09-24 "Rückverweise")**: `GET
  /api/internal/tickets/by-know-entry/<id>` (Auth wie oben) liefert die Ticket(s), deren
  `know_entry_id` auf diesen Wissensartikel zeigt — know ruft das für den Abschnitt „Verwendet in
  Tickets" der Artikelansicht ab. Heute 1:1 (nur das Ticket, aus dem der Artikel entstand), die
  Route liefert trotzdem eine Liste.
- **Freigaben (share, dieselbe Runde)**: dieselbe Karte „Hilfen" zeigt „Freigaben zu diesem
  Ticket" (`GET /api/tickets/:id/shares`, tickets fragt share's `GET
  /api/internal/tickets/<Nummer>/shares` mit `CUSTOMERS_INTERNAL_SECRET` ab, `lib/shares-client.js`)
  sowie „Datei sicher teilen" — ein Link, der share mit vorbelegtem Kunden/Ticket öffnet
  (`?prefillCustomer=…&prefillCustomerName=…&prefillTicketNumber=…&prefillTicketUrl=…`, share
  übernimmt daraus nur das Anlegen-Formular, keine automatische Zuordnung ohne Klick auf
  „Freigabe erstellen").

### Alarm → Ticket (Tiefe-Runde, Paket alarm-ticket)
Ein zentraler Weg, auf dem status (Monitore), doku (RMM-Alarme, Tray-Hilfe) und lookup
(Watchlist) aus Alarmen Tickets machen: `POST /api/internal/alerts` (`lib/alerts.js`).
- **Auth:** eigenes Geheimnis `TICKETS_ALERTS_SECRET` als `X-Internal-Auth`, geprüft VOR dem
  App-Gate; ohne Secret, bei falschem Header immer 404 (nicht 403). Mengenbremse 600/min je
  Aufrufer, Rumpf höchstens 64 KB.
- **Nutzlast:** `source` (`status`|`doku-rmm`|`lookup`), `externalId` (Alarm-ID beim Sender,
  `[A-Za-z0-9._:/-]`, ≤ 200), `state` (`firing`|`resolved`, Vorgabe firing), `severity`
  (`critical`|`error`|`warning`|`info`), `title`, `text`, `url` (Deep-Link, http/https),
  `customerCentralId`, `ref` (Gerät/Monitor als Text), `deviceRef` (doku-Gerät, wie am Ticket),
  `at` (Zeitpunkt). Abgelehnt wird vor jedem Schreiben (400); `url` nur http(s) auf `DOMAIN`
  bzw. `*.DOMAIN`, ohne Zugangsdaten. Am Rand (Caddy) ist `/api/internal/*` von tickets 404.
- **Eindeutigkeit:** je (`source`, `externalId`) höchstens eine aktive Zeile (partieller
  UNIQUE-Index `WHERE active = 1`); braucht derselbe Alarm ein neues Ticket, tritt die alte zurück.
- **Schwere steigt** bei offenem Alarm (z. B. Warnung → kritisch): Notiz „Schwere erhöht“
  (`escalated`), Priorität bleibt.
- **Dedupe:** je (`source`, `externalId`) höchstens ein offenes Ticket (nicht gelöst/geschlossen).
  Doppeltes `firing` ohne Erholung dazwischen zählt nur mit (Antwort `duplicate`, keine Notiz);
  `firing` nach einer Erholung schreibt „Alarm erneut ausgelöst (n×)“ als interne Notiz
  (`refired`); `resolved` schreibt „Erholt um …“ (Europe/Berlin, `resolved`), mit `note` des
  Senders (≤ 500 Zeichen, etwa „Von Hand aufgelöst von …“) stattdessen „Aufgelöst um …“ plus Notiz.
  `stale` (Re-Audit R1, N8: doku schließt einen Alarm nach 24 h ohne Messwerte) schreibt „Alarm ohne
  Erholung geschlossen …“, setzt `ticket_alerts.state = 'stale'` und löst nie automatisch — `stale`
  zählt beim Auto-Lösen als nicht erholt; ein späteres `firing` gilt als erneut ausgelöst. Kein offenes
  Ticket → `ignored`. Ein neuer Alarm nach erledigtem Ticket gibt ein neues Ticket, verknüpft als
  „Bezug“ mit dem alten.
- **Auto-Lösen je Kunde** (Paket P7): das Ticket geht auf „Gelöst“, sobald alle seine Alarme
  erholt sind (`resolved-ticket`, Verlauf „Alarm erholt“), wenn der Kundenschalter
  „Automatisch schließen bei Entwarnung“ des Ticket-Kunden an ist (customers, Vorgabe an;
  `lib/customer-automation.js`, Cache 60 s, Ausfall → letzter Wert, sonst an; geholt VOR der
  Transaktion in `alerts.js policyFor`). Die globale Einstellung `autoResolve` (Vorgabe aus) gilt
  nur noch für Tickets ohne zentralen Kunden (Unzugeordnet) bzw. ohne eingerichteten Kundenstamm.
- **Rückkanal nach doku** (Re-Audit R1, N9): Einstellung `resolveSourceOnClose` („RMM-Alarm
  auflösen, wenn das Ticket gelöst oder geschlossen wird“, Vorgabe seit W0 (2026-09-30) AN; eine früher ausdrücklich gespeicherte Einstellung `false` bleibt unangetastet, nur der Default hat sich geändert — bestehende Installationen prüfen). An: setzt ein Mensch ein
  Alarm-Ticket (`source = monitoring`) auf gelöst/geschlossen, schickt `setStatus` nach dem Commit
  die aktiven, nicht erholten `doku-rmm`-Alarme des Tickets (höchstens 50) an
  `POST <DOKU_URL>/api/internal/rmm/alert-ticket-closed` (Geheimnis `TICKETS_ALERTS_SECRET`,
  `lib/alerts.js closeSourceAlerts`, wirft nie) und schreibt das Ergebnis als interne Notiz
  („Ticket gelöst: n Alarm(e) in Dokumentation aufgelöst.“ — der Name ist der Anzeigename der App, nicht das Kürzel; „Bleibt offen: …“ für Sonderalarme, oder „nicht
  aufgelöst: …“ bei Fehlern). Auto-Lösen (ohne Menschen) löst den Rückkanal nicht aus.
- **Sturmschutz:** mehr als N neue Alarm-Tickets je Kunde in M Minuten (Vorgabe 5 in 5) →
  weitere Alarme dieses Kunden landen als Notiz in EINEM Sammelticket „Alarmsturm bei …“
  (`grouped`). Solange es offen ist, gehen alle neuen Alarme des Kunden dorthin, auch nach dem
  Zeitfenster; Erholungen gesammelter Alarme ebenfalls. Beim Sammelkunden „Unzugeordnet“ zählt
  und sammelt jede Quelle getrennt.
- **Obergrenze** (Paket P7, fest): höchstens `HOURLY_TICKET_CAP` = 20 neue Alarm-Tickets je Kunde und
  Quelle in 60 Minuten, darüber derselbe Sammelticket-Weg. Mehr als 20 Alarme einer Quelle in
  60 Minuten → Zeile in `alert_floods` (Migration 48, in `VIS.CUSTOMER_REFS`, ohne UNIQUE wegen
  Zusammenführen) und Attention-Eintrag „Alarmflut bei <Kunde>: n Alarme/h“ (`warning`,
  `id` = `dedupeKey` = `tickets:alarmflut:<central>:<quelle>:<JJJJ-MM-TTThh>`), je Kunde und Quelle
  der jüngste der letzten 24 h, solange das Sammelticket offen ist (`lib/console.js`).
- **Kundenportal:** Alarm-Tickets (auch Sammeltickets) entstehen mit `portal_hidden = 1`, außer
  „Alarm-Tickets im Kundenportal zeigen“ ist an (Vorgabe aus). Die Beschreibung enthält nie einen
  internen Link; der steht nur in der Alarm-Tabelle der Akte und in internen Notizen.
- **Ticket:** Kategorie „Alarm“ (beim ersten Alarm angelegt, falls nicht vorhanden), Quelle
  `monitoring`, Priorität aus der Zuordnung Schwere → Priorität (Vorgabe kritisch/hoch/normal/
  niedrig), Vertrag/SLA, Anlage-Regeln und Anlage-Mail wie bei jedem Ticket. Kunde über
  `customerCentralId`; unbekannt, fehlend oder im Papierkorb → Sammelkunde „Unzugeordnet“ mit
  Hinweis im Text (dann auch ohne Gerät). Beschreibung mit Quelle, Betroffenem, Schwere, Zeit und
  Link zum Alarm.
- **Antwort:** `{ ok, action, ticket: { id, number, label, url, status } }` — die Sender merken
  sich Nummer und Link und zeigen sie am Alarm/Monitor/Eintrag (Rückverweis).
- **Ticketakte:** Kasten „Aus Alarm entstanden“ (bzw. „Gesammelte Alarme“) mit Zustand (Zeichen +
  Wort), Quelle, Schwere, Zähler, Zeit und „Zum Alarm“.
- **Einstellungen:** Einstellungen → „Alarme als Tickets“ (`GET /api/settings` →
  `alerts`, `PUT /api/settings/alerts`, Recht `einstellungen.verwalten`); zeigt auch, ob der
  Eingang bereit ist.
- **Daten:** Tabelle `ticket_alerts` (Migration 23), eine Zeile je Alarm und Ticket; die
  Sammelticket-Markierung ist eine Zeile mit `source = 'sammel'`. Kein `customer_id` — der Kunde
  steht am Ticket, ein Purge nimmt die Zeilen per `ON DELETE CASCADE` mit.
- Tests: `test/alerts.test.js`.

### Automatisierungsregeln (Workflow-Automationen, Migration 41, `lib/automations.js`)
- Regel = Name + Auslöser + **Bedingungsgruppen** + **Schrittliste**, gepflegt auf der Seite „Automationen“
  (Einstellungen › Abläufe). Gespeichert wird Version 2: `conditions_json = {v:2, groups:[[…],[…]], days?, once}`,
  `actions_json = {v:2, steps:[…]}`. **Innerhalb einer Gruppe gilt UND, zwischen den Gruppen ODER**
  (eine Verschachtelungsebene); keine Gruppe = gilt für jedes Ticket. Jede Bedingung kann mit „nicht“
  umgedreht werden.
- Auslöser: **„Beim Anlegen“** (`anlage`, synchron in der Anlage-Transaktion), **„Bei Änderung“**
  (`geaendert`, nach PATCH/PUT eines Nutzers am Ticket, nie durch eine Regel), **„Kunde antwortet“**
  (`kunden_kommentar`, in `onCustomerReply` für Mail, Statuslink und Portal; „Text“ prüft auch diese
  Antwort), **„Zeitgesteuert“** (`zeit`, Minutenjob über alle offenen Tickets, für Bedingungen mit
  Zeitbezug) und **„Bei Inaktivität“** (`inaktiv`, Minutenjob, seit *n* Tagen keine Änderung, Tage
  Pflicht). Die beiden Minutenjob-Auslöser laufen je Regel und Ticket **genau einmal**
  (`automation_runs`); bei den anderen ist „Höchstens einmal je Ticket“ ein Schalter der Regel.
- Bedingungen: Kunde, Vertrag (vorhanden / keiner / Art Stundenpaket, Flatrate, Einzelabrechnung),
  Kategorie, Priorität, Gruppe (auch „ohne Gruppe“), Quelle (E-Mail, Portal, Telefon, Alarm/Monitoring,
  Formular, intern, Wartungsplan), Betreff/Text enthält (Text = Beschreibung + bei „Kunde antwortet“ die
  Antwort), Status seit mindestens *x* Stunden (letzter Statuswechsel aus dem Verlauf), SLA wird knapp
  (`bald_faellig`) / gerissen (`verletzt`, pausierte SLA zählt nicht), Tag/Uhrzeit (Geschäftszeit ja/nein
  nach dem SLA-Kalender aus den Einstellungen, plus Wochentage).
- Aktionen der Reihe nach: Zuständig, Gruppe, Priorität (mit SLA-Neuberechnung), Kategorie setzen; Tag
  hinzufügen; interne Notiz; **Vorlage-Antwort an den Melder** (öffentlicher Kommentar + E-Mail über
  denselben Weg wie „An Melder senden“; nur mit ausdrücklichem Haken „geht an den Kunden“ — der Server
  lehnt die Regel sonst ab; ohne Melder-E-Mail oder Mailversand wird der Schritt übersprungen und im
  Protokoll begründet; Platzhalter `{kunde}`, `{ticket}`, `{melder}`, `{ich}` = „Ihr Support-Team“);
  Beobachter hinzufügen; Status setzen; Benachrichtigung an Person oder Gruppe (Glocke/Posteingang);
  **Warten** (*x* Minuten): die weiteren Schritte liegen in `automation_delayed` und laufen im
  Minutenjob, aber nur, wenn die Bedingungen der Regel dann **noch gelten** (sonst Abbruch mit
  Protokoll- und Verlaufseintrag; Regel aus, Ticket geschlossen oder Kunde im Papierkorb brechen
  ebenfalls ab). Ein Schritt ohne Wirkung („war schon so“) erzeugt nichts. Nach dem Warten muss noch
  eine Aktion folgen; höchstens 8 Gruppen, 12 Bedingungen je Gruppe, 20 Aktionen.
- **Schleifenschutz**: (1) Solange eine Regel läuft (`automationBusy`), löst nichts, was sie tut, eine
  weitere Regel aus — die Schritte schreiben direkt in die Datenbank, nie über die Routen; in einer
  Runde laufen die Regeln eines Auslösers der Reihe nach (Kennung), Änderungen einer Regel starten
  keine zweite Runde. (2) **Rate-Bremse**: höchstens 30 Ausführungen je Regel in 10 Minuten und 3 je
  Regel und Ticket in einer Stunde (fängt auch das Hin und Her mit dem Autoresponder eines Kunden ab);
  die Bremse steht einmal je Fenster im Protokoll und im Ticketverlauf. (3) „Einmal je Ticket“.
- **Protokoll**: jede Ausführung schreibt `automation_log` (Regel, Ticket, Auslöser, Ergebnis
  `ausgefuehrt | wartet | fortgesetzt | abgebrochen | gebremst | fehler`, Schritte als deutsche Sätze;
  je Regel die letzten 500) und einen Verlaufseintrag `automation` am Ticket (`ergebnis`, `schritte`;
  Text in `eventTextFor`, Test `test/event-texts.test.js`). Sichtbar im Dialog der Regel („Protokoll“,
  `GET /api/automations/:id/log`) und in der Liste („Zuletzt“). Wirkungen an Zuständig/Priorität
  schreiben zusätzlich ihre eigenen Einträge (`assignee`, `priority`, `team`, `status` mit `auto`/`regel`).
- **Probelauf** („Regel probieren“, `POST /api/automations/probe {ticket, rule | id}`): wertet den Entwurf
  aus dem Dialog (oder die gespeicherte Regel) gegen ein Ticket aus, zeigt je Gruppe und Bedingung
  ✓/✗ und je Schritt „würde ausgeführt / ohne Wirkung / wartet / übersprungen“ — **schreibt nichts**
  (kein Verlauf, Protokoll, Wartezeit, keine Mail; Test `test/workflow-automations.test.js`).
- **Migration 41**: legt `automation_log` und `automation_delayed` an und schreibt bestehende
  Ticket-Regeln um: die alte Einzelbedingung wird EINE Gruppe, die Aktionsfelder werden Schritte in der
  bisherigen Reihenfolge (Zuständig, Priorität, Tags, Notiz); `automation_runs` bleibt unberührt. Die
  alte flache Form wird von `fromLegacy()` weiter gelesen und beim Speichern umgewandelt; „hat sich die
  Regel geändert?“ (Gedächtnis leeren) vergleicht den Inhalt, nicht den JSON-Text. RMM-Regeln bleiben.
- Bei einer **aktiven** Regel gehen Änderungen an Auslöser, Bedingungen und Aktionen erst mit „Fertig“
  an den Server (Autosave sendet `X-Autosave`, das nie ein Gedächtnis leert).
- Demo: `seed-demo.js` legt zwei ausgeschaltete Regeln für die Musterbau GmbH an („Dringende
  Kundenantwort eskalieren“, „Außerhalb der Geschäftszeit nachfassen“).
- Grenzen: die Statusänderung durch eine Regel schickt keine „Gelöst“-Mail an den Kunden (nur die
  ausdrückliche Vorlage-Antwort geht an ihn); Massenaktionen und Kommentare lösen „Bei Änderung“ nicht
  aus; es gibt keine Aktion „Ticket anlegen“ oder „Kunde wechseln“.

#### RMM-Regeln (seit 2026-09-29, Migration 34)
- Auslöser `rmm_offline` (Gerät *n* min nicht erreichbar), `rmm_check` (Monitor fehlgeschlagen,
  optional Typ/Name), `rmm_disk` (Festplatte unter *x* % frei, optional Laufwerk), `rmm_memory`
  (Arbeitsspeicher ab *x* %), `rmm_alert` (offener Alarm ab Schwere), `rmm_new_device` (Agent nach
  Anlage der Regel registriert, 24 h).
- Bedingungen: Gerätetyp (alle/Server/Arbeitsplätze — Server = RMM-Rolle Server/DC/Terminalserver/
  Hyper-V oder Gerätetyp „Server“), Kunde, Gerätename enthält; „nicht im Wartungsmodus“ und bei
  offline „nicht nach Herunterfahren über das RMM“ (Vorgabe an).
- Aktion immer „Ticket anlegen“: Priorität, Gruppe, Zuständig, Ersatzkunde für Geräte ohne Kunde,
  Titel; „automatisch lösen, sobald wieder in Ordnung“ (Vorgabe an, nicht bei neuem Gerät). Je Regel
  und Gerät höchstens ein Ticket (`automation_rmm_state`); Wartung/Herunterfahren legt weder an noch
  löst es; ist doku nicht erreichbar, passiert nichts. Höchstens 20 neue Tickets je Minute.
- Daten: `GET {DOKU_URL}/api/internal/rmm/devices` (doku `lib/rmm-status-internal.js`), Header
  `X-Internal-Auth: TICKETS_ALERTS_SECRET` — dasselbe Geheimnis wie der Alarm-Eingang, kein neues.
  Letzter Lauf: `GET /api/automations/rmm-status` (Hinweis auf der Seite „Automationen“).
- Grenze: „manuell heruntergefahren“ erkennt doku nur für ein Herunterfahren über das RMM
  (Befehl `SHUTDOWN`). Fährt jemand das Gerät am Gerät selbst herunter, meldet der Agent das nicht.

### Assistent
- Das gemeinsame Assistenten-Widget (`/shared/assistant-widget.js`) ist eingebunden.
  `POST /api/assistant/interpret` **führt nie etwas aus**: es übersetzt eine Anfrage in genau einen
  Vorschlag, den ein Mensch bestätigt; ausgeführt wird danach über die normale Schnittstelle mit
  den Rechten des angemeldeten Nutzers.
- **Übergabe an andere Apps** (Paket P5): den Sammel-Katalog holt der Server seit Welle A selbst beim Kundenstamm
  (`GET /api/internal/assistant-catalog` per Dienst-Token für den angemeldeten Nutzer, `createCatalogClient` aus
  `lib/assistant-handoff.js`, 60 s je Nutzer gecacht); ein Feld `assistantCatalog` im Browser-Request wird ignoriert.
  Der Katalog wird mit `lib/assistant-handoff.js` noch einmal vollständig geprüft. Antwortet das Modell
  mit `app.aktion` (z. B. `know.create_entry`), prüft der Server Name und Parameter gegen den Katalog, löst Kunde und
  Ticket aus der Liste im Prompt auf (zentrale Kennung, Ticketnummer; für Übergaben stehen auch die 15 zuletzt gelösten
  Tickets darin) und antwortet `{ kind: "handoff", app, url, title, description }`. Die URL baut die Bibliothek aus
  Slug + `DOMAIN`, nie aus dem Modelltext. Die Ziel-App befüllt ihr Formular (`from=tickets:T-<nr>`), gespeichert wird
  erst dort. Katalog der App selbst: `lib/assistant-catalog.js` (Ticket anlegen, Tickets eines Kunden öffnen).
- `GET /api/assistant/profile` liefert dem Widget Titel („Service-Desk-Assistent“), Einleitung,
  Beispiele und die Fähigkeiten mit ihrem Risiko (`read`/`write`).
- **Lesende Fähigkeiten** (Antwort sofort als Text, keine Bestätigungskarte): Ticket
  zusammenfassen, Antwort an den Melder entwerfen (**gesendet wird nichts**), Wissenseintrag aus
  einem Ticket vorbereiten (mit fertigem `know`-Link: `?customer=&title=&fromTicket=`), passendes
  Runbook — dort rät der Assistent nicht, sondern verweist auf die Runbooks des Kunden, weil
  tickets keinen Runbook-Katalog kennt — und ähnliche Tickets finden (Datenbanksuche, ohne Modell).
- **Schreibende Fähigkeiten** (Vorschlag mit Bestätigung): **Ticket anlegen** (Kunde, Titel,
  Priorität), **Status setzen**, **Zeit erfassen**. Zusammenführen und Löschen kann der Assistent
  gar nicht.
- Bei den lesenden Fähigkeiten geht **nur das eine Ticket** an die Modell-API (Nummer, Titel,
  Beschreibung, Status, Priorität, Kategorie, Kundenname, Melder-Name, Kommentare) — kein
  Kundenverzeichnis, keine Melder-Adresse, keine Fremdtickets. Jede Fähigkeit hat ihre eigene
  Systemanweisung, damit eine Zusammenfassung nicht versehentlich eine Kundenantwort formuliert.
- Bestätigt der Nutzer einen Vorschlag, sendet das Widget `X-Via-Assistant`; tickets schreibt das
  in den Verlauf des Tickets (Statuswechsel und Zeitbuchung).
- Pfad und Rumpf des Aufrufs entstehen ausschließlich aus einer festen Aktionstabelle im Server;
  Kennungen, die nicht im übergebenen Kontext stehen, werden abgelehnt. Die Seite führt zusätzlich
  eine eigene Freigabeliste (`window.opsAssistantAllowedActions`).
- Ohne `ANTHROPIC_API_KEY` antwortet der Endpunkt mit **503** und der Meldung „Funktion nicht
  konfiguriert (ANTHROPIC_API_KEY fehlt)“ — nicht mit einem allgemeinen Fehler.
- Rate-Limit 15 Anfragen je Minute und IP.

### KI-Einordnung neuer Tickets (Welle 2, 2026-09-30, Migration 38)
- **Zweck:** zu jedem neuen Ticket (Quellen `intern`, `email`, `formular`, `portal`; nicht Alarm,
  Wartungsplan, Folgevorgang) macht die KI **nur einen Vorschlag**: Kurzfassung, Kategorie,
  Priorität, Gruppe, Kunde (nur beim Sammelkunden „Unzugeordnet“), Gerät (aus doku) und ein Hinweis
  auf ähnliche offene Tickets. Code: `lib/ai-triage.js`, Verdrahtung in `server.js` (Abschnitt „KI-Einordnung“),
  Oberfläche `public/ai-triage-ui.js` (Karte „KI-Vorschlag“, Verwaltungsabschnitt).
- **Vorgabe AUS** (DSGVO, Auftragsverarbeitung): Einstellungen `ai_triage_enabled`, `ai_triage_auto_category`,
  `ai_triage_auto_team`, `ai_triage_max_per_hour` (Vorgabe 30, 1–1000), Verwaltung → Einstellungen →
  „KI-Einordnung neuer Tickets“ (`GET /api/settings` → `aiTriage`, `PUT /api/settings/ai-triage`, Recht
  `einstellungen.verwalten`).
- **Modell/Schlüssel:** `claude-haiku-4-5-20251001`, per `TICKETS_AI_MODEL` überschreibbar; Schlüssel
  `ANTHROPIC_API_KEY` (dieselbe Variable wie der Assistent), nie geloggt. Ohne Schlüssel kein Aufruf.
- **Whitelist statt Vertrauen:** Kategorie nur aus aktiven Kategorien, Priorität aus `lib/sla.js`,
  Gruppe aus aktiven Gruppen, Kunde/Gerät nur aus **serverseitig vorab ermittelten Kandidaten**
  (Kundenname im Text bzw. Absenderdomain; Gerätename im Text). „Ähnliche Tickets“ ermittelt der
  Server (offene Tickets desselben Kunden, ≥ 2 gemeinsame Stichwörter). Ein Wert außerhalb der
  Whitelist fällt einzeln weg, ein falscher Typ oder eine fehlende Kurzfassung verwirft die ganze
  Antwort (`validateSuggestion`, ablehnender Schritt; `parseModelJson` in eigenem try/catch).
- **Nie im Eingangsweg:** `createTicket` ruft nach dem Anlegen `triage.schedule(id)` (setImmediate,
  Hintergrund). Zeitüberschreitung 20 s, kein Wiederholen, jeder Fehler = kein Vorschlag. Stundenbremse
  und Zähler in `ai_usage` (Aufrufe, Vorschläge, Fehler/abgelehnt, gebremst, Token, geschätzte Kosten
  nach 1 $/5 $ je Million Token); die Verwaltung zeigt Stunde/24 h/30 Tage/gesamt.
- **Datenschutz:** nur Titel + Beschreibung (max. ~4000 Zeichen), keine Anhänge, kein Melder; E-Mail,
  Telefonnummern und IBAN werden vor dem Senden maskiert (`maskPersonalData`; IP-Adressen, Daten und
  kurze Zahlen bleiben).
- **Speicher:** `ticket_ai_suggestions` (ein Vorschlag je Ticket; `state` offen/uebernommen/verworfen,
  `applied_json`, `demo`), `ai_usage` (eine Zeile je volle Stunde).
- **Ablauf in der Akte:** `GET /api/tickets/:id` liefert `aiSuggestion` (nur offen) mit den Feldern, die
  noch etwas ändern würden. `POST /api/tickets/:id/ai-suggestion/apply` (`fields`: `"all"` oder Liste;
  Recht `tickets.bearbeiten`) übernimmt einzeln oder alle mit den normalen Folgen (SLA bei Priorität,
  Vertragswahl bei Kunde) und schreibt je Feld den üblichen Verlaufseintrag plus `ai_applied`
  („KI-Vorschlag übernommen von X: …“). `POST …/discard` verwirft (`ai_discarded`). Beim Anlegen des
  Vorschlags steht `ai_suggested` im Verlauf.
- **Automatisch übernehmen** (Schalter, Vorgabe aus): Kategorie nur bei `email`/`formular`, Gruppe nur
  ohne bisherige Gruppe; **nie die Priorität**. Verlauf: „KI-Vorschlag automatisch übernommen“.
- **Tests:** `test/ai-triage.test.js` (Parser, Schema, Maskierung, Bremse, Kandidaten, Asynchronität,
  Fehlerpfade, Übernehmen/Verwerfen, Auto-Regeln, Demo) mit Fake-Modell `app.setKiModel()`.
- **Demo:** `seed-demo.js` legt zwei Musterbau-Tickets mit gespeichertem Beispiel-Vorschlag an (ohne
  API-Aufruf, Karte trägt „Beispiel“).

### Ereignisse (`stack.event/1`)
tickets meldet drei Ereignisse an den Kundenstamm, die dort die Zeitleiste eines Kunden füllen:

| Typ | wann |
|---|---|
| `ticket.created` | ein Ticket entsteht — egal ob über die Oberfläche, das Meldeformular, eine E-Mail oder einen Wartungsplan |
| `ticket.closed` | ein Ticket wird **geschlossen**. „Gelöst“ zählt bewusst nicht: der Melder kann widersprechen, und eine Antwort per E-Mail öffnet das Ticket wieder |
| `ticket.sla_at_risk` | eine Frist (Reaktion oder Lösung) eines offenen Tickets fällt unter zwei Stunden oder ist überschritten — einmal je Frist und Fälligkeit, höchstens ein Ereignis je Ticket und Lauf |

`customer_id` ist die zentrale Kundenkennung. `data` trägt nur Nummer, Titel (auf 120 Zeichen
gekürzt), Priorität und Status — keine Beschreibung, keine Melderdaten. Der Versand läuft über eine
Outbox in derselben SQLite-Datei (`lib/stack-events.js`, byteidentische Kopie aus dem Kundenstamm);
`emit` schreibt synchron hinein, der Versand danach im Hintergrund mit Backoff. Fehlt die
Bibliothek oder das Secret, läuft tickets unverändert weiter und meldet schlicht nichts.

Der Emit liegt in **derselben Transaktion** wie die Fachänderung (Vertrag 2.3): es gibt entweder
Ticket und Ereignis oder keines von beiden. Ein Absturz zwischen Commit und Versand kann kein
Ticket ohne Ereignis zurücklassen.

Die SLA-Wache läuft im Minutenjob (derselbe Timer wie Wartungspläne und Automatisierungsregeln).
Als Sperre gegen wiederholte Meldungen dient der Verlauf selbst: ein Eintrag `sla_at_risk` bzw.
`sla_breached` je **Frist und Fälligkeit** (`{frist: "reaktion"|"loesung", dueAt}`, Tiefe-Audit A3
Paket 4). Vorher kam je Ticket nur eine Warnung für immer — für die Lösungsfrist nach einer
Reaktionswarnung, nach einer Prioritätserhöhung oder Wiedereröffnung nie wieder. Ändert sich eine
Fälligkeit, darf erneut gemeldet werden. Alteinträge ohne `frist` sperren die Frist, die damals
lief (keine Mailwelle nach dem Update). Der Mail-`dedupeKey` enthält Frist und Fälligkeit.

### 3CX-Anbindung (Lückenanalyse 2026-09-30, Migration 37)

3CX V20 ruft den Service Desk über eine „Server Side CRM“-Vorlage auf: Kontaktsuche per Rufnummer, Kontaktanlage aus dem
3CX-Client und Anruf-Journal. Code: `lib/phone.js` (Rufnummern), `lib/threecx.js` (Fachlogik, XML-Vorlage),
`lib/threecx-routes.js` (Routen), `public/threecx.js` (Verwaltungsseite, Karte „Telefonate“), `public/anrufer.html` +
`anrufer.js` (Popup). Handbuch: `know/handbuch/telefonie-3cx.md`. Tests: `test/phone.test.js`, `test/threecx.test.js`.

**Tabellen:** `threecx_systems` (eine Zeile je 3CX-Anlage: Name, `key_hash` = SHA-256 des Schlüssels, `key_hint`, Journal-Modus
`append | append_only | new | off`, `journal_missed`, `journal_unknown` `log | ticket`, `create_contacts`, `default_customer_id`,
`active`, `demo`, `last_seen_at`) und `phone_calls` (ein Anruf: Richtung, Art, Nummer roh/E.164, Kontakt, Ticket, Nebenstelle,
Mitarbeiter, Dauer, `suggested_minutes`, `booked_entry_id`, `dedupe_key` UNIQUE). `phone_calls` steht in
`VIS.CUSTOMER_REFS` (mit dem Kunden weg) und wird von `lib/contact-scrub.js` anonymisiert.

**Endpunkte für 3CX** (ohne Authentik, Kopf `X-Api-Key` oder `Authorization: Bearer`):

| Methode, Pfad | Zweck |
|---|---|
| `GET /api/public/3cx/ping` | Schlüssel prüfen |
| `GET /api/public/3cx/contact?number=` | Suche → `{ contacts: [{ id, firstName, lastName, company, email, phoneBusiness, phoneMobile, phoneOther, url, openTickets }] }`, leer = kein Treffer (200) |
| `POST /api/public/3cx/contact` | Kontakt anlegen (nur mit „Kontaktanlage erlaubt“; Kunde per Firmenname oder Standardkunde) |
| `POST /api/public/3cx/journal` | `{ callType, number, name, entityId, agent, agentName, agentEmail, durationSeconds, startedAt }` |

**Schlüssel:** `tcx_` + 256 Bit Zufall, nur der Hash liegt in der Datenbank, der Klartext wird genau einmal beim Anlegen bzw.
Erneuern geliefert (`Cache-Control: no-store`). Rate-Limit: 240 Anfragen/min je Schlüssel, 10 Fehlversuche/min je IP
(`THREECX_RATE_MAX`, `THREECX_FAIL_MAX`), danach 429 mit `Retry-After`.

**Ausnahme zu Bauregel 13 und Caddy:** Die Pfade liegen unter `/api/public/*`, das im Block `tickets.{$DOMAIN}` schon offen ist
(`@public`, gleiches Muster wie Meldeformular/Statuslink); Caddy setzt dort das interne Geheimnis selbst, die allgemeine Sperre
bleibt also die erste Middleware. Die zusätzliche Prüfung ist der API-Schlüssel je Anlage (`keyAuth` in
`lib/threecx-routes.js`). Caddy schneidet `X-Api-Key` und die Query `number=` (Rufnummer) aus dem Zugriffsprotokoll.
`/anrufer` und alles andere bleibt hinter SSO.

**Rufnummern:** `normalizePhone` bringt 0731…, +49…, 0049…, „+49 (0) 731“, Bindestriche, „Durchwahl 61“ auf E.164; nackte Ziffern
(3CX kürzt je nach Einstellung) gelten als „bare“. `matchNumber`: 1. gleiche Ziffernfolge, 2. Nebenstelle (1–4 Ziffern Unterschied
zu einer gespeicherten Zentrale, ab 8 Ziffern), 3. nackte Ziffern über die Endziffern (ab 6). Ein schwächerer Treffer verdrängt nie
einen exakten. Kontakte kommen aus dem Sync-Zwischenspeicher (`sync.listContacts`), es gibt keinen Netzaufruf je Anruf.

**Journal:** Zuordnung über `entityId` (Kontakt-Kennung aus der Suche), sonst über die Nummer; mehrdeutig (verschiedene Kunden) =
unbekannt. Modus `append` hängt einen internen Kommentar (Autor `3cx`) an das jüngste offene Ticket des Kontakts
(`contact_central_id`), sonst neues Ticket über `createTicket` (Quelle `telefon`, Zuständig = Mitarbeiter mit passender
`users_seen.email`). Ereignis `call` im Verlauf. Dublette = gleiche Anlage, Beginn, Nummer, Nebenstelle, Art. Die Dauer wird nur
als `suggested_minutes` gemerkt; `POST /api/tickets/:id/calls/:callId/book` (Recht „Zeiten erfassen“) legt erst dann eine Tätigkeit
an (einmal, sonst 409), Ereignis `call_booked`.

**Oberfläche:** Einstellungen › Allgemein → „Telefonie (3CX)“ (`#/telefonie`, Recht „Einstellungen verwalten“): Anlagen, Einrichtung in
3CX mit Vorlagen-Download (`GET /api/settings/threecx/template.xml`, Adresse aus `PUBLIC_BASE_URL`), letzte Anrufe. Ticketakte:
Karte „Telefonate“, Zeile „Telefon“ des Ansprechpartners als `tel:`-Links (auch in der Kundenakte). Popup:
`/anrufer?number=` bzw. `?contact=` (`GET /api/calls/lookup`, nur sichtbare Tickets); „Neues Ticket für diesen Anrufer“ öffnet
`#/new` mit Kunde, Titel, Melder.

**Grenzen:** Die Vorlage folgt der dokumentierten XML-Beschreibung von 3CX V20, ist aber nicht gegen eine echte Anlage getestet
(3CX-Test-Knopf verwenden). Ein per Popup angelegtes Ticket bekommt den Ansprechpartner nicht automatisch (der Dialog kennt nur
Melder-Name und -E-Mail). Rate-Limits sind prozesslokal. Kein Chat-Journal (`ReportChat`), keine Freitextsuche aus 3CX.

### Öffentliche REST-API v1 und Webhooks (Welle 4, 2026-09-30, Migration 44)

Für Integrationen (n8n, eigene Skripte). Code: `lib/api-keys.js` (Schlüssel, Bereiche, IP-Freigaben,
Rate-Limit, Besitzerprüfung, Audit, Idempotenz), `lib/public-api.js` (Routen `/api/public/v1/*`),
`lib/api-dto.js` (öffentliche Datenform), `lib/webhooks.js` (Ereignisse, Zustellung, Signatur),
`lib/api-admin.js` (Verwaltung), `lib/api-db.js` (Migration 44), `lib/public-api-openapi.json`
(OpenAPI 3.1, ausgeliefert unter `GET /api/public/v1/openapi.json` ohne Schlüssel),
`public/api-webhooks.js` (Seite **API & Webhooks**, Einstellungen › Allgemein, Recht
`einstellungen.verwalten`). Handbuch: `know/handbuch/api-und-webhooks.md` (mit curl-Beispielen).
Tests: `test/api-keys.test.js`, `test/public-api.test.js`, `test/webhooks.test.js`.

**Schlüssel.** Format `sdk_<Kennung 12 hex>_<Geheimnis>`; gespeichert nur SHA-256-Hash, Suche über
die Kennung, Vergleich zeitkonstant. Klartext genau einmal (Dialog maskiert, Auge, Kopieren).
Name, Bereiche, optional Ablaufdatum (höchstens drei Jahre) und IP-Freigaben (IPv4/IPv6, CIDR,
höchstens 20). Widerrufen statt löschen (Audit bleibt lesbar). **Besitzer = wer anlegt**, es gibt
kein Feld dafür (sonst Rechteausweitung über einen Kollegen). Ein Schlüssel darf nur, was seine
Bereiche UND die Rollenrechte des Besitzers erlauben (`lib/stack-perms.js`, fail-closed; die
Admin-Gruppe gilt für Schlüssel nicht). Besitzer in Authentik deaktiviert oder gelöscht → 403
`owner_inactive` (Prüfung über settings `GET /api/internal/user-security`, 60 s Cache, settings
weg → 503 `owner_unknown`). Der Schlüssel hängt zusätzlich an der **Authentik-Kennung** des Besitzers
(`api_keys.owner_uid`, Migration `202612030900_api_key_owner_uid`): wird ein Konto gelöscht und der
Benutzername später neu vergeben, gilt der alte Schlüssel nicht für das neue Konto → 403
`owner_replaced`. Schlüssel aus der Zeit davor bekommen die Kennung beim ersten erfolgreichen Aufruf.

| Bereich | Endpunkte | zusätzlich nötiges Recht des Besitzers |
|---|---|---|
| `tickets:read` | `GET /tickets`, `GET /tickets/:id`, `GET /tickets/:id/comments` | Sichtbarkeit wie in der Oberfläche (`tickets.alle-sehen` / eigene / Pool) |
| `tickets:write` | `POST /tickets`, `POST /tickets/:id/status` | `tickets.anlegen` bzw. `tickets.bearbeiten` |
| `comments:write` | `POST /tickets/:id/comments` (Vorgabe intern) | `tickets.kommentieren` |
| `time:write` | `POST /tickets/:id/time` (Autor immer der Besitzer) | `zeiten.erfassen` |
| `customers:read` | `GET /customers`, `GET /customers/:id` | – (offene Tickets nur sichtbare gezählt) |
| `devices:read` | `GET /customers/:id/devices` (doku, Name/Art/Standort/Link) | – |
| `devices:details` | dazu `serial`, `ip` | – |

Schreibende Aufrufe laufen über die Routen der Oberfläche **als Besitzer** (Aufruf der eigenen
App auf 127.0.0.1 mit `INTERNAL_SECRET` und `X-Authentik-Username` des Besitzers, ohne Gruppen):
dieselbe Validierung, Rechte-Tabelle (`lib/permissions.js`), Sichtbarkeit und dieselben Folgen
(SLA, Benachrichtigungen, Regeln, Eingangsbestätigung). Lesend direkt aus der Datenbank.
Geräte über doku `GET /api/internal/customers/:centralId/devices` (bestehender Weg,
`CUSTOMERS_INTERNAL_SECRET`), Positivliste der Felder — keine Zugangsdaten; doku unverändert.

**Einheitlich:** Fehler `{ "error": { "code", "message", …} }` (`unauthorized`, `insufficient_scope`,
`forbidden`, `ip_not_allowed`, `owner_inactive`, `owner_replaced`, `not_found`, `validation_error`, `invalid_cursor`,
`invalid_json`, `conflict`, `idempotency_mismatch`, `idempotency_in_progress`, `rate_limited`,
`permissions_unavailable`, `owner_unknown`, `upstream_unavailable`, `internal_error`). Listen mit
`data` + `nextCursor` (Keyset; `order=newest` nach ID absteigend, `order=updated` nach Änderung
aufsteigend für `updatedSince`-Abgleich). Rate-Limit je Schlüssel `API_RATE_MAX` (120/min),
`X-RateLimit-*`, 429 mit `Retry-After`; Fehlanmeldungen je IP `API_FAIL_MAX` (20/min).
`Idempotency-Key` für POST (24 h; gleiche Anfrage → gespeicherte Antwort mit
`Idempotent-Replayed: true`, andere Anfrage → 422; 5xx/429 werden nicht gemerkt). Audit-Log
`api_audit` je Aufruf: Schlüssel, Methode, Routenmuster (`/tickets/:id`), Status, Fehlercode, IP,
Dauer — keine Nutzdaten, keine Query; 90 Tage. Schlüssel nie in der Query; Caddy löscht
`Authorization` aus dem Zugriffsprotokoll (Snippet `accesslog`).

**Webhooks.** Ziel nur `https://`, ohne Zugangsdaten/Anker, keine internen Namen (`*.local`,
`*.internal`, Namen ohne Punkt …) und keine internen Adressen; beim Speichern und vor jedem Versuch
DNS-Auflösung mit `lib/ssrf-guard.js`, verbunden wird mit genau dieser Adresse (DNS-Pinning über
`lookup`, TLS prüft den Hostnamen), Weiterleitungen werden nicht verfolgt. Ereignisse
`ticket.created`, `ticket.updated` (je Takt und Ticket zusammengefasst, `changes` = Arten aus dem
Verlauf), `ticket.status_changed` (`change.from/to`), `ticket.commented` (interne Notizen nur mit
Schalter), `alert.created` (neue Zeile in `ticket_alerts`). Seit dem Ereignis-Rückgrat (2026-10-01)
zusätzlich jeder Typ des Katalogs `lib/stack-events.js` (Geräte, Alarme, Backups, Wissen, Portal …):
customers liefert sie an `POST /api/internal/events/ingest` (consoleAuthOk), `ingestStackEvents()`
legt je abonniertem Webhook eine Zustellung an (`stack_event_id`, Migration 47, eindeutig je
Webhook), Recht `perm` des Katalogeintrags beim Besitzer, Ticket-Typen nach Sichtbarkeit; lokal
entstehende Namen (`ticket.created`, `ticket.commented`) nie zusätzlich. `lib/stack-relay.js` legt
`ticket.assigned`/`ticket.commented` aus `ticket_events`/`ticket_comments` in die Outbox
(`stack_event_cursor`). Ein Takt alle 5 s (`start()`) liest
`ticket_events`/`ticket_comments`/`ticket_alerts` ab `webhook_cursor` — erfasst damit jeden
Änderungsweg (Oberfläche, API, Mail, Portal, Regeln, 3CX). Nur Tickets, die der **Besitzer** des
Webhooks sehen darf; settings nicht erreichbar → Takt wartet, ohne den Stand zu verschieben;
Besitzer deaktiviert → Webhook aus. **Nur der Besitzer** ändert (`PUT`) und erneuert das Geheimnis
(`/rotate`), sonst 403; andere Verwalter nur `POST /api/settings/webhooks/:id/deactivate` und
`DELETE` — beides mit Eintrag in `webhook_admin_log` (Migration 45, überlebt das Löschen; in der
Antwort als `webhookLog`) und Glocke an den Besitzer. Wieder einschalten nur per `PUT` des Besitzers.
Liste/Zustell-Log: `url` nur für den Besitzer, sonst `null` plus `urlMasked` (Host, Pfad `…`).
API-Schlüssel haben kein `PUT` (fremde nur widerrufbar, `revoked_by`). Inhalt `{ id, event, createdAt, data: { ticket, … } }`,
Kopfzeilen `X-Webhook-Id`, `X-Webhook-Event`, `X-Webhook-Timestamp`,
`X-Webhook-Signature: sha256=HMAC(Geheimnis, "<ts>.<Rumpf>")`. Geheimnis `whsec_…` einmal
angezeigt, verschlüsselt gespeichert (AES-256-GCM, Schlüssel nur aus `TICKETS_WEBHOOK_KEY` in der
`.env` — bewusst kein Ersatz im Datenverzeichnis, der läge im selben Backup; ohne Schlüssel 503
beim Anlegen/Erneuern und Hinweis auf der Seite, vorhandene Webhooks stellen nichts zu).
Wiederholung nach 1 min, 5 min, 30 min, 2 h, 6 h, 12 h (7 Versuche), danach „gescheitert“;
ausstehend älter als 48 h verfällt. **3 endgültig gescheiterte Zustellungen in Folge → Webhook
aus** + Glocke und Mail an den Besitzer (settings-Ereignis `tickets.webhook_disabled`,
`settings/lib/events.js`). „Test senden“ (Ereignis `ping`, einmal, zählt
nicht zur Serie), Zustell-Log (50, „Erneut senden“ für gescheiterte), Geheimnis erneuern.
Zustellungen werden 30 Tage aufbewahrt.

### Verwaltungsseiten (Einstellungen)
Kein Sammelreiter mehr (Navigation Welle 3) — jede Seite steht in der Unternavigation der Einstellungen, Recht
`stammdaten.verwalten`/`wartungsplaene.verwalten`/`automatisierungen.verwalten`/
`einstellungen.verwalten` (Admins immer):

**Kategorien, Gruppen, Tags & Vorlagen** (Stammdaten):
1. **Kategorien** pflegen (anlegen, umbenennen, Reihenfolge, aktiv/inaktiv, löschen).
2. **Gruppen** pflegen (anlegen, umbenennen, Reihenfolge, aktiv/inaktiv, löschen) und ihre
   **Mitglieder** (Migration 31, Tabelle `team_members`; `GET /api/teams` liefert je Team
   `members: string[]`, `PUT /api/teams/:id/members` ersetzt sie — Mehrfachauswahl aus der
   Nutzerliste, Validierung vorab: höchstens 200 Einträge, je 1–100 Zeichen, getrimmt,
   dedupliziert). `GET /api/me` liefert `teamIds` (nur aktive Teams) — Grundlage für „Meine
   Gruppen“ im Umfang-Umschalter und die gleichnamige Kennzahl.
3. **Tags** pflegen (Name, Farbe aus der Palette, löschen).
4. **Ticket-Vorlagen** pflegen (inkl. Tags und Checkliste, ein Punkt je Zeile).

**Projekte** (Arbeit, Recht `projekte.sehen`): siehe „Projekte light“.

**Wartungspläne** (Arbeit): Takt, Inhalt, aktiv/pausiert, „Ausführen“ für den Probelauf.

**Automationen** (Arbeit): Automatisierungsregeln (Auslöser, Bedingungen, Aktionen, aktiv/pausiert).

**Einstellungen** (Gruppe Allgemein):
- **SLA-Standardwerte** je Priorität für Reaktion und Lösung; gelten sofort für neue Tickets und
  für Prioritäten, die ein Vertrag nicht regelt.
- **E-Mail-Konto**: nur der Zustand „eingerichtet / nicht eingerichtet“ samt Host, Benutzer und
  Ordner. Zugangsdaten stehen ausschließlich in der Umgebung und werden **nie** angezeigt oder
  über die Oberfläche geändert.
- **Signatur** unter allen E-Mails an den Melder (höchstens 1000 Zeichen).
- **Telefonie (3CX)** (`#/telefonie`): 3CX-Anlagen mit API-Schlüssel, Vorlagen-Download, Anleitung, letzte Anrufe — siehe „3CX-Anbindung“ oben.

## Kundenportal: Ticketliste, Bestätigen/Schließen, Zufriedenheit, Monatsberichte (Tiefe-Runde portal-inhalte)

- Portal-Liste (`GET /api/internal/portal/tickets`): `state=offen|erledigt|alle`, `status` (nur
  innerhalb des Reiters), `q` (Titel `LIKE` mit entschärften Platzhaltern, Ziffern auch Nummer),
  `mine=1`, `sort=created`; Antwort zusätzlich `statuses`. Bestätigen/Schließen darf jeder, der das
  Ticket sieht (Ereignis mit `contactCentralId`, `eigenerVorgang`); Bewerten nur der Melder (sonst 403). Mandanten-/Stichtag-/Verborgen-Filter
  unverändert zuerst.
- `POST /api/internal/portal/tickets/:ref/resolution`: `bestaetigen` (nur `geloest` → `geschlossen`,
  Ereignis `portal_confirmed`) oder `schliessen` (neu/offen/wartet_kunde → `geschlossen`, Grund als
  öffentliche Nachricht mit `origin='portal'`, Ereignis `portal_closed`); über `setStatus()`,
  Hinweis an Zuständige/Beobachter (`tickets.customer_reply`).
- `POST /api/internal/portal/tickets/:ref/rating`: 1–5 + Kommentar, einmal je Ticket (Migration 24
  `ticket_ratings`, `UNIQUE(ticket_id)`), interne Notiz „Zufriedenheit aus dem Kundenportal: n von 5".
  Kommentar seit P16 höchstens 500 Zeichen; die Zeile trägt den Zuständigen zum Zeitpunkt (`assignee`).
- **Zufriedenheit (P16 csat, Migration 51, `lib/csat.js`)**: Schalter `customers.csat_enabled` (Vorgabe aus,
  Kunde bearbeiten, `PUT /api/customers/:id` Feld `csatEnabled`). `setStatus(geschlossen)` stößt im
  Hintergrund die Abfrage-Mail an (`maybeRequestCsat` in server.js): Portal-Kontakt auflösen (wie die
  Antwort-Hinweise), atomar reservieren (`csat_requests`, `UNIQUE(ticket_id)`; je Kontakt eine in 7 Tagen),
  settings `POST /api/internal/portal/csat-request` (PORTAL_NOTIFY_SECRET, nur `{to, link, number, subject}`),
  bei Fehler oder `skipped` Reservierung zurück; nicht bei Schließen im Portal (`extra.portal`).
  `GET /api/csat/summary?customer=&from=&to=` (Recht `abrechnung.sehen`) liefert Durchschnitt, Verteilung,
  `bad`, Antwortquote und `technicians[]`; dieselbe Berechnung für die Kachel „Zufriedenheit (90 Tage)“ im
  Summary-Fan-out (`meta.csat`) und für den Monatsbericht (P10). Schlechte Bewertung (1–2): Attention-Eintrag
  `tickets:csat:ticket:<id>` (Warnung, 14 Tage) und Ereignis `ticket.csat_answered` (Score, `bad`; nie der Kommentar).
- Monatsbericht → Portal: Schalter „Im Kundenportal zeigen" im Monatsbericht
  (`GET|PUT|DELETE /api/reports/monatsbericht/portal`, Freigeben braucht `abrechnung.sehen` +
  `abrechnung.export` + `preise.sehen`). Das PDF wird festgeschrieben (Migration 24
  `portal_reports`, in `CUSTOMER_REFS`; seit Migration 55 als Datei `<portal_ref>.pdf` unter
  `TICKETS_REPORTS_DIR`, `lib/report-files.js`), neu freigeben ersetzt Zeile und Datei, Zurücknehmen
  löscht beide; fehlt die Datei, antwortet der Portal-Download 404 „Der Bericht ist nicht mehr verfügbar.“. Portal-Fassung
  (`MR.portalVersion`): im Portal nicht sichtbare Tickets (verborgen oder vor dem Stichtag, Stichtag
  live aus dem Kundenstamm, ohne Antwort fail closed) nur als Sammelzeile mit Minuten; Technikernamen
  nur mit `showTechnicians` („Techniker anzeigen“, Vorgabe aus), sonst „Unser Team“. Portal: `GET /api/internal/portal/reports(/:ref)`, nur Zugang „alle".
- Angebote im Portal (Welle 4): `GET /api/internal/portal/quotes(/:ref(/pdf))` und `POST …/:ref/decision`
  (Annehmen/Ablehnen mit Name, Bestätigung und IP), siehe „Angebote und Beschaffung“.
- Hat ein Portal-Kontakt unter „Mein Profil" Mail-Benachrichtigungen abgeschaltet
  (`portalNotify` aus dem Kundenstamm-Sync), gehen Antwort-Hinweis und „gelöst"-Mail an ihn nicht raus.

## Nahtstellen Runde 3 (S2-Audit, Paket nahtstellen-r3, Migration 30)

- **Buchhaltungsexport getrennt vom letzten Export**: `billing_runs.accounting_exported_at/_by`
  (Migration 30, Altbestand aus `last_export_format` csv/datev übernommen) setzen nur CSV und DATEV.
  Die Warnung vor einem zweiten Import (`confirmBillingExport`) liest diese Spalten — ein PDF zum
  Nachsehen zwischen zwei DATEV-Exporten löscht sie nicht mehr. `last_export_format` bleibt „letztes Format“.
  Migration 30 statt 26: 26–29 bleiben für parallel laufende Pakete frei (`migrate()` geht über die
  Menge der angewendeten Versionen).
- **Reverse Charge/Drittland mit alter DATEV-Vorlage**: Festschreiben mit einer DATEV-Vorlage ohne
  Erlöskonto für den Steuerfall des Kunden → 409 mit Hinweis (Vorlage in den Einstellungen ergänzen,
  SKR03 8336/8338, SKR04 4336/4338, oder ohne Vorlage festschreiben). Vorher war der Lauf
  festgeschrieben, ließ sich aber nie exportieren. `billing-formats.js datevAccountProblem` (Kopie
  von settings/client, byteweise gleich).
- **Kontakt-Anonymisierung vollständiger**: zusätzlich Name und Adresse in den Betreffzeilen des
  Mail-Protokolls (betroffene Tickets und Mails der Person) und der lokale Kundenspiegel
  (`customers.contact_name` → „Ehemaliger Kontakt“, `contact_email` → leer), wenn die Person dort
  Ansprechpartner war.
- **Alle Meldungen im zentralen Posteingang**: geprüft — jede Glocken-Meldung (Zuweisung,
  Kommentar/Status, Kundenantwort per Mail/Statuslink/Portal, Termine, Automatik, SLA, neue Tickets)
  geht auch an settings. Neu: mit eigenem Umgebungs-SMTP (`TICKETS_SMTP_HOST`) meldet tickets
  jedes Ereignis mit `channels: ["inapp"]` (nur Posteingang, die Mail verschickt tickets weiter
  selbst) — vorher blieb der Posteingang in diesem Betrieb leer. Ohne `SETTINGS_INTERNAL_SECRET`
  warnt tickets beim Start; `scripts/test/inbox-env.test.js` prüft, dass Compose es tickets gibt.

## Öffentliche Pfade und was sie preisgeben

Alle ohne Anmeldung erreichbar, alle rate-limitiert (in-memory, je IP):

| Pfad | Limit | Preisgabe |
|---|---|---|
| `GET /f/<token>` | 60/min | Statische Formularseite, ohne Daten |
| `GET /form.css`, `GET /form.js` | – | Assets der Formularseite |
| `GET /api/public/form/<token>` | 60/min | Nur bei gültigem, aktivem Token: **Kundenname** und `BRAND_NAME`; sonst 404 ohne Unterscheidung |
| `POST /api/public/form/<token>` | 10/min | Legt ein Ticket an, antwortet mit der Ticketnummer. Honeypot gefüllt → 200 ohne Ticket und ohne Nummer |
| `GET /t/<token>` | 60/min | Statische Statusseite, ohne Daten (das Token steht nur in der Adresszeile, nie im Markup) |
| `GET /status.css`, `GET /status.js` | – | Assets der Statusseite |
| `GET /api/public/ticket/<token>` | 60/min | Nur dieses eine Ticket: Nummer, Titel, Status **als Wort**, Zeiten, eigene Meldung, **öffentliche** Kommentare, `BRAND_NAME`. Keine internen Notizen, keine Zeiteinträge, keine Anhänge, keine Benutzernamen |
| `POST /api/public/ticket/<token>` | 10/min | Antwort des Melders als öffentlicher Kommentar; öffnet ein gelöstes Ticket wieder. Honeypot gefüllt → 200 ohne Kommentar |
| `GET /api/public/v1/openapi.json` | – | Beschreibung der REST-API (keine Daten) |
| `/api/public/v1/*` | 120/min je Schlüssel, 20 Fehlanmeldungen/min je IP | Nur mit API-Schlüssel (Bearer); Umfang = Bereiche ∩ Rollenrechte des Besitzers, siehe „Öffentliche REST-API v1“ |

Token-Vergleich per Datenbank-Lookup (`form_token = ? AND form_enabled = 1` bzw.
`public_token = ?`), keine Enumeration, keine Nutzerdaten in Fehlermeldungen. Gehört der Kunde in
den Papierkorb des Kundenstamms, antworten **alle** öffentlichen Pfade mit 404. Der Caddy-Block
braucht dafür einen `@public`-Matcher auf
`/f/* /form.css /form.js /t/* /status.css /status.js /api/public/*`.

### DSGVO: Kontakt anonymisieren (`/api/internal/contacts/:id/anonymize`, Re-Audit R2 R-T3)
- Aufrufer: customers (`lib/ticket-scrub-queue.js`) nach der Anonymisierung eines Ansprechpartners.
  Auth: `CONTACT_SCRUB_SECRET` (timing-safe, immer 404), VOR der allgemeinen Sperre. Rumpf
  `{ emailHash }` (SHA-256 der kleingeschriebenen Adresse, optional).
- `lib/contact-scrub.js`: Melder der Tickets mit `contact_central_id` oder passender Adresse →
  „Ehemaliger Kontakt“/ohne Adresse; `ticket_comments.author` der Portal-Antworten
  (`origin_contact_id`) und Mail-Verfasser mit seiner Adresse; interne Zufriedenheitsnotiz ohne
  Freitext; `ticket_ratings`: Note bleibt, Kommentar und Kontakt-Kennung weg; Ereignis-Payloads
  (auch `ticket_changed.felder.melder`) ohne Namen/Adresse; `mail_messages.from_email` der Person
  → NULL; `ticket_protocols.signer_name` → „Ehemaliger Kontakt“ (Unterschrift/Zeitpunkt bleiben); ein Verlaufseintrag
  `kontakt_anonymisiert` je Ticket. Idempotent. Bleibt: Nachrichtentexte, Titel, Abrechnungs-
  Snapshots (GoBD).

### Kundenportal (`/api/internal/portal/*`)

Seit 2026-09-24 (Spec `docs/superpowers/specs/2026-09-24-kundenportal-design.md`, Schritt 1+2,
Sicherheitsreview Spec §10): eigene, **nur lesende** interne Endpunkte für die App `portal`
(Ticketliste, Ticketdetail, Anhang-Download), Geheimnis `PORTAL_API_SECRET` — bewusst getrennt von
`CUSTOMERS_INTERNAL_SECRET` oben und von der übrigen internen API (immer 404, nie 403, bei
falschem/fehlendem Secret). Wer der anfragende Kontakt ist, kommt nicht als Klartext-Header,
sondern als kurzlebige, signierte Bestätigung (`X-Portal-Context`, Geheimnis
`PORTAL_CONTEXT_SECRET`, das nur customers und tickets kennen), die customers beim Live-Check
ausstellt. Jede Abfrage filtert in SQL auf `customers.central_id` (→ lokale `customer_id`), bei
Zugang „eigene Tickets" zusätzlich auf `tickets.contact_central_id`, und auf den **Stichtag**: nur
Tickets ab dem Einschalten des Portals für diesen Kunden (`customers.portal_enabled_at`, kommt über
denselben signierten Kontext) oder einzeln freigegebene (`tickets.portal_visible`) — außer
**verborgene** (`tickets.portal_hidden`, Migration 19; Auswahl „Im Kundenportal:
automatisch/freigegeben/verborgen" in der Ticketakte, `PATCH … {portalMode}`), verborgen schlägt
beides. Die Liste liefert je Seite 50 Einträge plus `page`/`hasMore`. Ausgeliefert
wird ausschließlich eine feste Feldliste (nie Zuständige, Zeiten, interne Notizen/Anhänge, Verträge,
`public_token`); nach außen zählen opake Kennungen (`tickets.portal_ref`, `attachments.portal_ref`,
UUIDv4), nie die fortlaufende Ticketnummer. Implementierung: `lib/portal-internal.js`,
`lib/portal-context.js`, `lib/customer-portal-status.js`; Details siehe `docs/module/portal.md`.

Seit Schritt 3 auch **schreibend**: `GET /meta` (freigegebene Kategorien, Prioritäten,
Anhang-Grenzen), `POST /tickets` (neues Ticket, `source='portal'`, Kunde/Kontakt ausschließlich aus
dem signierten Kontext), `POST /tickets/:ref/replies` (Antwort, multipart mit Anhängen, nie
`internal`, Status nach der Kundenantwort-Regel, bei einem Folgevorgang `{followUp: true, ref, label}`
in der Antwort). Kategorie nur aus der vom
Betreiber freigegebenen Liste (`categories.portal_visible`, Schalter „Im Kundenportal wählbar" auf
der Seite „Kategorien, Gruppen, Tags & Vorlagen"). Ein Kommentar aus dem Portal trägt `ticket_comments.origin='portal'`
und als Autor den Kontaktnamen (aus dem signierten Kontext, Feld `name`) — die Herkunftsmarkierung
verhindert, dass `senderLabel()` ihn mit einer Mitarbeiterantwort verwechselt (die alte Heuristik
„kein @, nicht 'melder' ⇒ Mitarbeiter" hätte sonst jeden Kontaktnamen als Mitarbeiter eingestuft).
Ein vom Kunden hochgeladener Anhang ist sofort `public=1`; ein Anhang an einem öffentlichen
Kommentar wird es beim Speichern automatisch (auch bei „An Melder senden" durch einen
Mitarbeiter); ein Anhang eines Mitarbeiters am Ticket selbst bleibt intern, bis der neue Schalter
„Für Kunden freigeben" (`PATCH /api/attachments/:id`, dieselbe Rechteprüfung wie beim Löschen —
nur Ersteller oder Administrator) ihn freigibt; jede Änderung steht im Verlauf. `contact_central_id`
wird auch beim Mail-Eingang gesetzt, wenn die Absenderadresse genau einem Kontakt des
Ticket-Kunden entspricht UND der Mail-Eingang die Echtheit des Absenders bestätigt hat
(`Authentication-Results`, siehe Abschnitt „E-Mail-Eingang" oben) — sonst leer, nie geraten. Feld
„Ansprechpartner" in der Ticketakte (Anzeige +
Auswahlliste der Kontakte des Kunden). Eine Techniker-Antwort an einen Ticket-Ansprechpartner mit
Portalzugang löst eine Benachrichtigung ohne Inhalt aus (`lib/portal-notify-mail.js` →
`POST /api/internal/portal/reply-notify` in settings, Auth `PORTAL_NOTIFY_SECRET`) — **aber nur,
wenn der Techniker NICHT gleichzeitig die klassische „An Melder senden“-Mail verschickt** (Bugfix
„keine doppelte Mail“, Nutzerentscheidung 2026-09-24, `tickets/server.js` Kommentar-Route: der
separate Hinweis entfällt für `sendMail: true`). In diesem Fall trägt die klassische Antwortmail
selbst den Kundenportal-Link statt des öffentlichen Statuslinks (`contactLinkFor()`, jetzt auch in
`sendCommentMail()` → `lib/mail.js sendReply({statusUrl})`) — vorher bekam ein solcher Kontakt bei
„An Melder senden“ zwei Mails (Antwortmail ohne Link + separater Portal-Hinweis), künftig genau
eine. Antwortet der Techniker dagegen NUR im Portal/als Kommentar (kein `sendMail`), bleibt der
separate Hinweis wie bisher der einzige Weg. Eine Vorlagenmail (angelegt/gelöst) verlinkt für
einen solchen Ansprechpartner ebenso aufs Portal statt auf den Statuslink `/t/`; `/t/<token>`
selbst zeigt einen Hinweis aufs Portal, wenn der Kunde eines hat (`portalAvailable`, nie
kontaktbezogen). Mengenbremsen und Anhang-Prüfung laufen im Portal selbst (Spec §2.3,
`docs/module/portal.md`).

## Umgebungsvariablen

| Variable | Pflicht | Bedeutung |
|---|---|---|
| `INTERNAL_SECRET` | ja | Geheimnis, das Caddy als `X-Internal-Auth` mitschickt; leer = alles 403 |
| `CUSTOMERS_URL` | optional (Standard `http://customers:3000`) | Basis-URL des zentralen Kundenstamms |
| `CUSTOMERS_INTERNAL_SECRET` | optional | Geheimnis für den Kundenstamm-Abgleich **und** für die internen Aufrufe zu `doku` (Geräte), `know` (Wissenseinträge) und `runbooks` (Runbook-Vorschlag/-Start); leer = Abgleich komplett aus, Kunden bleiben lokal, Geräte-/Wissens-/Runbook-Baustein ausgeblendet |
| `CUSTOMERS_PUBLIC_URL` | optional (Standard `https://customers.${DOMAIN}`) | Nur für den Link „im Kundenstamm wiederherstellen“ bei einem Kunden im Papierkorb |
| `PORTAL_API_SECRET` | optional | Eigenes Geheimnis für `/api/internal/portal/*` (Kundenportal, lesend UND schreibend seit Schritt 3); leer = die Portal-Pfade antworten immer 404, das Portal zeigt dann keine Tickets |
| `PORTAL_NOTIFY_SECRET` | optional | Eigenes Geheimnis (seit Review 2026-09-24 Befund 6 NICHT mehr `PORTAL_API_SECRET`, siehe `docs/module/portal.md`) für den ausgehenden Aufruf von `lib/portal-notify-mail.js` an settings' `POST /api/internal/portal/reply-notify`; leer = der separate Portal-Hinweis löst nicht aus (die klassische Antwortmail mit Portal-Link, Nachrunde 2026-09-24, ist davon unberührt) |
| `BILLING_PUSH_SECRET` | optional | Re-Audit R2 (R-S1): eigenes Geheimnis für settings' `POST /api/internal/billing/push|cancel` (kennen nur tickets und settings); leer = „Übertragen“ antwortet 503, Export geht weiter |
| `CONTACT_SCRUB_SECRET` | optional | Re-Audit R2 (R-T3): eigenes Geheimnis für `POST /api/internal/contacts/:id/anonymize` (DSGVO-Löschung eines Kontakts, Aufrufer customers); leer = Endpunkt 404, die Aufträge warten in customers |
| `TICKETS_ALERTS_SECRET` | optional | Eigenes Geheimnis für den Alarm-Eingang `POST /api/internal/alerts` (kennen nur tickets, status, doku, lookup); leer = Eingang 404, die Schalter in den anderen Apps bleiben wirkungslos |
| `PORTAL_CONTEXT_SECRET` | optional | Prüft den signierten Portal-Kontext (wer fragt, für welchen Kunden, seit wann); leer = kein gültiger Kontext möglich, das Portal zeigt dann keine Tickets. Nur customers und tickets kennen dieses Geheimnis |
| `DOKU_URL` | optional (Standard `http://doku:3000`) | Basis-URL der IT-Dokumentation für die Geräteliste |
| `KNOW_URL` | optional (Standard `http://know:3000`) | Basis-URL der Wissensdatenbank für die Wissensvorschläge |
| `RUNBOOKS_URL` | optional (Standard `http://runbooks:3000`) | Basis-URL von runbooks für Vorschlag, Start und Fortschritt (`lib/runbooks-client.js`) |
| `ANTHROPIC_API_KEY` | optional | Schlüssel für den Assistenten; fehlt er, antwortet `/api/assistant/interpret` mit 503 und einer Meldung, sonst ändert sich nichts |
| `PUBLIC_BASE_URL` | ja (Compose setzt `https://tickets.${DOMAIN}`) | Basis für Meldeformular-Links und die Deep-Links im Kundenstamm-Cockpit |
| `DOMAIN` | optional | Fallback für `PUBLIC_BASE_URL` und `BRAND_NAME` |
| `BRAND_NAME` | optional | Absender-/Betreffname in E-Mails, Name auf der Formularseite |
| `TICKETS_DATA_DIR` | optional (Standard `/data`) | Ablage der SQLite-Datei |
| `TICKETS_SMTP_HOST` | optional | SMTP-Server; nur zusammen mit PORT und FROM aktiv |
| `TICKETS_SMTP_PORT` | optional | 465 = TLS, sonst STARTTLS/klar |
| `TICKETS_SMTP_FROM` | optional | Absenderadresse |
| `TICKETS_SMTP_USER` / `TICKETS_SMTP_PASS` | optional | Anmeldung am SMTP-Server |
| `TICKETS_IMAP_HOST` | optional | IMAP-Server für den E-Mail-Eingang; **ohne diesen Wert ist der Eingang komplett aus** |
| `TICKETS_IMAP_PORT` | optional (Standard 993) | Port des IMAP-Servers |
| `TICKETS_IMAP_USER` / `TICKETS_IMAP_PASS` | optional (für den Eingang nötig) | Anmeldung am Postfach; werden nie angezeigt |
| `TICKETS_MAILBOX_KEY` | optional | Schlüssel für die Passwörter der Postfächer in der Verwaltung (Pflicht zum Speichern von Passwörtern, kein Ersatzschlüssel; Wechsel = Passwörter neu eingeben) |
| `TICKETS_IMAP_SECURE` | optional | `1`/`true` = TLS, `0` = STARTTLS; ohne Angabe gilt TLS bei Port 993 |
| `TICKETS_IMAP_FOLDER` | optional (Standard `INBOX`) | Ordner, aus dem gelesen wird |
| `API_RATE_MAX` | optional (Standard 120) | Aufrufe je Minute und API-Schlüssel |
| `API_FAIL_MAX` | optional (Standard 20) | Fehlanmeldungen je Minute und IP an der REST-API, danach 429 |
| `TICKETS_WEBHOOK_KEY` | optional | Schlüssel für die Signatur-Geheimnisse der Webhooks (Pflicht für Webhooks, kein Ersatzschlüssel; ohne ihn lassen sich keine anlegen). Wechsel = Geheimnisse je Webhook erneuern |
| `PORT` | nur lokal | Abweichender Port für die lokale Prüfung (im Stack immer 3000) |

### E-Mail-Konto einrichten

1. Beim Provider ein eigenes Postfach anlegen, z. B. `service@<Domain>`, und die Adresse als
   Antwortadresse des Service Desks verwenden. Kein persönliches Postfach nehmen: alles, was dort
   ungelesen liegt, wird zu Tickets.
2. In der `.env` des Stacks setzen (Versand und Eingang sind unabhängig voneinander):
   `TICKETS_SMTP_HOST`, `TICKETS_SMTP_PORT`, `TICKETS_SMTP_FROM` (dieselbe Adresse) und bei Bedarf
   `TICKETS_SMTP_USER`/`TICKETS_SMTP_PASS`; für den Eingang `TICKETS_IMAP_HOST`,
   `TICKETS_IMAP_USER`, `TICKETS_IMAP_PASS`, optional `TICKETS_IMAP_PORT`, `TICKETS_IMAP_SECURE`,
   `TICKETS_IMAP_FOLDER`.
3. Dienst neu starten. Auf der Seite „Einstellungen“ muss bei „E-Mail-Konto“ zweimal „✓ eingerichtet“
   stehen.
4. Probe: von außen eine Mail an das Postfach schicken. Nach spätestens 60 Sekunden gibt es ein
   Ticket, die Mail im Postfach ist gelesen (nicht gelöscht), und der Absender hat eine
   Bestätigung mit Ticketnummer. Auf die Bestätigung antworten (Betreff behalten!) — die Antwort
   muss als Kommentar am selben Ticket landen.
5. Signatur in den Einstellungen eintragen, sonst gehen die Mails ohne Absenderkennung raus.

## Datenhaltung und Backup

- SQLite (`better-sqlite3`, WAL, Fremdschlüssel an) in `TICKETS_DATA_DIR/tickets.sqlite`;
  Volume `tickets_data` → `/data`. Sichern heißt: das Volume sichern (WAL-Dateien `-wal`/`-shm`
  mit). **Die Anhänge liegen im selben Volume** unter `/data/attachments/<Ticket-ID>/<UUID>` —
  ein Backup des Volumes hat Datenbank und Dateien zusammen, ein Backup nur der SQLite-Datei
  wäre unvollständig.
- **Freigegebene Monatsberichte** (Paket H1, Migration 55): Dateien `<portal_ref>.pdf` in
  `TICKETS_REPORTS_DIR` (Vorgabe `<TICKETS_DATA_DIR>/reports`), im Stack eigenes Volume
  `tickets_reports` → `/data/reports` (in `scripts/backup-scope.sh`, statisch geprüft von
  `scripts/test/backup-scope.test.js`). Vorher BLOB `portal_reports.pdf`: der Datenschritt beim Start
  (`moveBlobs`) schreibt jede Datei, liest sie gegen und setzt erst dann `pdf = NULL` — mehrfach
  ausführbar, ein Fehler lässt den BLOB stehen. Täglich räumt `sweepOrphans` Dateien ohne Zeile ab
  (z. B. nach dem endgültigen Löschen eines Kunden). Ist die Ablage nicht beschreibbar, lehnt die
  Freigabe mit 503 ab, statt still zu scheitern.
  **Rückweg** (Zurückrollen auf ein Abbild vor Migration 55): Die alte Fassung liest nur
  `portal_reports.pdf` und liefert für verschobene Berichte sonst eine leere Antwort. Deshalb, solange
  noch das neue Abbild läuft, `docker compose exec tickets node lib/report-files.js --rueckweg`
  (`restoreBlobs`: Datei → BLOB, `file_path = NULL`; mehrfach ausführbar, Exitcode 1 = Dateien
  fehlen, deren Zeilen bleiben unverändert), danach sofort das alte Abbild ausrollen. Die Dateien
  bleiben im Volume liegen; ein späterer Start der neuen Fassung verschiebt die Berichte wieder.
  Schema-Rückbau ist nicht nötig: die alte Fassung kommt mit `file_path` und nullbarem `pdf` zurecht.
- Tabellen: `customers`, `contracts`, `tickets`, `ticket_comments`, `time_entries`,
  `ticket_events`, `users_seen`, `schema_version` sowie `settings`, `tags`, `ticket_tags`,
  `categories`, `ticket_templates`, `ticket_checklist`, `attachments`, `mail_messages`,
  `ticket_watchers`, `notifications`, `notify_throttle`, `ticket_links`, `recurring_tickets`,
  `time_timers`, `automations`, `automation_runs`, `automation_log`, `automation_delayed`. Zeitstempel in Unix-Millisekunden,
  Datumsfelder als `JJJJ-MM-TT`.
- Migration Version 4 ergänzt `tickets.public_token` (eindeutig, Statuslink) und
  `tickets.device_ref_json` (Verweis auf ein Gerät in `doku`) und trägt den bestehenden Tickets
  einmalig ein Token nach. Rein additiv, kein Tabellenumbau.
- `mail_messages` hält je `Message-ID` fest, was mit einer Mail passiert ist (Ticket, Kommentar,
  Auto-Antwort, Dublette) und trägt die References-Kette für Antworten. Zeilen dieser Tabelle
  nicht löschen — sonst kann dieselbe Mail erneut zu einem Ticket werden.
- Der Sammelkunde **„Unzugeordnet“** wird von der Migration angelegt und sollte nicht gelöscht
  werden; er ist das Ziel für E-Mails ohne erkennbaren Kunden. Im Kundenstamm steht er nach der
  Übernahme als Kunde mit Status „inaktiv“ (siehe „Kundenstamm“) — lokal bleibt er für tickets
  ganz normal aktiv nutzbar.
- `customers` ist additiv um `central_id TEXT` (eindeutig, viele `NULL` erlaubt), `number TEXT`,
  `active INTEGER NOT NULL DEFAULT 1` und `central_version INTEGER` erweitert (Migration Version
  3); `contact_name`, `contact_email`, `notes`, `form_token`, `form_enabled` bleiben unverändert
  App-eigene, lokale Felder.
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
SLA-verletzten und einem bald fälligen Ticket, dazu zwei Demo-Mitarbeiter in `users_seen`, vier
Tags (Hardware, Netzwerk, Rückruf, Vor Ort) an einigen Tickets und eine Ticket-Vorlage „Neuer
Mitarbeiter“ mit fünf Checklistenpunkten. Dazu zwei **Wartungspläne** (monatliche Serverprüfung
bei Musterbau, wöchentlicher Blick auf die Datensicherung bei der Zahnarztpraxis) und zwei
**Automatisierungsregeln** (Formularmeldungen zuweisen, liegengebliebene Tickets melden). Jedes
Demo-Ticket bekommt seinen eigenen Statuslink. Idempotent über Kundenname, Tickettitel, Tag-,
Vorlagen-, Wartungsplan- und Regelname. Der Musterbau-Vertrag rechnet in Geschäftszeit (Mo–Fr 8–17,
Feiertage Baden-Württemberg, `slaCalendar: "business"`); ein bereits vorhandener Musterbau-Vertrag
wird beim nächsten Lauf nachgezogen (Ausgabe „auf Geschäftszeiten umgestellt“), bestehende
Demo-Tickets behalten ihre Fristen.

Projekte light: dazu das Musterbau-Projekt „Serverumzug“ (Budget 40 h, vier Aufgaben, zwei
Demo-Tickets mit 24 h erfasster Zeit = 60 % Budget, ein Termin), siehe „Projekte light“.

Die Demo-Tickets der Musterbau GmbH (Demo-Kunde mit Kundenportal) gibt der Seed zusätzlich im
Portal frei (`portal_visible = 1`), weil der Portal-Stichtag erst beim Seed-Lauf entsteht und damit
nach den „älteren“ Demo-Tickets liegt; verborgene Tickets und fremde Tickets desselben Kunden
bleiben unangetastet.

API & Webhooks (Welle 4): ein Demo-Schlüssel „Demo: n8n Ticket-Import“ ohne gültigen Klartext
(Hash aus Zufallsbytes, läuft nach einem Jahr ab) und ein ausgeschalteter Demo-Webhook „Demo: neue
Tickets an n8n“ auf `https://example.invalid/…` mit Platzhalter-Geheimnis. Idempotent über Name + `demo`.

## Grenzen / nicht enthalten

- **Kein Pausieren der SLA-Uhr** bei „Wartet auf Kunde“ (siehe oben).
- Keine Geschäftszeiten-Kalender: SLA-Stunden sind Kalenderstunden.
- E-Mail-Eingang: Abruf alle 60 Sekunden, kein IDLE/Push; mehrere Postfächer, Regeln und Zitat-/
  Signaturkürzung siehe „Mehrere Postfächer, Routing-Regeln, gekürzte Zitate“ (Regeln nur mit einer
  Bedingung, kein UND/ODER). Inline-Bilder einer HTML-Mail werden nicht als Anhänge übernommen.
- Keine Verschlüsselung/Signatur der E-Mails (S/MIME, PGP), keine Virenprüfung der Anhänge.
- Anhänge werden nicht dedupliziert und nicht komprimiert; ein gelöschtes Ticket gibt es nicht,
  entsprechend auch keine automatische Aufräumroutine für Dateien.
- Benachrichtigungen erreichen nur Nutzer, die die App schon einmal geöffnet haben (nur dann
  kennt `users_seen` ihre Adresse). Kein Push, kein Chat, keine Eskalationsketten.
- Keine Rechnungserstellung — der Leistungsnachweis (PDF) und der Rechnungsexport (CSV) sind die
  Vorlage dafür; Rechnungsnummern, Steuersätze und Mahnwesen gibt es hier nicht.
- Board: kein freies Sortieren innerhalb einer Spalte (die Reihenfolge ist Priorität, dann
  Kennung), keine Swimlanes, kein Limit je Spalte, höchstens 50 Karten je Spalte sichtbar.
- Wartungspläne: der Takt kennt nur Wochentag bzw. Tag im Monat, keine Uhrzeit (immer 07:00 UTC),
  keine Feiertagsregeln und kein „am letzten Werktag“.
- Automatisierungsregeln: Gruppen (UND) mit ODER dazwischen, aber keine tiefere Verschachtelung; keine
  Aktion „Ticket anlegen“ und kein Verschieben auf einen anderen Kunden; Antworten an den Kunden nur
  über eine Antwortvorlage und mit ausdrücklichem Haken.
- Timer: keine Zeitmessung über mehrere Geräte hinweg (die Uhr läuft serverseitig je Benutzername,
  aber es gibt keine Warnung, wenn sie über Nacht weiterläuft — der Vorschlag im Dialog ist
  deshalb änderbar).
- Statusseite: kein Dateianhang durch den Melder, keine Anmeldung, kein Ablaufdatum des Links —
  wer ihn hat, sieht dieses eine Ticket, bis es gelöscht wird oder der Kunde in den Papierkorb
  wandert.
- Runbook-Vorschlag: kein automatisches Starten, kein automatisches Schließen des Tickets, wenn
  der verknüpfte Durchlauf fertig ist — die Karte zeigt nur den Fortschritt, tickets fragt runbooks
  nicht periodisch ab (nur beim Öffnen der Ticketakte).
- Geräte und Wissenseinträge kommen ausschließlich lesend aus `doku` bzw. `know`; tickets legt
  dort nichts an und speichert nur einen Verweis.
- Assistent: genau ein Vorschlag je Anfrage, kein Ausführen mehrerer Schritte, kein Gedächtnis
  über den Chat hinaus.
- Rate-Limits sind prozesslokal (ein Container), nach Neustart zurückgesetzt.
- Stammdaten wie Adresse, weitere Ansprechpartner und Tags gehören seit der Kundenstamm-Anbindung
  in die App `customers` — tickets zeigt sie nicht mehr im Kunden-Dialog. `lib/customers-sync.js`
  ist eine byteidentische Kopie aus `customers/client/` (Test `customers/test/
  client-copies.test.js` prüft das im Repo); Änderungen an der Sync-Logik gehören dort hin, nicht
  in die Kopie unter `tickets/lib/`.
- Angebot-Versand ist ein Zustand, kein Rollback: erst festschreiben und Nummer vergeben, dann
  Mail. Scheitert die Mail, bleibt „versendet“ (Antwort 502 mit `mailFailed`), die Akte zeigt
  „Erneut senden“ als Hauptaktion. Ein Rollback würde bei unklarem Mailergebnis (Server nahm an,
  Antwort ging verloren) Doppelversand oder ein Loch im Nummernkreis riskieren.
- Ticketakte, Kundenakte und Statusseite blenden Schreibknöpfe nach dem Recht aus `/api/me` aus
  (Ticketakte: Tabelle `TICKET_WRITE_GATES` in `tickets/public/app.js`, gleiche Rechte wie
  `lib/permissions.js`); entschieden wird weiter im Server.
- Webhook „Test senden“ nur für den Besitzer; widerrufene API-Schlüssel sind ausblendbar und
  löschbar (`DELETE /api/settings/api-keys/:id`, nur widerrufene).
