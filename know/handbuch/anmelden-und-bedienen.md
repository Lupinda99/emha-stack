---
titel: Anmelden und bedienen
teil: einstieg
reihenfolge: 2
kurz: Anmeldung mit zweitem Faktor, Kontomenü, Navigation, die Seitenleisten von Dokumentation und Service Desk mit Favoriten, Suche mit Strg+K, Tastenkürzel, die Glocke mit „Heute“ und Posteingang, Kundenauswahl und Zeilenmenüs.
---

# Anmelden

Alle Apps teilen sich **eine Anmeldung**. Wer sich einmal angemeldet hat, kommt ohne weiteres
Passwort in jede App, für die er freigeschaltet ist.

1. Beim ersten Mal kommt die Einladung per E-Mail: ein Link, über den du dein Passwort festlegst.
2. Direkt danach richtest du den **zweiten Faktor** ein, eine Authenticator-App auf dem Handy
   (zum Beispiel Microsoft Authenticator, Google Authenticator oder 2FAS). Ohne ihn geht es nicht
   weiter.
3. Ab dann: Benutzername oder E-Mail, Passwort, sechsstelliger Code aus der App.

Das Passwortfeld hat ein **Auge**: ein Klick zeigt das Passwort kurz an, damit du dich nicht vertippst.

> [!warnung] Einen Link „Passwort vergessen“ gibt es bewusst nicht; unter dem Anmelden-Knopf steht
> stattdessen der Hinweis „Wende dich an deine Administration“. Hast du dein Passwort
> vergessen, schickt dir ein Administrator unter Einstellungen → Benutzer & Rechte einen neuen Link
> zum Passwortsetzen. Ist das Handy mit der Authenticator-App weg, sag ebenfalls sofort einem
> Administrator Bescheid.

Nach zu vielen Fehlversuchen sperrt die Anmeldung für eine Weile. Das ist Absicht und schützt
gegen Passwort-Raten.

# Kontomenü

Oben rechts, der Kreis mit deinem Anfangsbuchstaben. Das Menü ist in jeder App gleich:

- **Profil bearbeiten**: dein Konto — Kontakt, Benachrichtigungen, Sicherheit, Abwesenheit und
  Visitenkarte mit QR-Code ([Mein Profil](app:profile)).
- **Einstellungen**: Firma, Zugänge und die Einstellungen aller Apps (Administratoren); alle sehen dort „Meine Rechte“.
  Bei welchen Ereignissen du eine E-Mail bekommst und welche in der Glocke landen, legst du im
  Profil unter „Benachrichtigungen“ fest.
- **Passwort ändern**
- **Admin-Panel**: nur für Administratoren, die Benutzerverwaltung der Anmeldung selbst.
- **Dunkles Design**: Schalter zwischen hellem und dunklem Aussehen. Die Wahl gilt für alle
  Apps und bleibt gespeichert.
- **Kompakte Tabellen**: Schalter für dichtere Tabellenzeilen.
- **Handbuch**: dieses Handbuch.
- **Abmelden**: meldet dich aus allen Apps gleichzeitig ab.

# Navigation

Oben in jeder App steht die **Hauptnavigation** mit den Apps, die man am häufigsten braucht
(Übersicht, Kunden, Service Desk, Dokumentation, Monitoring …). Alle übrigen stecken im
Menü **Werkzeuge** rechts daneben. Auf großen Bildschirmen (ab 1280 Pixel Breite) steht die
Kopfleiste in einer Zeile, auf kleineren stehen die Apps in einer zweiten Zeile darunter — in
jeder App gleich. Auf dem Handy klappt das Ganze in ein Menü hinter dem Symbol mit den drei
Strichen.

Die [Übersicht](app:dashboard) ist die Startseite für den Arbeitstag, **Dein Arbeitsplatz**.
Sie hat dieselbe Kopfleiste wie jede App (Kunde wählen, Glocke, Suche) und zeigt von oben nach
unten:

- **Kopfzeile des Arbeitsplatzes**: der Knopf **Ticket anlegen** (nur mit Zugriff auf den Service Desk) und der
  Hinweisknopf **Suchen oder Befehl … Strg K**, der dieselbe Suche öffnet wie die Kopfleiste.
