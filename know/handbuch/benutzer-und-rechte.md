---
titel: Benutzer und Rechte
teil: verwaltung
reihenfolge: 1
zielgruppe: admin
kurz: Mitarbeiter einladen, App-Zugang geben, Rollen mit Kippschaltern pflegen, Passwort zurücksetzen und Konten deaktivieren.
---

Alles in diesem Kapitel passiert in den [Einstellungen](app:settings) in der Gruppe **Zugänge**:
unter **Benutzer** und, als Unterpunkt, **Rollen**. Beides sehen nur Administratoren.

# Zwei Ebenen: Zugang und Rechte

1. **App-Zugang**: Darf jemand eine App überhaupt öffnen? Das regeln die Gruppen je App, die du am
   Benutzer an- und abhakst. Ohne Zugang weist die Anmeldung an dieser App ab.
2. **Rechte in der App**: Was darf er dort? Das regeln die **Rollen**. Rollen gelten für jede App
   mit eigenem Datenbestand: Service Desk, Dokumentation (mit Agent-Verwaltung), Kunden, Wissen,
   Runbooks, Notfallhandbuch, Status, Lookup, go, Dateifreigaben (share) und Einmal-Links (pass).
   Reine Werkzeuge ohne Bestand (etwa Konverter oder Etiketten) kennen nur „Zugang ja/nein“.

**Administratoren** dürfen immer alles, in jeder App, ohne weitere Einstellung.

# Einen Mitarbeiter einladen

1. **Zugänge → Benutzer** → **„Benutzer anlegen“** oben rechts im Kopf: Name, E-Mail, Benutzername.
2. Den **App-Zugang** anhaken (Abschnitt „App-Zugang“, in der Liste die Spalte „Apps“).
3. Eine oder mehrere **Rollen** zuweisen, etwa „Techniker“.
4. Speichern. Der Mitarbeiter bekommt eine Mail mit einem Link zum Passwortsetzen und richtet beim
   ersten Anmelden den zweiten Faktor ein.

> [!hinweis] Ist noch kein E-Mail-Konnektor eingerichtet, zeigt die Seite den Link **einmal** an.
> Dann gibst du ihn selbst sicher weiter, am besten per [Einmal-Link](kapitel:dateien-und-passwoerter-uebergeben).

# Rollen

Eine Rolle ist ein Bündel von Rechten, jedes Recht ein **Kippschalter**. Die Suche oben findet
Rechte auch ohne Umlaute, „Alle an“ und „Alle aus“ wirken je Bereich.

Mitgeliefert sind diese Vorlagen, die du anpassen oder kopieren kannst:

| Rolle | Umfang |
|---|---|
| Techniker | Tickets, Zeiten und Dokumentation, dazu Agent-Werkzeuge zum Ansehen und Dienste steuern; in Status Alarme quittieren, Monitore und Wartungsfenster, in Lookup „Dauerhaft überwachen“ |
| Techniker mit RMM-Vollzugriff | wie Techniker, dazu alle Agent-Werkzeuge (Konsole, Skripte, Updates, Fernsteuerung) |
| Werkstatt | Tickets und Zeiten ohne Abrechnung und Preise, Dokumentation bearbeiten |
| Buchhaltung | Abrechnung, Preise, Verträge und Kundenstamm; keine Passwörter, Dokumentation und Wissen nur lesen |
| Azubi | eigene und nicht zugewiesene Tickets, Zeiten und Material erfassen; Wissen lesen und ergänzen, Runbooks abarbeiten; keine Passwörter, keine Abrechnung, nichts löschen, freigeben oder exportieren |
| Nur lesen | sieht Tickets, Dokumentation ohne Passwörter und Wissen, ändert nichts |

Beispiele für einzelne Rechte: alle Tickets sehen (statt nur eigene), Projekte sehen oder bearbeiten (Zuordnen von Tickets inklusive), Preise und Beträge sehen,
Zeiten anderer bearbeiten, Passwörter in der Dokumentation sehen, Passwörter ändern, löschen,
exportieren, Kunden zusammenführen, Portalzugänge vergeben.

**Rechte der weiteren Apps** (Stand 2026-09-26; ohne Rolle gilt, was vorher für alle galt):

