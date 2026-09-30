---
titel: Eine Störung bearbeiten
teil: ablaeufe
reihenfolge: 2
kurz: Der Weg eines Tickets von der Meldung über SLA, Zeiterfassung und Lösung bis zum Wissenseintrag.
---

# Wie Tickets entstehen

Ein Ticket im [Service Desk](app:tickets) kann auf mehreren Wegen entstehen. Egal woher, es
landet in derselben Liste:

| Weg | Wie | Quelle am Ticket |
|---|---|---|
| Von Hand | „Ticket anlegen“ im Service Desk, auch per Strg+K oder über den Assistenten | intern |
| Meldeformular | Der Kunde füllt den Formular-Link aus, den wir ihm gegeben haben | formular |
| E-Mail | Mails an das Service-Desk-Postfach werden zu Tickets, Antworten hängen sich an das bestehende Ticket | email |
| Kundenportal | Ein Ansprechpartner meldet im Portal | portal |
| Wartungsplan | Wiederkehrende Tickets, zum Beispiel monatliche Serverwartung | wartungsplan |
| Monitoring | „Ticket anlegen“ auf einer Alarmkarte, vorbelegt mit Kunde und Monitor | intern |
| Alarm, automatisch | Monitor, Check oder Watchlist-Eintrag mit eingeschaltetem „Ticket bei Störung/Alarm/Befund“, oder „Ticket anlegen“ an einem RMM-Alarm | monitoring |
| Geräteseite | „Ticket anlegen“ oben rechts auf der Geräteseite in der Dokumentation, Gerät schon zugeordnet | intern |

