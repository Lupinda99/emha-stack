---
titel: Kundenportal einrichten
teil: verwaltung
reihenfolge: 3
zielgruppe: admin
kurz: Portal je Kunde einschalten, Ansprechpartner freischalten und einladen, Stichtag, Kategorien, Sitzungen beenden und Datenschutz.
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
4. Je Ansprechpartner **„Einladung senden“**. Das verschickt eine Mail mit Anmeldelink.
5. Im [Service Desk](app:tickets) unter Verwaltung → Kategorien festlegen, welche Kategorien im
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

# Benachrichtigungen

Antwortest du öffentlich auf ein Portal-Ticket, bekommt der Ansprechpartner eine kurze Mail ohne
Inhalt („Es gibt eine neue Antwort, im Portal ansehen“). Schickst du die Antwort zusätzlich mit „An
Melder senden“, kommt nur **eine** Mail, und sie verlinkt aufs Portal.

# Sicherheit

- Anmeldelinks gelten **15 Minuten** und nur **einmal**. Erst der Knopf auf der Bestätigungsseite
  meldet an, ein Mail-Scanner, der den Link öffnet, verbraucht ihn nicht.
- Eine Sitzung endet nach **3 Tagen** ohne Aktivität, spätestens nach **14 Tagen**.
- **„Sitzungen beenden“** am Ansprechpartner beendet alle seine Anmeldungen sofort.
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

- **Auskunft**: „Portal-Aktivität (CSV)“ am Ansprechpartner listet, was im Portal wann geschah.
- **Löschen**: Wird ein Ansprechpartner endgültig gelöscht, verfallen seine Sitzungen sofort und
  sein Protokoll wird anonymisiert.
- Den Link zu unserer Datenschutzerklärung im Portal-Fuß setzt du unter
  [Einstellungen](kapitel:einstellungen) → Unternehmen.

# Meldeformular und Statuslink bleiben

Das Portal ersetzt nichts. Wer keinen Portalzugang hat, meldet weiter über das **Meldeformular**
oder per Mail und verfolgt sein Ticket über den **Statuslink**. Hat der Kunde ein Portal, weist der
Statuslink darauf hin. Was der Kunde dazu wissen muss, steht in [Das
Kundenportal](kapitel:kunden-portal).
