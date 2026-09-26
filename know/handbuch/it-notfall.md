---
titel: Einen IT-Notfall vorbereiten
teil: ablaeufe
reihenfolge: 6
kurz: Notfallhandbuch je Kunde pflegen, aus der Dokumentation übernehmen, Notfallkarte drucken und im Ernstfall richtig vorgehen.
---

Im Notfall hat niemand Zeit zu suchen. Das [Notfallhandbuch](app:emergency) hält je Kunde fest,
**wer** in welcher Reihenfolge anzurufen ist, **welche Systeme** kritisch sind und wie sie wieder
anlaufen, und **was sofort zu tun ist** bei Ransomware, Stromausfall, Internetausfall oder
Datenverlust.

Daraus entstehen zwei Druckstücke für den Kunden:

- die **Notfallkarte**: eine Seite zum Aushängen (A4 oder DIN lang), fünf Verhaltensregeln und
  eine Anrufliste mit großen Nummern,
- das **Notfallhandbuch**: mehrseitig, mit Wiederanlaufplan, Szenarien und Änderungsprotokoll.

Der Kunde hat keinen Zugang zur App. Er bekommt nur die Ausdrucke.

# Ein Handbuch anlegen

1. Den Kunden öffnen. Er kommt aus dem Kundenstamm, Anschrift und Hinweise für die Karte pflegst
   du hier.
2. Im Reiter **Handbuch** auf **„Aus doku übernehmen“** klicken. Das holt aus der
   Dokumentation: Ansprechpartner aus dem Kundenstamm, kritische Systeme und Server, Firewall,
   Internetanschluss, Backup, Microsoft 365 und Dienstleister. **Passwörter werden nie
   übernommen.** Eine Vorschau zeigt neue und geänderte Einträge, übernommen wird nur, was du
   anhakst. Von Hand gepflegte Angaben wie Wiederanlaufschritte bleiben dabei erhalten.
3. **Kontakte**: mindestens zwei, davon einer mit Bereitschaft. Die Reihenfolge ist die
   Anrufreihenfolge auf der Karte.
4. **Systeme**: Kritikalität, Standort, Abhängigkeiten, Wiederanlaufschritte, RTO/RPO,
   Sicherungsort. Die Reihenfolge ist die Wiederanlauf-Reihenfolge.
5. **Szenarien**: „Standard-Szenarien einfügen“ legt Ransomware, Stromausfall, Internetausfall und
   Datenverlust mit Sofortmaßnahmen an. Danach an den Kunden anpassen.
6. **Handbuch**: „Gültig bis“, letzte Prüfung, Aufbewahrungsort der gedruckten Fassung.
7. **Freigeben**: in der Karte „Freigabe“ den Namen des Freigebers beim Kunden und das Datum
   eintragen. Das schreibt den aktuellen Stand als neue Version fest (1.0, 2.0 …) und setzt Version,
   „Freigegeben durch“ und das Prüfdatum. Ändert sich danach etwas, steht beim Kunden
   „geändert seit Freigabe“ mit der Zahl der Änderungen, bis du erneut freigibst. Frühere Fassungen
   bleiben als PDF abrufbar, so ist belegbar, welche Fassung der Kunde wann bekommen hat. Steht
   bei einem älteren Handbuch „übernommen, nicht geprüft“, stammt die Fassung aus der Umstellung auf
   Freigaben (Stand von damals, nie bewusst freigegeben): einmal echt freigeben, erst dann zeigt das
   Kundenportal etwas. Die Nummer zählt dabei weiter (nach „3.2“ kommt „4.0“).

Die **Vollständigkeits-Prüfliste** (acht Punkte) zeigt, was noch fehlt. Dazu gehört, dass die
freigegebene Fassung dem aktuellen Stand entspricht. In der Kundenliste steht je Kunde
„vollständig“ oder „lückenhaft“ mit Prozentwert, der Freigabestatus und ob „Gültig bis“ abgelaufen
ist oder bald abläuft.

Ist in der Dokumentation seit der letzten Übernahme etwas neu oder anders, zeigt der Reiter
Handbuch „N Änderungen in der Dokumentation offen“. Auch bewusst abgewählte Einträge zählen dazu,
bis du sie übernimmst.

# Drucken und übergeben

- **„Notfallkarte drucken“**: A4 auf eine Seite, oder DIN lang doppelseitig (vorne Schritte,
  hinten Anrufliste). Gedruckt wird immer schwarz auf weiß, nur „Sofort anrufen“ ist rot.
- **„Handbuch drucken“**: das ganze Handbuch mit Deckblatt und Inhaltsverzeichnis. Es gibt auch
  eine PDF-Fassung zum Ablegen beim Kunden.

Die Karte gehört gut sichtbar neben Server oder Empfang. Was die Karte dem Kunden sagt, steht in
[Die Notfallkarte](kapitel:kunden-notfallkarte).

> [!tipp] Einmal im Jahr prüfen: Stimmen die Nummern, gibt es neue Systeme? „Heute geprüft“ im
> Reiter Handbuch hält das fest. Jede Änderung steht mit altem und neuem Wert im
> Änderungsprotokoll („Details“). Abgelaufene oder bald ablaufende Handbücher und überfällige
> Prüfungen meldet die Übersicht; auf Wunsch kommt einmal im Monat eine Sammelmail
> (Einstellungen → E-Mail, „Notfallhandbücher fällig“).

# Im Ernstfall

1. **Notfallhandbuch** des Kunden öffnen. Kontakte, Systeme und Sofortmaßnahmen stehen dort.
   Bei einem Sicherheitsvorfall auf einem Gerät mit Agent (Ransomware-Verdacht) zuerst in der
   Geräteakte **„Vorfall melden …“**: das isoliert das Gerät, sichert Beweise und legt das kritische
   Ticket mit Link zu diesem Handbuch an ([Sicherheitsvorfall](kapitel:ueberwachen-und-alarmieren)).
2. Im [Service Desk](app:tickets) ein Ticket mit Priorität **kritisch** anlegen, damit alle
   Beteiligten Verlauf und Zeit an einer Stelle haben.
3. Im [Monitoring](app:status) eine **Störungsmeldung** für den Kunden anlegen, wenn er eine
   Statusseite hat. So sieht er den Stand, ohne anzurufen.
4. Wiederanlauf in der Reihenfolge des Handbuchs. Zugangsdaten kommen aus den **Zugängen** der
   Dokumentation.
5. Danach: Handbuch nachziehen (was hat gefehlt?) und die Lösung in der Wissensdatenbank
   festhalten.

# Verbindung zur Geräteakte

Steht ein Gerät im Notfallhandbuch als System, zeigt seine Geräteakte in der Dokumentation die
Karte **„Notfallplan“** mit Kritikalität und Wiederanlauf-Position. Umgekehrt verlinkt das
Notfallblatt der Dokumentation auf das Notfallhandbuch.