| App | Rechte | ohne Rolle |
|---|---|---|
| Wissen | lesen · anlegen und bearbeiten · eigene Einträge löschen · Anhänge löschen · alles exportieren · Freigabelinks erstellen · **Anleitungen im Kundenportal freigeben** · geteilte Portal-Bereiche verwalten | alles außer geteilten Portal-Bereichen |
| Runbooks | Durchläufe starten und abarbeiten · abgeschlossene Durchläufe wieder öffnen (Nachweis) · **Wartungsnachweise im Kundenportal freigeben** · Vorlagen · Zeitpläne und Regeln · Protokoll sehen | alles außer Protokoll |
| Notfallhandbuch | bearbeiten · **freigeben** (eigenes Recht, für das Vier-Augen-Prinzip) · drucken und PDF | alles |
| Status | Alarme quittieren (höchstens 7 Tage; ohne Frist nur Administratoren), übernehmen, eskalieren · Monitore · Wartungsfenster und Störungsmeldungen · Statusseiten · Alarmregeln und Kanäle | nichts davon (wie vorher); die Vorlage Techniker darf quittieren |
| Lookup | Watchlist pflegen · dauerhaft in Status überwachen | Watchlist |
| go | Links, Kampagnen und Mailings · Statistiken und Export · Einstellungen | Links und Statistiken |
| Dateifreigaben | anlegen und eigene ändern · Freigaben anderer sehen · eigene löschen · Freigaben anderer ändern und löschen | alles außer fremden ändern |
| Einmal-Links | anlegen · Links anderer sehen · eigene widerrufen · Links anderer widerrufen | anlegen und eigene widerrufen |

Legt eine App dabei Kunden im Kundenstamm an oder benennt sie um (Runbooks, Notfallhandbuch,
Status), braucht es zusätzlich dieselben Rechte wie im [Kundenstamm](kapitel:kundenstamm).

In den Apps sind Knöpfe ohne passendes Recht **ausgegraut**; der Hinweis beim Darüberfahren nennt den
Grund. Manche Aktionen erscheinen ohne Recht gar nicht erst (etwa „Löschen“ im Wissenseintrag).

In der Dokumentation bestimmt das Recht **„RMM ansehen“**, was die Seitenleiste und die Kundenseite
zeigen: Ohne es bleiben in der Seitenleiste nur Kunden, Fristen, Favoriten, Zuletzt besucht, Änderungsverlauf und Dokumentations-Einstellungen, und
am Kunden fehlen die Reiter Patching, Alarme und Aktivitäten sowie der Eintrag RMM für diesen Kunden im Mehr-Menü. Der
Reiter **Software** (beim Kunden, im RMM-Lagebild und am Gerät) braucht zusätzlich „Software-Bestand
ansehen“. Die Symbole und Menüpunkte auf der Geräteseite (Fernsteuerung, Terminal, Skripte, Dateien,
Aufwecken, Nach Updates suchen, Nachricht an Benutzer, Neustart, Wartungsmodus …) gibt es jeweils nur
mit ihrem eigenen Recht.

**„RMM ansehen“ ist kein Standardrecht mehr** (seit 2026-10-02): Wer es hat, sieht Geräte, Alarme,
Inventar und Agenten **aller** Kunden. Neue Rollen starten ohne, und auf einer neuen Installation
fehlt es auch der Standard-Rolle. Bestehende Rollen — die Standard-Rolle eingeschlossen — behalten
es: für niemanden ändert sich mit dem Update etwas. Wer es nicht mehr jedem geben will, schaltet es in
der Standard-Rolle aus und vergibt es über Rollen wie „Techniker“. Ohne das Recht zeigen die
RMM-Ansichten „Kein Zugriff“ mit dem Namen des Rechts statt einer leeren Seite. Das Recht gilt auch
außerhalb der Dokumentation: ohne es zeigen die Kennzahlen der Übersicht, „Offene Probleme“, die Glocke und
das Cockpit in der Kundenakte nichts aus den Geräten (Alarme, Offline-Geräte, Virenschutz,
Datensicherung, Grundschutz, Wartung, Agent-Zugänge, „stille Rechner“) — weder Zahlen noch Namen.
Fristen für Lizenzen, Garantien und Zugangsdaten bleiben für alle sichtbar. Administratoren sehen alles.

