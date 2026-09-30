---
titel: Projekte mit Budget und Aufgaben
teil: ablaeufe
reihenfolge: 9
kurz: Mehrere Tickets eines Kunden zu einem Projekt bündeln, Budget in Stunden und Euro im Blick behalten, Aufgaben abhaken und in der Abrechnung sehen, was zu welchem Projekt gehört.
---

Ein **Projekt** im [Service Desk](app:tickets#/projekte) bündelt die Tickets eines Kunden zu einem
größeren Vorhaben, zum Beispiel einem Serverumzug. Es hat ein Budget, eine einfache Aufgabenliste
und zeigt, wie viel davon schon verbraucht ist. Abgerechnet wird weiter wie bisher an den Tickets
und Verträgen. Das Projekt sortiert und zeigt nur an.

# Projekt anlegen

Seitenleiste → **Projekte** → **„Projekt anlegen“** (Recht „Projekte bearbeiten“).

- **Kunde** und **Projektname** sind Pflicht. Der Kunde lässt sich später nur ändern, solange noch
  keine Tickets zum Projekt gehören.
- **Verantwortlich**, **Status** (geplant, aktiv, pausiert, abgeschlossen), **Start** und **Ende**.
- **Budget in Stunden** und/oder **Budget in Euro (netto)**. Beides ist optional. Das Euro-Budget
  siehst und änderst du nur mit dem Recht „Stundensätze und Materialpreise sehen“.
- Ein Projekt kann optional mit einem angenommenen Angebot verknüpft sein. Die Nummer steht dann
  auf der Projektseite.

Alle Angaben speichern sich beim Bearbeiten von selbst. „Fertig“ schließt den Dialog.

# Tickets zuordnen

- In der Ticketakte gibt es das Feld **Projekt**. Die Auswahl zeigt die nicht abgeschlossenen
  Projekte des Kunden und speichert sofort, wie bei „Zuständig“. Das Feld erscheint, sobald der Kunde
  ein Projekt hat.
- Auf der Projektseite: **„Ticket zuordnen …“** zeigt die Tickets des Kunden ohne Projekt. Du kannst
  mehrere ankreuzen. **„Herauslösen“** nimmt ein Ticket wieder heraus. Das Ticket und seine Zeiten
  bleiben bestehen.
- Zuordnen darf, wer „Tickets bearbeiten“ **und** „Projekte bearbeiten“ hat. Ein Ticket gehört
  höchstens zu einem Projekt und nur zu einem des eigenen Kunden. Wechselt das Ticket den Kunden,
  fällt die Zuordnung weg (steht im Verlauf).

# Fortschritt gegen das Budget

Die Projektseite zeigt einen Balken mit Zahl **und** Wort. Gezählt wird die erfasste Zeit aller
Tickets des Projekts, auch schon abgerechnete.

| Stand | Anzeige |
|---|---|
| unter 80 % | „✓ im Rahmen“ |
| ab 80 % | „! Warnung: über 80 % verbraucht“ |
| ab 100 % | „✕ Budget überschritten“ |

- **Stunden:** alle erfassten Minuten, auch nicht abrechenbare (Kulanz).
- **Euro:** die abgerechneten Minuten mal Stundensatz des Vertrags, der an der Tätigkeit hängt. Zeit,
  die ein Stundenpaket oder eine Flatrate abdeckt, kostet hier 0 €. Tätigkeiten ohne Stundensatz
  werden nicht mitgerechnet, die Seite nennt ihre Anzahl.
- Sind Stunden **und** Euro als Budget gesetzt, bestimmt der höhere Wert die Stufe.
- Ohne Recht „Preise sehen“ gibt es keinen Euro-Anteil, auch keinen Prozentwert daraus: Fortschritt
  und Stufe rechnen dann nur mit den Stunden. Hat ein Projekt nur ein Betragsbudget, steht dort
  „Budget als Betrag (nur mit Preisrecht sichtbar)“. Dasselbe gilt für die Projektzeilen in der
  Kundenakte, die zudem nur mit „Projekte sehen“ erscheinen.

Dazu zeigt die Seite die **Aufgaben** (offen, erledigt, überfällig) und die **nächsten Termine** der
Projekt-Tickets aus der [Planung](app:tickets#/planung).

# Aufgaben

Eine einfache Liste je Projekt: **Titel**, **Zuständig**, **Fällig am**, **erledigt**. Häkchen,
Auswahl und Datum speichern sofort, der Titel kurz nach dem Tippen. Erledigtes rutscht ans Ende,
Überfälliges trägt „! überfällig“. Aufgaben sind keine Tickets und werden nicht abgerechnet. Was
Arbeitszeit kostet, gehört in ein Ticket des Projekts.

# In der Kundenakte und in der Abrechnung

- In der Kundenakte zeigt die Kachel des Service Desks die **laufenden Projekte** und die zwei mit
  dem höchsten Budgetverbrauch, ohne Beträge.
- Im [Abrechnungslauf](kapitel:abrechnung#zum-monatsende-der-abrechnungslauf) (Vorschau und Laufakte)
  trägt jede Position eines Projekt-Tickets das Etikett **„Projekt: Name“**, darunter fasst
  **„Nach Projekt“** Stunden und Betrag zusammen. Das ist reine Anzeige: Beträge, Beleg und
  Prüfsumme ändern sich nicht.

> [!hinweis] Ein Projekt löschen (Menü **Aktionen** im Kopf der Projektseite) löscht **keine** Tickets. Sie verlieren
> nur die Zuordnung, die Aufgaben des Projekts gehen mit.
