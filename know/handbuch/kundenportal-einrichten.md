---
titel: Kundenportal einrichten
teil: verwaltung
reihenfolge: 3
zielgruppe: admin
kurz: Portal je Kunde einschalten, Ansprechpartner freischalten und einladen, Stichtag, Kategorien, Inhalte freigeben, Bereiche Status, Dateien und Geräte, Sitzungen beenden und Datenschutz.
---

Im **Kundenportal** sehen Ansprechpartner unserer Kunden ihre Tickets, melden neue und antworten.
Sie brauchen dafür kein Passwort: Sie melden sich mit ihrer E-Mail-Adresse an und bekommen einen
Anmeldelink. Das „Konto“ ist der Ansprechpartner in der Kundenakte.

Das Portal ist **je Kunde ausgeschaltet**, und jeder Ansprechpartner hat anfangs **keinen
Zugang**. Beides schaltest du gezielt ein.

# Einschalten

1. In [Kunden](app:customers) die Kundenakte öffnen, Karte **Kundenportal**.
2. Schalter **„Portal für diesen Kunden“** einschalten. Der Hauptkontakt bekommt dabei automatisch
   „alle Tickets“.
3. Weiteren Ansprechpartnern Zugang geben: **kein Zugang**, **eigene Tickets** (nur selbst
   gemeldete) oder **alle Tickets** des Kunden.
4. Je Ansprechpartner **„Einladung senden“** (der Knopf steht in der Zeile, sobald er Zugang hat). Das verschickt eine Mail mit Anmeldelink.
5. Im [Service Desk](app:tickets) unter **Einstellungen → Stammdaten → Kategorien & Ticket-Tags** festlegen, welche Kategorien im
   Portal wählbar sind („Im Kundenportal wählbar“), etwa nur „Störung“ und „Anfrage“.

Ein freigeschalteter Ansprechpartner kann sich auch ohne Einladung jederzeit selbst auf der
Portalseite anmelden.

# Welche Tickets sieht der Kunde?

> [!warnung] Sichtbar sind nur Tickets **ab dem Stichtag**, also ab dem ersten Einschalten des
> Portals für diesen Kunden. Alte Tickets tauchen nicht plötzlich auf.

- In der Ticketakte steuert **„Im Kundenportal“** jedes Ticket einzeln: **Automatisch** (sichtbar,
  wenn es nach dem Stichtag entstand), **Freigegeben** (auch ein älteres Ticket) oder **Verborgen**
  (nie sichtbar, auch nicht nach dem Stichtag und auch nicht über den Statuslink). Verborgen ist
  richtig für Personalsachen,
  Zugangsdaten in der Beschreibung oder interne Alarme.
- Im Portal erscheinen nur **öffentliche** Kommentare, nie interne Notizen, Zeiten oder
  Zuständige. Mitarbeiter-Antworten stehen dort unter unserem Namen, nicht unter deinem.
- Anhänge sieht der Kunde nur, wenn sie für ihn freigegeben sind. Eigene Uploads sieht er
  sofort.
- Schaltest du das Portal aus und später wieder ein, bleibt der ursprüngliche Stichtag.

# Inhalte im Portal freigeben

Außer Tickets kann der Kunde im Portal Anleitungen, seine Notfallkarte, Monatsberichte und
Wartungsnachweise sehen. Für alle gilt dasselbe Muster: **je Datensatz ein Schalter „Im
Kundenportal zeigen“, Vorgabe aus**. Nichts erscheint von selbst, und jede Freigabe steht im
Protokoll der jeweiligen App.