**So wirken Rollen:**

- Hat jemand eine oder mehrere Rollen, gelten **genau** die Rechte dieser Rollen zusammen.
- Wer **keine** Rolle hat, bekommt die **Standard-Rolle** („Standard – alle ohne Rolle“). Sie lässt
  sich bearbeiten, aber nicht löschen.
- Änderungen wirken nach spätestens einer Minute.
- Sind die Einstellungen einmal nicht erreichbar, gilt für jeden seine zuletzt bekannte Rolle noch
  bis zu 8 Stunden. Gibt es keine, kann er nur lesen (ohne Passwörter), bis die Einstellungen
  wieder antworten; in Wissen ist dann auch das Lesen gesperrt, weil es ein eigenes Recht ist. Die
  Apps zeigen das oben als Hinweis. Eine Rolle mit wenigen Rechten öffnet sich so nie.
  Administratoren sind nicht betroffen.
- Kommen mit einem Update neue Rechte dazu, ordnet das System sie einmalig ein: die Standard-Rolle
  bekommt, was ohne Rolle gilt; die mitgelieferten Vorlagen (Techniker, Azubi …) bekommen ihren
  vorgesehenen Umfang; **eigene Rollen** bekommen nur neue **lesende** Rechte (etwa „Einträge
  lesen“ in Wissen) — Schreibrechte schaltest du dort selbst ein. Jede Ergänzung steht im
  Protokoll.
- **„Was darf dieser Nutzer?“** am Benutzer zeigt das Ergebnis aller Rollen zusammen. Jeder sieht
  seine eigenen Rechte unter Einstellungen → „Meine Rechte“.

> [!hinweis] Das Recht **„Fernsteuerung (Remote Desktop)“** gilt doppelt: Es erlaubt, in der
> Dokumentation eine Fernsitzung zu öffnen, und nur damit kommt man überhaupt auf die Seite der
> Fernsteuerung. Der Link aus der Dokumentation gilt fünf Minuten und nur einmal. Jede Sitzung steht
> am Gerät unter „Letzte Sitzungen“ und im Verlauf. In der Fernsteuerung bist du mit deinem eigenen
> Namen angemeldet und siehst nur das eine Gerät; das Recht darauf erlischt nach zwei Stunden (eine
> offene Sitzung läuft weiter, für eine neue öffnest du sie einfach erneut aus der Dokumentation).
>
> **Konsole** und **Dateien** in der Fernsteuerung sind mehr als ein Bildschirm: die Konsole braucht
> zusätzlich das Recht „PowerShell-Konsole“ und eine Geräterichtlinie mit Skripten und Live-Terminal,
> die Dateien das Recht „Dateien hochladen und ändern“ und vollen Dateizugriff. Liegt ein Gerät in
> Quarantäne oder ist der Notaus „alles“ gezogen, geht nur noch der Bildschirm — und nur mit dem
> Recht „Vorfall-Modus“; dasselbe Recht braucht jede Fernsteuerung eines Geräts mit offenem Vorfall.
> Beim Ziehen des Notaus und beim Sperren oder In-Quarantäne-Stellen eines Agenten werden laufende
> Rechte entzogen und offene Sitzungen getrennt. Warum ein Knopf ausgegraut ist, steht im Reiter
> Fernsteuerung darunter.
>
> **Getrennt** wird, indem der Agent auf dem Gerät die Fernsteuerung neu startet (ab Agent 2.7.4).
> Das beendet jede offene Sitzung auf diesem Gerät — Bildschirm, Konsole, Dateien, auch die anderer
> Techniker; wer noch ein gültiges Recht hat, verbindet einfach neu. Es passiert beim Notaus (beide
> Stufen), bei Quarantäne und Sperre, bei „Rechte jetzt entziehen“, beim Ausscheiden und wenn die
> Richtlinie neu eine Zustimmung verlangt. Meist in Sekunden; ein Agent in Quarantäne meldet sich
> bis zu einer Minute später. Ist ein Agent älter als 2.7.4, kann er das nicht — dann steht im
> Verlauf „Offene Fernsteuerungs-Sitzungen nicht getrennt“, und eine offene Sitzung läuft weiter.