- **Kennzahlen**: Meine Tickets (deine Tickets mit drängender Frist oder SLA), SLA gefährdet oder gerissen
  (bald fällig oder schon überschritten), Offene Alarme, Runbooks fällig und Geräte offline. Ein Klick auf
  eine Kachel öffnet genau diese Einträge in der Liste „Offene Probleme“. Kacheln für Apps, die
  du nicht nutzen darfst, erscheinen nicht. Ist ein Kunde gewählt, zählen nur seine Einträge.
  **Offene Alarme** und **Geräte offline** gibt es nur mit dem Recht „RMM ansehen“: ohne es fehlen die
  beiden Kacheln, und „Offene Probleme“ zeigt nichts aus den Geräten (Alarme, Virenschutz,
  Datensicherung, Grundschutz, Zugänge, Abgleiche). Fristen (Lizenzen, Garantien, Ablaufdaten,
  Zugangsdaten-Erneuerung) siehst du weiterhin.
- **Meine Tickets** und **Offene Probleme** nebeneinander (auf kleinen Bildschirmen
  untereinander): je die fünf dringlichsten, darüber „Alle meine Tickets“ (Service Desk, nach dir
  gefiltert) bzw. „Alle ansehen“. Die ganze Liste lässt sich nach Dringlichkeit und Art filtern.
- **Zuletzt geöffnet**: die Kunden, die du zuletzt aufgerufen hast.
- **Apps**: kleine Kacheln mit Name und kurzer Beschreibung. Mit dem Stern markierte Apps stehen
  als **Favoriten** oben, darunter die übrigen. Die Reihenfolge bleibt immer gleich; über die
  Bereiche (Kunden & Doku, Service & Prozesse, Infrastruktur, Werkzeuge) oder das Suchfeld
  (Taste <kbd>/</kbd>) grenzt du ein.

Antwortet eine Quelle nicht, steht darüber ein Hinweis mit „Erneut versuchen“; die übrigen
Blöcke und alle Apps bleiben bedienbar.

## Verknüpft

Im Kopf vieler Seiten steht ein kleiner Knopf **Verknüpft**. Er sagt in einer Zeile, was die
anderen Apps zu diesem Kunden oder Gerät wissen, zum Beispiel „Verknüpft: 2 offene Tickets ·
1 Wissenseintrag · Zugangsdaten vorhanden“. Ein Klick öffnet die Liste, nach App geordnet; jeder
Eintrag führt direkt dorthin, der Kunde reist mit. Der Zustand steht als Wort und Zeichen dabei
(„– Offen“, „✓ Gelöst“, „✕ offline“).

Du findest ihn hier:

- [Dokumentation](app:doku): auf der Kundenseite (zum Kunden) und auf jeder Geräteseite (Tickets,
  Durchläufe und Wissen zu diesem Gerät, Agent online/offline, offene Alarme).
- [Service Desk](app:tickets): in der Ticketakte zwei Knöpfe, „Verknüpft (Kunde)“ und
  „Verknüpft (Gerät …)“, wenn ein Gerät zugeordnet ist.
- [Wissen](app:know): im geöffneten Eintrag „Verknüpft (Eintrag)“ für die Tickets mit diesem
  Artikel und „Verknüpft (Kunde)“.
- [Etiketten](app:labels): bei „Aus Dokumentation übernehmen“, sobald ein Kunde gewählt ist.

In der Kundenakte selbst gibt es ihn nicht, dort zeigen die Kacheln dasselbe ausführlicher.

Du siehst nur, was du in der jeweiligen App auch sonst sehen darfst. Zugangsdaten erscheinen nur
als Zahl („3 vorhanden“) und nur mit dem Recht „Passwörter und Zugangsdaten sehen“, nie mit
Namen oder Inhalt. Ist nichts verknüpft, bleibt der Knopf weg. Antwortet eine App gerade nicht,
steht unten in der Liste „Nicht erreichbar: …“. Geräte-Wissen findet der Knopf über den Gerätenamen:
nur Einträge desselben Kunden, die den Namen als ganzes Wort in Titel oder Schlagwort tragen.

# Seitenleiste in der Dokumentation

In der [Dokumentation](app:doku) steht links eine **Seitenleiste**. Sie bringt dich mit einem Klick an die großen Orte und merkt sich, was du oft brauchst:

