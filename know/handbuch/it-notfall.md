---
titel: Einen IT-Notfall vorbereiten
teil: ablaeufe
reihenfolge: 6
kurz: Notfallhandbuch je Kunde pflegen (Geschäftsprozesse, Alarmierung, Meldepflichten, Übungen), Notfallkarte drucken und im Ernstfall die Meldefristen einhalten.
---

Im Notfall hat niemand Zeit zu suchen. Das [Notfallhandbuch](app:emergency) hält je Kunde fest,
**wer** in welcher Reihenfolge anzurufen ist, **welche Systeme** kritisch sind und wie sie wieder
anlaufen, und **was sofort zu tun ist** bei Ransomware, Stromausfall, Internetausfall oder
Datenverlust. Angelehnt an den BSI-Standard 200-4 kommen dazu: welche **Geschäftsprozesse** wie
lange ausfallen dürfen, wer einen Notfall **ausruft und alarmiert**, welche **Meldepflichten**
(Datenschutz, NIS2, Versicherung) mit welchen Fristen gelten und wann zuletzt **geübt** wurde.

Daraus entstehen zwei Druckstücke für den Kunden:

- die **Notfallkarte**: eine Seite zum Aushängen (A4 oder DIN lang), fünf Verhaltensregeln und
  eine Anrufliste mit großen Nummern,
- das **Notfallhandbuch**: mehrseitig, mit Wiederanlaufplan, Szenarien und Änderungsprotokoll.

Der Kunde hat keinen Zugang zur App. Er bekommt nur die Ausdrucke.

# Ein Handbuch anlegen

1. Den Kunden öffnen. Er kommt aus dem Kundenstamm, Anschrift und Hinweise für die Karte pflegst
   du unter **Mehr › Kunde bearbeiten**. Oben stehen der Hauptknopf **Ernstfall starten** und das
   Menü **Mehr**; darunter die Reiter Kontakte, Systeme, Geschäftsprozesse, Szenarien, Alarmierung,
   Meldepflichten, Übungen und Handbuch. Jeder Reiter hat eine eigene Adresse (`?tab=…`): du kannst
   ihn als Lesezeichen setzen. Kehrst du aus der Notfallkarte oder dem Handbuch mit **Zurück** zurück, landest du
   wieder im Reiter, aus dem du kamst. Der Wechsel zwischen den Reitern selbst legt keinen eigenen Schritt im Verlauf an.
2. Im Reiter **Handbuch** auf **„Aus Dokumentation übernehmen“** klicken. Das holt aus der
   Dokumentation: Ansprechpartner aus dem Kundenstamm, kritische Systeme und Server, Firewall,
   Internetanschluss, Backup, Microsoft 365 und Dienstleister. **Passwörter werden nie
   übernommen.** Eine Vorschau zeigt neue und geänderte Einträge, übernommen wird nur, was du
   anhakst. Von Hand gepflegte Angaben wie Wiederanlaufschritte bleiben dabei erhalten.
3. **Kontakte**: mindestens zwei, davon einer mit Bereitschaft. Die Reihenfolge ist die
   Anrufreihenfolge auf der Karte; ändern kannst du sie im **⋯** der Zeile mit **Nach oben** und
   **Nach unten** (dort steht auch **Löschen**, rot als letzter Eintrag; **Bearbeiten** bleibt in der
   Zeile sichtbar). Kolleg:innen lassen sich „Aus Mitarbeiterprofil übernehmen“,
   wenn sie in „Mein Profil“ zugestimmt haben. Nehmen sie die Zustimmung zurück, sind ihre Nummern
   für Kunden geschwärzt (Portal, PDF), und „Heute“ meldet „Einwilligung widerrufen — Kontakt
   prüfen“. Im Reiter Kontakte dann **Nummer entfernen** oder **Erledigt** wählen; stimmt die Person
   wieder zu, ist alles wie vorher.
4. **Systeme**: Kritikalität, Standort, Abhängigkeiten, Wiederanlaufschritte, RTO (Zeit bis zum
   Wiederanlauf), RPO (höchstens hinnehmbarer Datenverlust), Sicherungsintervall und Sicherungsort.
   Die Reihenfolge ist die Wiederanlauf-Reihenfolge.
5. **Geschäftsprozesse** (Business-Impact-Analyse „light“): je Prozess, etwa Auftragsannahme oder
   Lohnabrechnung, die **MTPD** (wie lange darf er höchstens stillstehen?), RTO- und RPO-Ziel,
   Schaden bei Ausfall (Finanzen, Recht, Ansehen, Betrieb, je 1–4), den Notbetrieb ohne IT und die
   Systeme, die er braucht. Liegt die RTO eines Systems über der MTPD eines Prozesses oder wird
   seltener gesichert, als das RPO-Ziel erlaubt, steht das als Widerspruch mit „!“ im Reiter und
   bei den Systemen. Dort lässt sich auch die vorgeschlagene Wiederanlauf-Reihenfolge übernehmen
   (kürzeste MTPD zuerst).
