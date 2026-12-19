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
| Wiederkehrendes Ticket | Tickets in festem Takt, zum Beispiel monatliche Serverwartung | wartungsplan |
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
> einschalten. Unter Einstellungen → Erweitert → KI-Einordnung
> stehen Aufrufe, Fehler und die geschätzten Kosten; eine
> einstellbare Stundengrenze bremst die Kosten.

# Mehrere Postfächer und Regeln für den E-Mail-Eingang

Wer mehrere Adressen betreibt (`support@`, `rechnung@` …), richtet sie im [Service Desk](app:tickets)
unter **Einstellungen → Eingang → E-Mail** (Seitenleiste ganz unten) als eigene
**Postfächer** ein. Das Recht dazu heißt „Einstellungen verwalten“.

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
  mit dem alten, und die Antwort steht dort. Die Frist stellst du unter Einstellungen → Abläufe →
  Kundenantwort ein.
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

> [!warnung] „Bald fällig“ heißt: weniger als ein Viertel der Frist übrig. Der Eintrag
> **SLA gerissen** in der Seitenleiste zeigt alles, was schon überschritten ist; die Ansicht
> **SLA in Gefahr** zeigt zusätzlich, was bald fällig ist.

## Geschäftszeiten und Feiertage

Am Vertrag wählst du den **Kalender der SLA-Uhr**: **Geschäftszeiten** oder **24/7**. Bei
Geschäftszeiten zählen die Fristen nur in deinen Öffnungszeiten, nicht am Wochenende, nicht an
gesetzlichen Feiertagen und nicht an freien Tagen. Ein Ticket, das Freitag um 16:30 Uhr eingeht,
hat bei vier Stunden Reaktionszeit die Frist **Montag 11:30 Uhr**. Neue Verträge sind
vorausgewählt auf Geschäftszeiten. Bestehende Verträge stehen weiter auf 24/7, ihre Fristen ändern
sich also nicht von allein. Einzelne Prioritäten, zum Beispiel **Kritisch**, kannst du am Vertrag
trotzdem rund um die Uhr laufen lassen.

Die Zeiten kommen aus **Einstellungen › Unternehmen** (die eine Quelle für alle Apps):
Geschäftszeiten je Wochentag mit optionalem zweitem Block, Bundesland für die gesetzlichen
Feiertage und eigene freie Tage. **Service-Level → Geschäftszeiten** im Service Desk zeigt sie nur an
(„aus Unternehmen übernommen · ändern ↗“) und hat genau eine eigene Einstellung:

- **Kalender für Tickets ohne Vertrag** (Vorgabe 24/7).

Die Zeitzone ist fest Europe/Berlin, die Umstellung auf Sommer- und Winterzeit rechnet die
Anwendung selbst. Regionale Sonderfälle einzelner Gemeinden sind nicht enthalten, die trägst du in
Unternehmen als freien Tag ein. Ist Einstellungen kurz nicht erreichbar, rechnet der Service Desk mit
dem zuletzt bekannten Stand weiter.

Am Ticket steht die Frist mit Datum, Uhrzeit und dem Zusatz **„(Geschäftszeit)“**. Die Restzeit in
Liste, Board und Dashboard zählt nur Geschäftszeit, am Wochenende steht sie still. Wartet ein
Ticket auf den Kunden und der Vertrag pausiert die Uhr, zählt auch die Pause in Geschäftszeit: eine
Pause über das Wochenende verschiebt die Frist nur um die Stunden, die in deiner Geschäftszeit lagen.

> [!hinweis] Eine Änderung an den Geschäftszeiten oder am Kalender eines Vertrags gilt für neue
> Tickets und wenn ein Ticket seine Priorität oder seinen Vertrag wechselt. Schon berechnete
> Fristen bleiben, wie sie sind.

# Die Ticketliste