# Kundenkreis: welche Kunden jemand sieht

Rollen regeln, **was** jemand tun darf; der **Kundenkreis** regelt, **bei welchen Kunden**. Ab Werk
hat niemand einen Kundenkreis, alle sehen alle Kunden wie bisher.

- **An der Rolle** (Benutzer › Rollen, Abschnitt „Kundenkreis“): „Alle Kunden“ oder „Nur
  ausgewählte Kunden“ mit einzelnen Kunden und **Kundengruppen** aus dem Kundenstamm. Kommt ein
  Kunde später in eine gewählte Gruppe, gehört er ohne weiteres Zutun dazu.
- **Am Benutzer** (Panel, Abschnitt „Kundenkreis“): „Wie seine Rollen“ (Vorgabe), „Alle Kunden“
  oder „Nur ausgewählte Kunden“. Eine Einstellung am Benutzer **übersteuert** seine Rollen.
- Hat jemand mehrere Rollen, gilt die **Vereinigung**. Eine Rolle ohne Kundenkreis zählt als „alle
  Kunden“ und öffnet damit alles — das Panel und der Rollen-Editor warnen dann.
- „Nur ausgewählte Kunden“ ohne Auswahl heißt: **kein** Kunde. Das Entfernen des letzten Kunden
  öffnet also nichts.
- Administratoren sehen immer alle Kunden.
- Das Panel zeigt den **wirksamen** Kundenkreis. „! n zugewiesene Kunden nicht auffindbar“ heißt:
  der Kunde wurde gelöscht oder zusammengeführt — bitte entfernen oder ersetzen.
- Wird ein Konto gelöscht und unter demselben Namen neu angelegt, gilt eine am alten Konto
  gespeicherte Einstellung nicht weiter: das neue Konto sieht keinen Kunden, bis du sie neu speicherst.
- Benachrichtigungen an Gruppen, die zu einem Kunden gehören, bekommt nur, wer den Kunden im
  Kundenkreis hat.
- Änderungen wirken wie Rollen nach spätestens einer Minute, Änderungen an Kundengruppen nach
  rund zwei Minuten. Jede Änderung steht im Protokoll.

## Was ein beschränktes Konto erlebt

- **Doku, Service Desk, Kundenstamm, Überwachung** zeigen nur die Kunden aus dem Kundenkreis: in
  Listen, Suchen, Zählern, Auswahlfeldern, Berichten, Exporten und in der Suche mit Strg+K. Ein
  fremder Kunde verhält sich wie einer, den es nicht gibt („Nicht gefunden“).
- **Tickets ohne Kunden** sieht ein beschränktes Konto nicht. Was im Fernwartungsbereich für alle
  Kunden gilt (globale Jobs, Skripte, Regeln), kann es lesen, aber weder ändern noch auslösen.
- **Apps ohne Kundenfilter** (Wissen, Abläufe, Notfall, Kurzlinks, Ansagen, Dateien teilen,
  Prüfungen, Etiketten) sind für beschränkte Konten gesperrt. Statt der App steht dort eine
  Sperrseite mit dem Grund und dem Weg zurück zur Übersicht. Wer sie braucht, bekommt „Alle Kunden“.
  Dieses Handbuch bleibt für sie lesbar.
- **Die Glocke** zeigt einem beschränkten Konto nur Meldungen zu Kunden aus seinem Kundenkreis und
  Meldungen ohne Kunden. Wird der Kundenkreis kleiner, verschwinden auch ältere Meldungen zu den
  Kunden, die herausfallen. Meldungen aus der Zeit vor dieser Regel sind für beschränkte Konten
  ausgeblendet. Im Kundenstamm fehlt ihnen außerdem der **Abgleich**, weil er alle Kunden vergleicht.
- **Fernsteuerung** steht beschränkten Konten nicht zur Verfügung: der Knopf am Gerät ist grau und nennt
  den Grund. Der Betreiber kann sie für Geräte aus dem eigenen Kundenkreis freischalten. Dann öffnet der
  Knopf eine Freigabe genau dieses Geräts; sie endet nach der angezeigten Zeit, danach startest du sie
  am Gerät neu. Die Oberfläche der Fernsteuerung selbst bleibt für beschränkte Konten gesperrt.
  Wird ein Konto auf Kunden beschränkt, während es die Fernsteuerung offen hat, trennt die Dokumentation
  diese binnen etwa drei Minuten. Auf den betroffenen Geräten endet dabei einmal jede laufende
  Fernsteuerung, auch die anderer Techniker.
