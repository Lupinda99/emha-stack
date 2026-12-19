---
titel: Kunden
teil: apps
reihenfolge: 1
kurz: Kundenliste mit Sortierung und Massenaktionen, Kundenakte, Ansprechpartner mit Rollen, Abrechnung, Änderungsprotokoll, Import und Export im zentralen Kundenstamm.
---

[Kunden](app:customers) ist der zentrale Kundenstamm. Warum das die Mitte des ganzen Systems ist,
steht unter [So hängt alles zusammen](kapitel:zusammenhaenge).

**Neuen Kunden einrichten** in der Kundenliste öffnet denselben Einstieg in der Dokumentation: ein
Formular für Stammdaten, Ansprechpartner, Standorte, Netzwerk, Zugänge, Geräte und Vertrag, das mit
einem Klick alles in den Apps anlegt (siehe [Einen neuen Kunden aufnehmen](kapitel:neuer-kunde)).
Nur Name und Stammdaten, etwa für einen Interessenten, erfasst du dort über **Nur Stammdaten
anlegen**.

# Kundenliste

Suche über Name, Kurzname, Nummer, Ort, E-Mail, Debitorennummer und Ansprechpartner. Filter nach
Status (aktiv, inaktiv, Interessent), Tag, **Kundengruppe** und **Zuständig** („Mir zugewiesen“, „Ohne
Zuständigen“). Der Status steht immer als Wort in der Liste.

- **Sortieren**: Klick auf die Spaltenköpfe Nummer, Name, Ort oder Geändert, ein zweiter Klick
  dreht die Richtung. Gibt es mehr als eine Seite, wählt man unten die Seite und wie viele Kunden je
  Seite erscheinen. Spalten, die auf der Seite bei keinem Kunden gefüllt sind (etwa Ort oder
  Zuständig), blendet die Liste aus.
- **Handy**: Unter 640 Pixel Breite bleibt die Suche sichtbar, die Filterfelder stecken hinter dem Knopf
  **Filter (n aktiv)** (n zählt, wie viele Filter gesetzt sind).
- **Mehr**: Der Hauptknopf der Liste ist **Neuen Kunden einrichten**; alles Seltene steht im Menü **Mehr**:
  **Import/Export**, **Kundenliste als CSV** (mit dem aktuellen Filter), unter „Verwaltung“ **Kundengruppen
  verwalten**, **Abgleich** (mit „n offene Befunde“, nur mit Recht), **Einstellungen** (nur Administratoren)
  und **Papierkorb**.
- **Gespeicherte Filter**: „Filter speichern“ merkt sich Suche, Filter und Sortierung unter einem
  Namen — nur für Sie, auf jedem Gerät. Über die Auswahl daneben wieder anwenden oder entfernen.
- **Massenaktionen**: Kunden über das Kästchen vorn auswählen (auch seitenübergreifend, das Kästchen
  im Kopf wählt die ganze Seite). Dann **Tag hinzufügen oder entfernen**, **Status setzen**,
  **Zuständigen setzen** oder **in den Papierkorb** legen. Vor dem Ausführen kommt eine Rückfrage,
  jede Änderung steht im Protokoll des jeweiligen Kunden.

# Kundengruppen

Gruppen bündeln Kunden nach einem Merkmal, das ihr selbst festlegt, zum Beispiel **Wartungsvertrag Gold**,
**Region Süd** oder **Ohne Vertrag**. Ein Kunde kann in mehreren Gruppen sein. Anders als Tags haben Gruppen eine feste
Farbe und sind dafür gedacht, in der Dokumentation zu filtern (siehe unten).

- **Gruppen anlegen und pflegen**: in der Kundenliste unter **Mehr › Verwaltung › Kundengruppen verwalten**. Name höchstens 60 Zeichen und je Gruppe
  einmalig (Groß- und Kleinschreibung zählt nicht), dazu eine von fünf Farben. Umbenennen und Umfärben wirkt sofort
  überall, Löschen entfernt nur die Zuordnung, die Kunden bleiben. Dafür brauchst du das Recht „Stammdaten und
  Zusatzfelder bearbeiten“.