| Eintrag | Führt zu |
|---|---|
| **RMM-Lagebild** | dem Zustand aller Geräte aller Kunden ([RMM-Lagebild](kapitel:ueberwachen-und-alarmieren#rmm-lagebild-geraete-und-richtlinien)) |
| **Geräte** | allen Geräten aller Kunden in einer Tabelle |
| **Alarme** | allen Alarmen. Die Zahl daneben zählt offene und bestätigte Alarme (unterdrückte nicht), ab 100 steht „99+“; sie frischt sich höchstens einmal je Minute auf |
| **Kunden** | der Kundenliste |
| **RMM-Einstellungen (alle Kunden)** | allem, was im RMM für alle Kunden gilt (Richtlinien, Checks, Skripte …), in sechs Reitern |
| **Favoriten** | den Kunden, Geräten, Schränken und Räumen, die du mit dem **Stern** markiert hast |
| **Zuletzt besucht** | den zehn Kunden, Geräten, Schränken und Räumen, die du zuletzt geöffnet hast, neueste oben |
| **Fristen** | allem, was bei allen Kunden demnächst abläuft (Lizenzen, Garantien, Zugangsdaten, Ablauffelder) |
| **Änderungsverlauf** | ganz unten: wer wann was geändert hat, seitenweise mit Filtern oben; in Anführungszeichen (`"Verteiler 1"`) sucht er genau diesen Begriff |
| **Dokumentations-Einstellungen** | ganz unten: Asset-Typen, Geräte-Vorlagen und Fristen-Erinnerungen |

- **Stern**: Er steht im Kopf jedes Kunden, Geräts, Schranks und Raums, gleich hinter dem Namen. Ein Klick nimmt die Seite in die Favoriten auf („Zu Favoriten“), ein zweiter Klick nimmt sie wieder heraus („Aus Favoriten entfernen“). Es passen höchstens 100 Favoriten hinein.
- Favoriten und „Zuletzt besucht“ gehören dir und liegen auf dem Server: Du findest sie an jedem Rechner und in jedem Browser wieder. Die beiden Überschriften klappen einzeln auf und zu.
- **Einklappen**: Der Pfeil ganz unten in der Leiste macht sie schmal (nur Symbole) und wieder breit. Die Wahl gilt für dein Konto. Hast du nie selbst umgeschaltet, ist die Leiste in Fenstern unter 1320 Pixel Breite eingeklappt, damit breite Tabellen Platz haben. Auch **Favoriten** und **Zuletzt besucht** stehen in der schmalen Leiste als Symbol da (der Name steht im Hinweistext); ein Klick darauf klappt die Leiste aus und öffnet die Gruppe.
- **Auf dem Handy** (unter 900 Pixel Breite) ist die Leiste eine **Schublade**: Der Knopf **„Bereiche“** (Zeichen: Leiste links) ganz links in der Kopfleiste schiebt sie auf; auf sehr schmalen Handys steht dort nur das Zeichen. Ein Klick auf einen Eintrag, ein Klick daneben oder <kbd>Esc</kbd> schließt sie wieder.
- **Rechte**: Ohne das Recht „RMM ansehen“ zeigt die Leiste nur Kunden, Fristen, Favoriten, Zuletzt besucht, Änderungsverlauf und Dokumentations-Einstellungen.

Die RMM-Seiten und alles unter einem Kunden nutzen die **volle Bildschirmbreite**; ab etwa 1180 Pixel Breite scrollen die Spalten einzeln, Kopf und Reiter bleiben stehen. Die Kundenliste und die Datenpflege bleiben so schmal wie bisher.

# Seitenleiste im Service Desk

Auch der [Service Desk](app:tickets) hat links eine **Seitenleiste**, dasselbe Bauteil wie in der Dokumentation, nur mit anderen Einträgen. Sie sagt, **wo** du arbeitest, also welche Tickets du siehst. **Wie** du sie siehst (Liste, Board oder Planung), wählst du mit den Reitern im Kopf der Seite. Ein Mehr-Menü und Kennzahlen-Kacheln gibt es dort nicht mehr: Die Zahlen stehen an den Einträgen der Leiste.

| Eintrag | Führt zu |
|---|---|
| **Mir zugewiesen** | den aktiven Tickets, die dir zugewiesen sind. Das ist die Startseite des Service Desks |
| **Meine Teams** | den aktiven Tickets der Teams, in denen du Mitglied bist |
| **Alle Tickets** | allen aktiven Tickets (Status Neu, Offen oder Wartet) |
| **Nicht zugewiesen** | den Tickets ohne Zuständigen und ohne Gruppe |
| **SLA gerissen** | den Tickets mit überschrittener SLA-Frist. Ist die Zahl größer als 0, steht sie rot mit ✕; der Hinweistext nennt auch, wie viele bald fällig sind |
| **Projekte**, **Angebote**, **Serviceverträge** | den gleichnamigen Seiten ([Projekte](kapitel:projekte), [Angebote](kapitel:angebote)) |
| **Auswertung** | Abrechnung, Leistungsnachweis, Berichte und Monatsberichte, als vier Reiter im Kopf der Seite |
| **Ansichten** | den eingebauten und deinen eigenen gespeicherten Ansichten, zum Beispiel „SLA in Gefahr“; die gerade offene ist markiert |
| **Favoriten** | den Tickets, die du mit dem **Stern** markiert hast |
| **Zuletzt besucht** | den zehn Tickets, die du zuletzt geöffnet hast, neueste oben |
| **Einstellungen** | ganz unten: die Einstellungen des Service Desks in sechs Bereichen: Service-Level, Eingang, Abläufe, Stammdaten, Ortung und Erweitert |

- **Die Zahl zählt wie die Liste**: Die Zahl an einem Eintrag ist genau die Zahl der Tickets, die du nach dem Klick in der Liste siehst. Ist oben in der Kopfleiste ein Kunde gewählt, zählen nur seine Tickets. Die Zahlen werden höchstens einmal je 30 Sekunden neu geladen, außerdem kurz nach deinen eigenen Änderungen.
- **Stern**: Er steht im Kopf jeder Ticketakte, gleich hinter dem Titel. Ein Klick nimmt das Ticket in die Favoriten auf („Zu Favoriten“), ein zweiter nimmt es wieder heraus („Aus Favoriten entfernen“). Es passen höchstens 100 Favoriten hinein. Tickets, die du nicht mehr sehen darfst, erscheinen in Favoriten und Zuletzt besucht nicht.
- Favoriten und „Zuletzt besucht“ gehören dir und liegen auf dem Server: Du findest sie an jedem Rechner wieder. Die Überschriften der Gruppen klappen einzeln auf und zu.
- **Einklappen und Handy** funktionieren wie in der Dokumentation: Der Pfeil ganz unten macht die Leiste schmal (nur Symbole; unter 1320 Pixel Breite ohne eigene Wahl von selbst), und die Symbole der Gruppen Ansichten, Favoriten und Zuletzt besucht klappen sie wieder aus. Unter 900 Pixel Breite ist sie eine Schublade hinter dem Knopf „Bereiche“ (Zeichen: Leiste links).
- **Rechte**: Projekte, Angebote, Auswertung und die Einstellungsseiten erscheinen nur, wenn du sie öffnen darfst. Auch die Reiter der Auswertung und die Seiten der Einstellungen richten sich nach deinen Rechten.

Liste, Board, Planung und Ticketakte nutzen die **volle Bildschirmbreite**; ab etwa 1180 Pixel Breite scrollen die Spalten einzeln, Kopf und Reiter bleiben stehen. Projekte, Angebote, Serviceverträge, Auswertung und Einstellungen bleiben so schmal wie bisher. Was in der Liste, im Kopf und in der Ticketakte steht, beschreibt [Die Ticketliste](kapitel:stoerung-bearbeiten#die-ticketliste).

# Suche mit Strg+K

<kbd>Strg</kbd> + <kbd>K</kbd> (auf dem Mac <kbd>⌘</kbd> + <kbd>K</kbd>) öffnet aus jeder App
die **globale Suche**. Sie findet Apps, Kunden und Treffer aus Tickets, Dokumentation, Wissen und
den anderen angebundenen Apps. Mit der Maus erreichst du sie über die Lupe oben rechts (auf sehr
breiten Bildschirmen steht dort „Suche“). Mit den Pfeiltasten auswählen, mit <kbd>Enter</kbd> öffnen. Du
findest nur, was du auch sehen darfst.

Ohne Eingabe zeigt die Suche zuerst **Zuletzt geöffnet** (deine zuletzt gewählten Kunden — ein
Klick setzt den Kunden oben als aktiven Kunden), darunter **Aktionen** und die **Apps** mit ihrer
Kategorie. Aktionen sind Abkürzungen zu einem Formular, sie führen selbst nichts aus: Ticket
anlegen, Zeit erfassen, Kunde anlegen, Runbook starten, Monitor anlegen, Domain prüfen, Passwort
erzeugen, Kurzlink anlegen, Datei freigeben, Etikett drucken, Notfallkarte öffnen. Ist ein Kunde
gewählt, sind „Ticket anlegen“ und „Runbook starten“ für ihn vorbelegt. Tippst du einen Hostnamen
oder eine IP-Adresse ein (z. B. „example.com“), bietet die Suche zusätzlich „Domain prüfen:
<Eingabe>“ an — ein Klick öffnet die Netzwerkanalyse direkt mit diesem Wert und startet die
Prüfung. Du siehst nur Aktionen der Apps, die du öffnen darfst; tippst du z. B. „dns“ oder
„ticket“, filtert die Liste mit.

# Tastenkürzel

Außerhalb von Eingabefeldern gelten in jeder App dieselben Einzeltasten:

| Taste | Wirkung |
|---|---|
| <kbd>/</kbd> | springt in das Suchfeld der Liste auf der Seite |
| <kbd>n</kbd> | öffnet das Anlegen-Formular der Seite, z. B. „Ticket anlegen“ oder „Neuen Kunden einrichten“ |
| <kbd>?</kbd> | zeigt alle Kürzel (auch im Kontomenü unter „Tastenkürzel“) |
| <kbd>Strg</kbd> + <kbd>K</kbd> | Suche und Befehle |

Solange du in einem Feld schreibst oder ein Dialog offen ist, tun die Einzeltasten nichts.

# Glocke: Heute und Posteingang

Neben der Suche sitzt in jeder App eine **Glocke**. Die Zahl daran zeigt, was dich gerade angeht:
Gibt es Überfälliges oder heute Fälliges mit der Schwere *Kritisch* oder *Warnung*, zählt sie genau
das und ist **rot**; ist davon etwas überfällig, steht ein Ausrufezeichen vor der Zahl. Bloße
Hinweise stehen zwar in „Heute“, treiben die Zahl aber nicht hoch. Gibt es nichts Fälliges, zählt
die Zahl in **Grau** deine ungelesenen Meldungen. Liegen neben Fälligem auch ungelesene Meldungen
im Posteingang, zeigt das ein grauer Punkt an der Glocke. Ein Klick (oder <kbd>Alt</kbd> +
<kbd>Umschalt</kbd> + <kbd>N</kbd> aus jeder App) öffnet ein Fenster mit zwei Reitern:

- **Heute**: alles, was fällig ist oder in den nächsten 48 Stunden fällig wird, quer über alle
  Apps: gerissene oder bald reißende SLA-Fristen aus dem Service Desk, ablaufende Lizenzen,
  Garantien und Zugangsdaten aus der Dokumentation, offene RMM- und Monitoring-Alarme, überfällige
  Runbook-Durchläufe, fällige Prüfungen von Notfallkarten und Wissenseinträgen. Gruppiert nach
  Schwere — **Kritisch**, **Warnung**, **Hinweis** (jeweils mit Zeichen davor) —, innerhalb einer
  Gruppe nach Fälligkeit sortiert; ab dem sechsten Eintrag einer Gruppe „Alle anzeigen“. Oben
  filterst du auf **Meine** (was dir zugewiesen ist) oder, wenn ein Kunde gewählt ist, auf diesen
  Kunden.
- **Posteingang**: persönliche Meldungen, etwa „Ticket mir zugewiesen“, „Kunde hat geantwortet“,
  ein RMM-Alarm aus deinem Bereich oder Aktivität an deiner Freigabe. Neue Meldungen tragen
  „● Neu“; ein Klick auf die Meldung öffnet sie und markiert sie als gelesen.

Jeder Eintrag in „Heute“ hat drei Knöpfe:

- **Öffnen** (bzw. „Ticket öffnen“, „Alarm öffnen“) führt direkt in die App. Erledigt wird dort,
  zum Beispiel das Ticket beantworten oder den Alarm im RMM bestätigen. Manche Einträge bringen
  weitere Sprungziele der App mit.
- **Quittieren** heißt „gesehen, kümmere mich“. Der Eintrag verschwindet aus deiner Liste, nur aus
  deiner. Wird er schlimmer (aus „SLA läuft bald ab“ wird „SLA überschritten“) oder verschiebt sich
  die Frist, taucht er wieder auf.
- **Zurückstellen** blendet ihn für **1 Stunde**, bis **morgen 8 Uhr** oder bis **nächste Woche**
  (Montag 8 Uhr) aus.

Quittierte und zurückgestellte Einträge stehen eingeklappt unter der Liste. Dort holst du sie mit
einem Klick zurück.

> [!hinweis] Welche Ereignisse im Posteingang landen, stellst du unter
> [Profil](app:profile) → Benachrichtigungen in der Spalte „In der App“ ein. Zuweisungen,
> Kundenantworten, SLA-Warnungen und Alarme sind von Anfang an eingeschaltet. Die Glocke im
> Service Desk selbst (Meldungen zu beobachteten Tickets) gibt es weiterhin.

# Kunde wählen

Neben der Suche steht **„Kunde wählen“**. Wählst du dort einen Kunden, zeigen alle Apps, die das
können, nur noch diesen Kunden: die Ticketliste, die Dokumentation, das Monitoring und so weiter.
Praktisch, wenn du eine Weile nur für einen Kunden arbeitest.

- Der Kunde bleibt gewählt, bis du ihn über denselben Knopf wieder entfernst.
- Öffnest du nur eine Kundenseite, wird dadurch **nicht** automatisch ein Kunde gewählt. Die Wahl
  ist immer bewusst.
- Ein Link, der einen Kunden mitbringt (zum Beispiel aus der Kundenakte heraus), setzt die Auswahl
  vorübergehend.

# Listen und Zeilenmenü

In allen Listen gilt dieselbe Bedienung:

- **Klick auf die Zeile** öffnet den Eintrag.
- **Rechtsklick** oder der Knopf **„⋯“** am Zeilenende öffnet das Zeilenmenü. Es beginnt immer
  mit *Öffnen*, *In neuem Tab öffnen* und *Link kopieren*, danach folgen die Aktionen der
  jeweiligen App. Löschen steht immer ganz unten.
- <kbd>Umschalt</kbd> + Rechtsklick zeigt das normale Browsermenü.
- Wer mehr Zeilen auf einmal sehen will, schaltet im Kontomenü (rechts oben) **„Kompakte
  Tabellen“** ein. Die Wahl gilt für alle Apps und bleibt in diesem Browser gespeichert.
- Auf dem Handy werden Listen zu Karten: oben der Name, rechts der Status, darunter eine Zeile mit
  den wichtigsten Angaben.

Die Gerätetabellen der Dokumentation können mehr: Spalten wählen, als CSV exportieren und über eine
Auswahlleiste viele Geräte auf einmal bedienen. Das steht unter
[Geräte und Geräteseite](kapitel:kunden-dokumentieren#geraete-und-geraeteseite).

Links in eine andere App öffnen im selben Tab. Mit dem Zurück-Knopf des Browsers kommst du
zurück.

# Assistent

In den meisten Apps sitzt oben in der Kopfleiste, neben der Suche, der **Assistent** (Sprechblasen-Symbol). Du schreibst, was du
willst („Ticket für Musterbau: Drucker druckt nicht“), er schlägt die Aktion vor, und erst wenn du
bestätigst, wird sie ausgeführt. Er tut nie etwas ohne deine Bestätigung. Gehört die Aktion in eine
andere App, öffnet er diese mit vorbefüllten Feldern, siehe
[Der Assistent und die Übergabe](kapitel:assistent).

In der Wissensdatenbank gibt es stattdessen einen eigenen Assistenten (Sprechblase). Er beantwortet
Fragen ausschließlich aus unseren gespeicherten Einträgen.

> [!hinweis] Der Assistent braucht einen KI-Zugang, den ein Administrator eingerichtet hat. Fehlt
> er, meldet sich der Assistent als „nicht verfügbar“, alles andere funktioniert trotzdem.