- **API-Schlüssel, Webhooks, Kalender-Abo und der Assistent** sehen genau das, was ihr Besitzer
  sieht. Wird der Kundenkreis kleiner, werden es auch sie.
- **Kalender-Abo (Outlook)**: Auch ein beschränktes Konto darf seinen eigenen Link anlegen, erneuern
  und widerrufen (Service Desk → Disposition → **Kalender abonnieren (Outlook)**). Das Abo enthält
  nur seine eigenen Termine bei Kunden aus dem Kundenkreis; der Dialog sagt das mit einem Hinweis. Der
  Kundenkreis wird bei jedem Abruf neu geprüft. Der Link gehört zu deinem Konto, nicht nur zum Benutzernamen:
  bekommt später eine neue Person denselben Benutzernamen, ist der alte Link ungültig. Wird das Konto
  deaktiviert oder gelöscht, hört der Link auf zu funktionieren; kann die Verwaltung das Konto gerade nicht
  prüfen, ist der Kalender leer. Ein Link, der vor dieser Änderung angelegt wurde, zeigt bei durchgesetztem
  Kundenkreis nur einen Hinweis-Termin „Kalender-Abo bitte neu erzeugen“: einmal **Neuen Link erzeugen** und den
  Kalender neu abonnieren.
- **Bereitschaft**: Ein Bereitschaftsplan gilt für alle Kunden. Ein Konto mit beschränktem Kundenkreis
  lässt sich deshalb nicht in einen Plan eintragen; das Speichern wird abgelehnt und nennt die Person.
  Erkannt wird ein Konto über seinen Anmeldenamen oder genau seine Firmenmail, wie sie in den Einstellungen
  hinterlegt ist. Wer nur mit privater Mailadresse, Spitznamen oder Rufnummer im Plan steht, lässt sich keinem
  Konto zuordnen und wird nicht ausgeschlossen: Trag im Plan immer den Anmeldenamen oder die Firmenmail ein.
  Wird ein Konto erst später beschränkt, bleibt es im Plan sichtbar, wird aber bei einem Alarm
  übersprungen. Wer Pläne pflegen darf, bekommt dazu einmal am Tag eine Meldung. Ersetze den Eintrag durch
  ein Konto ohne Beschränkung.
- **Kunden umbenennen oder anlegen**: Gibt es den Namen schon, steht für ein beschränktes Konto nur
  „Der Name ist nicht verfügbar.“, nicht, ob oder wo es ihn gibt. Umbenennungen und neue Kunden sind je
  Konto auf zehn pro Stunde begrenzt.
- **Zusammengeführte Kunden**: Wurde ein Kunde außerhalb deines Kundenkreises in einen Kunden deines Kreises
  zusammengeführt, steht im Verlauf und in den Notizen „ein anderer Kunde“ statt Name und Nummer.
- **Eigene Jobs, Alarm- und Automatik-Regeln** wirken nur noch für Kunden, die ihr Verantwortlicher
  heute im Kundenkreis hat. Fällt ein Kunde heraus, überspringt der Lauf ihn und vermerkt das.
  Verantwortlich ist bei einem Job der Besitzer, bei einer Regel, wer sie zuletzt angelegt, geändert
  oder ein- bzw. ausgeschaltet hat. Die Regelliste nennt ihn („verantwortlich: …“), wenn es nicht
  der Anleger ist. Gibt es sein Konto nicht mehr, ist die Regel „verwaist, läuft nicht“, bis ein Konto ohne Beschränkung sie
  mit „Übernehmen“ übernimmt (oder sie beim Ausscheiden übergeben wurde). Regeln aus der Zeit davor, deren Anleger es nicht mehr gibt, laufen als Firmenregeln weiter.
- **Sammelmeldungen**, die mehrere Kunden nennen können (Fristen-Übersicht, Monatsbericht,
  Zusammenfassungen), gehen nur an Konten mit „Alle Kunden“.