> [!hinweis] Der E-Mail-Eingang braucht einen eingerichteten E-Mail-Konnektor in den
> [Einstellungen](kapitel:einstellungen#e-mail-konnektor).

Ein Ticket aus einem Alarm trägt die Kategorie „Alarm“ und oben in der Akte den Kasten „Aus Alarm
entstanden“: Quelle, Zustand (ausgelöst oder erholt), wie oft er kam, und „Zum Alarm“. Kommt
derselbe Alarm wieder, entsteht kein zweites Ticket — es steht eine Notiz im bestehenden. Wie das
genau läuft, steht unter [Alarme als Tickets](kapitel:ueberwachen-und-alarmieren#alarme-als-tickets).

## KI-Vorschlag beim Eingang

Ist die **KI-Einordnung** eingeschaltet (Einstellungen des Service Desks, Abschnitt „KI-Einordnung
neuer Tickets“), macht eine KI zu jedem neuen Ticket aus E-Mail, Kundenportal, Meldeformular oder
Handanlage einen Vorschlag. Er erscheint oben in der Akte als Karte **KI-Vorschlag**: eine
Kurzfassung in ein bis zwei Sätzen, dazu Vorschläge für Kategorie, Priorität, Gruppe und, bei
Tickets des Sammelkunden „Unzugeordnet“, für den Kunden sowie ein Gerät des Kunden. Steht ein
ähnliches offenes Ticket desselben Kunden da, verweist die Karte darauf.

- **Übernehmen** setzt ein einzelnes Feld, **Alle übernehmen** alle offenen Felder. Bis dahin ändert
  sich am Ticket nichts. Im Verlauf steht „KI-Vorschlag übernommen von …“.
- **Verwerfen** blendet die Karte aus und ändert nichts.
- Die KI wählt nur aus dem, was es schon gibt: vorhandene Kategorien und Gruppen, die vier
  Prioritäten, Kunden und Geräte, die der Server vorher zum Text gefunden hat. Erfindet sie etwas,
  wird das Feld verworfen.
- Ein Administrator kann **Kategorie** und **Gruppe** automatisch übernehmen lassen (Kategorie nur
  bei Tickets aus E-Mail und Meldeformular, Gruppe nur, wenn noch keine gesetzt ist). Die
  **Priorität** setzt die KI nie von selbst, sie bleibt ein Vorschlag.
- Fällt die KI aus, antwortet sie unbrauchbar oder ist die Stundengrenze erreicht, gibt es einfach
  keine Karte. Das Ticket ist in jedem Fall angelegt.

> [!hinweis] **Datenschutz.** Gesendet werden nur Titel und Beschreibung (auf etwa 4000 Zeichen
> gekürzt), keine Anhänge; E-Mail-Adressen, Telefonnummern und IBAN werden vorher durch Platzhalter
> ersetzt. Die Verarbeitung durch Anthropic ist eine Auftragsverarbeitung. Deshalb ist die Funktion
> ab Werk **aus**: erst den Auftragsverarbeitungsvertrag abschließen, die Kunden informieren, dann
> einschalten. In der Verwaltung stehen Aufrufe, Fehler und die geschätzten Kosten; eine
> einstellbare Stundengrenze bremst die Kosten.

# Mehrere Postfächer und Regeln für den E-Mail-Eingang

Wer mehrere Adressen betreibt (`support@`, `rechnung@` …), richtet sie im [Service Desk](app:tickets)
unter Mehr → **E-Mail-Eingang** als eigene **Postfächer** ein. Das Recht dazu heißt „Einstellungen
verwalten“.

Ein Postfach hat:

- **Name und Adresse** — Mails an diese Adresse gehören zu diesem Postfach.
- **Abruf**: Server, Port, Benutzer, Passwort und Ordner (IMAP). Der Service Desk holt jede Minute die
  ungelesenen Mails ab und markiert sie als gelesen; **gelöscht wird nie**. Alternativ „Zentraler
  Konnektor“: dann liefert der Konnektor aus den Einstellungen die Mails, und das Postfach sagt nur,
  wohin sie sortiert werden.
- **Vorgaben für neue Tickets**: Gruppe, Kategorie und Priorität. Ein Ticket an `rechnung@` landet so
  zum Beispiel in der Gruppe „Buchhaltung“ mit Priorität „Niedrig“.
- **Versand (optional)** und eine **eigene Signatur**. Die Antwort auf ein Ticket geht von dem Postfach
  raus, über das es kam. Hat das Postfach keinen eigenen Versandzugang, geht sie über den allgemeinen
  Weg; die Adresse des Postfachs steht dann als Antwortadresse darin, so dass der Kunde an das richtige
  Postfach zurückschreibt.

Das Passwort wird verschlüsselt gespeichert und nie wieder angezeigt; das Feld ist maskiert, mit
Auge zum Aufdecken und Kopieren. Lässt du es beim Bearbeiten leer, bleibt das gespeicherte
Passwort. Mit **Verbindung prüfen** siehst du sofort in Worten, ob Anmeldung, Ordner und Versand
funktionieren — zum Beispiel „Anmeldung abgelehnt: Benutzername oder Passwort stimmt nicht“ oder
„Server nicht gefunden“. Das Ergebnis steht auch in der Liste.

**Routing-Regeln** sortieren zusätzlich nach Absender und Betreff. Sie werden von oben nach unten
geprüft, **die erste passende gilt**; die Reihenfolge änderst du über „Nach oben“ und „Nach unten“
im Menü der Zeile.

| Bedingung | Wirkung |
|---|---|
| Absender-Domain (`firma.de`, Unterdomains zählen mit) | einem sonst unbekannten Absender einen Kunden zuordnen; dazu optional Gruppe, Kategorie, Priorität |
| Betreff enthält („Rechnung“) | Gruppe, Kategorie und Priorität setzen |

Ein bekannter Ansprechpartner wird weiterhin von selbst dem richtigen Kunden zugeordnet und hat
Vorrang vor einer Domain-Regel. Was eine Regel offen lässt, kommt aus den Vorgaben des Postfachs;
ohne beides gilt wie bisher „Störung“, „Normal“, keine Gruppe und der Sammelkunde „Unzugeordnet“.
Mit **Regel probieren** prüfst du eine Beispielmail, ohne ein Ticket anzulegen.

**Kurz und sauber:** Kommt eine Antwort per Mail, zeigt die Akte nur den **neuen Text**. Das zitierte
Vorgänger-Mail („Am … schrieb …“, „Von: … Gesendet: …“, `>`-Zeilen) und die Signatur stehen hinter
„Zitat und Signatur anzeigen“. Das Original bleibt vollständig gespeichert, es geht nichts verloren.
Weitergeleitete Mails (Betreff „WG:“/„Fwd:“) bleiben ungekürzt.

**Schleifenschutz:** Automatische Antworten (Abwesenheitsnotizen, Bounces, Rundschreiben) und Mails von
den eigenen Adressen erzeugen weder ein Ticket noch eine Antwort.

# Status und Fristen

Ein Ticket durchläuft diese Zustände:

**Neu** → **Offen** → **Wartet auf Kunde** → **Gelöst** → **Geschlossen**

- Die erste Zuweisung setzt ein neues Ticket automatisch auf „Offen“.
- Antwortet der Kunde (per Mail, Statuslink oder Portal) auf ein Ticket in „Wartet auf Kunde“
  oder „Gelöst“, geht es wieder auf „Offen“. Bei einem gelösten Ticket läuft die Lösungsfrist ab
  dann neu.
- Antwortet er auf ein **geschlossenes** Ticket, wird es wieder geöffnet, solange das Schließen
  höchstens 14 Tage zurückliegt. Danach entsteht ein neues Ticket „Folgevorgang zu T-…“, verknüpft
  mit dem alten, und die Antwort steht dort. Die Frist stellst du unter Verwaltung → SLA ein.
- Jeder Wechsel steht im Verlauf.

Aus Vertrag und Priorität ergeben sich zwei **SLA-Fristen**: Reaktion und Lösung. Ohne eigenen
Vertrag gelten die Standardwerte:

| Priorität | Reaktion | Lösung |
|---|---|---|
| Kritisch | 1 Stunde | 8 Stunden |
| Hoch | 4 Stunden | 24 Stunden |
| Normal | 8 Stunden | 72 Stunden |
| Niedrig | 24 Stunden | 7 Tage |

Die **Reaktion** ist erfüllt mit dem ersten **öffentlichen** Kommentar. Eine interne Notiz zählt
nicht. Die Uhr läuft auch bei „Wartet auf Kunde“ weiter, das ist Absicht.

Wird eine Frist knapp (weniger als zwei Stunden) oder überschritten, bekommt der Zuständige eine
Mail, und zwar je Frist: erst zur Reaktion, später noch einmal zur Lösung. Ändert sich eine Frist
(andere Priorität, Wiedereröffnung), meldet sie sich erneut.

> [!warnung] „Bald fällig“ heißt: weniger als ein Viertel der Frist übrig. Die gespeicherte
> Ansicht **„SLA kritisch“** zeigt alles, was schon überschritten ist.

## Geschäftszeiten und Feiertage

Am Vertrag wählst du den **Kalender der SLA-Uhr**: **Geschäftszeiten** oder **24/7**. Bei
Geschäftszeiten zählen die Fristen nur in deinen Öffnungszeiten, nicht am Wochenende, nicht an
gesetzlichen Feiertagen und nicht an freien Tagen. Ein Ticket, das Freitag um 16:30 Uhr eingeht,
hat bei vier Stunden Reaktionszeit die Frist **Montag 11:30 Uhr**. Neue Verträge sind
vorausgewählt auf Geschäftszeiten. Bestehende Verträge stehen weiter auf 24/7, ihre Fristen ändern
sich also nicht von allein. Einzelne Prioritäten, zum Beispiel **Kritisch**, kannst du am Vertrag
trotzdem rund um die Uhr laufen lassen.

Die Zeiten pflegst du unter **Verwaltung → Geschäftszeiten und Feiertage**:

- **Geschäftszeiten je Wochentag**, auch mehrere Blöcke, etwa `08:00–12:00, 13:00–17:00`.
  Leer heißt geschlossen. Die Zeitzone ist fest Europe/Berlin, die Umstellung auf Sommer- und
  Winterzeit rechnet die Anwendung selbst.
- **Bundesland** für die gesetzlichen Feiertage (Vorgabe Baden-Württemberg). Ostern, Pfingsten,
  Fronleichnam und die anderen beweglichen Feiertage werden berechnet, ein Blick in die Liste
  zeigt, was für das Jahr gilt. Regionale Sonderfälle einzelner Gemeinden sind nicht enthalten,
  die trägst du als freien Tag ein.
- **Eigene freie Tage**, zum Beispiel 24. und 31. Dezember oder Betriebsurlaub als Zeitraum.
- **Kalender für Tickets ohne Vertrag** (Vorgabe 24/7).

Am Ticket steht die Frist mit Datum, Uhrzeit und dem Zusatz **„(Geschäftszeit)“**. Die Restzeit in
Liste, Board und Dashboard zählt nur Geschäftszeit, am Wochenende steht sie still. Wartet ein
Ticket auf den Kunden und der Vertrag pausiert die Uhr, zählt auch die Pause in Geschäftszeit: eine
Pause über das Wochenende verschiebt die Frist nur um die Stunden, die in deiner Geschäftszeit lagen.

> [!hinweis] Eine Änderung an den Geschäftszeiten oder am Kalender eines Vertrags gilt für neue
> Tickets und wenn ein Ticket seine Priorität oder seinen Vertrag wechselt. Schon berechnete
> Fristen bleiben, wie sie sind.

# Die Ticketliste

Die Liste ist die Startseite des Service Desk. Darüber steht eine Kennzahlen-Leiste (*Mir
zugewiesen*, *Meine Gruppen*, *Nicht zugewiesen*, *SLA gerissen*, *Heute geplant*, *Heute
erfasst*) — ein Klick öffnet die Liste mit genau diesem Filter. Der Umschalter **Mir zugewiesen · Meine Gruppen · Alle**
darunter legt fest, wessen Tickets du siehst; „Meine Gruppen“ meint die Gruppen, in denen du
Mitglied bist (Kategorien, Gruppen, Tags & Vorlagen → Gruppen). Das Segment **Liste · Board ·
Planung** wechselt zwischen den drei Ansichten derselben Auswahl — Umfang und Filter bleiben dabei
erhalten.

Über der Liste steht außerdem eine Werkzeugleiste. Die Auswahl **Ansicht**: gespeicherte Ansichten
(*SLA in Gefahr*, *Wartet auf Kunde > 3 Tage*, *Heute fällig*, *Gelöst, nicht abgerechnet*), deine
eigenen Ansichten und darunter die Gruppen und Personen, nach denen du zusätzlich zum Umfang
filterst. Daneben der Status (*Aktiv*, einzelne Status oder *Alle*) und die Suche. Unter „Weitere
Filter“ gibt es Kunde, Sortierung, Priorität, Tag, Kategorie, Vertrag, Quelle und Zeitraum. Eine
eigene Ansicht legst du über **„⋯“ → Aktuellen Filter als Ansicht speichern** an; dort benennst du
sie auch um oder löschst sie.

*Tätigkeit erfassen* und *Zeit messen* für ein Ticket stehen im Zeilenmenü (**„⋯“** am
Zeilenende oder Rechtsklick).

Das **Board** zeigt dieselben Tickets als Spalten je Status. Karten lassen sich mit der Maus, der
Tastatur oder über das Menü verschieben. Für viele Tickets auf einmal (Status, Zuständig, Tags …)
gibt es die **Mehrfachauswahl** in der Liste.

Die **Planung** zeigt dieselben Termine je Techniker und Gruppe, wahlweise als Wochentabelle oder
— Umschalter **Woche · Monat** — als Monatskalender. Der Schalter „Wartungen einblenden“ legt die
fälligen Wartungspläne dazu: mit Zuständigem in dessen Zeile (der „Zeigen“-Filter greift also
auch für sie), ohne Zuständigen in einer eigenen Sammelzeile. Ein Klick auf eine Wartung öffnet
direkt ihren Wartungsplan zum Bearbeiten.

Die Ansicht **Tafel** (Umschalter **Woche · Monat · Tafel**) ist die Dispositionstafel mit Uhrzeiten,
Ticketliste und Ziehen — siehe unten „Disposition“.

> [!hinweis] Je nach Rolle siehst du nur Tickets, die dir oder deiner Gruppe zugewiesen sind oder
> die du angelegt hast. Das stellt ein Administrator in den Rollen ein.

# Disposition: Techniker planen und Outlook abgleichen

In der **Planung** wählst du oben **Tafel**. Sie ist die Arbeitsfläche für alle, die Einsätze
verteilen: Jede Zeile ist ein Techniker, die Spalten sind die Stunden eines Tages oder die Tage
einer Woche (Umschalter **Tag · Woche**), die Termine stehen als Blöcke darin. Links steht die
Liste **Zu planende Tickets**: offene Tickets ohne bevorstehenden Termin, nach der SLA-Frist
sortiert. Ganz oben steht, was am dringendsten ist, mit Wort und Zeichen („! Überfällig seit
2 Std“, „○ Fällig in 3 Std“, „– Keine Frist“). Über der Liste kannst du suchen und „Wartet auf
Kunde“ dazuschalten.

**Ein Ticket einplanen**

1. Das Ticket aus der Liste auf die Zeile des Technikers ziehen (in der Tagesansicht genau auf
   die Uhrzeit, in der Wochenansicht auf den Tag). Oder in der Liste **Einplanen…** wählen.
2. Es öffnet sich der Termindialog mit Techniker, Beginn und einer Stunde Dauer vorbelegt.
   Mit den Knöpfen **30 Min · 1 Std · 2 Std …** stellst du die Dauer ein. Erst **Termin planen**
   speichert.

**Einen Termin verschieben oder verlängern**

- **Ziehen:** den Block auf eine andere Zeit oder Zeile legen. In der Tagesansicht rastet die Zeit
  auf 15 Minuten ein; am rechten Rand des Blocks (Griff) änderst du die Länge. Während du
  ziehst, zeigt eine Leiste über der Tafel das Ziel samt Hinweisen. **Gespeichert wird erst beim
  Loslassen**, der Techniker bekommt also genau eine Benachrichtigung — nicht eine je Zwischenstand.
  **Esc** bricht das Ziehen ab.
- **Tastatur:** Termin mit Tab ansteuern, **Leertaste** nimmt ihn auf, **Pfeiltasten** verschieben
  (in der Tagesansicht 15 Minuten; hoch/runter wechselt den Techniker; **Umschalt + Pfeil
  links/rechts** ändert die Länge), **Enter** legt ab, **Esc** bricht ab. Ein Screenreader liest
  jeden Zwischenstand samt Hinweisen vor. **Enter** auf einem nicht aufgenommenen Termin wählt ihn
  aus; die Aktionsleiste darunter bietet **Verschieben nach…**, **Bearbeiten** und **Ticket öffnen**.
  Die Taste **M** öffnet **Verschieben nach…** direkt.
- **Verschieben nach…:** ein Dialog mit Datum, Von, Bis und Techniker — der Weg für Tablet und
  Handy, wenn das Ziehen zu fummelig ist.
- **Tablet:** Termin oder Ticket kurz gedrückt halten, dann ziehen. Wischen ohne Halten scrollt
  wie gewohnt.
- **Handy (unter 640 px):** statt der Tafel eine Tagesliste je Techniker mit dem Knopf
  **Verschieben nach…**; Zurück/Weiter wechselt den Tag.

Ziehen darfst du nur Termine, die du ändern darfst (Recht *Planen*; außerdem gilt wie bisher: wer
den Termin angelegt hat, der eingeplante Techniker oder ein Administrator).

**Hinweise, die nie blockieren**

Die Tafel warnt mit Zeichen und Wort — gespeichert wird trotzdem:

- **! Überschneidung** — der Techniker hat zur selben Zeit einen anderen Termin.
- **! Abwesend** — laut „Mein Konto“ ist er abwesend; steht dort eine Vertretung, wird sie genannt.
- **! Außerhalb der Geschäftszeit** — vor oder nach den Geschäftszeiten, über die Mittagspause, an
  einem Feiertag, einem freien Tag oder am Wochenende. Grundlage ist der Geschäftszeiten-Kalender
  der SLA (Verwaltung → SLA).

Alle Hinweise des Zeitraums stehen zusammengefasst in einem Kasten über der Tafel.

## Termine in Outlook (Kalender-Abo)

Ohne Anmeldung bei Microsoft 365 bekommt jeder Techniker einen **privaten Kalender-Link**. Outlook
holt darüber seine Termine.

1. In der Tafel **Kalender abonnieren (Outlook)** wählen und **Link erzeugen**.
2. Den Link mit dem Kopieren-Knopf übernehmen. Er steht nur jetzt komplett da (mit dem Auge kannst
   du ihn einblenden), danach nur noch als Kürzel.
3. In Outlook: **Kalender hinzufügen → Aus dem Internet abonnieren** (klassisch: Datei →
   Kontoeinstellungen → Internetkalender → Neu) und die Adresse einfügen. Auf dem iPhone oder Mac
   genügt ein Tipp auf den webcal-Link.

> [!hinweis] Der Abgleich läuft in **eine** Richtung: Termine aus dem Service Desk erscheinen in
> Outlook, Änderungen in Outlook kommen nicht zurück. Outlook aktualisiert abonnierte Kalender
> selbst, meist nach einigen Stunden — eine Verschiebung ist dort nicht sofort zu sehen.

> [!warnung] Wer den Link kennt, sieht deine Termine (nur Ticketnummer, Titel, Kunde, Ort und
> Ticketlink; nie die Notiz des Termins). Behandle ihn wie ein Passwort. Ist er in falsche Hände
> geraten, **Neuen Link erzeugen** — der alte funktioniert sofort nicht mehr — oder **Widerrufen**.

# Die Ticketakte

Oben stehen Nummer, Titel, Status und Priorität, darunter Kunde, Gerät, Vertrag mit Restkontingent
und SLA-Rest. Status, Zuständigkeit und Priorität speichern sofort.

**So gehst du vor:**

1. **Zuständig**: dich eintragen. Damit beobachtest du das Ticket automatisch.
2. **Gerät zuordnen**, wenn ein bestimmtes Gerät betroffen ist. Es kommt aus der Dokumentation und
   wird verlinkt.
3. In der Seitenspalte **„Passendes Wissen“** ansehen. Oft gibt es die Lösung schon.
4. **Antworten**: *öffentlich* sieht der Kunde (und das stellt die Reaktion her), *intern* ist eine
   Notiz fürs Team. Mit „An Melder senden“ geht der Kommentar zusätzlich per Mail raus.
5. **Zeit erfassen**: Minuten, abrechenbar ja oder nein, kurze Beschreibung. Oder mit **„Zeit
   messen“** die Stoppuhr starten. „Stoppen und erfassen“ öffnet nur den Dialog, gebucht wird erst
   beim Absenden.
6. **Lösen**: der Hauptknopf oben. Der Melder bekommt die Lösungsmeldung, sofern Mailversand
   eingerichtet ist.

Ein nicht abgeschickter Kommentar bleibt als Entwurf im Browser erhalten.

# Was die Karte „Hilfen“ kann

- **Runbook starten**, wenn in Runbooks eine Regel die Kategorie des Tickets mit einer Vorlage
  verbindet. Das passiert nur auf deinen Klick.
- **Freigaben zu diesem Ticket** und **„Datei sicher teilen“**: öffnet den Dateiversand mit Kunde
  und Ticket vorbelegt, etwa um dem Kunden ein Treiberpaket zu schicken.

# Nach der Lösung: Wissen festhalten

War die Lösung nicht offensichtlich, gehört sie in die Wissensdatenbank. Im Menü **„⋯“** der
Ticketakte:

- **„Als Wissensartikel übernehmen …“** (nur an gelösten oder geschlossenen Tickets): die KI
  schreibt aus dem Ticketverlauf einen Entwurf mit Problem und Lösung, du prüfst und speicherst.
- **„Aus Ticket dokumentieren“**: öffnet einen neuen, leeren Eintrag mit Titel und Kunde.

Der Eintrag zeigt danach „Entstanden aus Ticket T-…“, das Ticket verlinkt auf den Eintrag. Mehr
dazu unter [Wissen festhalten](kapitel:wissen-festhalten).

# Regeln, die Tickets von selbst bearbeiten

Unter **Automationen** (Mehr-Menü, Bereich Arbeit) legst du Regeln an, die Routinearbeit an Tickets
übernehmen. Eine Regel besteht aus einem **Auslöser**, **Bedingungen** und **Aktionen**.

- **Auslöser:** Ticket angelegt, Ticket geändert, Kunde antwortet, zeitgesteuert (jede Minute, für
  Bedingungen wie „Status seit 4 Stunden“) oder bei Inaktivität (seit n Tagen nichts passiert).
- **Bedingungen** stehen in **Gruppen**: In einer Gruppe müssen alle Bedingungen zutreffen (UND), zwischen
  den Gruppen genügt eine (ODER). Zur Wahl stehen Kunde, Vertrag (vorhanden, keiner, Art), Kategorie,
  Priorität, Gruppe, Quelle (E-Mail, Portal, Telefon, Alarm …), Betreff/Text enthält, Status seit x
  Stunden, SLA wird knapp oder ist gerissen und Tag/Uhrzeit (innerhalb oder außerhalb der Geschäftszeit
  aus dem SLA-Kalender). Jede Bedingung lässt sich mit „nicht“ umdrehen. Ohne Bedingung gilt die Regel
  für jedes Ticket.
- **Aktionen** laufen der Reihe nach: Zuständig, Gruppe, Priorität, Kategorie oder Tag setzen, interne
  Notiz schreiben, Beobachter hinzufügen, Status setzen, Person oder Gruppe benachrichtigen und
  **Warten** („nach 30 Minuten weiter, wenn die Bedingung noch gilt“).
- **Antwort an den Melder:** Eine Regel kann eine Antwortvorlage an den Kunden schicken. Das geht nur mit
  dem ausdrücklichen Haken „Ja, diese Antwort geht an den Kunden“. Fehlt dem Ticket die Melder-Adresse,
  wird der Schritt übersprungen.

Bevor du eine Regel einschaltest, klickst du im Dialog auf **Probelauf**: Du gibst eine Ticketnummer ein
und siehst, welche Bedingungen zutreffen und was passieren würde. Dabei wird nichts geändert.

**Was die Regel getan hat, steht immer da:** im Verlauf des Tickets („Automatisierungsregel … hat
gegriffen: …“) und im **Protokoll** der Regel (welches Ticket, welches Ergebnis). Die Liste zeigt die
letzte Ausführung. Zum Schutz vor Endlosschleifen lösen die Aktionen einer Regel keine weitere Regel
aus, und eine Regel bremst sich selbst (höchstens 3 Ausführungen je Ticket und Stunde, 30 je Regel in 10
Minuten). Solange eine Regel **aktiv** ist, gelten Änderungen an Auslöser, Bedingungen und Aktionen erst
mit „Fertig“.

# Benachrichtigungen

Wer ein Ticket anlegt, kommentiert oder zugewiesen bekommt, **beobachtet** es automatisch. Die
**Glocke** oben im Service Desk sammelt, was sich an beobachteten Tickets tut. Zusätzlich kommt
höchstens eine Mail je Ticket und zehn Minuten. Welche Mails du bekommst, stellst du in den
Einstellungen unter „Mein Konto“ ein.

# Zusammenführen und verknüpfen

Hat ein Kunde dieselbe Störung zweimal gemeldet: **Zusammenführen** über das Menü „⋯“. Die
Vorschau zeigt, was wandert (Kommentare, Zeiten, Anhänge …), bevor du bestätigst. Zusammenhängende,
aber verschiedene Tickets werden stattdessen **verknüpft**.

Tickets werden nicht gelöscht. Erledigtes wird geschlossen.