6. **Szenarien**: „Standard-Szenarien einfügen“ legt Ransomware, Stromausfall, Internetausfall und
   Datenverlust mit Sofortmaßnahmen an. Danach an den Kunden anpassen.
7. **Alarmierung**: „Stufen aus Vorlage anlegen“ bringt Störung, Notfall und Krise mit Kriterien,
   „Wer ruft aus“ und Maßnahmen. Je Stufe stellst du die **Alarmierungskette** aus den Kontakten
   zusammen: Reihenfolge, „erreichbar binnen … Minuten“, Hinweis.
8. **Meldepflichten**: zuerst die **Einstufung** des Kunden: NIS2 (nicht betroffen, wichtige oder
   besonders wichtige Einrichtung), KRITIS, das Bundesland für die zuständige Datenschutz-Aufsicht
   und die Cyberversicherung mit Police, Schaden-Hotline und Meldefrist. Die **Meldepflicht-Matrix**
   zeigt, was im Ernstfall gemeldet werden muss: Datenschutz-Aufsicht binnen 72 Stunden
   (Art. 33 DSGVO), Betroffene unverzüglich bei hohem Risiko (Art. 34), bei NIS2-Einrichtungen
   das BSI mit Erstmeldung nach 24 Stunden, Meldung nach 72 Stunden und Abschlussmeldung einen
   Monat später (§ 32 BSIG), die Versicherung laut Police, dazu optional Strafanzeige und Bank.
   Ohne eigene Matrix gilt dieser Standard; „Standard übernehmen und anpassen“ macht ihn für den
   Kunden änderbar.
9. **Übungen**: mindestens einmal im Jahr, als Alarmierungstest, Planspiel, Wiederherstellungstest
   oder Notfallübung, mit Datum, Teilnehmenden, Ergebnis und Maßnahmen als Nachweis. Eine geplante
   Übung lässt sich im **⋯** der Zeile mit **„Als Durchlauf starten …“** in den [Prozessen](app:runbooks) abarbeiten
   (Vorlagen mit „Übung“ im Namen); der Stand des Durchlaufs steht dann an der Übung.
10. **Handbuch**: „Gültig bis“, letzte Prüfung, Aufbewahrungsort der gedruckten Fassung.
11. **Freigeben**: in der Karte „Freigabe“ den Namen des Freigebers beim Kunden und das Datum
   eintragen. Das schreibt den aktuellen Stand als neue Version fest (1.0, 2.0 …) und setzt Version,
   „Freigegeben durch“ und das Prüfdatum. Ändert sich danach etwas, steht beim Kunden
   „geändert seit Freigabe“ mit der Zahl der Änderungen, bis du erneut freigibst. Frühere Fassungen
   bleiben als PDF abrufbar, so ist belegbar, welche Fassung der Kunde wann bekommen hat. Steht
   bei einem älteren Handbuch „übernommen, nicht geprüft“, stammt die Fassung aus der Umstellung auf
   Freigaben (Stand von damals, nie bewusst freigegeben): einmal echt freigeben, erst dann zeigt das
   Kundenportal etwas. Die Nummer zählt dabei weiter (nach „3.2“ kommt „4.0“).

> [!hinweis] Die Meldepflichten sind eine sachliche Orientierung, **keine Rechtsberatung**. Ob
> gemeldet werden muss, entscheidet der Kunde als Verantwortlicher, im Zweifel mit seiner oder
> seinem Datenschutzbeauftragten und Rechtsberatung. Das steht auch auf jeder Ansicht mit Fristen.

Die **Vollständigkeits-Prüfliste** (13 Punkte) zeigt, was noch fehlt, darunter ein
Geschäftsprozess mit MTPD, keine Widersprüche zum Wiederanlauf, die Einstufung, eine
Alarmierungskette für den Notfall und eine Übung in den letzten zwölf Monaten. Dazu gehört, dass die
freigegebene Fassung dem aktuellen Stand entspricht. In der Kundenliste steht je Kunde
„vollständig“ oder „lückenhaft“ mit Prozentwert, der Freigabestatus („! noch nicht freigegeben“, wenn
nie freigegeben wurde) und ob „Gültig bis“ abgelaufen ist oder bald abläuft. Am Handy wird jede Zeile
zu einer Karte; leere Angaben bleiben weg.

Ist in der Dokumentation seit der letzten Übernahme etwas neu oder anders, zeigt der Reiter
Handbuch „N Änderungen in der Dokumentation offen“. Auch bewusst abgewählte Einträge zählen dazu,
bis du sie übernimmst.

# Drucken und übergeben

- **„Ernstfall starten“** (Hauptknopf oben im Kundenkopf): öffnet die Notfallkarte am Bildschirm. Oben stehen die
  Fristen (geltende Meldepflichten, offene Vorfälle) und der Knopf **Vorfall erfassen – Fristen starten**; darunter die
  Anrufliste, deren Nummern du am Telefon antippst. Dort gibt es auch den Knopf **Drucken**: A4 auf eine Seite, oder
  DIN lang doppelseitig (vorne Schritte, hinten Anrufliste). Gedruckt wird immer schwarz auf weiß, nur „Sofort anrufen“
  ist rot; der Fristen-Block erscheint nicht auf dem Papier.