> [!hinweis] Ob der Kundenkreis durchgesetzt wird, bestimmt ein Schalter im Betrieb (aus, Probebetrieb,
> ein). Im Probebetrieb sehen beschränkte Konten noch alle Kunden; im Protokoll des Servers steht dann,
> was gesperrt würde. Den Stand nennt dir dein Administrator.

# Passwort zurücksetzen

Am Benutzer **„Passwort zurücksetzen“**: der Mitarbeiter bekommt einen Link zum Neusetzen. Eine
Selbstbedienung „Passwort vergessen“ gibt es bewusst nicht.

# Jemand verlässt die Firma

1. Am Benutzer **„Deaktivieren“**. Das sperrt die Anmeldung sofort und beendet laufende
   Sitzungen. Gelöscht wird niemand, damit Verlauf, Tickets und Zeiten ihren Namen behalten.
2. Darunter, im Benutzer-Panel, den Link **„Ausscheiden vorbereiten“** öffnen (er führt in die Dokumentation). Die Seite zeigt alles, was an der
   Person hängt, und erledigt es Schritt für Schritt:
   - **Fernsteuerung entziehen**: alle Rechte auf Geräte weg, offene Sitzungen auf den Geräten der
     letzten zwei Tage getrennt, ihr Konto in der Fernsteuerung gelöscht. (Das passiert nach dem Deaktivieren ohnehin innerhalb
     von fünf Minuten von selbst — der Knopf macht es sofort.) Kann MeshCentral den Entzug für ein Gerät
     nicht bestätigen, weil es den Knoten nicht kennt, steht auf der Startseite unter „Offene Probleme“
     „n Geräte nicht abgleichbar (Fernsteuerung)“ mit den Gerätenamen im Titel. **Betroffene Geräte
     ansehen** öffnet die Geräteliste des Kunden mit dem Filter „Fernsteuerung nicht abgleichbar“; sie
     zeigt nur diese Geräte. Ein Agent ohne Geräteeintrag steht mit dem Zusatz „(Agent ohne Geräteeintrag)“ im Titel und
     fehlt in dieser Liste (sind es nur solche Agenten, führt der Knopf auf die Geräteliste mit dem Filter „Agent ohne
     Gerät“); ein entzogener oder abgemeldeter Agent ohne Geräteeintrag zählt nicht mit. doku versucht es täglich weiter und schließt den Entzug nach sieben Tagen
     selbst ab.
   - **Jobs mit Zeitplan** einem Kollegen übergeben oder pausieren — sonst laufen sie weiter unter
     ihrem Namen.
   - **Alarmregeln**: ihre Mailadresse durch eine andere ersetzen oder die Regel abschalten. Regeln,
     die sie selbst angelegt hat (ntfy-Thema, Webhook), sind als „Empfänger prüfen“ markiert — die
     können auf ein privates Handy zeigen.
   - **Regeln in seiner Verantwortung** (Abschnitt „5. Regeln in seiner Verantwortung“): Alarm- und
     Automatik-Regeln laufen im Namen dessen, der sie zuletzt angelegt, geändert oder geschaltet hat.
     Fällt sein Konto weg, ist die Regel verwaist und läuft nicht mehr. Wähle die Regeln aus und
     **übergib** sie einem anderen Konto („Übergeben …“, Anmeldename oder Mail) oder **lösche** sie.
     Eine eingeschaltete **Automatik** wird bei der Übergabe ausgeschaltet; wer sie übernimmt, schaltet sie nach
     Prüfung selbst ein (dabei wird sein Recht je Aktion geprüft). Alarmregeln bleiben an. Hat sich eine Regel
     zwischendurch geändert, meldet die Seite das und übergibt nichts: Liste neu laden.
     Ein Konto mit beschränktem Kundenkreis übernimmt nur Regeln, die ganz in seinem Kreis liegen;
     Regeln für alle Kunden übernehmen nur Konten ohne Beschränkung. Ist eine Regel nicht übergebbar,
     passiert nichts und die Meldung nennt die Regeln.
   - **Alarme, Tickets, Runbook-Durchläufe** umhängen. Tickets und Durchläufe öffnen gefiltert in
     ihrer App; dort alle auswählen und per Sammelaktion neu zuweisen.
   - **Passwörter, die sie kannte**: alles, was sie in den letzten 90 Tagen aufgedeckt oder kopiert
     hat, als „Rotieren empfohlen“ markieren. Die Markierung steht dann am Passwortfeld, bis jemand
     einen neuen Wert speichert. Für Geräte, deren LAPS-Passwort sie gesehen hat, setzt ein Knopf das
     Passwort neu (wenn die Richtlinie LAPS erlaubt). BitLocker-Schlüssel erzeugst du am Gerät neu.