| Inhalt | Wo freigeben | Wer sieht es | Recht |
|---|---|---|---|
| Anleitung | [Wissen](app:know) → Eintrag öffnen → „Im Kundenportal zeigen“ | Sichtbarkeit „alle Kunden“: jeder Portal-Kontakt; „Kunde“: nur Kontakte dieses Kunden | Anleitungen im Kundenportal freigeben |
| Anhang einer Anleitung | im Eintrag je Anhang „für Kunden“ | wie der Eintrag | Anleitungen im Kundenportal freigeben |
| Handbuch-Kapitel „Für Kunden“ | [Handbuch](app:know/handbuch) → Kapitel → „Im Kundenportal zeigen“ | jeder Portal-Kontakt | Anleitungen im Kundenportal freigeben |
| Notfallkarte und -handbuch | [Notfall](app:emergency) → Kunde → Reiter Handbuch → Freigabe | nur Kontakte mit **alle Tickets** | Notfallhandbücher freigeben |
| Wartungsnachweis | [Runbooks](app:runbooks) → erledigter Durchlauf → Schalter | nur Kontakte mit **alle Tickets** | Wartungsnachweise im Kundenportal freigeben |
| Monatsbericht | [Service Desk](app:tickets#/monatsbericht) → Auswertung → Monatsberichte → Kunde und Monat → Schalter | nur Kontakte mit **alle Tickets** | Abrechnung sehen + exportieren + Preise |

Worauf es ankommt:

- **Anleitungen** lassen sich nur freigeben, wenn sie für **alle Kunden** gelten oder einem **aus
  dem Kundenstamm gewählten** Kunden gehören. Interne Einträge nie. Stellst du einen freigegebenen
  Eintrag auf intern oder einen anderen Kunden um, fällt der Schalter automatisch zurück. Der Kunde
  sieht Titel, Kategorie, Beschreibung und Schritte, nie den Rohtext, den Ersteller oder Versionen.
  Einschalten **schreibt den jetzigen Stand fest**: Bearbeitest du den Eintrag später oder stellst
  eine ältere Version wieder her, sieht der Kunde weiter die freigegebene Fassung. Im Eintrag steht
  dann „Änderungen seit der Freigabe“ mit dem Knopf **„Neu freigeben“**. Freigeben, neu freigeben
  und einen im Portal sichtbaren Eintrag löschen darf nur, wer das Recht „Anleitungen im
  Kundenportal freigeben“ hat.
- **Notfall**: Das Portal zeigt immer die **jüngste freigegebene Fassung** (Anrufliste und
  Handbuch-PDF, ohne Änderungsprotokoll). Änderungen danach sieht der Kunde erst nach der nächsten
  Freigabe. Ohne Freigabe erscheint trotz Schalter nichts. Eine bei der Umstellung auf Freigaben
  nur **übernommene** Fassung („übernommen, nicht geprüft“) zeigt das Portal nicht; das Handbuch
  muss einmal echt freigegeben werden.
- **Wartungsnachweis**: Nur erledigte Durchläufe. Der Kunde sieht den beim Freigeben
  **festgeschriebenen Abschlussstand**: Titel, Gerät, Datum und je Schritt Titel, Status und Datum,
  nie Notizen, Nachweis-Links oder wer etwas abgehakt hat; das PDF trägt die Prüfsumme (SHA-256).
  Wird der Durchlauf wieder geöffnet (Schritt zurückgesetzt, wieder aufgenommen, abgebrochen),
  verschwindet der Nachweis und erscheint auch nach erneutem Abschluss erst, wenn jemand **neu
  freigibt**.
- **Monatsbericht**: Beim Einschalten wird das PDF **festgeschrieben**; spätere Nachbuchungen
  ändern die freigegebene Fassung nicht (neu freigeben ersetzt sie). Der Bericht enthält Beträge.
  Tickets, die der Kunde im Portal nicht sieht (verborgen oder vor dem Stichtag und nicht einzeln
  freigegeben), stehen nur als Sammelzeile „N vertrauliche/interne Vorgänge, X Min.“ darin; ihre
  Minuten zählen in den Summen mit. Technikernamen erscheinen nur mit **„Techniker anzeigen“**,
  sonst „Unser Team“. Die interne Fassung (PDF-Knopf) bleibt vollständig.

# Bereiche Status, Dateien und Geräte

Drei Bereiche schaltest du **je Kunde** zusätzlich ein, Vorgabe **aus**: In der Kundenakte, Karte
**Kundenportal** (nur bei eingeschaltetem Portal), unter **„Bereiche im Portal“** je ein Schalter.
Dafür brauchst du das Recht „Kundenportal freischalten“; jede Änderung steht im Protokoll der
Kundenakte. Ist ein Bereich aus, fehlt er im Portal ganz (keine Navigation, keine Kachel, die
Adresse antwortet „nicht gefunden“). Ausschalten wirkt beim nächsten Seitenaufruf des Kunden.

| Bereich | Was der Kunde sieht | Was du zusätzlich markierst |
|---|---|---|
| **Status** | Liste seiner Dienste mit Zustand als Zeichen und Wort (In Betrieb, Gestört, Eingeschränkt, Wartung, Noch keine Daten), seit wann, Verfügbarkeit der letzten 30 Tage, offene Störungsmeldungen und laufende oder geplante Wartungsfenster | In [Status](app:status) im Monitor: **„Im Kundenportal zeigen“** und **„Name im Kundenportal“** |
| **Dateien** | Freigaben zum Herunterladen mit Name, Größe, Ablauf und „verfügbar/abgelaufen“, dazu **„Datei an uns senden“** | Im [Dateiversand](app:share) beim Anlegen oder in der Freigabe: **„Im Kundenportal anzeigen“** |
| **Geräte** | Liste der dokumentierten Geräte seines Unternehmens mit Typ, Standort, Zustand, Updates, offenen Alarmen, Alter und Garantie; je Gerät eine einfache Ansicht | nichts: es zählen alle Geräte des Kunden in [Doku](app:doku) (Geräteakte) |

Worauf es ankommt:

- **Status** zeigt nur Monitore **dieses Kunden** mit dem Schalter, nie Ziel, Adresse, Messwert
  oder Fehlertext. Der Kunde liest den **Namen im Kundenportal** (Vorgabe: der Monitorname). Stehen
  im Monitornamen interne Adressen, vergib hier einen sprechenden Namen wie „Website“.
  Störungsmeldungen erscheinen mit Titel und letzter Nachricht. Schreib sie so, wie du sie dem
  Kunden sagen würdest.
- **Dateien**: Nur Freigaben der Art **„Datei(en) senden“** mit einem **aus dem Kundenstamm
  gewählten** Kunden. Wechselst oder entfernst du den Kunden, verschwindet die Freigabe aus dem
  Portal. Download-Grenze, Ablauf und Sperren gelten wie beim Link; ein Download im Portal zählt
  mit und steht im Protokoll der Freigabe („Im Kundenportal heruntergeladen“, mit Name des
  Ansprechpartners). Sichtbar ist sie für **alle** Portal-Kontakte des Kunden; ein Passwort der
  Freigabe fragt das Portal nicht ab, die Anmeldung ersetzt es. Je Ansprechpartner sind 10 Downloads
  pro Minute möglich.
- **Datei an uns senden** (je Datei bis 50 MB, Programme und Skripte nicht): Eingänge landen im
  Dateiversand in der Freigabe **„Kundenportal-Eingang \<Kunde\>“**, die beim ersten Eingang
  automatisch entsteht, ohne öffentlichen Link. Neue Dateien sind als „neu“ markiert; es gibt einen
  Hinweis im Posteingang an alle mit Zugang zum Dateiversand. Dateien bitte abholen und in der
  Dokumentation ablegen: Ein Eingang ohne neue Datei läuft nach 30 Tagen ab und wird 30 Tage später
  samt Dateien entfernt. **Deaktivierst** du den Eingang, kann der Kunde vorerst nichts mehr senden
  und sieht einen Hinweis auf ein Ticket. Mengengrenze je Kunde: 20 Dateien pro Stunde, 500 MB pro Tag.

- **Geräte** zeigt **alle** Geräte des Kunden aus der Doku, auch ohne RMM-Agent (dann „Nicht überwacht“). Je Gerät stehen nur Name, Typ, Hersteller und Modell, Betriebssystem, Standort, Zustand (Online, Verzögert, Offline, Wird eingerichtet, Noch nicht gemeldet, Nicht überwacht) mit letztem Kontakt, die **Zahl** offener Alarme, der Updatestand (Aktuell, Updates offen, Nicht ermittelt), Anschaffungsdatum und Alter und das Garantieende im Portal. Nie Zugangsdaten, Notizen, IP- oder MAC-Adresse, Seriennummer, angemeldeter Benutzer, Alarmtexte oder Agent-Angaben. Ohne Anschaffungsdatum schätzt die Doku das Alter aus dem BIOS-Datum und kennzeichnet es als „mindestens … (geschätzt)“. Pflege deshalb **Anschaffungsdatum** und **Garantie bis** an der Geräteakte, wenn der Kunde sie sehen soll. Ist die Doku gerade nicht erreichbar, zeigt das Portal einen Hinweis statt einer Fehlermeldung.

Im Demo-Bestand sind bei Musterbau GmbH alle drei Bereiche an.

# Lösung bestätigen und Zufriedenheit

Auf einem **gelösten** Ticket kann der Kunde **„Problem ist behoben“** wählen (das Ticket wird
geschlossen) oder **„Besteht weiter“** (er antwortet, das Ticket geht wieder auf offen). Offene
Tickets kann er selbst **schließen**, der Grund steht dann als Nachricht im Verlauf. Danach kann er
einmal je Ticket **1 bis 5** vergeben, mit Kommentar. Bestätigen und schließen darf auch ein
Kollege mit „alle Tickets“ (im Verlauf steht, wer es war), **bewerten nur, wer das Ticket gemeldet
hat**. Die Bewertung landet als **interne Notiz** im
Ticket; der Zuständige und die Beobachter bekommen bei Bestätigen und Schließen eine
Benachrichtigung. Der Kommentar zur Bewertung ist auf **500 Zeichen** begrenzt. Eine Mail, die zur
Bewertung einlädt, schickt der Service Desk nur, wenn du die **Zufriedenheitsabfrage** beim Kunden
eingeschaltet hast (Kapitel „Zufriedenheit“ in [Eine Störung bearbeiten](kapitel:stoerung-bearbeiten)).

# Benachrichtigungen

Antwortest du öffentlich auf ein Portal-Ticket, bekommt der Ansprechpartner eine kurze Mail ohne
Inhalt („Es gibt eine neue Antwort, im Portal ansehen“). Schickst du die Antwort zusätzlich mit „An
Melder senden“, kommt nur **eine** Mail, und sie verlinkt aufs Portal.

Unter **Mein Profil** kann der Ansprechpartner diese Mails und die „gelöst“-Mail selbst
**abschalten**; dort ändert er auch Namen, Telefon und Mobil. Jede solche Änderung steht im
Protokoll der Kundenakte („Kundenportal: …“). E-Mail-Adresse und Zugangsumfang ändert nur ihr.

# Sicherheit

- Anmeldelinks gelten **15 Minuten** und nur **einmal**. Erst der Knopf auf der Bestätigungsseite
  meldet an, ein Mail-Scanner, der den Link öffnet, verbraucht ihn nicht.
- Eine Sitzung endet nach **3 Tagen** ohne Aktivität, spätestens nach **14 Tagen**.
- **„Sitzungen beenden …“** im **⋯** des Ansprechpartners (roter Eintrag, mit Rückfrage) beendet alle seine Anmeldungen sofort.
- Zugang entziehen, Ansprechpartner löschen, Adresse ändern, Kunde deaktivieren oder Portal
  ausschalten wirkt **sofort**, auch in einer laufenden Sitzung.
- Die **E-Mail-Adresse** eines Ansprechpartners mit Portalzugang ändert nur, wer das Portal
  freischalten darf. Die bisherige Adresse bekommt dann einen Hinweis, alle Sitzungen enden.
- Portal und Portalzugang lassen sich nur in der Kundenakte vergeben, nie von einer anderen App aus.
  Jede Änderung am Portalzugang steht im Protokoll der Kundenakte.
- Beim **Zusammenführen** zweier Kunden verlieren die Ansprechpartner des aufgelösten Kunden ihren
  Portalzugang. Die Vorschau nennt sie; vergib ihn danach bei Bedarf neu.
- Ob eine Adresse bei uns bekannt ist, verrät die Anmeldeseite nicht.
- Es gibt Mengengrenzen für Anmeldungen, neue Tickets, Antworten und Uploads.

> [!hinweis] Das Portal hat noch keinen zweiten Faktor und keinen Virenscan für Uploads. Erlaubt
> sind nur ungefährliche Dateitypen bis 10 MB, höchstens fünf je Nachricht.

# Datenschutz

- **Auskunft**: „Portal-Aktivität (CSV)“ im **⋯** des Ansprechpartners listet, was im Portal wann geschah.
- **Löschen**: Wird ein Ansprechpartner endgültig gelöscht, verfallen seine Sitzungen sofort und
  sein Protokoll wird anonymisiert.
- Der Portal-Fuß nennt uns als Absender: Firmenname, Telefon und die Links zu Impressum und
  Datenschutzerklärung. Alle vier pflegst du unter [Einstellungen](kapitel:einstellungen) →
  Unternehmen; mehr aus den Firmendaten (Adresse, E-Mail, USt-ID) sieht das Portal nicht.

# Meldeformular und Statuslink bleiben

Das Portal ersetzt nichts. Wer keinen Portalzugang hat, meldet weiter über das **Meldeformular**
oder per Mail und verfolgt sein Ticket über den **Statuslink**. Hat der Kunde ein Portal, weist der
Statuslink darauf hin. Was der Kunde dazu wissen muss, steht in [Das
Kundenportal](kapitel:kunden-portal).