- **„Handbuch drucken“** (unter **Mehr** im Kundenkopf): das ganze Handbuch mit Deckblatt und Inhaltsverzeichnis, mit den
  Kapiteln Alarmierung, Meldepflichten und Fristen, Geschäftsprozesse und Übungen. Es gibt auch
  eine PDF-Fassung zum Ablegen beim Kunden: **Offline-PDF (mit Logos)** im Reiter Handbuch.

Die Karte gehört gut sichtbar neben Server oder Empfang. Was die Karte dem Kunden sagt, steht in
[Die Notfallkarte](kapitel:kunden-notfallkarte).

> [!tipp] Einmal im Jahr prüfen: Stimmen die Nummern, gibt es neue Systeme? „Heute geprüft“ im
> Reiter Handbuch hält das fest. Jede Änderung steht mit altem und neuem Wert im
> Änderungsprotokoll („Details“). Abgelaufene oder bald ablaufende Handbücher und überfällige
> Prüfungen meldet die Übersicht; auf Wunsch kommt einmal im Monat eine Sammelmail
> (Einstellungen → E-Mail, „Notfallhandbücher fällig“). Eine überfällige Jahresübung steht dort
> und unter „Heute“ mit.

# Im Ernstfall

1. **Notfallhandbuch** des Kunden öffnen. Kontakte, Alarmierungskette, Systeme und
   Sofortmaßnahmen stehen dort. Bei einem Sicherheitsvorfall auf einem Gerät mit Agent
   (Ransomware-Verdacht) zuerst auf der Geräteseite unter **Aktionen › „Vorfall melden …“**: das isoliert das Gerät,
   sichert Beweise und legt das kritische Ticket mit Link zu diesem Handbuch an
   ([Sicherheitsvorfall](kapitel:ueberwachen-und-alarmieren)).
2. **Meldefristen im Blick behalten.** Mit dem Vorfall startet die **Fristen-Uhr**: die Karte
   „Meldepflichten und Fristen“ auf der Vorfallseite zeigt je Meldung Frist und Restzeit
   („! offen, noch 20 h“, „✕ überfällig“). Start ist die **Kenntnisnahme**, vorgegeben ist das
   Öffnen des Vorfalls; wusste jemand schon früher davon, den Zeitpunkt über „Ändern …“ vorziehen.
   Die Einschätzung „personenbezogene Daten betroffen?“ und „erheblicher Sicherheitsvorfall?“
   entscheidet, welche Meldungen greifen; solange sie „unklar“ ist, laufen die Fristen vorsichtshalber
   mit. Jede Meldung mit **„Protokollieren …“** festhalten: wer, wann, an wen, Aktenzeichen, oder
   begründet „nicht erforderlich“. Die Fristen stehen auch unter „Heute“ und in der Glocke. Vorfälle
   ohne Agent (Anruf, Phishing-Meldung, verlorenes Notebook) erfasst du direkt im Notfallhandbuch,
   Reiter **Meldepflichten**, „Vorfall erfassen …“. Beim **Abschließen** eines Vorfalls zeigt doku
   noch offene Meldefristen an: entfällt die Pflicht (etwa ein Fehlalarm ohne personenbezogene
   Daten), zuerst einschätzen; sonst „Abschließen, Fristen laufen weiter“ — dann bleiben sie unter
   „Heute“. Ohne offene Fristen verschwindet ein abgeschlossener Vorfall dort. Vorfälle, die schon
   abgeschlossen waren, bevor das Notfallhandbuch sie kannte, zeigen „nicht erfasst“.
3. Im [Service Desk](app:tickets) ein Ticket mit Priorität **kritisch** anlegen, damit alle
   Beteiligten Verlauf und Zeit an einer Stelle haben.
4. Im [Monitoring](app:status) eine **Störungsmeldung** für den Kunden anlegen, wenn er eine
   Statusseite hat. So sieht er den Stand, ohne anzurufen.
5. Wiederanlauf in der Reihenfolge des Handbuchs. Zugangsdaten kommen aus den **Zugängen** der
   Dokumentation.
6. Danach: Handbuch nachziehen (was hat gefehlt?), die Lösung in der Wissensdatenbank festhalten
   und den Vorfall als Übung auswerten (Reiter Übungen, Ergebnis und Maßnahmen).

# Verbindung zur Geräteseite

Steht ein Gerät im Notfallhandbuch als System, zeigt seine Geräteseite in der Dokumentation im Reiter
Dokumentation die Karte **„Notfallplan“** mit Kritikalität und Wiederanlauf-Position. Umgekehrt verlinkt das
Notfallblatt der Dokumentation auf das Notfallhandbuch.