- **Kunden zuordnen**: in der Kundenakte unter Stammdaten bei **Kundengruppen** auf „Gruppen ändern“. Die Gruppen stehen
  als Chip mit Namen in der Akte, jede Änderung im Änderungsprotokoll. Beim Zusammenführen zweier Kunden gehen die
  Gruppen der Quelle an das Ziel.
- **Filtern**: in der Kundenliste hier, in der **Dokumentation** in der Kundenliste, im RMM-Reiter **Kunden** und in
  der Geräteliste **Alle Geräte** (Filter **Kundengruppe**, mehrere zugleich möglich: es zählt, wer in mindestens einer
  der gewählten Gruppen ist). Wer welche Kunden sehen darf, ändert sich dadurch nicht, Gruppen sind nur ein Filter.
  Änderungen kommen innerhalb von etwa einer Minute in der Dokumentation an.

# Kundenakte

| Bereich | Inhalt |
|---|---|
| Stammdaten | Name, Kurzname, Status, Branche, Website, E-Mail, Telefon, Anschrift, USt-ID, Zuständig, Logo |
| Ansprechpartner | Funktion, E-Mail, Telefon, Mobil, Notiz; Rollen, Hauptkontakt je Rolle, bevorzugter Kanal, Erreichbarkeit; genau ein Hauptkontakt; Portalzugang |
| Abrechnung | Debitorennummer, DATEV-Debitorenkonto, Zahlungsziel, abweichende Rechnungsanschrift und -E-Mail, lexoffice-/sevDesk-Kontakt |
| Tags | aus der Vorschlagsliste mit Farbe oder frei |
| Zusatzfelder | vom Administrator festgelegte eigene Felder, etwa „Wartungsvertrag“ |
| Notizen | freier Text |
| Fristen | alles, was für diesen Kunden abläuft oder fällig wird, aus allen Apps in einer Tabelle, siehe [Fristen der Kundenakte](kapitel:kundenstamm#fristen-der-kundenakte) |
| Cockpit | je App eine Kachel mit Zahl und Link. Zeilen aus dem RMM (offene Alarme, RMM-Abdeckung, Gesundheitsscore, Grundschutz, einzelne stille Rechner) und die Zahl der Geräte mit offenen Alarmen sieht nur, wer **RMM ansehen** hat; die Kachel „Geräte“ nennt sonst nur, was die Dokumentation selbst weiß („davon 2 mit abgelaufener Garantie“) |
| Kundenportal | Schalter und Zugänge, siehe [Kundenportal einrichten](kapitel:kundenportal-einrichten) |
| Änderungsprotokoll | wer wann was geändert hat, auch aus anderen Apps heraus — je Feld alt → neu, filterbar |

Von der Kundenakte führen Links zur **Dokumentation**, zum **Service Desk** (Tickets dieses Kunden) und zu
**Neues Ticket** für diesen Kunden; du findest sie im Menü **Mehr** der Akte unter „In anderen Apps“. Seltenes wie **Zusammenführen …**, **Deaktivieren** und, im Papierkorb, **Jetzt endgültig löschen** liegt dort unter „Dieser Kunde“ (rot, weil nicht rückgängig zu machen). **Tags ändern** und **Hinzufügen** (Ansprechpartner) stehen nur an ihrer Karte.

# Fristen der Kundenakte

Die Karte **Fristen** in der Kundenakte führt zusammen, was bei diesem Kunden in den nächsten Tagen abläuft.
Sie fragt dieselben Apps wie das Cockpit und zeigt nur, was du dort auch sehen darfst:

| Art | Quelle |
|---|---|
| Vertrag | Service Desk: Verträge mit Ablaufdatum |
| Lizenz, Zugangsdaten, Asset, Microsoft 365, Garantie | Dokumentation: Ablaufdaten, fällige Erneuerungen, Garantieende der Geräte |
| Domain, Zertifikat | Monitoring: Ablauf laut letzter Prüfung |
| Notfallkarte, Notfallhandbuch, Notfallübung | Notfallhandbuch: jährliche Prüfung, „Gültig bis“, jährliche Übung |

Die Tabelle ist nach Fälligkeit sortiert und nennt die **Resttage in Worten**: „in 12 Tagen“, „morgen“, „heute“,
„überfällig seit 3 Tagen“. Kritisches (bis 7 Tage oder überfällig) trägt ein ✕, Warnungen (bis 30 Tage) ein !. Ein
Klick auf den Titel öffnet die Stelle in der jeweiligen App, im selben Tab. Oben wählst du die **Art** und den
**Zeitraum** (30, 90 oder 365 Tage). Zugangsdaten erscheinen nur mit dem Dienst, nie mit Benutzername oder Passwort;
wer „Dokumentation ohne Passwörter“ hat, sieht sie gar nicht. Antwortet eine App nicht, steht sie in Worten unter
der Tabelle („nicht erreichbar — die Liste ist nicht vollständig“), nie als stille Leere.

Die Kachel **Fristen ≤ 30 Tage** im Überblick der Kundenakte zählt alles, was in den nächsten 30 Tagen fällig oder
schon überfällig ist. Dieselbe Kachel steht auf dem Dashboard und zählt über alle Kunden (mit gewähltem Kunden nur
dessen Fristen).

# Ansprechpartner

Jeder Ansprechpartner kann eine oder mehrere **Rollen** haben: Entscheider, Technik, Buchhaltung,
Notfall. Je Kunde und Rolle gibt es genau einen **Hauptkontakt** — wer „Hauptkontakt für Technik“
bekommt, nimmt ihn dem bisherigen ab (steht im Protokoll). Dazu **bevorzugter Kanal** (E-Mail,
Telefon, Mobil, Teams, Kundenportal) und **Erreichbarkeit** als freier Text, etwa „Mo–Fr 8–12 Uhr“.

Im Zeilenmenü eines Ansprechpartners (Knopf „⋯“):

- **Zusammenführen mit …**: zwei Einträge derselben Person beim selben Kunden zu einem machen. Die
  Vorschau zeigt, welche leeren Felder gefüllt werden und welche Werte abweichen (das Ziel behält
  seine; die verworfenen Werte stehen im Protokoll des Ziels). Der Portalzugang wird der **engere**
  der beiden. Der zweite Eintrag kommt in den Papierkorb und wird nach der Frist anonymisiert;
  Tickets, die auf ihn zeigen, landen beim Ziel.
- **Datenauskunft (DSGVO) herunterladen** (Recht „Datenauskunft erstellen“, ab Werk nur
  Administration): eine Datei mit allem, was zu dieser Person gespeichert
  ist — Kontaktdaten, Protokolleinträge, Portal-Aktivität (mit Portal-Recht) und die Tickets, in
  denen sie als Ansprechpartner, Melder oder mit einer Portal-Antwort vorkommt. Die Auskunft selbst
  steht im Protokoll.
- **Entfernen**: siehe [Papierkorb und Löschen](kapitel:papierkorb-und-loeschen) — der
  Ansprechpartner kommt in den Papierkorb und wird nach der Frist anonymisiert.

Doppelte Ansprechpartner (gleiche E-Mail-Adresse oder gleiche Telefonnummer, auch bei verschiedenen
Kunden) meldet der **Abgleich** (Mehr › Verwaltung › Abgleich) als Vorschlag. Je Befund steht ein Knopf
in der Zeile (**Zusammenführen** bzw. die erste passende Möglichkeit), die übrigen Wege und **Ignorieren**
(immer zuletzt) im **⋯**. Beim selben Kunden führt „Zusammenführen …“ direkt in
die Vorschau; bei verschiedenen Kunden bleibt es ein Hinweis.

# Abrechnung

Die Karte **Abrechnung** hält, was der Service Desk beim Abrechnen braucht:
Debitorennummer (je Kunde eindeutig), DATEV-Debitorenkonto, Zahlungsziel in Tagen, eine
abweichende Rechnungsanschrift und Rechnungs-E-Mail sowie die Kontakt-Kennung in lexoffice oder
sevDesk. Beim **Festschreiben** eines Abrechnungslaufs übernimmt der Service Desk diese Angaben in
den Beleg: der DATEV-Export bucht auf das DATEV-Konto bzw. die Debitorennummer statt auf die
Kundennummer, die Übertragung nach lexoffice/sevDesk nimmt die hinterlegte Kontakt-Kennung ohne
Suche, und das Zahlungsziel des Kunden gilt vor dem der Vorlage. Siehe
[Abrechnung](kapitel:abrechnung).

Debitorennummer und DATEV-Debitorenkonto müssen eindeutig sein — auch gegenüber den Kundennummern
anderer Kunden und den Nummern endgültig gelöschter Kunden (10 Jahre Aufbewahrung). Doppelte
Debitoren aus älteren Daten erscheinen im **Abgleich** als „Debitor doppelt vergeben“.

Der **Steuerfall** legt fest, wie der Service Desk die Umsatzsteuer rechnet: **Inland** (19 % bzw.
7 % nach Vertrag), **EU-Ausland, Reverse Charge** (0 %, nur mit der USt-ID eines anderen EU-Staats
in den Stammdaten) oder **Drittland** (0 %, nicht steuerbar).

Ändern darf die Karte, wer das Recht „Abrechnungsstamm bearbeiten“ hat (Rollenvorlage
„Buchhaltung“, sonst Administration).

# Automatik

Die Karte **Automatik** sagt, was Störungen und Alarme bei diesem Kunden selbst tun. Beide
Schalter stehen zunächst auf **an**, der Zustand steht immer als Wort daneben („✓ an“ bzw. „– aus“):

- **Automatische Vorgänge aus Störungen und Alarmen**: Störungen aus dem [Monitoring](app:status)
  und Alarme aus dem RMM der [Dokumentation](app:doku) legen ein Ticket im
  [Service Desk](app:tickets) an.
- **Automatisch schließen bei Entwarnung**: Erholen sich alle Alarme eines Alarm-Tickets, löst der
  Service Desk das Ticket selbst. „Zustand unbekannt“ (Gerät meldet sich nicht) zählt nie als
  Entwarnung.

Das gilt für jeden Monitor und jeden Check dieses Kunden, der auf **Kundenvorgabe** steht. Einzelne
Monitore und Checks lassen sich davon abweichend auf **immer** oder **nie** stellen — etwa die
Datensicherung auf „immer“, auch wenn der Kunde sonst keine automatischen Tickets möchte. Mehr dazu
in [Überwachen und alarmieren](kapitel:ueberwachen-und-alarmieren). Eine Änderung wirkt nach
spätestens einer Minute; sie steht im Änderungsprotokoll unter „Automatik“. Ändern darf, wer das
Recht „Kunden bearbeiten“ hat.

# Einrichtung

In der Kundenakte steht unter den Ansprechpartnern die Karte **Einrichtung**: der Ablauf „Kunde
einrichten“ in neun Schritten. Zugeklappt ist sie eine einzige Zeile: eine Fortschrittsanzeige
(„3 von 9 Schritten erledigt“), was als Pflicht noch fehlt, und der Knopf **Einrichtung fortsetzen**.
Der klappt die neun Schritte auf (und wieder zu mit **Schritte ausblenden**). Jeder Schritt zeigt
seinen Zustand als Zeichen und Wort (✓ erledigt, ○ offen, → übersprungen), wer ihn wann erledigt hat
und **einen** sichtbaren Knopf (**Ausführen** oder **Öffnen**); alles Seltenere — **Prüfen**,
**Abhaken**, **Überspringen**, **Wieder öffnen** — liegt im **⋯** der Zeile. Sind alle Schritte
erledigt, bleibt nur „✓ Einrichtung abgeschlossen“ mit **Schritte anzeigen**.

Die Karte **Einrichtung** ist die **eine** Checkliste für „Kunde fertig eingerichtet“. Nacharbeit aus **Neuen
Kunden einrichten** verweist hierher, und der **Reifegrad** in der Dokumentation misst nur, wie gut ein Kunde
dokumentiert ist, nicht, ob er eingerichtet ist.

| Schritt | Pflicht | Was passiert |
|---|---|---|
| Stammdaten vollständig | ja | Geprüft: Name, Straße, PLZ, Ort und E-Mail oder Telefon. |
| Ansprechpartner mit E-Mail | ja | Geprüft: mindestens ein Ansprechpartner mit E-Mail-Adresse. |
| Kunde in der IT-Dokumentation | ja | Geprüft: doku übernimmt neue Kunden beim nächsten Abgleich (wenige Minuten). |
| Vertrag aus Vorlage „Standard“ | ja, überspringbar | **Öffnen** führt in die Verträge im Service Desk; erledigt, sobald dort ein Vertrag des Kunden steht. |
| Kundenportal und Einladung | nein | **Ausführen** schaltet das Portal ein und lädt den Hauptkontakt ein (Recht „Kundenportal freischalten“). |
| Domain- und Website-Überwachung | nein | **Ausführen** legt im Monitoring Domain-Ablauf und Zertifikat für die Domain aus „Website“ an (nur Administratoren). |
| Wissensbereich | nein | **Öffnen** startet in Wissen einen neuen Eintrag mit dem Kunden; der Bereich entsteht mit dem ersten Eintrag. |
| Notfallkarte aus Vorlage | nein | **Öffnen** führt ins Notfallhandbuch; erledigt, sobald es begonnen ist. |
| Agent installieren | nein | **Öffnen** führt in der Dokumentation zu **Agent installieren**; dort die Installationsdatei des Standorts (Registrierungsprofil, 30 Tage gültig) erzeugen und hier im **⋯** **Abhaken**. |

Jeder Schritt lässt sich gefahrlos wiederholen: zweimal **Ausführen** legt nichts doppelt an und
lädt nicht zweimal ein. Beim Öffnen der Akte und mit **Alle prüfen** (in der aufgeklappten Liste) fragt die Karte die anderen
Apps, was dort schon steht. Wer einen Schritt überspringt (im **⋯**), kann einen Grund angeben; er steht im
Änderungsprotokoll. Sind alle Pflichtschritte erledigt, zeigt die Karte „✓ Einrichtung
abgeschlossen“ und meldet das einmal als Ereignis in der Zeitleiste. Einrichten darf, wer „Kunden
bearbeiten“ hat.

Wurde der Kunde mit **Neuen Kunden einrichten** angelegt, zeigt die Karte beim Öffnen der Akte
Stammdaten (wenn Anschrift und E-Mail oder Telefon eingetragen waren), Ansprechpartner,
IT-Dokumentation und, falls gewählt, den Vertrag schon als ✓. Hat der Starter ein
Agent-Paket erzeugt, hakst du **Agent installieren** hier im **⋯** ab.

# Abbau und Export-Paket

Unten in der Kundenakte (nur für Administratoren) steht **Abbau und Export-Paket**. **Export-Paket
erstellen** holt die Daten dieses Kunden aus allen Apps und packt sie in ein ZIP:

- je App ein Ordner: Tickets mit Kommentaren, Zeiten, Verträgen, Angeboten (JSON und CSV) und
  Einsatzprotokollen (PDF); IT-Dokumentation und Schränke (PDF, **ohne Passwörter**); Wissenseinträge
  (Markdown mit Anhängen); Runbook-Durchläufe; Notfallhandbuch (JSON und PDF); aktive Freigaben (nur
  die Liste); Monitore mit 90 Tagen Verlauf;
- `kundenstamm/` mit Stammdaten, Ansprechpartnern und Änderungsprotokoll;
- `manifest.json` mit Zeitpunkt, Versionen, Zustand je App und einer Prüfsumme je Datei, dazu
  `LIESMICH.txt`.

Zugangsdaten im Klartext (etwa „Passwort: …“ in einem Ticket oder Anmeldedaten und Token in der
Adresse eines Monitors) stehen im Paket als „[entfernt]“,
interne Kommentare fehlen. Antwortet eine App nicht, entsteht das Paket trotzdem; die Liste zeigt
je App ✓ enthalten, – keine Daten oder ✕ fehlt mit Grund. Ein Paket ist **24 Stunden** abrufbar,
danach wird es gelöscht; höchstens drei Pakete je Kunde und Stunde. Erstellung und jeder Download
stehen im Änderungsprotokoll. Passwörter übergibt ihr weiter mit „Alles exportieren“ in der
Dokumentation (eigenes Recht) oder per Übergabeprotokoll. Die übrigen Abbau-Schritte führt die
Dokumentation, siehe [Papierkorb und Löschen](kapitel:papierkorb-und-loeschen).

# Änderungsprotokoll

Jede Änderung steht mit Zeitpunkt, Person und Herkunft (auch aus anderen Apps) im Protokoll unten in
der Kundenakte. Ein Klick auf „… Felder: alt → neu“ zeigt je Feld den alten und den neuen Wert.
Filter nach **Bereich** (Stammdaten, Ansprechpartner, Abrechnung, Weitere Angaben, Kundenportal,
Automatik, Sonstiges), nach **Ansprechpartner** und Suche im Text. Wird ein Ansprechpartner anonymisiert oder
ein Kunde endgültig gelöscht, verschwinden seine Werte auch aus dem Protokoll.

# Wer darf was

Ansehen darf jeder. Anlegen, Bearbeiten, Ansprechpartner pflegen, neue Tags, Portal-Zugänge,
Import, Deaktivieren und Zusammenführen sind einzelne Rechte in den Rollen. Massenaktionen brauchen
dieselben Rechte wie die Einzelaktion. Eigene Rechte haben der Export der Ansprechpartner
(Vorlagen „Techniker“ und „Buchhaltung“), der Abrechnungsstamm (Vorlage „Buchhaltung“) und die
Datenauskunft (nur Administration, bis ein Admin sie einer Rolle gibt). Endgültiges Löschen, sofortiges Anonymisieren,
Abgleich und die Einstellungen des Kundenstamms bleiben Administratoren vorbehalten.

# Import und Export

- **Import** (über **Mehr › Import/Export**, nur mit Recht): Vorlage herunterladen, ausfüllen, erst **„Prüfen (nichts
  schreiben)“**, dann **„Importieren“**. Pflicht ist nur die Spalte `Name`. Kunden, die es schon
  gibt, werden übersprungen und gemeldet, nie überschrieben.
- **Export**: CSV mit Semikolon, direkt in Excel lesbar. Die Filter der Liste wirken mit.
- **Ansprechpartner** (Karte „Ansprechpartner (CSV)“ unter Import/Export): Zuordnung über die
  Spalte `Kundennummer` (sonst `Kunde` = Name). Erst **„Vorschau“** — sie zeigt je Zeile „neu“,
  „ergänzen“, „übersprungen“ oder „Fehler“ samt Hinweisen —, dann **„Importieren“**. Doppelte
  erkennt der Import an der E-Mail-Adresse, ohne Adresse am Namen. Modus **„nur neue anlegen“**
  lässt vorhandene in Ruhe; **„ergänzen“** füllt bei vorhandenen nur **leere** Felder und fehlende
  Rollen — ein abweichender Wert wird nie überschrieben, sondern in der Vorschau genannt. Der
  Portalzugang kommt nie aus einer Datei. Export aller Ansprechpartner (auch fürs Telefonbuch)
  daneben, er steht im Protokoll.

# Zusammenführen

Wurde ein Kunde doppelt angelegt, führt jemand mit dem Recht dazu die beiden zusammen. Das **Ziel** behält
seine Nummer. Ansprechpartner, Tags, Notizen und leere Stammdaten wandern hinüber, und alle Apps
hängen ihre Daten auf das Ziel um. Die Vorschau zeigt vorher, was passiert. Ansprechpartner mit
Portalzugang verlieren ihn dabei (die Vorschau nennt sie). Der Abrechnungsstamm der Quelle füllt
nur leere Felder des Ziels. Rückgängig machen geht nicht.

Konten mit beschränktem Kundenkreis sehen im Verlauf und in den Notizen eines Kunden, in den ein Kunde außerhalb
ihres Kreises zusammengeführt wurde, „ein anderer Kunde“ statt Name und Nummer der Quelle.

# Einstellungen

Nummernkreis (Vorgabe `K-`), Papierkorb-Frist, Tag-Vorschläge mit Farbe und Zusatzfelder pflegt ein
Administrator zentral unter [Einstellungen](app:settings) → Apps → Kundenstamm. Aus der Kundenliste
führt **Mehr › Verwaltung › Einstellungen** direkt dorthin.
