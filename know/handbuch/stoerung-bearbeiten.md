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
| Geräteakte | „Ticket anlegen“ in der Dokumentation, Gerät schon zugeordnet | intern |

> [!hinweis] Der E-Mail-Eingang braucht einen eingerichteten E-Mail-Konnektor in den
> [Einstellungen](kapitel:einstellungen#e-mail-konnektor).

Ein Ticket aus einem Alarm trägt die Kategorie „Alarm“ und oben in der Akte den Kasten „Aus Alarm
entstanden“: Quelle, Zustand (ausgelöst oder erholt), wie oft er kam, und „Zum Alarm“. Kommt
derselbe Alarm wieder, entsteht kein zweites Ticket — es steht eine Notiz im bestehenden. Wie das
genau läuft, steht unter [Alarme als Tickets](kapitel:ueberwachen-und-alarmieren#alarme-als-tickets).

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

> [!hinweis] Je nach Rolle siehst du nur Tickets, die dir oder deiner Gruppe zugewiesen sind oder
> die du angelegt hast. Das stellt ein Administrator in den Rollen ein.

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
