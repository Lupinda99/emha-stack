---
titel: Papierkorb und Löschen
teil: verwaltung
reihenfolge: 4
zielgruppe: admin
kurz: Was beim Deaktivieren, Wiederherstellen, Zusammenführen und endgültigen Löschen eines Kunden in allen Apps passiert — und was mit entfernten Ansprechpartnern.
---

Weil alle Apps am Kundenstamm hängen, wirkt Löschen **überall**. Deshalb gibt es zwei Stufen.

# Vorher: Kunde kündigt

Kündigt ein Kunde, öffne in der Dokumentation im Kopf der Kundenseite im Mehr-Menü **„Kunde abbauen
(Kündigung)“**. Die Seite ist eine Checkliste mit Haken und Notiz je Schritt:

1. **Export-Paket** — in der Kundenakte unter „Abbau und Export-Paket“ ein Paket mit den Daten
   aus allen Apps erstellen (siehe [Kunden](kapitel:kundenstamm)). Ein Paket jünger als 7 Tage
   hakt den Schritt hier von selbst ab; der Link „Export-Paket in der Kundenakte“ führt direkt
   hin. Die IT-Dokumentation **mit** Passwörtern gibt es weiter als ZIP über den Knopf daneben.
2. **Übergabe** — Kennwörter, LAPS- und BitLocker-Werte übergebt ihr von Hand mit Protokoll.
3. **Abrechnung** — die Seite nennt, wie viele Geräte sich diesen Monat gemeldet haben;
   abgerechnet wird im Service Desk.
4. **Agenten entfernen** — nach Eintippen des Kundennamens für alle aktiven Geräte die
   Fernsteuerung entfernen und — ab Agent-Version 2.7 — den Agenten selbst deinstallieren. Ältere
   Agenten bekommen nach dem Papierkorb nur noch Absagen und müssen am Gerät deinstalliert werden.
5. **Registrierungs-Profile widerrufen** — damit sich kein neues Gerät mehr anmeldet.
6. **Papierkorb** — erst jetzt, siehe Stufe 1.

Sind alle sechs Schritte erledigt, zeigt die Seite „Checkliste vollständig — Abbau abgeschlossen“
und meldet das einmal als Ereignis an die Zeitleiste der Kundenakte.

# Stufe 1: Papierkorb

In der Kundenakte legt **Mehr › Dieser Kunde › Deaktivieren** (eigenes Recht, mit Rückfrage) den Kunden in den Papierkorb.

- Er verschwindet aus allen Listen, Auswahlfeldern, Kennzahlen, Alarmen und öffentlichen Seiten.
- **Alle Daten bleiben erhalten**: Tickets, Dokumentation, Verträge, Messwerte, Notfallhandbuch.
- Unter „Inaktive anzeigen“ tauchen solche Kunden in den Apps mit dem Wort „im Papierkorb“ auf.
- **Wiederherstellen** geht unter **Mehr › Papierkorb** von [Kunden](app:customers): im **⋯** der
  Zeile. Danach ist in allen Apps wieder alles da.
- Der Papierkorb zeigt zuerst, was sich wiederherstellen lässt, mit dem Termin „wird endgültig gelöscht
  am …“. Kunden, die schon endgültig gelöscht sind, stehen darunter eingeklappt als **Nachweis**
  („Endgültig gelöscht — nur noch als Nachweis“), mit ✕ und Datum.

# Stufe 2: Endgültig löschen

Nach Ablauf der **Papierkorb-Frist** (Vorgabe 30 Tage, in den Einstellungen 7 bis 365 Tage)
löscht der Kundenstamm den Kunden endgültig. Ein Administrator kann das im Papierkorb auch sofort
auslösen: im **⋯** der Zeile als letzter, roter Eintrag **„Endgültig löschen …“** (mit Rückfrage), bei
geöffneter Kundenakte unter **Mehr › Dieser Kunde › Jetzt endgültig löschen**.

> [!gefahr] Endgültig heißt: **Jede App entfernt alle Daten dieses Kunden** — Tickets,
> Zeiteinträge, Verträge, Dokumentation mit Zugängen, Geräte, Messwerte, Notfallhandbuch,
> Durchläufe, Statusseiten. Das lässt sich nicht rückgängig machen. Nur das Backup hilft dann noch.