Die Liste ist die Startseite des Service Desk. Links steht die **Seitenleiste** (alle Einträge
stehen unter [Seitenleiste im Service Desk](kapitel:anmelden-und-bedienen#seitenleiste-im-service-desk)).
Sie legt fest, **wessen** Tickets du siehst: *Mir zugewiesen*, *Meine Teams*, *Alle Tickets*,
*Nicht zugewiesen* oder *SLA gerissen*. Die Zahl daneben zählt die **aktiven** Tickets (neu, offen,
wartet auf Kunde), ein Hinweistext am Eintrag sagt es auch („Mir zugewiesen: 3 aktive Tickets“);
gelöste und geschlossene zählen nicht mit. „Meine Teams“ meint die Teams, in denen du Mitglied bist (Einstellungen →
Stammdaten → Teams). Teams hießen früher „Gruppen“.

Der **Kopf** der Seite nennt den gewählten Umfang als Überschrift, bei einer gewählten Ansicht
deren Namen. Darunter steht die Statuszeile mit *Heute geplant* (die heutigen Termine; ein Klick
öffnet die Planung) und *Heute erfasst* (deine heute gebuchte Zeit; ein Klick zeigt die Tickets,
auf die du heute Zeit gebucht hast). Rechts steht **Ticket anlegen**. Die Reiter **Liste · Board ·
Planung** zeigen dieselbe Auswahl in drei Darstellungen — Umfang und Filter bleiben beim Wechsel
erhalten.

Gespeicherte **Ansichten** stehen in der Seitenleiste in der Gruppe **Ansichten**: die eingebauten
(*SLA in Gefahr*, *Wartet auf Kunde > 3 Tage*, *Heute fällig*, *Gelöst, nicht abgerechnet*) und
deine eigenen. Ein Klick wählt sie, der Kopf nennt sie dann beim Namen. Eine eigene Ansicht legst
du in der Werkzeugleiste der Liste über **Ansicht → Aktuellen Filter als Ansicht speichern …** an;
ist sie gerade gewählt, stehen im selben Menü auch *„Name“ umbenennen …* und *„Name“ löschen*
(die Tickets bleiben unberührt).

Über der Tabelle steht eine Werkzeugleiste in einer Zeile: links der **Status** (*Aktiv*,
einzelne Status, auch mehrere zugleich, oder *Alle*, jeweils mit Zahl) und die **Suche**, rechts
**Weitere Filter**, **Zurücksetzen**, das Menü **Ansicht**, das Symbol **Spalten wählen** und die
Zahl der Treffer. Unter „Weitere Filter“ gibt es Kunde, Sortierung und Richtung, Gruppe und
Person (zusätzlich zum Umfang), Priorität, Tag, Kategorie, Vertrag, Quelle und den Zeitraum der
Anlage. **Zurücksetzen** erscheint nur, wenn die Auswahl vom Umfang abweicht, und führt auf den
Umfang der Seitenleiste zurück, nicht auf „alles“; alle Status siehst du mit *Alle*. Bei **Spalten
wählen** bleiben Nr., Titel und Status immer sichtbar; deine Wahl wird auf dem Server gespeichert.
Am Zeilenanfang zeigt ein schmaler Streifen den SLA-Zustand; sein Hinweistext nennt ihn in Worten
(„SLA gerissen“, „SLA gefährdet“, „SLA im Rahmen“).

*Tätigkeit erfassen* und *Zeit messen* für ein Ticket stehen im Zeilenmenü (**„⋯“** am
Zeilenende oder Rechtsklick).

Das **Board** zeigt dieselben Tickets als Spalten je Status, über die volle Breite; ab etwa 1180
Pixel scrollt jede Spalte für sich. Oben steht die Zeile **Zuständig** (Alle, Meine, Nicht
zugewiesen, Gruppen, Personen), darunter die Werkzeugleiste mit Kunde, Priorität und Suche. Das Board
übernimmt Umfang und Filter der Liste (ein gemeinsamer Stand: wer die Suche oder die Priorität
wechselt, findet sie in beiden wieder). Über den Spalten steht die Zählung mit Wort, zum Beispiel
*12 aktiv · 3 gelöst · 25 geschlossen*. **Geschlossen** steht eingeklappt (nur die Zahl) und lässt
sich mit **Geschlossen einblenden** öffnen; wählst du ausdrücklich den Status Geschlossen, ist
sie immer offen. Auch die eingeklappte Spalte nimmt Karten an. Karten
lassen sich mit der Maus, der Tastatur oder über das Menü verschieben. Für viele Tickets auf einmal
(Status, Zuständig, Tags …) gibt es die **Mehrfachauswahl** in der Liste.

Die **Planung** zeigt dieselben Termine je Techniker und Gruppe, wahlweise als Wochentabelle oder
— Umschalter **Woche · Monat** — als Monatskalender; **Zurück · Heute · Weiter** blättern durch
den Zeitraum. Der Schalter „Wartungen einblenden“ legt die
fälligen wiederkehrenden Tickets dazu: mit Zuständigem in dessen Zeile (der „Zeigen“-Filter greift also
auch für sie), ohne Zuständigen in einer eigenen Sammelzeile. Ein Klick auf eine Wartung öffnet
direkt das wiederkehrende Ticket zum Bearbeiten.

Die Ansicht **Tafel** (Umschalter **Woche · Monat · Tafel**) ist die Dispositionstafel mit Uhrzeiten,
Ticketliste und Ziehen — siehe unten „Disposition“.

> [!hinweis] Je nach Rolle siehst du nur Tickets, die dir oder deiner Gruppe zugewiesen sind oder
> die du angelegt hast. Das stellt ein Administrator in den Rollen ein.

## Auswertung und Einstellungen

Zwei Einträge der Seitenleiste führen auf Seiten mit eigener Unternavigation:

- **Auswertung** hat im Kopf vier Reiter: **Abrechnung** (die Abrechnungsläufe, siehe
  [Zeiten und Abrechnung](kapitel:abrechnung)), **Leistungsnachweis**, **Berichte** und
  **Monatsberichte**. Jeder Reiter erscheint nur mit dem passenden Recht; der Eintrag der
  Seitenleiste öffnet den ersten erlaubten. Der Rechnungs-Export (CSV) ist ein Knopf im Kopf des
  Leistungsnachweises.
- **Einstellungen** (ganz unten in der Seitenleiste) gliedern sich in sechs Bereiche, die als Reiter
  unter dem Kopf stehen; innerhalb eines Bereichs wählst du die Unterseite als Pille darunter.
  Jeder Bereich und jede Unterseite hat eine eigene Adresse. **Service-Level** (*Reaktions- und
  Lösungszeiten*, *Geschäftszeiten* — nur Anzeige, gepflegt in Einstellungen › Unternehmen),
  **Eingang** (*E-Mail* mit Postfächern und Regeln; die Signatur kommt aus Einstellungen ›
  Unternehmen, *Telefonie (3CX)*, *Meldeformulare*), **Abläufe** (*Automationen*, *Wiederkehrende
  Tickets*, *Alarme als Tickets*, *Kundenantwort*, *Berichtsversand*), **Stammdaten**
  (*Kategorien & Ticket-Tags*, *Teams*, *Ticket-Vorlagen*, *Textbausteine*, *Zeitarten*),
  **Ortung & Besuche** und **Erweitert** (*KI-Einordnung*, *API & Webhooks*). Alle Einstellungen
  speichern sich selbst; unter jeder Karte steht „Gespeichert ✓“ mit der Uhrzeit. Du siehst nur die
  Bereiche und Seiten, die du öffnen darfst. Die früheren Adressen (zum Beispiel für Wartungspläne
  oder die lange Seite „Einstellungen“) führen automatisch an die neue Stelle. In diesem Handbuch
  heißen die Wege deshalb zum Beispiel „Einstellungen → Abläufe → Automationen“.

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
- **! Abwesend** — laut seinem [Profil](app:profile) (Abwesenheit) ist er abwesend; steht dort eine Vertretung, wird sie genannt.
- **! Außerhalb der Geschäftszeit** — vor oder nach den Geschäftszeiten, über die Mittagspause, an
  einem Feiertag, einem freien Tag oder am Wochenende. Grundlage ist der Geschäftszeiten-Kalender
  der SLA (Einstellungen › Unternehmen).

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

> [!hinweis] Bist du auf bestimmte Kunden beschränkt (Einstellungen → Benutzer → Kundenkreis), zeigt dein
> Kalender-Abo nur deine Termine bei diesen Kunden; der Dialog nennt das in einem Absatz. Der Kundenkreis wird bei
> jedem Abruf neu geprüft. Der Link gehört zu deinem Konto (nicht nur zum Benutzernamen): bekommt später eine neue
> Person denselben Benutzernamen, ist er ungültig, ebenso wenn dein Konto deaktiviert oder gelöscht wird.
> Zeigt dein Kalender (bei durchgesetztem Kundenkreis) nur den Termin „Kalender-Abo bitte neu erzeugen“, stammt der Link aus der Zeit vor dieser
> Bindung: **Neuen Link erzeugen** und den Kalender neu abonnieren (der alte Link wird dabei ungültig).

> [!warnung] Wer den Link kennt, sieht deine Termine (nur Ticketnummer, Titel, Kunde, Ort und
> Ticketlink; nie die Notiz des Termins). Behandle ihn wie ein Passwort. Ist er in falsche Hände
> geraten, **Neuen Link erzeugen** — der alte funktioniert sofort nicht mehr — oder **Widerrufen**.

# Die Ticketakte

Die Akte hat keine Reiter: Alles steht auf einer Seite in **drei Spalten**. Ab etwa 1180 Pixel
Breite scrollt jede Spalte für sich, der Kopf bleibt stehen; auf dem Handy stehen die Karten
untereinander.

**Der Kopf** zeigt den Pfad (Service Desk › Umfang der zuletzt geöffneten Liste › T-1035), den
Titel mit einem schmalen Streifen für den SLA-Zustand und dahinter den **Stern** (Favorit) und den
**Stift**: er macht den Titel direkt im Kopf bearbeitbar (Enter speichert, Escape bricht ab).
Darunter steht die Statuszeile mit Status, Kunde, Zuständigem, SLA und Vertrag. Ist die letzte
öffentliche Nachricht eine des Kunden (Mail oder Portal), steht dort zusätzlich
**„! Neue Antwort vom Kunden“**, bis das Team öffentlich antwortet. Rechts stehen nur
der nächste Schritt (**Lösen**; bei einem gelösten Ticket **Schließen** als Hauptknopf, bei einem
geschlossenen **Wieder öffnen**) und das Menü **Aktionen**. Dort stehen oben **Tätigkeit
erfassen**, **Zeit messen** und **Kommentar schreiben**, darunter alles Seltenere.

**Die Spalten:**

- **Links** die **Eigenschaften** (Status, Zuständig, Gruppe, Priorität, Kunde, Ansprechpartner,
  Gerät, Projekt, Tags; sie speichern sofort), bei Kunden mit Portal die Karte **Im Kundenportal**
  und die **Details** (Melder, Kategorie, Quelle, Zeitpunkte, Vertrag mit Restkontingent) samt den
  SLA-Fristen. SLA und Vertrag stehen außerdem in der Statuszeile des Kopfs, sonst nirgends.
  Jede sofort speichernde Änderung bestätigt das Feld selbst („✓ gespeichert“, bei einem Fehler
  „✕ nicht gespeichert“); der Gesamtstand steht in der Statuszeile des Kopfs. Titel, Beschreibung
  und Details bearbeitest du über **Bearbeiten** an der Karte **Beschreibung** (direkt im Feld)
  bzw. **Details** (Dialog mit allen Stammfeldern), mit Strg+Klick oder F2 auf dem Feld, am Handy
  durch Antippen.
- **In der Mitte** die Arbeit: **Beschreibung**, direkt darunter die **Kommunikation** (immer offen),
  dann **Tätigkeiten**, **Materialien**, der **Verlauf** und, mit 3CX, die Telefonate.
- **Rechts** bei einem Ticket mit Gerät zuerst die Karte **Gerät** (siehe [Gerät im Ticket](#geraet-im-ticket)),
  dann **Planung** (Termine), **Aufgaben**, **Anhänge**, **Verknüpfte Tickets**, **Protokolle** und **Hilfen**.

Jede Karte lässt sich ein- und ausklappen; ob sie offen ist, merkt sich der Browser je Karte.
Protokolle und Hilfen starten eingeklappt. Unter 1181 Pixel Breite steht unten zusätzlich eine
Aktionsleiste mit **Tätigkeit erfassen**, **Kommentar**, dem nächsten Schritt und dem Menü
**Mehr** (Reisezeit, Material, Zeit messen, Termin planen).

**So gehst du vor:**

1. **Zuständig**: dich in den Eigenschaften eintragen. Damit beobachtest du das Ticket
   automatisch.
2. **Gerät zuordnen**, wenn ein bestimmtes Gerät betroffen ist. Es kommt aus der Dokumentation und
   wird verlinkt.
3. In der Karte **Hilfen** (rechts, zunächst eingeklappt) unter **„Passendes Wissen“** nachsehen.
   Oft gibt es die Lösung schon.
4. **Antworten**: in der Karte **Kommunikation** oben wählen, was du schreibst. **Antwort an Kunde**
   sieht der Kunde (und das stellt die Reaktion her), **Interne Notiz** ist nur fürs Team. Mit
   „An Melder senden“ geht die Antwort zusätzlich per Mail raus; der Knopf heißt dann
   **Antwort senden**, sonst **Antwort speichern** bzw. **Notiz speichern**. Der Eintrag
   **Kommentar schreiben** im Menü **Aktionen** springt zum Formular.
5. **Zeit erfassen**: das Formular unter **Tätigkeiten** in der Mitte, Minuten, abrechenbar ja oder
   nein, kurze Beschreibung. Oder über **Aktionen → Zeit messen** die Stoppuhr starten.
   „Stoppen und erfassen“ öffnet nur den Dialog, gebucht wird erst beim Absenden.
6. **Lösen**: der Knopf **Lösen** im Kopf (Status **Gelöst**). Der Melder bekommt die Lösungsmeldung, sofern
   Mailversand eingerichtet ist.

Das Menü **Aktionen** bündelt den Rest: Beobachten, Termin planen, Reisezeit, Material,
Protokoll, Verknüpfen, Zusammenführen, Angebot erstellen, Reklamation, Statuslink kopieren, den
Leistungsnachweis dieses Tickets als PDF und die Wege ins Wissen und zu den Runbooks (siehe
unten). **Bearbeiten** steht nicht mehr im Menü, sondern an den Karten **Beschreibung** und **Details**.

Ein nicht abgeschickter Kommentar bleibt als Entwurf im Browser erhalten.

# Textbausteine

Textbausteine sind fertige Antworten und Tätigkeitsbeschreibungen, die du mit zwei Klicks einfügst.
Sie stehen im Kommentarfeld der Akte (Knopf **Textbaustein** neben der Beschriftung), im Feld
**Beschreibung** beim Erfassen einer Tätigkeit und in den Textfeldern der Angebote.

**Einfügen:**

1. **Textbaustein** anklicken. Die Auswahl hat ein Suchfeld: Auswahl öffnen und tippen, gefunden
   werden Titel, Kürzel und Kategorie. Persönliche Bausteine stehen vor den Team-Bausteinen.
2. Unter **Vorschau** steht der Text so, wie er eingefügt wird: Der Server setzt die Variablen für
   dieses Ticket ein.
3. **Einfügen** setzt den Text an die Cursorposition (ein leeres Feld wird ersetzt). Du kannst ihn
   danach wie jeden Text bearbeiten.

**Kürzel:** Hat ein Baustein ein Kürzel (zum Beispiel `/eingang`), tippst du im Textfeld
**/eingang** und drückst **Tab**. Es öffnet sich dieselbe Auswahl mit diesem Baustein; das getippte
Kürzel wird durch den Text ersetzt. Ist kein Baustein mit diesem Kürzel bekannt, bleibt Tab ganz
normal Tab.

**Variablen** stehen in doppelten geschweiften Klammern und werden beim Einfügen ersetzt:

| Variable | Wird zu |
|---|---|
| `{{kunde}}` | Name des Kunden |
| `{{ansprechpartner.vorname}}`, `{{ansprechpartner.name}}` | Vorname bzw. voller Name des Ansprechpartners (sonst des Melders) |
| `{{ansprechpartner.anrede}}` | „Guten Tag“ mit dem Namen. Der Kundenstamm kennt keine Anrede mit Herr oder Frau, deshalb wird nichts geraten |
| `{{ticket.nummer}}`, `{{ticket.betreff}}` | Ticketnummer (T-1001) und Betreff |
| `{{techniker.name}}`, `{{techniker.vorname}}` | Du, also wer den Baustein einfügt |
| `{{firma}}` | Name der eigenen Firma (Einstellungen → Unternehmen) |
| `{{heute}}` | Heutiges Datum |
| `{{frist}}` | SLA-Frist des Tickets mit Uhrzeit |

Was sich nicht auflösen lässt (unbekannte Variable, fehlender Ansprechpartner, keine Frist), bleibt
sichtbar als **[?name]** im Text stehen, und die Vorschau nennt es unter dem Text. Ergänze diese
Stellen vor dem Senden. Es gibt bewusst keine Variablen für Zugangsdaten. Die frühere Schreibweise
mit einfachen Klammern (`{kunde}`, `{ticket}`, `{melder}`, `{ich}`) gilt weiter.

**Pflegen:** Einstellungen → Stammdaten → **Textbausteine**. Dort stehen zwei Karten:

- **Meine Textbausteine** sind nur für dich sichtbar. Anlegen, ändern und löschen darfst du selbst;
  niemand sonst sieht sie, auch Administratoren nicht.
- **Team-Textbausteine** sehen alle Techniker. Anlegen, ändern, stilllegen und löschen darf nur, wer
  das Recht **Kategorien, Tags, Vorlagen, Teams und Zeitarten verwalten** hat.

Je Baustein pflegst du Titel, Kürzel (1 bis 20 Zeichen aus Buchstaben, Ziffern, - und _), Kategorie,
Text und den Schalter **Aktiv**; stillgelegte Team-Bausteine bleiben in der Pflege, lassen sich aber
nicht mehr einfügen. Die Spalte **Eingefügt** zählt, wie oft ein Baustein tatsächlich eingefügt wurde.
Das Kürzel muss im Team eindeutig sein; ein persönliches Kürzel darf ein Team-Kürzel überdecken. Beim
Schreiben warnt der Editor vor unbekannten Variablen. Texte an Kunden schreibst du in Sie-Form.
Automatisierungsregeln können als „Antwort an den Melder“ nur Team-Bausteine verwenden; dort
verschwinden nicht auflösbare Variablen statt als [?name] zu erscheinen.

# Ticketvorlagen und Aufgaben

Eine **Ticket-Vorlage** füllt ein neues Ticket vor und bringt eine Liste von **Aufgaben** mit, zum
Beispiel „Neuer Mitarbeiter einrichten“ (8 Aufgaben), „Gerät austauschen“ (6) oder „Störung
Drucker“ (4). Aufgaben sind rein intern: Der Kunde sieht sie weder im Kundenportal noch über den
Statuslink.

**Ticket aus einer Vorlage anlegen:** Im Dialog **Ticket anlegen** steht direkt unter dem Kunden
das Feld **Vorlage** (Standard: keine, mit Suche). Die Auswahl füllt leere Felder (Titel,
Beschreibung, Priorität, Kategorie, Gruppe) und legt die Aufgaben mit an; ein Eintrag im Verlauf hält
fest, aus welcher Vorlage das Ticket stammt. Eine gewählte Gruppe geht der Gruppe der Vorlage vor.

**Die Karte „Aufgaben“** steht rechts in der Akte:

- Der Fortschritt steht als Wort in der Kartenüberschrift: **3 von 5 erledigt**.
- Jede Aufgabe hat ein Kästchen. Beim Abhaken steht dahinter, wer es wann erledigt hat, und der
  **Verlauf** bekommt einen Eintrag („Aufgabe erledigt: …“, auch beim Wiederöffnen).
- Mit den **Pfeilen** schiebst du eine Aufgabe eine Stelle nach oben oder unten (auch mit der
  Tastatur), das Papierkorb-Symbol löscht sie.
- **Aufgabe hinzufügen** legt eine freie Aufgabe an; **Aufgaben aus Vorlage hinzufügen** hängt die
  Aufgaben einer Vorlage hinten an (höchstens 50 je Ticket).

**Pflicht vor dem Schließen:** Hat die Vorlage **Aufgaben müssen vor dem Schließen erledigt sein**
eingeschaltet, gilt das für das Ticket. Solange etwas offen ist, fragt das Lösen oder Schließen
nach: „Es sind noch 3 Aufgaben offen. Trotzdem schließen?“. Wer das Recht **Tickets bearbeiten** hat,
kann bestätigen; der Verlauf hält dann „trotz 3 offener Aufgaben“ fest. Ohne das Recht gibt es kein
„Trotzdem“. Dieselbe Rückfrage kommt beim Verschieben im Board und in der Liste. Eine
Massenaktion und der Weg über die API lassen sich damit nicht schließen, und „Schon erledigt“ beim
Anlegen ist mit offenen Pflicht-Aufgaben nicht möglich.

**Vorlagen pflegen:** Einstellungen → Stammdaten → **Ticket-Vorlagen** (Recht: Kategorien, Tags,
Vorlagen, Teams und Zeitarten verwalten). Im
Formular stehen Name, Titel, Beschreibung, Priorität, Kategorie, **Gruppe**, Tags, die **Aufgaben**
als Zeilen-Editor (je Zeile eine Aufgabe, Pfeile zum Umordnen, Enter legt darunter eine neue an), der
Schalter **Aufgaben müssen vor dem Schließen erledigt sein** und **Vorlage ist aktiv**. Stillgelegte
Vorlagen lassen sich nirgends mehr auswählen. Das Formular speichert sich selbst.

**Per API:** `GET /api/public/v1/tickets/{id}/tasks` liefert die Aufgaben samt Fortschritt (Bereich
`tickets:read`), `POST /api/public/v1/tickets/{id}/tasks/{taskId}/done` hakt eine Aufgabe ab (Bereich
`tickets:write`, Recht „Tickets bearbeiten“). Webhooks melden das Abhaken als `ticket.updated`.

# Gerät im Ticket

Ist dem Ticket ein Gerät zugeordnet, steht ganz oben in der rechten Spalte die Karte **Gerät**. Sie zeigt,
was die IT-Dokumentation und das RMM über das Gerät wissen:

- den **Zustand des Agenten** mit Zeichen und Wort (online, verzögert, offline, noch nie gemeldet,
  Quarantäne, wartet auf Freigabe) samt **letztem Kontakt**,
- den **Gesundheitsscore** des Geräts als Zahl von 100 mit Stufe (✓ gut, ! beobachten, ✕ kritisch),
  derselbe Wert wie auf der Geräteseite der IT-Dokumentation,
- Kunde, Standort, **System** und **letzte IP**, ob ein **Neustart aussteht**,
- die **offenen Alarme** mit Schwere (kritisch, Fehler, Warnung, Info) und Zeit,
- die **letzten fünf Aktivitäten** (Skripte, Updates, Fernsitzungen) und
- die Zahl der **Zugangsdaten**, nie ihren Inhalt.

Die Angaben sind höchstens 30 Sekunden alt. Ist die IT-Dokumentation gerade nicht erreichbar, steht
„Gerätedaten gerade nicht verfügbar“, und die Ticketakte arbeitet normal weiter. Was du siehst, richtet
sich nach deinen Rechten: ohne das Recht „RMM ansehen“ nur Name, Typ, Kunde und Standort, ohne Zugriff auf
die IT-Dokumentation keine Angaben.

Die Knöpfe der Karte führen in die IT-Dokumentation; **ausgeführt wird dort, nicht im Ticket**:
**Fernzugriff** (nur mit dem Recht „Fernsteuerung“ und nur, wenn das Gerät online ist; sonst steht der Knopf
gesperrt da und nennt den Grund), **Neustart anfragen**, **Skript ausführen** und **Zur Geräteakte**. Wie es
dort weitergeht, steht unter
[Aus dem Ticket handeln](kapitel:ueberwachen-und-alarmieren#rmm-dashboard-geraete-und-richtlinien).

**Gerät zuordnen oder wechseln:** in den Eigenschaften bei **Gerät** auf **zuordnen** bzw. **wechseln**. Die
Liste zeigt die Geräte dieses Kunden; einfach lostippen, um zu suchen. Ein Gerät eines anderen Kunden lässt
sich nicht zuordnen. Zuordnen, Wechseln (mit dem vorherigen Gerät) und Entfernen stehen im **Verlauf**.

# Was die Karte „Hilfen“ kann

- **Runbook starten**, wenn in Runbooks eine Regel die Kategorie des Tickets mit einer Vorlage
  verbindet. Das passiert nur auf deinen Klick.
- **Freigaben zu diesem Ticket** und **„Datei sicher teilen“**: öffnet den Dateiversand mit Kunde
  und Ticket vorbelegt, etwa um dem Kunden ein Treiberpaket zu schicken.

# Nach der Lösung: Wissen festhalten

War die Lösung nicht offensichtlich, gehört sie in die Wissensdatenbank. Im Menü **Aktionen** der
Ticketakte:

- **„Als Wissensartikel übernehmen …“** (nur an gelösten oder geschlossenen Tickets): die KI
  schreibt aus dem Ticketverlauf einen Entwurf mit Problem und Lösung, du prüfst und speicherst.
  Bei ausführlicher Lösung bietet dir die Akte das auch von selbst an, siehe
  [Wissen aus Tickets](kapitel:stoerung-bearbeiten#wissen-aus-tickets).
- **„Aus Ticket dokumentieren“**: öffnet einen neuen, leeren Eintrag mit Titel und Kunde.

Der Eintrag zeigt danach „Entstanden aus Ticket T-…“, das Ticket verlinkt auf den Eintrag. Mehr
dazu unter [Wissen festhalten](kapitel:wissen-festhalten).

# Wissen aus Tickets

Wird ein Ticket **gelöst oder geschlossen** und steht die Lösung ausführlich in den Kommentaren
(ab etwa 80 Zeichen von Mitarbeitern; Kommentare des Kunden, aus dem Portal und der Automatik
zählen nicht), erscheint in der Mittelspalte der Akte die Karte **„Wissen sichern?“**. Sie
blockiert nichts, du arbeitest einfach weiter.

- **Wissenseintrag vorschlagen** zeigt vorher, wie viele Stellen entfernt werden („3 Stellen
  entfernt“) und welche, ohne die Werte. Nach deiner Bestätigung legt die Wissensdatenbank den
  Entwurf an.
- **Nicht für dieses Ticket** blendet die Karte für dieses Ticket dauerhaft aus. Der Weg über
  **Aktionen → „Als Wissensartikel übernehmen …“** bleibt trotzdem offen.

Die Karte verschwindet auch von selbst, sobald ein Eintrag mit dem Ticket verknüpft ist.

> [!hinweis] Passwörter und Schlüssel verlassen den Service Desk nicht. Vor der Übergabe ersetzt
> der Service Desk in Titel, Beschreibung und Kommentaren folgendes durch `[entfernt]`: Angaben
> wie „Passwort: …“, „PIN …“, Token und API-Schlüssel, Zugangsdaten in Adressen
> (`https://benutzer:passwort@…`), PEM-Schlüsselblöcke, Lizenzschlüssel (fünf Blöcke zu je fünf
> Zeichen) und lange zufällige Zeichenketten. Normale Sätze, Rechnernamen, IP-Adressen,
> E-Mail-Adressen, Ticketnummern und Dateinamen bleiben unverändert. Das ist eine Hilfe, kein
> Freibrief: Lies den Entwurf trotzdem durch.

Der neue Eintrag gehört zum Kunden des Tickets (ohne bekannten Kunden ist er intern), erscheint
nie von selbst im Kundenportal, nutzt die Vorlage *Störung und Lösung* und steht sofort unter
**Prüfung fällig**. Erst wenn du ihn mit „Als geprüft markieren“ bestätigst, gilt wieder der
normale Prüfzyklus. Ob er ins Portal darf, entscheidest du beim Prüfen. Im Verlauf des Tickets
steht, wie viele Stellen entfernt wurden.

# Regeln, die Tickets von selbst bearbeiten

Unter **Einstellungen → Abläufe → Automationen** legst du Regeln an, die Routinearbeit an Tickets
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
[Profil](app:profile) unter „Benachrichtigungen“ ein.

# Zufriedenheit

Das Kundenportal kann Tickets schon bewerten (1 bis 5 mit Wort, Kommentar bis 500 Zeichen, einmal
je Ticket, nur der Melder, siehe [Kundenportal einrichten](kapitel:kundenportal-einrichten)).
Damit der Kunde daran erinnert wird und du die Zahlen im Blick hast, gibt es:

- **Abfrage per Mail.** Unter **Kunden → Kunde bearbeiten** schaltest du je Kunde
  **„Zufriedenheitsabfrage per Mail nach dem Schließen“** ein (Vorgabe: aus). Schließt du dann ein
  Ticket, bekommt der Ansprechpartner des Tickets eine Mail mit Ticketnummer, Betreff und Link ins
  Portal. Bedingung: der Kunde hat das Portal, der Ansprechpartner hat Zugang und hat die Mails
  unter „Mein Profil“ nicht abgeschaltet, und das Ticket ist im Portal sichtbar. Höchstens **eine
  Abfrage je Ticket** und **eine je Kontakt in 7 Tagen**; hat der Kunde das Ticket selbst im Portal
  geschlossen, kommt keine. Im Verlauf steht „Zufriedenheitsabfrage per Mail gesendet“. Wer die
  Mail grundsätzlich abstellen will, schaltet in den Einstellungen unter **E-Mail → Vorgaben**
  „Zufriedenheitsabfrage an den Kunden“ aus.
- **Auswertung.** In der **Kundenakte** zeigt die Kachel **„Zufriedenheit (90 Tage)“** den
  Durchschnitt („3,2 von 5 · 5 Bewertungen“, bei niedrigem Schnitt mit Warnzeichen). Sie ist, wie
  die Berichte, nur mit dem Recht **„Abrechnung sehen“** sichtbar. Die Zahlen (Durchschnitt,
  Verteilung 1 bis 5, Antwortquote = beantwortete Abfragen durch gesendete, Zeile je Techniker)
  liefert `GET /api/csat/summary?customer=&from=&to=`.
- **Schlechte Bewertung.** Bei **1 oder 2 von 5** steht 14 Tage lang ein Eintrag mit Warnung in der
  Attention Queue der Übersicht (ohne den Kommentar; der steht als interne Notiz im Ticket), und
  die zentrale Ereignisbasis bekommt `ticket.csat_answered` mit der Note.

Der Kommentar bleibt intern. Wird ein Ansprechpartner aus dem Kundenstamm gelöscht, verschwinden
sein Kommentar und der Personenbezug, die Note zählt weiter.

# Zusammenführen und verknüpfen

Hat ein Kunde dieselbe Störung zweimal gemeldet: **Zusammenführen** über das Menü **Aktionen**
der Ticketakte. Die Vorschau zeigt, was wandert (Kommentare, Zeiten, Anhänge …), bevor du
bestätigst. Zusammenhängende, aber verschiedene Tickets werden stattdessen **verknüpft**.

Erledigtes wird geschlossen, nicht gelöscht.

# Tickets löschen (Papierkorb)

Für Tickets, die es nie hätte geben sollen (Spam, doppelt angelegt, Test), gibt es den
**Papierkorb**. Löschen dürfen nur Administratoren (Recht „Tickets löschen“).

1. In der Ticketakte **Aktionen → In den Papierkorb …** wählen und bestätigen.
2. Das Ticket verschwindet aus Listen, Zählern, Suche, Berichten, dem Kundenportal, dem Statuslink
   und den Verknüpfungen in anderen Apps. Automatische Regeln und SLA-Erinnerungen laufen nicht mehr.
3. In der Seitenleiste unten steht der **Papierkorb**. Dort holt **Wiederherstellen** das Ticket
   mit allem zurück; **⋯ → Endgültig löschen** entfernt es samt Kommentaren, Verlauf und Anhängen.

Nicht löschen lässt sich ein Ticket, an dem Tätigkeiten, Material oder Einsatzprotokolle hängen,
eine Zeitmessung läuft oder andere Tickets eingehängt sind. Die Meldung nennt, was. Die Nummer
eines gelöschten Tickets wird nie wieder vergeben. Löschen, Wiederherstellen und endgültiges
Löschen stehen im Protokoll der Einstellungen.

# Wiederkehrende Störungen und Problem-Tickets

Der Service Desk merkt selbst, wenn dieselbe Störung immer wieder kommt:

- **Alarm wiederholt**: derselbe Alarm (gleiche Quelle, gleicher Prüfpunkt am gleichen Gerät)
  hat in 30 Tagen mindestens dreimal ausgelöst. Zählt nur, wenn er dazwischen erholt war — ein
  Alarm, der einfach weiterläuft, ist keine Wiederholung.
- **Anfrage wiederholt**: derselbe Kunde hat in 60 Tagen mindestens dreimal ein ähnliches Ticket
  in derselben Kategorie gemeldet („Outlook startet nicht“, „AW: Outlook startet wieder nicht“).
  Ticketnummern, Zahlen und „AW:“/„RE:“ zählen beim Vergleich nicht.

Geprüft wird beim Anlegen eines Tickets, bei jedem Alarm und einmal am Tag. Gehört ein Ticket zu
so einem Muster, zeigt die Ticketakte oben die Karte **Wiederkehrend (4× in 30 Tagen)** mit allen
Vorfällen. Dort hast du drei Wege:

- **Problem-Ticket anlegen**: ein neues Ticket der Kategorie „Problem“ (im Kundenportal immer
  verborgen) mit vorbefülltem Titel. Alle Vorfälle hängen daran als **Einzelfälle**.
- **Zu Problem hinzufügen**: die Vorfälle unter ein schon offenes Problem-Ticket desselben Kunden
  hängen (Auswahl mit Suchfeld).
- **Ignorieren**: das Muster ist kein Problem (z. B. eine Störung beim Provider). Ein Grund ist
  Pflicht; er steht in der Übersicht unter „Ignorierte zeigen“, dort lässt es sich auch wieder
  anzeigen.

**Passenden Wissenseintrag prüfen** sucht im Wissensportal nach dem Muster — vielleicht ist die
Lösung schon dokumentiert.

Ein Einzelfall zeigt oben „Einzelfall von Problem-Ticket T-…“ (mit „Vom Problem lösen“), das
Problem-Ticket die Tabelle **Einzelfälle** mit dem Status jedes Falls. Ein Problem-Ticket ist nie
selbst Einzelfall, und ein Ticket mit Einzelfällen kann nicht unter ein anderes gehängt werden.
Wer das Problem-Ticket **löst oder schließt**, wird gefragt, ob die offenen Einzelfälle mitgehen.
Mit „Ja“ bekommt jeder Einzelfall den jüngsten Kommentar des Problem-Tickets als interne Notiz und
denselben Status; die Melder werden wie bei jedem Lösen benachrichtigt.

Die Übersicht steht unter **Auswertung → Wiederkehrende Störungen** (Filter Kunde und Art) und braucht
wie die übrige Auswertung das Recht „Leistungsnachweis, Monatsberichte und Auswertungen sehen“; Marker und
Einzelfälle in der Ticketakte sieht jeder. In der Kundenakte zählt die Kachel „Wiederkehrende Muster“ mit
(ebenfalls nur mit diesem Recht); die Startseite meldet „Wiederkehrende
Störung bei <Kunde>“, solange es noch kein Problem-Ticket gibt. Auf der Geräteseite in der
Dokumentation steht über den Tickets „Alarm 4× in 30 Tagen – Problem-Ticket T-…“. Für alles, was
etwas ändert, braucht es das Recht „Tickets bearbeiten“, fürs Anlegen zusätzlich „Tickets anlegen“.