3. Passwörter, die nicht über die Dokumentation laufen (etwa privat notierte Provider-Zugänge),
   trotzdem wechseln.

Ganz unten steht **„8. Ausscheiden abschließen“**. Der Knopf **Ausscheiden abschließen** bleibt gesperrt
(„noch n Regel(n) offen“), bis keine Regel mehr in der Verantwortung des Kontos liegt; der Server lehnt den
Abschluss vorher ebenfalls ab. Steht die Person nicht mehr im Verzeichnis oder sind die Einstellungen nicht
erreichbar, steht dort „nicht prüfbar“ und der Abschluss ist gesperrt, statt „keine Regel mehr“ zu behaupten. Der
Abschluss steht im Änderungsverlauf. Gelöscht oder deaktiviert wird dadurch nichts. **Reihenfolge:** erst die Regeln
übergeben und das Ausscheiden abschließen, dann das Konto am Benutzer deaktivieren und zuletzt, wenn überhaupt,
löschen. Die Einstellungen können ein Konto nur deaktivieren; endgültig löschen lässt es sich allein im Admin-Panel
der Anmeldung (Authentik, im Kontomenü).

**Verwaiste Regeln** erkennst du in den Listen der Alarmregeln (RMM → Benachrichtigungen) und der Automatik
an „! verwaist, läuft nicht“. Das gilt für Regeln, deren Verantwortlicher nicht mehr existiert (oder nicht
eindeutig zu finden ist). Konten ohne Kundenbeschränkung können sie mit **Übernehmen** wieder in Betrieb nehmen: du
wirst Verantwortlicher, die Regel läuft wieder und gilt für den Kundenkreis deines Kontos. Beschränkte Konten sehen
den Knopf nicht. Firmenregeln ohne Verantwortlichen sind nie verwaist. (Das wirkt, sobald der Kundenkreis
durchgesetzt wird; im Probebetrieb läuft alles weiter.)

Jeder Schritt steht im Änderungsverlauf der Dokumentation. Die Seite erreichst du auch direkt:
Einstellungen → **Benutzer** → die Person öffnen → **Ausscheiden vorbereiten**. Die Seite selbst gehört zur Dokumentation (Adresse `#/ausscheiden`), weil sie deren Fernsteuerung, Jobs und Regeln ändert; auch Strg+K findet sie.

Jobs mit Zeitplan, deren Besitzer in Authentik **deaktiviert** ist, schaltet die Dokumentation
stündlich selbst aus (Protokoll „Offboarding-Abgleich“, Grund in der Jobliste). Übergib sie im
Offboarding einem aktiven Techniker — nur einschalten reicht nicht, beim nächsten Abgleich gehen
sie sonst wieder aus. Dasselbe gilt für Automatik-Regeln und für Checks mit automatischer
Behebung, die zuletzt ein inzwischen deaktivierter Techniker gespeichert hat: Sie gehen aus, bis
ein aktiver Techniker sie wieder einschaltet. Checks, die nur beobachten, laufen weiter.

Checks für **alle Kunden** legt nur an und ändert nur, wer das Recht „Massen-Neustarts ohne
Obergrenze“ hat. Erweiterst du eine Gerätegruppe, auf der ein Job per Zeitplan läuft, kann dieser
Job in die Bedenkzeit gehen — die Gruppe ist trotzdem sofort gespeichert.

Der letzte Administrator und das eigene Konto lassen sich nicht deaktivieren.

# Protokoll

Jede Änderung an Benutzern, Rollen und Einstellungen steht im Reiter **Protokoll** mit Zeitpunkt
und Person.