Im Kundenstamm bleiben nur Name, Kundennummer und Debitorennummer als Merker stehen, etwa weil die
Nummer auf alten Rechnungen steht. Ansprechpartner werden gelöscht, der Name ist danach wieder frei.
Auch aus dem Änderungsprotokoll verschwinden die alten Werte und die Namen der Ansprechpartner.

**Vor dem endgültigen Löschen prüfen:** Brauchen wir Leistungsnachweise oder die Dokumentation noch
(Aufbewahrungsfristen, Übergabe an einen Nachfolger)? Dann vorher exportieren: Leistungsnachweis
als PDF und CSV, die Dokumentation über „Alles exportieren“.

# Zusammenführen

Dubletten werden zusammengeführt statt gelöscht. Das Ziel behält seine Nummer, alles andere wandert
hinüber, und jede App hängt ihre Daten auf das Ziel um. Der zusammengeführte Kunde bleibt als
Verweis stehen und wird nie endgültig gelöscht. Auch das lässt sich nicht rückgängig machen.

# Ansprechpartner

Ein Ansprechpartner, der in der Kundenakte **entfernt** wird (**⋯** der Zeile › **Entfernen**), kommt in
den Papierkorb — unter **Mehr › Papierkorb** von [Kunden](app:customers) steht er im Abschnitt
„Ansprechpartner“ mit dem Termin der Anonymisierung. Portalzugang und Hauptkontakt-Merker entfallen sofort, seine Portal-Sitzungen enden.

- **Wiederherstellen** (im **⋯** der Zeile) geht bis zum Ablauf der Frist (dieselbe Papierkorb-Frist wie bei Kunden).
  Portalzugang und Hauptkontakt vergibt danach ein Mensch neu.
- Nach der Frist wird er **anonymisiert** statt gelöscht: Name wird „Ehemaliger Kontakt“, E-Mail,
  Telefon, Mobil, Notiz, Rollen und Erreichbarkeit werden geleert — auch im Änderungsprotokoll. Die
  Zeile selbst bleibt, damit Tickets und Portal-Antworten, die auf ihn zeigen, „Ehemaliger Kontakt“
  anzeigen statt ins Leere zu laufen.
- Ein Administrator kann im **⋯** der Zeile **„Jetzt anonymisieren …“** wählen (roter Eintrag, etwa bei
  einem Löschersuchen der Person). Das ist endgültig.

Die **Datenauskunft** zu einer Person (Zeilenmenü des Ansprechpartners) gibt es bis zur
Anonymisierung.

Mit der Anonymisierung verschwindet der Name auch im **Service Desk**: als Melder, als Verfasser
seiner Portal- und Mail-Antworten, im Kommentar seiner Bewertung (die Note bleibt) und im Verlauf
steht dann „Ehemaliger Kontakt“. Ist der Service Desk gerade nicht erreichbar, wird das beim
nächsten täglichen Aufräumen nachgeholt.

> [!hinweis] Was in Tickets selbst steht — Betreff, Beschreibung, Antworten mit Namen im Text —
> ändert die Anonymisierung nicht. Das bleibt Sache des Service Desk. Abrechnungsläufe behalten
> ihren Stand (Aufbewahrung).

# Einzelne Datensätze

| Wo | Was beim Löschen passiert |
|---|---|
| Dokumentation | Jeder Datensatz (Gerät, Zugang, Lizenz, Dokument …) liegt 30 Tage im Papierkorb der Dokumentation. Auch Standorte mit Netzwerkdaten und WLANs, Schränke mit ihren Geräten und Verbindungen sowie beim Zusammenführen doppelter Geräte die entfernten Einträge. Wer löschen oder zusammenführen darf, regelt das Recht „Einträge in den Papierkorb legen“. |
| Service Desk | Erledigtes wird geschlossen, nicht gelöscht. Fehlerhafte Tickets (Spam, Dubletten, Tests) legen Administratoren über **Aktionen → In den Papierkorb**; von dort lassen sie sich wiederherstellen oder endgültig löschen (samt Anhängen). Tickets mit Zeiten, Material oder Einsatzprotokollen lassen sich nicht löschen. Zeitbuchungen löscht nur, wer sie angelegt hat, oder ein Administrator, mit Eintrag im Verlauf. |
| Wissen | Einträge löscht nur, wer sie angelegt hat, oder ein Administrator. Das ist endgültig. |
| Runbooks | Durchläufe löschen nur Administratoren, weil der Nachweis mitgeht. |
| Dateiversand | Gelöschte Freigaben liegen im Papierkorb der App, abgelaufene werden regelmäßig entfernt. |
