---
titel: Kunden dokumentieren
teil: ablaeufe
reihenfolge: 3
kurz: Die Kundenseite mit ihren Reitern, verschlüsselte Zugänge, Gerätetabelle und Geräteseite, Schränke, Netzwerkplan, Fristen und Export.
---

Die [Dokumentation](app:doku) ist das Gedächtnis zu jedem Kunden: was steht wo, wie ist es
verbunden, wie kommt man drauf. Die Kundenliste ist eine Tabelle: je Kunde Kundennummer,
Doku-Stand (in Worten: „gut gepflegt“, „brauchbar“, „lückenhaft“), Geräte (wie viele, davon wie viele Agenten offline; ohne Agent steht „kein Agent“), offene Alarme und letzte Änderung; bald ablaufende
Lizenzen und offene Vorschläge stehen klein unter dem Namen. Standardmäßig stehen die dringenden
Kunden oben (Alarme und nicht erreichbare Agenten zuerst); ein Klick auf einen Spaltenkopf oder
die Auswahl „Sortierung" ordnet anders. Die ganze Zeile öffnet den Überblick des Kunden.

Ein neuer Kunde entsteht über **Neuen Kunden einrichten** auf der Startseite: ein Formular, das
Standorte, Netzwerk, Zugänge, Schränke und Geräte gleich mit abfragt (siehe
[Einen neuen Kunden aufnehmen](kapitel:neuer-kunde)). Gibt es einen Kunden im Kundenstamm, der hier
noch keine Dokumentation hat, öffnet **Mehr → Kunde anbinden** dasselbe Formular und übernimmt ihn.

# Die Kundenseite

Die Kundenseite nutzt die volle Bildschirmbreite. Im **Kopf** stehen der Name des Kunden mit
Kundennummer, der **Stern** (macht den Kunden zum Favoriten, siehe
[Seitenleiste](kapitel:anmelden-und-bedienen#seitenleiste-in-der-dokumentation)) und **Verknüpft: …** (was in anderen
Apps zu diesem Kunden gehört); im Überblick steht darunter die Notiz zum Kunden. Rechts im Kopf:

- **Der Hauptknopf gehört zum offenen Reiter**: **Gerät anlegen**, **Zugang anlegen**, **Schrank anlegen**, **Dokument
  anlegen** … Im Überblick steht dort **Bearbeiten** (Stammdaten des Kunden).
- **Mehr**: oben die Werkzeuge des offenen Reiters (bei Geräten zum Beispiel Agent installieren, Importieren und Aufräumen),
  darunter alles, was für den ganzen Kunden gilt: **RMM für diesen Kunden** (mit dem Recht „RMM ansehen“, siehe
  [RMM](kapitel:ueberwachen-und-alarmieren#rmm-lagebild-geraete-und-richtlinien)), Kunde bearbeiten, Daten importieren, Alles
  exportieren, Änderungsverlauf, Papierkorb, Notfallblatt, der Sprung in die Kundenakte, **Neues Ticket** sowie Kunde abbauen (Kündigung)
  und Kunde löschen (nur Administratoren).

Darunter stehen die Reiter in einer Reihe:

| Reiter | Inhalt |
|---|---|
| Überblick | Netzwerk, Schränke, Geräte und Dokumentation in drei Spalten (siehe unten) |
| Geräte | die Gerätetabelle des Kunden, die Zahl am Reiter zählt die Geräte (siehe [Geräte und Geräteseite](kapitel:kunden-dokumentieren#geraete-und-geraeteseite)) |
| Zugänge | die Zugangsdaten des Kunden in einer Liste, Zugangsdaten und Provider zusammen (siehe [Passwörter und Zugänge](kapitel:kunden-dokumentieren#passwoerter-und-zugaenge)) |
| Netzwerk | Internetanschluss und Adressen je Standort, IP-Plan, VLANs, Netzwerkplan, Verbindungen |
| Standorte & Schränke | Standorte anlegen und bearbeiten, Räume, Schränke |
| Benutzer | Mitarbeiter des Kunden, mit On-/Offboarding-Checkliste |
| Microsoft 365 | Konten und Lizenzen aus dem Tenant des Kunden (siehe [Microsoft 365 abgleichen](kapitel:kunden-dokumentieren#microsoft-365-abgleichen)) |
| Lizenzen | Lizenzen mit Ablaufdatum |
| Assets | Verträge, Dienste und andere frei definierbare Datensätze |
| Dokumente | Fließtext wie Netzwerkübersicht, Backup-Konzept, Notizen |
| Aktivitäten | was bei diesem Kunden zuletzt geschah |
| Alarme | die Alarme dieses Kunden: Offen · Vorfälle · Erledigt; die Zahl zählt die offenen |
| RMM ▾ | **Patching** (die Windows-Updates je Gerät) und **Software** (die Programme auf den Geräten, mit dem Recht „Software-Bestand ansehen“) |
| Tickets | öffnet den Service Desk mit den Tickets dieses Kunden |

- **Es steht nur da, was es gibt**: Hat kein Gerät des Kunden einen Agenten, fehlen Patching und Software, und **Alarme**
  erscheint nur, solange ein Alarm offen ist. Ohne das Recht „RMM ansehen“ fehlen Aktivitäten, Alarme, Patching und Software.
- Passen nicht alle Reiter in die Breite, stehen die selteneren unter **Weitere ▾**. Am Handy wischst du die Reihe.
- Aktivitäten, Alarme, Patching und Software zeigen dieselben Listen wie im RMM-Lagebild, nur für diesen einen Kunden
  (Beschreibung unter [RMM](kapitel:ueberwachen-und-alarmieren#rmm-lagebild-geraete-und-richtlinien)).
- Bis Dezember 2026 lagen Netzwerk, Schränke, Benutzer, Lizenzen und Dokumente in einer zweiten Reihe unter „IT-Doku“. Alte
  Lesezeichen führen weiter an die richtige Stelle.

## Der Überblick

Der Überblick hat drei Spalten, die einzeln scrollen. Er richtet sich danach, ob es Geräte mit Agent gibt.

**Kunde ohne Agent** (reine Dokumentation):

- **Links, Netzwerk**: öffentliche IP, Netz, DHCP-Bereich, DNS, Gateway, Domäne, Telefonanlage und so weiter, jede Adresse mit
  **Kopieren**. Leere Felder stehen gesammelt als „Fehlt noch: …“ darunter, **Ergänzen** öffnet gleich das Formular. Hat der
  Kunde mehrere Standorte, wählst du oben in der Karte den Standort. Darunter **Standorte & Schränke**: Anschrift und
  Zugangshinweis, je Standort die Zahl der Geräte und WLANs, jeder Schrank mit seiner Belegung als Balken und Zahl; ein Klick
  öffnet den Schrank, **nebeneinander** alle Schränke eines Raums. **Importieren** lädt Geräte gleich an diesen Standort.
- **Mitte, Geräte**: alle Geräte mit Suchfeld, Server und Netzwerkgeräte zuerst, Patchfelder und Fachböden zuletzt. **Tabelle**
  führt in die Gerätetabelle.
- **Rechts**: **Dokumentation**, **Läuft ab** (Lizenzen, Assets, Zugänge, Garantien und Microsoft 365 in den nächsten 90 Tagen), **Letzte
  Änderungen**, **Geräte nach Typ** und, mit dem Recht dazu, der Hinweis auf den Agenten.

**Kunde mit Agent**:

- **Links, Geräte**: die schlimmsten zuerst. Jede Zeile nennt Typ und Betriebssystem, den Zustand (mit Zeichen und Wort) und den
  ersten Befund oder die Verbindung; ein Klick öffnet die Geräteseite.
- **Mitte, Zustand**: **Geräte-Betriebszustand**, Gesundheitsscore und **Gerätegesundheit** dieses Kunden, aufgebaut wie im
  RMM-Lagebild; jede Zahl führt in die passend gefilterte Gerätetabelle des Kunden. Darunter **Geräte nach Typ**.
- **Rechts**: **Netzwerk**, **Standorte & Schränke**, **Dokumentation**, **Läuft ab**, **Letzte Änderungen** und die
  **Ausgeführten Aktionen** der letzten 7 Tage (jede Zahl führt in die Liste).

Die Karte **Dokumentation** zeigt oben den **Doku-Reifegrad**: höchstens drei Lücken stehen offen da („○ offen“), jede führt zu
dem Bereich, der sie schließt; „Alle … Prüfungen anzeigen“ klappt die volle Prüfliste auf. Geräte, die nur im Schrank stehen,
zählen als Geräte mit; für Standort und IP-Adresse müssen sie erst als Gerät übernommen werden, das sagt der Hinweis der Prüfung.
Darunter stehen die Zahlen zu Geräten, erkannten Änderungen (Vorschläge des Agenten), Benutzern, MFA, Lizenzen und Abläufen in
90 Tagen, jede mit Link. Jede Zahl führt auf eine Liste mit genau so vielen Einträgen oder nennt daneben ihre Einheit: **Geräte**
ist die Länge der Geräteliste (dokumentierte Geräte, dazu Geräte nur im Schrank und Agenten ohne Gerät, einzeln aufgeführt); bei
**Erkannten Änderungen** öffnet die Zahl die Geräteliste, gefiltert auf die Geräte mit offenen Vorschlägen (ein Gerät kann
mehrere haben, der Zusatz nennt beide Zahlen).

**Letzte Änderungen** fasst zusammen, was zusammengehört: Steckst du an einem Tag acht Kabel um, steht dort ein Eintrag „8 Kabel:
6 gesteckt, 2 getrennt“, ein Import mit dreißig Geräten ebenso. Ein Klick klappt die einzelnen Einträge auf. Bei Kabeln stehen
beide Anschlüsse und der Schrank dabei („Kabel gesteckt: Patchfeld A Port 7 ↔ Switch Port 21“, seit Dezember 2026; ältere
Einträge nennen nur die Geräte).

Öffnest du ohne das Recht „RMM ansehen“ eine RMM-Seite von Hand (etwa über ein Lesezeichen), steht dort der Titel der Seite und
**Kein Zugriff** mit dem fehlenden Recht — ohne Reiter, ohne Navigation und ohne dass die Seite etwas abfragt.

## Für alle Datensätze gleich

Für alle Datensätze gilt dasselbe: Tags, Datei-Anhänge, Verknüpfungen mit anderen Datensätzen,
Änderungsverlauf und Papierkorb. Ein gelöschter Datensatz liegt 30 Tage im Papierkorb, bevor er
endgültig verschwindet. Das gilt auch für Standorte (mit Netzwerkdaten und WLANs samt
Passwörtern), einzelne WLANs, Schränke, Schrankgeräte und getrennte Verbindungen. Zurückholen: beim Kunden
**Mehr › Papierkorb**, auf jedem Reiter. Ein WLAN, dessen Standort selbst im Papierkorb liegt, kommt erst nach
dem Standort zurück; der Papierkorb sagt dann, was zuerst dran ist.

**Doppelte Geräte zusammenführen** (Kunde › Geräte › Mehr → Doppel-Einträge finden): der behaltene Eintrag übernimmt
fehlende Felder, Verknüpfungen, Dokumente, Anhänge, Tags und einen RMM-Agenten der anderen. Die
anderen Einträge liegen danach im Papierkorb. Alte Links auf ihre Geräteseite (etwa aus einem
Ticket) führen automatisch zum behaltenen Gerät. Haben zwei Geräte je einen eigenen Agenten, lässt
sich die Gruppe erst nach dem Trennen eines Agenten zusammenführen.

# Passwörter und Zugänge

Passwörter in den Zugängen werden **verschlüsselt** gespeichert. Angezeigt werden sie maskiert, das
Auge deckt sie auf, der Knopf daneben kopiert. Ein aufgedecktes Passwort wird nach 30 Sekunden und
beim Wechsel in einen anderen Tab wieder verdeckt.

- Wer Passwörter sehen und ändern darf, legt die Rolle fest. Ohne das Recht bleibt das Feld
  verdeckt.
- Das Passwort wird erst beim Klick auf das Auge oder auf Kopieren geladen, jedes Mal einzeln.
  Im Änderungsverlauf steht dann, wer welches Passwort wann aufgedeckt oder kopiert hat. Das gilt
  für Zugänge, Geräte, Benutzer, Lizenzen, WLANs und das Domänen-Admin-Passwort.
- Beim **Bearbeiten** bleibt das Passwortfeld leer. Lässt du es leer, bleibt das gespeicherte
  Passwort. Mit dem Auge lädst du es ins Feld, wenn du es ändern willst.
- **Frühere Passwörter**: Wird ein Passwort geändert, bleibt die alte Fassung verschlüsselt
  erhalten (die letzten 10). Du findest sie im Bearbeiten-Dialog unter „Frühere Passwörter“.
  Auch das Aufdecken einer alten Fassung steht im Verlauf.
- Der Ausdruck der IT-Dokumentation zeigt Passwörter nur als „hinterlegt“. Eine Fassung mit
  Passwörtern gibt es über „Alles exportieren“ oder das Notfallblatt mit Passwörtern. Dafür brauchst
  du das Exportrecht, und der Verlauf vermerkt „Export mit Passwörtern“.
- Ein Zugang lässt sich über das Zeilenmenü mit **Per Einmal-Link teilen** direkt an
  [Passwörter](app:pass) geben, das daraus einen Einmal-Link für den Kunden macht (siehe
  [Dateien und Passwörter übergeben](kapitel:dateien-und-passwoerter-uebergeben)).
- In **Dokumente** gehören keine Passwörter. Dafür sind die Zugänge da.

Beim Speichern prüft die Doku einige Felder: IP-Adressen (IPv4 oder IPv6, mehrere mit Komma,
oder „DHCP“), MAC-Adressen (jede übliche Schreibweise, gespeichert als `AA:BB:CC:DD:EE:FF`),
Netze in CIDR-Schreibweise (`192.168.10.0/24`), VLAN-IDs (1 bis 4094, je Kunde nur einmal) und
Datumsangaben. Ein alter Eintrag, der die Prüfung nicht besteht, bleibt lesbar und blockiert das
Speichern der übrigen Felder nicht — erst wenn du ihn änderst, muss er stimmen.

> [!gefahr] Passwörter nie per Mail oder Chat weitergeben. Für die Übergabe an Kunden gibt es
> Einmal-Links, siehe [Dateien und Passwörter übergeben](kapitel:dateien-und-passwoerter-uebergeben).

# Geräte und Geräteseite

Jede Maschine eines Kunden steht **genau einmal** in der Gerätetabelle, und jedes Gerät hat eine
**eigene Seite** (früher „Geräteakte“ genannt). Ein Klick auf die Zeile öffnet die Geräteseite in
voller Breite. Die Adresse der Seite lässt sich als Lesezeichen ablegen oder mit Strg-Klick in einem neuen Tab
öffnen.

## Die Gerätetabelle

Beim Kunden steht sie im Reiter **Geräte**, über alle Kunden in der Seitenleiste unter **Geräte**
(dieselbe Tabelle mit der zusätzlichen Spalte Kunde). Sie zeigt dokumentierte Geräte, Agenten ohne
Gerät („nur Agent“) und Schrankgeräte ohne eigenen Eintrag („nur Schrank“). Jede Zeile trägt links
einen Zustandsstreifen; der Zustand steht zusätzlich mit Zeichen und Wort in der Spalte **Zustand**.

- **Filter**: beim Kunden die Schalter Alle · Mit Agent · Ohne Agent · Probleme (mit Zahlen) sowie
  Typ, Standort und Tag. Hat der Kunde keinen Agenten, heißen sie Alle · Dokumentiert · Nur im Schrank, und die Tabelle zeigt
  Typ, Betriebssystem, Standort und IP statt leerer RMM-Spalten. Über alle Kunden der Zustand (Alle · Mit Befund · Offline · Kritisch ·
  Warnung · In Ordnung, mit Zahlen), Typ, Standort, Agent (Mit und ohne Agent · Mit Agent · Agent
  online · Ohne Agent), „Offener Alarm“, „Neustart ausstehend“ und „Aktive Kunden“. Am Handy stehen die Filter hinter dem Knopf
  **Filter** neben der Suche; die Zahl daran sagt, wie viele gesetzt sind.
- **Suche**: ein Suchfeld, keine Zusatzfelder. Beim Kunden findet es Name, IP, Typ, Betriebssystem,
  Standort, **Seriennummer**, **MAC-Adresse** und **Tags**; über alle Kunden Name, IP, Kunde, Seriennummer, MAC und
  Tags. Mit dem Recht „RMM ansehen“ kommen der **Hostname des Agenten** und der **zuletzt angemeldete
  Benutzer** dazu (der Benutzer erst ab drei Zeichen, es zählt der neueste Messwert). Die MAC darfst du so
  tippen, wie sie kommt: `aa:bb:cc`, `AA-BB-CC` und `aabbcc` finden dasselbe Gerät; `%` und `_` sind
  ganz normale Zeichen. Passt eine Zeile nur über eines der neuen Merkmale, steht unter dem Namen
  **„Treffer: MAC“**, **„Treffer: Benutzer“**, **„Treffer: Tag“**, **„Treffer: Seriennummer“** oder
  **„Treffer: Hostname“**; bei Name und IP steht nichts. Dieselben Merkmale gelten in der Suche der
  Dokumentation und in der Strg+K-Palette (dort mit Kunde und Grund in einer Zeile). Suche und Filter stehen
  in der Adresse, eine gefilterte Tabelle lässt sich also als Lesezeichen ablegen. Die Zahlen des
  [RMM-Lagebilds](kapitel:ueberwachen-und-alarmieren#rmm-lagebild-geraete-und-richtlinien) führen mit
  einem solchen Filter hierher; die Hinweisleiste „Filter: …“ über der Tabelle hat dafür **Filter
  entfernen**.
- **Älter als 5 Jahre**: ein Schalter neben den Filtern, sobald bei irgendeinem Gerät ein Anschaffungsdatum
  steht. Er zeigt nur Geräte, die **mehr als fünf Jahre** alt sind (genau fünf Jahre zählen noch nicht);
  Geräte ohne Datum fehlen dann. In der Adresse steht `alter=5`, die Spalte „> 5 Jahre“ im RMM-Lagebild
  (Reiter Kunden) führt mit diesem Filter hierher.
- **Sortieren**: Klick auf eine Spaltenüberschrift. Die Vorgabe „Zustand“ stellt die dringendsten
  Geräte nach oben (kritisch, Warnung, offline, in Ordnung, ohne Agent); bei gleichem Zustand stehen Server und
  Netzwerkgeräte vor Rechnern und Druckern, Patchfelder und Fachböden zuletzt.
- **Spalten wählen** (Symbol oben rechts): Zustand, Verbindung, Kunde (nur über alle Kunden), Typ,
  Betriebssystem, Standort, IP, Updates offen, Alarme offen, Tags und Tickets offen (nur beim Kunden),
  Überwachung, Garantie bis und **Alter** (Jahre mit einer Nachkommastelle, ohne Anschaffungsdatum ein
  Strich). Name, Zustandsstreifen, Auswahl und Zeilenmenü stehen immer da;
  **Vorgabe** stellt die Standardspalten wieder her. Die Wahl gilt für dein Konto.
- **Als CSV exportieren** (Symbol daneben): alle gefilterten Zeilen mit den gewählten Spalten, nicht
  nur die angezeigte Seite. Bei mehr als 20.000 Zeilen sagt es der Dialog; dann den Filter enger
  stellen.
- **Seiten**: Beim Kunden lädt „Weitere 100 laden“ nach, über alle Kunden gibt es 100 Geräte je Seite
  mit Zurück und Weiter.
- **Hinweisleisten** (beim Kunden, über der Tabelle): Schrankgeräte mit möglichem Gegenstück
  (**Prüfen und verknüpfen**), Agenten, die auf **Freigabe** warten (**Freigeben …**, auch gesammelt),
  **Neuanmeldungen** (Freigeben oder Ablehnen) und eingegangenes **Inventar** (Prüfen oder Verwerfen).
- **Im Kundenkopf**: **Gerät anlegen** als Hauptknopf und oben im Menü **Mehr** die Werkzeuge der Geräteliste:
  **Agent installieren**, **Compliance-Bericht**, **Importieren** (Netzwerk-Scan / Re-Scan, Excel-Import,
  Excel-Mappe) und **Aufräumen** (Doppel-Einträge finden, Gerätetypen aus MAC nachtragen). Den kombinierten Geräte-Import (Windows/Scan/RMM)
  startest du im selben Menü unter **Daten importieren**. Wer nur lesen darf, findet dort den **Compliance-Bericht**.
- **Auswahlleiste**: Zeilen ankreuzen, dann steht oben „n Geräte ausgewählt“ mit den Sammelaktionen:
  **Skript oder Befehl starten …**, **Richtlinie (Geräterolle) zuweisen …**, **Tags vergeben …**,
  **Standort zuweisen …** (Entfernen der Zuordnung nur ausdrücklich), **Etiketten drucken**,
  **Wartungsmodus …** und **In den Papierkorb …**. Standort, Etiketten und Papierkorb gibt es nur beim
  Kunden, jede Aktion nur mit dem passenden Recht. **Auswahl aufheben** beendet die Auswahl. Leiste und
  Tabellenkopf bleiben beim Scrollen stehen.
- **Zeilenmenü** (Rechtsklick oder ⋯): Öffnen, In neuem Tab öffnen, Link kopieren, Werkzeuge
  (Fernzugriff, Skripte), Bearbeiten, Standort zuweisen …, Im Netzwerkplan zeigen, Wartungsmodus …;
  beim Kunden zusätzlich Etikett drucken und In den Papierkorb, über alle Kunden „Alle Geräte dieses
  Kunden“ und „Kundenseite“. Was dir nicht zusteht oder nicht zutrifft (etwa Werkzeuge ohne Agent),
  steht nicht im Menü.

**Excel-Mappe (alle Blätter)** (in jeder Liste des Kunden unter **Mehr** und im Dialog **Daten
importieren**) liest eine ganze Excel-Dokumentation auf einmal: Geräte, Benutzer, Provider,
Zugangsdaten, Lizenzen und die Netzwerkangaben oben im Geräteblatt (Gateway, DNS, Domäne, Backup …).
Jedes Blatt wird nach Name oder Spalten zugeordnet, die Überschriftenzeile gesucht; vorbereitete
Vorlagezeilen ohne echten Eintrag (nur laufende Nummer, „-“, „xxx“) fallen heraus. In der Vorschau
ist alles editierbar und abwählbar, vorhandene Netzwerkangaben werden nur mit Haken überschrieben.
Die Datei wird nur auf dem eigenen Server gelesen, nichts geht an externe Dienste. Der Einzel-Import
**Excel-Import** einer Liste sucht sich ebenso das passende Blatt. Portal-Adressen bei den Zugängen
sind in der Liste klickbar.

## Die Geräteseite

Der **Kopf** zeigt den Pfad und den Gerätenamen mit Zustandsstreifen und **Stern** (Favorit), daneben
die **Symbole** Fernsteuerung, Terminal, Skript ausführen, Dateien und Aufwecken. Darunter steht die
Statuszeile: Zustand mit Zeichen und Wort, Verbindung, „‖ Wartung“, Typ, Standort, IP und
Agent-Version. Rechts oben stehen **Ticket anlegen** (das Gerät ist schon gewählt) und das Menü
**Aktionen**.

- **Die Symbole öffnen nur den Ort, sie starten nichts.** Fernsteuerung, Terminal, Skript ausführen
  und Dateien öffnen das jeweilige Werkzeug im Reiter Werkzeuge, Aufwecken öffnet
  Details › Netzwerkadapter. Was wirkt, etwa die Bildschirmsitzung oder der Weckruf, startest du dort
  mit einem eigenen Knopf (zum Beispiel **Jetzt aufwecken**). Ein Symbol gibt es nur mit dem passenden
  Recht. Geht es gerade nicht (Richtlinie, Notaus, Agent läuft nur als geplante Aufgabe), steht es
  ausgegraut da, und ein Klick nennt den Grund.
- **Aktionen**: Bearbeiten · Standort zuweisen … · Etikett drucken · in der Netzwerkanalyse prüfen ·
  im Monitoring überwachen · Im Netzwerkplan zeigen; Nach Updates suchen · Nachricht an Benutzer … ·
  Neustart … · Herunterfahren …; Wartung jetzt (2 h) … · Wartungsmodus … · Vorfall melden …. Neustart und Herunterfahren
  fragen vorher nach und laufen ohne Rückfrage an den Benutzer; mit Rückfrage geht es über
  Details › Benutzer und Anmeldungen › Neustart anfragen. Auch die Seite eines Schrankgeräts hat das Menü
  **Aktionen**; wer nur lesen darf, findet dort kein **Bearbeiten**. Was nicht geht, steht ausgegraut mit dem
  Grund daneben. Was Vorfall, Wartungsmodus und Notaus bedeuten, steht unter
  [Überwachen und alarmieren](kapitel:ueberwachen-und-alarmieren#checks-auf-geraeten-mit-agent).
- **Der QR-Code vom Etikett** (Aktionen › Etikett drucken) führt auf die **Scan-Seite** des Geräts, gebaut
  fürs Handy: oben Gerätename, Kunde, Standort und der Zustand mit Zeichen und Wort (✓ Online, ○ Offline),
  darunter RMM-Status, Verknüpftes (Zugangsdaten nur als Zahl, offene Tickets) und die letzten fünf
  Aktivitäten. **Ticket anlegen** öffnet ein Ticket mit Kunde und Gerät; **Fernzugriff** erscheint nur mit
  Recht und wenn das Gerät online ist und öffnet die Fernsteuerung, ohne etwas zu starten. Die Anmeldung
  bleibt Pflicht. Zu einem unbekannten oder gelöschten Etikett heißt es „Nicht gefunden“; das Etikett eines
  zusammengeführten Geräts führt zum behaltenen Gerät.
- **Das Fenster der Fernsteuerung** verbindet sich nach dem Öffnen von selbst mit Bildschirm,
  Konsole oder Dateien, je nachdem, was du gewählt hast. Der Bildschirm läuft immer in höchster
  Qualität, voller Größe und mit der schnellsten Bildrate. Unter **Einstellungen** kannst du das für
  die laufende Sitzung ändern, beim nächsten Öffnen gilt wieder das Höchste. Unten rechts stehen die
  Dauer der Sitzung und, sobald gemessen, die Verzögerung in Millisekunden. Wenn es das Netz zulässt,
  läuft das Bild direkt zwischen deinem Browser und dem Gerät statt über unseren Server; der Status
  zeigt dann „Verbunden, WebRTC“. Sonst bleibt es beim Weg über den Server. Hell oder dunkel richtet
  sich nach deiner Einstellung in den Apps.
- **Hinweisleisten** unter dem Kopf: ein offener Vorfall (**Vorfall öffnen**), eine laufende Wartung
  (**Wartung beenden**), ein Agent, der auf **Freigabe** wartet, ein Agent in Quarantäne und „Meldet
  sich, ist aber keinem Doku-Gerät zugeordnet“ (dort ordnest du den Agenten einem Gerät zu oder legst
  ein neues an).

Darunter stehen die Reiter. Nicht jedes Gerät hat alle: Patching, Software und Werkzeuge gibt es nur
mit Agent (und Recht), Alarme, Aktivitäten und Dokumentation nur bei dokumentierten Geräten. Ein **Gerät ohne Agent** hat keinen
eigenen Reiter Dokumentation: Zugang, Schrank, Dokumente und Verknüpfungen stehen gleich im Überblick, was fehlt, in einer Zeile
(„Noch nichts hinterlegt: …“).

| Reiter | Inhalt |
|---|---|
| Überblick | drei Spalten: links **Prozessor** und **Arbeitsspeicher** (mit Verlaufslinie der letzten Stunde), **Laufwerke** mit SMART-Stand und **Netzwerk**; in der Mitte **Informationen zum Gerät** (Stammdaten, Sicherheit und Patching, Netzwerk, Datensicherung, Aus der Dokumentation mit Tickets und Abhängigkeiten); dazu links oben **Zuletzt am Gerät** (die letzten fünf Dinge, die das Gerät selbst gemeldet hat: Programme, Hardware, Neustarts, Benennung; „alle“ öffnet Aktivitäten › Gerät); rechts **Offene Alarme** und **Aktivitäten** |
| Details | Seitenleiste mit Hardware (Prozessor und Speicher mit Verlauf von 1 Stunde bis 1 Jahr und Plattenprognose, Laufwerke, Netzwerkadapter mit Wake-on-LAN, Hardware und BIOS) und System (Benutzer und Anmeldungen, Virenschutz, Datensicherung, Schwachstellen, Hyper-V nur bei Hyper-V-Hosts) |
| Patching | Windows-Updates und Software-Updates (WinGet) dieses Geräts |
| Software | die installierten Programme, live vom Agenten abgefragt, mit Aktualisierungen prüfen |
| Werkzeuge | Zugriff: Fernsteuerung, Terminal, Dateien, Registry, Schlüssel (BitLocker, LAPS) · System: Prozesse, Dienste, Ereignisse, Geplante Aufgaben (ab Agent 2.9) · Automatisierung: Skripte, Befehl |
| Alarme | die offenen Alarme des Geräts (erledigte stehen beim Kunden) |
| Aktivitäten | was mit dem Gerät geschah, neueste zuerst: Befehle und Skripte, Alarme, Updates, Gerät (was der Agent selbst meldet: + installiert, − entfernt, ↻ aktualisiert, ⟲ Neustart, ≠ geändert, siehe [RMM: Lagebild, Geräte und Richtlinien](kapitel:ueberwachen-und-alarmieren#rmm-lagebild-geraete-und-richtlinien), Abschnitt „Was das Gerät selbst meldet“), Änderungen, Fernsteuerung; „Alle Änderungen des Kunden“ führt in den Änderungsverlauf |
| Dokumentation | Zugänge, Schrank, Tickets, Runbooks, Notfallplan, Überwachung, Wissen, Dokumente und Verknüpfungen (siehe [So hängt alles zusammen](kapitel:zusammenhaenge#das-geraet-verbindet-die-technik)) |
| Einstellungen | Allgemein (Daten der Dokumentation, Bearbeiten, Standort zuweisen, Tags) · Richtlinie (Wert und Herkunft jeder Einstellung) · Agent (Inventar und Messwerte jetzt, Dienst neu starten, Quarantäne, Sperren, Deinstallieren, Befehle) · Wartung (Wartungsmodus, Neustart) |

**Ohne das Recht „RMM ansehen“** zeigt die Geräteseite nur, was die Dokumentation selbst weiß: Stammdaten,
Netzwerk (IP und MAC aus der Dokumentation), Aus der Dokumentation, Hardware und BIOS, Dokumentation und
Einstellungen › Allgemein. Alles, was aus dem RMM kommt, fehlt dann ganz — der Server liefert es gar nicht erst:
Prozessor, Arbeitsspeicher und Laufwerke, Sicherheit und Patching (Defender, Firewall, BitLocker, Neustart,
angemeldeter Benutzer), offene Alarme (der Reiter **Alarme** und die Karte im Überblick), die Befehle im
Verlauf, der Agent im Kopf (Name, Version, Kontakt) und das Live-Inventar des Agenten. **Aktivitäten** zeigt dann nur
die Änderungen an den Feldern des Geräts; die Vorschläge zur Datenpflege („n erkannte Änderungen“) bleiben. Es steht
dort bewusst nie „Keine offenen Alarme“, „Noch keine Messwerte“ oder „ohne Agent“ — das würde nur verdecken, dass dir
das Recht fehlt; der Kopf sagt stattdessen „Zustand nur mit RMM-Recht“ — ohne einen Kontakt daneben, denn das Gerät kann
einen Agenten haben, den du hier nicht siehst. In **Aktivitäten** stehen die Änderungen mit den Namen der Felder aus der
Dokumentation („Seriennummer“, „Machine GUID“, „Bemerkungen“), nie mit Spalten- oder Tabellennamen; Zugangsdaten stehen nie
mit Wert da, nur als „Zugangsdaten geändert“. Dasselbe
gilt für die Scan-Seite hinter dem QR-Code: ohne das Recht kein RMM-Block und keine Befehle in den letzten
Aktivitäten. Auch **Zuletzt gemeldet** und **Quelle** (der letzte Lauf des Agenten) fehlen dann in den
Informationen zum Gerät, und die Geräteliste (Kunde › Geräte und Kunde › Überblick) sagt beim Zustand
„nur mit RMM-Recht“ statt „ohne Agent“ und lässt Verbindung und Alarme leer.

Patching und Werkzeuge klappen ihre Unterpunkte als Menü auf; im Reiter selbst stehen sie zusätzlich
als Seitenleiste, und jeder Unterpunkt hat eine eigene Adresse. Die Werkzeuge brauchen den Agenten als
Windows-Dienst (ab Version 2.0). Ist der Agent offline, fragt die Seite vor einem Werkzeug erst nach
(**Trotzdem abfragen**), weil die Abfrage sonst bis zu etwa 100 Sekunden wartet.

# Schränke und Netzwerkplan

- **Schränke**: Höheneinheiten, Ports mit Beschriftung, Verbindungen auch zwischen Schränken,
  Patchliste, Fotos und QR-Codes. Ein Gerät im Schrank lässt sich mit dem Eintrag in der
  Gerätetabelle verknüpfen, dann gibt es nur eine Geräteseite.
- **Netzwerkplan**: wird aus Geräten und Verbindungen gezeichnet und lässt sich als SVG oder PDF
  exportieren. Stromkabel erscheinen dort nicht.
- **IP-Plan**: je Standort, aus den erfassten Geräten abgeleitet, zeigt belegte und freie
  Adressen.
- **VLANs**: gelten für den ganzen Kunden; im Reiter **Netzwerk** den Abschnitt aufklappen, dort legst du sie an, änderst sie
  und legst sie in den Papierkorb.

## Aufbau der Schrankansicht

Links steht der Schrank, **rechts am Rand die Kabelübersicht**, darüber eine schmale Leiste, die beim Rollen oben
stehen bleibt. Nebeneinander gezeigte Schränke sehen genauso aus wie ein einzelner und teilen sich den Platz links; auch
der Raum hat die Kabelübersicht rechts. Am Handy steht sie unter dem Schrank.

- **Kopf**: Unter dem Namen stehen belegte und geplante Höheneinheiten, die **freien Anschlüsse** („22 am Patchfeld, 18 am Switch“, ein
  Klick zeigt, welche), was noch [geplant](#im-schrank-planen) ist und wann der Schrank zuletzt vor Ort geprüft wurde.
- **Schrank**: Name, Kurzangaben und das Menü **⋯** eines Geräts stehen neben dem Schrank, die Blende gehört der
  Zeichnung. Zeigst du auf ein Schild, siehst du den vollen Namen und alle Angaben. **Klick auf den Namen** bearbeitet
  das Gerät, **Ziehen am Namen** verschiebt es (die Zielzeile ist markiert), **Rechtsklick** öffnet dasselbe Menü wie ⋯.
- **Anschluss**: Zeigst du darauf, nennt ein Hinweis Zustand, Gegenstelle, Zweck, Kabel und was hinten aufliegt; beide
  Enden des Kabels werden umrandet. Klick auf einen belegten Anschluss öffnet seine Verbindung, Klick auf einen freien
  beginnt ein Kabel: ein Streifen unten nennt den Startpunkt, der zweite Klick öffnet „Verbindung anlegen“. Der zweite
  Anschluss darf auch in einem anderen Schrank liegen (**In anderem Schrank …**). **Esc** bricht ab. **Rechtsklick** auf
  einen Anschluss zeigt, was dort geht: Kabel beginnen, Verbindung bearbeiten, umstecken, reservieren, als defekt markieren.
- **Kabel sind zuerst nicht eingezeichnet**, auch keine Uplinks. **Kabel zeigen** in der Leiste schaltet sie je Zweck
  ein, für 2D und 3D des Schranks zusammen; die Wahl gilt, bis du die Seite neu lädst.
- **Kabelübersicht**: alle Kabel, nach Gerätepaaren zusammengefasst: Kabel zwischen den gezeigten Schränken, dann je
  Schrank, dann die nach außerhalb. Ein Klick auf eine Zeile wählt das Kabel: beide Enden sind im Schrank umrandet, nur
  dieses Kabel wird gezeichnet, und darunter stehen **Umstecken** (an jedem Ende), **Bearbeiten …** und **Trennen**. Die
  Suche findet Gerät, Anschluss („A 15“), VLAN und Notiz. Darunter klappen **Strom** und **Zeichen und Bedienung** auf, dazu
  der **Switch-Abgleich**, wenn ein Agent den Switch abfragt.
  **Kabelübersicht »** in der Leiste blendet sie aus, wenn der Schrank mehr Platz haben soll. Stehen auf einem hochkant gehaltenen Tablet
  mehrere Schränke nebeneinander, beginnt sie ausgeblendet.
- **VLAN-Farben** (sobald an einem Kabel ein VLAN steht) färbt belegte Anschlüsse nach ihrem VLAN; welche Farbe welches ist, steht unter „Zeichen und
  Bedienung“.

## Vorn und hinten

Über dem Schrank schaltest du zwischen **Vorn** und **Hinten** um; die Zahl daneben sagt,
wie viele Geräte auf der Seite eingebaut sind. Die Adresse merkt sich die Ansicht
(`?seite=hinten`), ein Lesezeichen öffnet also wieder dieselbe Seite. Geräte der anderen Seite stehen
abgedunkelt da, mit gestricheltem Balken und „vorn eingebaut“ bzw. „hinten eingebaut“ am Namen, und zeigen nur die
Anschlüsse, die zu dieser Seite zeigen: die Netzteile eines vorn eingebauten Servers siehst du hinten.

**Netzwerkanschlüsse stehen immer vorn**, auch wenn sie am echten Gerät hinten sitzen. Für einen Netzwerkstecker musst du
also nie auf die Rückseite wechseln: Eine **Firewall** oder ein **Router** zeigt vorn seine ganze Anschlussseite, samt Strom; ein
**NAS** oder eine **USV** behält die Front und bekommt daneben (bei schmalen Geräten darunter) einen kleinen Block mit den
Netzwerkanschlüssen. Bei allen anderen Geräten bleiben Netzteile und Steckdosen hinten. Sitzt ein Gerät hinten im Schrank, zeigt
seine Front mit den Netzwerkanschlüssen nach hinten. Die geschätzte Kabellänge rechnet mit dem echten Gerät: zu einem Server zählt der
Weg durch den Schrank mit. **Raum** und **Schrankblatt** zeigen die Geräte so, wie sie gebaut sind.

Im Gerätedialog stehen dafür **Einbauseite**, **Einbautiefe** (mm), **Leistung** (Watt) und
**Stromanschlüsse**; im Schrankdialog die **Schranktiefe**. Zwei Geräte dürfen sich eine
Höheneinheit teilen, wenn eines vorn und eines hinten sitzt und ihre Tiefen zusammen in den Schrank
passen; fehlt eine Tiefe, wird nur die Seite geprüft. Die Schranktiefe lässt sich schon beim Anlegen
angeben. Wird sie später verkleinert, lehnt doku das ab, solange eingebaute Geräte dann nicht mehr
passen, und nennt alle betroffenen Geräte beim Namen.

Eine **Steckdosenleiste** legst du als Gerät vom Typ „Sonstiges“ mit Stromanschlüssen und ohne
Ports an. Die Dosen zeigen zu der Seite, auf der sie eingebaut ist. Liegt in der **Rückansicht** auf derselben Höheneinheit ein hinten eingebautes Gerät (z. B. die Steckdosenleiste) vor den Netzteil-Anschlüssen eines vorn eingebauten Servers, erreichst du diese Anschlüsse über das Menü **⋯** der Steckdosenleiste: „Anschlüsse von „Server“ (vorn eingebaut) …“ listet sie mit Zustand auf und öffnet die Verbindung bzw. wählt den Anschluss als Startpunkt.

## Gerät schnell einbauen

Fahre über eine freie Höheneinheit oder gehe mit der Tabulatortaste hinein (Pfeiltasten wechseln die
Höheneinheit) und wähle sie mit Klick oder Enter. Per Tastatur kommst du mit **Tab** zuerst auf die Sprungmarke „Zu den freien Höheneinheiten springen“ (sie erscheint erst bei Fokus; davor steht nur „Zum Hauptinhalt“), **Enter** setzt den Fokus in die Spalte der freien Höheneinheiten. Die Spalte ist **ein einziger Tab-Stopp**: Pfeil hoch und runter wechseln die Höheneinheit, **Enter** öffnet das Schnell-Hinzufügen, **Tab** verlässt die Spalte wieder. Ein frisch angelegter Schrank öffnet leer mit dem Hinweis „Freie HE anklicken …“ und dem Fokus auf der ersten freien Höheneinheit. Im Dialog suchst du in den Geräten des Kunden, die noch in keinem Schrank stehen, in den
Gerätevorlagen, in der Modellbibliothek und im Modellkatalog (siehe „Modellkatalog“). Die Vorschau sagt sofort, ob das Gerät
an dieser Stelle passt („✓ Passt: HE 3–4, vorn.“) oder woran es scheitert („✕ Passt nicht: …“).
Ein Gerät aus dem Bestand wird beim Einbauen gleich mit seinem Eintrag verknüpft. Verdeckt ein Filter alle Treffer (ein NAS steht
nicht unter „Server“), sucht **In allen Arten und Herstellern suchen** ohne Filter weiter.

## Modellbibliothek und Port-Raster

Die Bibliothek bringt rund 40 gängige **generische** Modelle mit (Switch 8 bis 48 Port mit und
ohne PoE, Firewall, Router, Server 1 bis 4 HE, NAS, USV, Steckdosenleisten, Patchfelder,
Kabelführung, Fachböden, Blindblenden), jeweils mit Höhe, Breite (19 Zoll oder halbe Breite),
Einbautiefe, typischer Leistung und der Lage der Anschlüsse an Front und Rückseite. Maße und Leistung
sind Richtwerte und stehen als Text da, es gibt keine Herstellerlogos; stimmt ein Wert nicht, trägst du
ihn am Gerät ein.

- **Beim Einbauen**: Im Dialog „Gerät einbauen“ erscheinen die Modelle nach deinen Inventargeräten und
  Vorlagen. Mit den Filtern **Art** und **Hersteller** grenzt du die Liste ein; „Eigene“ zeigt nur
  Vorlagen und Inventar. Ein Modell, zu dem du schon eine Vorlage hast, steht nicht doppelt da.
- **Als Vorlage**: Unter Einstellungen › Geräte-Vorlagen legt **Aus Bibliothek …** eine Vorlage mit einem
  Klick an. Bestehende Vorlagen bleiben unverändert gültig.
- **Modell nachträglich zuordnen**: Im Gerätedialog wählst du unter **Modell aus der Bibliothek** das
  passende Modell (oder „keins“). Höhe und Tiefe bleiben, wie sie dort stehen. Hat das neue Modell weniger
  Anschlüsse (Patchfeld 24 → Patchfeld 12), fallen die überzähligen weg, wenn sie frei sind; hängt an
  einem davon ein Kabel oder eine Dose, lehnt doku den Wechsel ab und nennt die belegten Anschlüsse.
- **Ports an ihrem Platz**: Hat ein Gerät ein Modell, sitzen seine Ports in der Schrankansicht an der
  Stelle, an der sie am Gerät sitzen, und die Kabel enden genau dort; nur Netzwerkanschlüsse von der Rückseite holt die
  Ansicht nach vorn (siehe „Vorn und hinten“). Hat ein Gerät kein Modell oder mehr Ports, als das Modell kennt, ordnet die
  Ansicht die Ports gleichmäßig an. Die Beschriftung eines Ports steht im Hinweis beim Zeigen und in der Kabelübersicht.
- **Allgemeine Geräte** (Modelle ohne Hersteller und Geräte ohne Modell) bekommen eine Front nach ihrer Art: das Patchfeld mit
  einem Beschriftungsstreifen je Port, der Server und das NAS mit Einschüben, die USV mit Display, die Steckdosenleiste mit Dosen
  und Schalter, die Kabelführung mit Ringen oder Bürste. Die Portnummern stehen groß in den Buchsen. Ob ein Gerät läuft, zeigt
  die Zeichnung nie: Lämpchen gibt es hier nicht.
- **Belegt**: Ein belegter Port ist blau gefüllt, seine Nummer weiß und kräftiger; ein freier zeigt die leere Buchse.
  Im Hinweis steht „belegt“ mit der Gegenstelle.

## Herstellermodelle

Neben den generischen Modellen kennt die Bibliothek gut 90 Geräte der Hersteller, die wir draußen
haben: **AVM** FRITZ!Box (von der 7490 bis zur 7690, auch Kabel- und Glasfaser-Modelle), **Aruba**
Instant On 1930 und 1960, **HPE/HP** OfficeConnect 1820 und 1810, **CyberPower** USV bis 2200 VA,
**Synology** DiskStation und RackStation bis 8 Einschübe, **Securepoint** (Black Dwarf, RC100) und
**STARFACE**-Anlagen. Namen stehen nur als Text da, es gibt keine Logos.

- **Finden**: Filter **Hersteller** im Dialog „Gerät einbauen“, oder einfach die Modell- bzw.
  Artikelnummer tippen („7690“, „JL682A“, „DS224+“, „1500 VA“).
- **Zeichnung**: Ein Herstellermodell zeigt vorn und hinten seine echte Frontplatte: Buchsen in
  ihrer Form (RJ45, SFP, DSL, TAE, USB, Kaltgeräte, Schuko …), Schächte, Lüftergitter, Display, LEDs,
  Tasten und die Beschriftung der Ports (sobald sie lesbar ist; klein gezeichnet und in sehr vollen Schränken
  nur Gehäuse, Schächte und Buchsen). Dieselbe Zeichnung steht in der 3D-Ansicht und schwarz-weiß
  auf dem Schrankblatt.
- **Ports mit Namen**: Beim Einbau bekommen die Ports die Namen aus der Vorlage („WAN“, „LAN 1“,
  „Batterie + Überspannung 3“). Anschlüsse, die keine Netzwerk- oder Stromports sind (DSL, Telefon,
  ISDN, USB, Konsole, Kabel-TV …), legt das Modell als eigene Anschlüsse an; auch sie lassen sich
  verkabeln. Buchsen an der Geräteseite stehen bei den Anschlüssen mit dem Zusatz „(seitlich)“.
  Wechselst du das Modell, wechseln diese Anschlüsse mit — ist einer davon verkabelt, lehnt doku die
  Änderung ab und nennt ihn mit Namen und Beschriftung („Port 2 „NAS““). Gehört das neue Modell zu
  einem anderen Gerätetyp (z. B. ein Patchfeld-Modell für einen Switch), fragt doku vorher nach; der Typ
  bleibt, wie er im Dialog steht.
- **Kürzel auf den Buchsen**: Auf den Kästchen steht nur, was man ohne Nachschlagen versteht
  („L1“, „WAN“, „DSL“, „USB“). Andere Anschlüsse (USV-Ausgänge, serielle Schnittstelle, Not-Aus)
  zeigen nur die Buchse; der volle Name steht im Hinweis beim Zeigen und in der Kabelübersicht.
- **Herkunft der Anordnung**: Am Modell steht leise, woher die Lage der Buchsen stammt: „Anordnung
  nach Handbuch“, „nach Herstellerfoto“ oder „nach Schwestermodell der Baureihe“ (dann kann die
  genaue Reihenfolge an der Platte abweichen). Die **Quelle** steht als Text am Modell.
- **„schematisch“**: Zu wenigen Modellen gibt es weder Handbuch noch Foto. Sie sind einfach nach
  Höhe und Portanzahl gezeichnet, in demselben Raster wie die allgemeinen Modelle. Anzahl und
  Beschriftung stimmen, die genaue Lage der Buchsen ist nicht belegt. Das ist kein Fehler, nur ein
  Hinweis ohne Warnzeichen.

### Modellkatalog: rund 3500 weitere Geräte

Steht ein Gerät nicht in der Bibliothek, kennt es vielleicht der **Modellkatalog**: Switches, Firewalls, Router, Server, NAS, USV,
Steckdosenleisten, Patchfelder und Telefonanlagen von gut 90 Herstellern (Cisco, Ubiquiti, Fortinet, LANCOM, Sophos, MikroTik, Dell,
Zyxel, Netgear, APC …). Accesspoints, Kameras und Telefone fehlen, sie gehören nicht in den Schrank.

- **Finden**: Einfach Modell- oder Artikelnummer tippen („USW-Pro-48“, „C9200L-24P“, „FG-60F“), auch ohne Striche. Die Treffer aus dem
  Katalog stehen hinter deinen Geräten, Vorlagen und den Modellen der Bibliothek und beginnen mit „Katalog“. Wählst du nur einen
  **Hersteller**, siehst du seine Modelle auch ohne Suchwort.
- **Wo**: beim Einbauen über eine freie Höheneinheit, beim Tauschen und unter **Aus Bibliothek …** direkt in der Suche. In den Dialogen
  „Gerät hinzufügen“ und „Gerät bearbeiten“ öffnest du **Nicht dabei? Im Modellkatalog suchen** unter der Auswahl.
- **Was stimmt, was nicht**: Anzahl, Art und Namen der Anschlüsse kommen aus einer freien Sammlung, die viele Leute gemeinsam pflegen.
  Ein kurzer Blick aufs Gerät lohnt sich trotzdem. Wo eine Buchse sitzt, weiß die Sammlung nicht: Die Zeichnung ist **schematisch**,
  also nach Anzahl und Reihenfolge aufgeteilt. Verwaltungsanschluss und Konsole stehen hinter den Netzwerkanschlüssen, auch wenn sie am
  Gerät woanders sitzen.
- **Was fehlt**: Tiefe und Maße kennt der Katalog nicht. Für ein Tischgerät trägt doku eine übliche Größe ein und sagt das dazu; miss
  nach, wenn es auf dem Fachboden eng wird. Bei Servern, deren Netzwerkkarten Einschübe sind, ist nur die Fernwartung dabei: Die
  Zahl der Netzwerkanschlüsse trägst du am Gerät nach.

## Fachböden und Tischgeräte

Geräte ohne 19-Zoll-Winkel (FRITZ!Box, kleine NAS, Tower-USV, Black Dwarf) stehen auf einem
**Fachboden**. Ein Boden belegt Höheneinheiten wie jedes Gerät: unten die Platte, darüber der
Freiraum (bei 2 HE rund 85 mm). Die Geräte darauf belegen **keine eigene Höheneinheit**; sie stehen
nebeneinander, ihre Lage zählt in Millimetern von links (Blick von vorn), die Nutzbreite ist 450 mm.

- **Abstellen**: Im Dialog „Gerät einbauen“ wählst du unter **Platz** einen vorhandenen Boden oder
  **Auf einen neuen Fachboden ab dieser HE** — dann legt doku den Boden in passender Höhe gleich mit an.
  Boden und Gerät entstehen in einem Schritt: passt das Gerät nicht, bleibt auch kein leerer Boden zurück.
  Ein reines Tischgerät schlägt den Boden von selbst vor. Lässt du die Lage leer, kommt das Gerät
  auf den ersten freien Platz von links. Breite und Höhe kommen vom Modell, ohne Modell trägst du sie ein.
  Im Menü „⋯“ eines Bodens stellt **Tischgerät auf diesen Boden stellen …** direkt dorthin.
- **Prüfung**: Zu breit, zu hoch für den Freiraum, zu tief für den Boden oder überlappend mit einem
  Nachbarn lehnt doku ab und sagt warum (die Vorschau zeigt es vorher mit ✓ bzw. ✕).
- **Umstellen**: Gerät am Namen auf einen Boden ziehen (der Boden gilt auf seiner ganzen Höhe, auch knapp
  daneben trifft den nächsten), oder ohne Maus „⋯“ › **Auf Fachboden
  umstellen …** (Boden wählen, Lage in mm oder leer für den ersten freien Platz). Verschiebst du den
  Boden selbst, ziehen seine Geräte mit; niedriger machen geht nur, solange sie noch darunter passen.
- **Ausbauen**: Ein leerer Boden geht wie jedes Gerät in den Papierkorb. Stehen Geräte darauf, nennt
  die Rückfrage sie, und sie gehen zusammen mit dem Boden in den Papierkorb. Zurückholen: erst den
  Boden, dann die Geräte.
- Am Schild eines Bodens stehen zuerst die Geräte darauf, darunter der Boden selbst.
- Tischgeräte erscheinen in Kabelübersicht, Stromsumme, Patchliste, Suche, Schrank-PDF („auf Fachboden“)
  und auf dem Schrankblatt im Kasten ihres Bodens; in 3D stehen sie als eigene Körper auf der Platte.

## Kabel und Kabelzweck

Jede Verbindung hat einen **Zweck**: Daten (D), Management (M), Uplink (U), HA/Cluster (HA), Storage (S), Strom A (A),
Strom B (B) und Sonstiges (X). Eingezeichnet wird das gewählte Kabel und jeder Zweck, den du unter **Kabel zeigen**
einschaltest. Der Zweck steht dreifach am Kabel: Farbe, Strichmuster und Kurzzeichen (liegen viele Kabel dicht
beieinander, trägt nur ein Teil das Kurzzeichen). 2D und 3D des Schranks teilen sich die Schalter; der Raum in 3D zeigt immer alle
Kabel.

- Kabel im Schrank laufen in den seitlichen Kabelwegen, Kabel zwischen zwei gezeigten Schränken als Bogen. Kabel zu einem
  nicht gezeigten Schrank oder zur anderen Seite enden als kurzer Stummel mit Ziel daneben.
- Ein Klick auf eine Linie wählt das Kabel, wie ein Klick in der Kabelübersicht. **Bearbeiten …** ändert Zweck, Länge,
  Kabelfarbe, Kabeltyp, VLAN und Notiz.
- Stromanschlüsse lassen sich nur mit Stromanschlüssen verbinden; Zweck ist dann Strom A, Strom B
  oder Sonstiges.

## Kabelnummern

Wer will, gibt jedem Kabel eine **Nummer**, dieselbe, die auf dem Etikett am Kabel steht. **Mehr › Kabel nummerieren …** (im Schrank, bei
Schränken nebeneinander, im Raum) nummeriert alle Kabel des Kunden auf einmal, Schrank für Schrank von oben nach unten, und legt fest, ob
neue Kabel von selbst die nächste Nummer bekommen. Gezählt wird die letzte Zahl: 101, 102 … oder K-001, K-002 …

- Jede Nummer gibt es bei einem Kunden nur einmal, Stromkabel zählen mit. Beim einzelnen Kabel änderst oder leerst du sie unter
  **Bearbeiten …**.
- **Finden**: **Strg+K** und „107“ oder „Kabel 107“ öffnet den Schrank und zeigt den Weg des Kabels. Die Nummer steht außerdem in der
  Kabelübersicht (auch in deren Suche), im Hinweis am Anschluss, in der Patchliste, auf dem Schrankblatt, in der Liste am Handy und im Export.
- **Papierkorb**: Ein getrenntes Kabel behält seine Nummer, doku vergibt sie nicht von selbst neu. Hast du sie von Hand einem
  anderen Kabel gegeben, kommt das alte ohne Nummer zurück; doku sagt es dann.
- **Etiketten**: **Mehr › Etiketten: Kabel, Dosen, Patchfelder …** öffnet die App [Etiketten](kapitel:werkzeuge#etiketten) mit den Kabeln,
  Dosen oder Patchfeldern dieser Schränke. Dort steht schon alles drin, du wählst nur noch das Band und druckst. Bei einem inaktiven Kunden
  fehlt der Eintrag.

## Stromsumme

**Strom** unter der Kabelübersicht nennt die Summe der eingetragenen Leistung und wie viele Geräte noch ohne Angabe
sind (Patchfelder und Steckdosenleisten zählen nicht mit), bei mehreren Schränken aufgeklappt je Schrank. Sind Stromkabel mit Strom A oder B
eingetragen, kommt die Summe je Kreis dazu. Ein Gerät an beiden Kreisen zählt auf beiden voll, weil
bei Ausfall eines Kreises der andere alles trägt.

## 3D-Ansicht

Neben **Vorn** und **Hinten** gibt es den dritten Reiter **3D**. Er zeigt denselben Schrank
räumlich: das Gehäuse mit Rahmen, Schienen und Lochraster (die Seite, von der du hineinschaust, ist offen), die
Höheneinheiten am Rahmen, jedes Gerät in seiner Höhe und Tiefe mit derselben Front wie in 2D und links daneben ein Schild mit
dem Namen. Belegte Buchsen sind in der Farbe des Kabelzwecks gefüllt. Die Kabel laufen als runde Röhren in den seitlichen
Kabelwegen; auch hier sind sie zuerst aus. 3D ist nur eine Ansicht: bearbeitet wird weiter in 2D, alles, was die Szene zeigt, steht
auch in der **Geräteliste** und der **Kabelliste** neben der Szene.

- **Ausschnitt**: Die Szene passt sich zuerst genau auf den **bestückten Bereich** ein, wenn der deutlich kleiner ist als der Schrank; **Ganzer Schrank** zeigt den ganzen Rahmen (die Knöpfe erscheinen nur, wenn der Unterschied etwas bringt).
- **Blickrichtung**: Schräg, Vorn, Hinten, Seite und Oben über die Knöpfe über der Szene. In „Oben“ stehen die Namen aufrecht auf den Oberseiten der Geräte. Ziehen mit der
  Maus dreht, das Mausrad zoomt, Ziehen mit der rechten Taste verschiebt (am Handy: ein Finger dreht,
  zwei Finger zoomen und verschieben). Die Adresse merkt sich die Ansicht (`?seite=3d`, dazu
  `&blick=front` usw.).
- **Ohne Maus**: Die Szene lässt sich mit Tab fokussieren, dann drehen die Pfeiltasten, **+** und
  **−** zoomen, die Tasten **1** bis **5** wählen die Blickrichtung. Geräte und Kabel wählst du in
  den Listen daneben; das gewählte Gerät bzw. Kabel ist in der Szene hervorgehoben.
- **Auswählen**: Ein Klick auf ein Gerät oder Kabel (oder der Eintrag in der Liste) zeigt unter der
  Szene Name und Kurzinfo. **In 2D öffnen** wechselt zur passenden Seite der 2D-Ansicht und setzt den
  Fokus auf das Gerät bzw. den Port; **Verbindung ansehen** öffnet bei einem Kabel die Verbindung.
- **Kabel nach Zweck**: **Kabel zeigen** über der Szene ist dieselbe Leiste wie in 2D und blendet Zwecke ein
  und aus. Ein gewähltes Kabel ist immer zu sehen, auch wenn sein Zweck ausgeblendet ist. Der Zweck steht wie in 2D mehrfach da: Farbe, Strichmuster (durchgezogen, gestrichelt,
  gepunktet …) und Kurzzeichen: eine kleine Marke mit dem Kurzzeichen sitzt am Kabel, dazu steht es in der Liste und der Auswahlleiste. Kabel nach außerhalb enden als
  Stummel mit einem dickeren Ende. Das gewählte Gerät bekommt eine kräftige Umrisslinie.
- **Maße**: Die Geräte stehen mit ihrer Einbautiefe im Schrank, vorn eingebaute an der vorderen
  Schiene, hinten eingebaute an der hinteren. Fehlt die Tiefe, nimmt die Ansicht 350 mm für das
  Gerät und 1000 mm für den Schrank an und sagt es; unter **Schrank bearbeiten** und im
  Gerätedialog trägst du die echten Werte ein.
- **Farben** folgen dem hellen oder dunklen Design und wechseln mit ihm.
- **Geht 3D nicht?** Ohne WebGL 2 (sehr alte Browser, gesperrte Grafikbeschleunigung) steht an der
  Stelle ein Hinweis. 2D, Geräteliste und Kabelliste funktionieren dann wie immer. Die 3D-Dateien
  werden erst geladen, wenn du den Reiter öffnest.

## Schrankblatt drucken

Mehr › **Schrankblatt** gibt ein Blatt mit Vorder- und Rückseite nebeneinander, der
Stromsumme, der **Geräteliste** (voller Name, Höheneinheit, Seite, Typ, Leistung; im Raster stehen
lange Namen gekürzt) und der Kabelliste (von, nach, Port, Zweck, Typ, Länge, VLAN) aus. Teilen sich
ein vorn und ein hinten eingebautes Gerät eine Höheneinheit, steht jedes nur auf der Ansicht seiner
eigenen Seite. Im Kopf steht, wann der Schrank zuletzt vor Ort geprüft wurde. Als PDF speichern geht über den Druckdialog des Browsers. **Ansicht drucken** im selben Menü
druckt die gezeigte Ansicht, verkleinert auf ein A4-Blatt (auch zwei Schränke nebeneinander); die Patchliste eines
Geräts steht im Menü „⋯“ des Geräts.

## Größe der Schrankansicht

Beim Öffnen zeigt doku den Schrank in einer **lesbaren Größe**: so groß, wie er ins Fenster passen würde, aber eine
Höheneinheit mindestens 36 und höchstens 40 Pixel hoch. Am Notebook rollst du bei einem 42-HE-Schrank also
senkrecht; auf großen Monitoren und bei kleinen Schränken wird nichts aufgeblasen. Stehen mehrere Schränke nebeneinander,
werden sie so weit kleiner, dass alle in die Breite passen (nicht unter 22 Pixel je Höheneinheit, danach rollt die Fläche
waagerecht). Namen und Höheneinheiten behalten in jeder Größe eine lesbare Schrift.

- **Normal**: die lesbare Größe (Vorgabe).
- **Einpassen**: der ganze Schrank passt ins Fenster (darf dafür klein werden).
- **−** und **+** ändern die Größe in Schritten.

Deine Wahl merkt sich doku in diesem Browser, für einen Schrank und für mehrere nebeneinander getrennt. Ist ein Anschluss
zu klein für seine Nummer, nennt sie der Hinweis beim Zeigen; mehr Platz schafft **Kabelübersicht »**. Am Handy rollt der
Schrank seitlich, Namen und Höheneinheiten bleiben stehen.

## Räume mit mehreren Schränken

Stehen mehrere Schränke nebeneinander (Serverraum, Technikraum), legst du einen **Raum** an. Ein Raum
gehört zu einem Standort, hat einen Namen, eine Notiz und eine oder mehrere **Reihen**. Jeder Schrank
steht in höchstens einem Raum, in einer Reihe an einem **Platz** (Platz 1 = ganz links, von vorn
gesehen). Schränke ohne Raum bleiben, wie sie sind.

- **Anlegen**: Kunde › Standorte & Schränke › Mehr → **Raum anlegen**, dabei gleich die Schränke ankreuzen.
  Stehen an einem Standort zwei oder mehr Schränke ohne Raum, schlägt doku **Schränke in einen Raum
  legen …** vor: der Dialog hat die Schränke dieses Standorts schon angekreuzt, ein Klick legt den
  Raum an. Rückgängig machen geht über den Papierkorb des Raums.
- **Schrankliste**: Je Standort stehen erst die Räume mit ihren Schränken in Reihenfolge, dann die
  Schränke „Ohne Raum“, jeder mit einem kleinen Bild seiner Belegung. **Standort bearbeiten** und **Standort löschen** stehen im
  Menü **Standort** daneben. Sind es zwei oder mehr ohne Raum, öffnet **Alle N Schränke nebeneinander** sie
  zusammen (siehe „Schränke nebeneinander“).
- **Raumansicht** (`#/raum/<Nummer>`): alle Schränke einer Reihe nebeneinander im selben Maßstab,
  unten bündig, mit den Geräten in derselben Zeichnung wie im Schrank. **Vorn**, **Hinten**
  (von hinten ist die Reihenfolge gespiegelt) und **3D**. Beim Öffnen zeigt der Raum **alles** auf einen
  Blick (mehrere Reihen untereinander oder nebeneinander, je nachdem, was größer zeigt). Zoomen mit
  **−**/**+**, **Strg + Mausrad**, zwei Fingern oder den Tasten **+**/**−**; **0** oder **Alles zeigen**
  zeigt wieder alles. Verschieben durch Ziehen auf der Fläche oder mit den Pfeiltasten. Die Tasten wirken auch,
  ohne vorher in die Fläche zu klicken (nicht in Eingabefeldern und Dialogen). **Vollbild**
  klappt Kopf, Kennzahlen und Listen ein. Gerätenamen erscheinen erst, wenn sie lesbar sind; Schranknamen bleiben in jeder Zoomstufe lesbar; zu lange Namen werden so gekürzt, dass zwei Schränke unterscheidbar bleiben (voller Name im Tooltip). Patchfelder ohne Herstellerzeichnung zeigen ihre Buchsen mit Nummern. Der
  gewählte Ausschnitt steht in der Adresse (`ausschnitt=`), ein geteilter Link zeigt dieselbe Stelle.
  Ein Klick auf einen Schrank öffnet ihn.
- **Arbeiten**: **Nebeneinander** zeigt alle Schränke des Raums groß nebeneinander, **Patchen** dasselbe im Patch-Modus.
- **Kabelübersicht** rechts wie im Schrank: alle Kabel des Raums, die zwischen den Schränken zuerst. Im Bild laufen
  Kabel zwischen Schränken über eine Trasse oberhalb der Reihe, mit Farbe, Strichmuster und Kurzzeichen ihres Zwecks;
  auch hier sind sie erst zu sehen, wenn du eines wählst oder unter **Kabel zeigen** einen Zweck einschaltest. Kabel zu
  Schränken in anderen Reihen oder Räumen enden als Stummel mit der Gegenstelle im Tooltip.
- **Kennzahlen**: Standort, Schränke, Belegung und Leistung stehen unter dem Namen des Raums, je Schrank in der Tabelle
  „Schränke im Raum“.
- **Umstellen**: am **Griff** (die sechs Punkte über dem Schranknamen) ziehen, an den neuen Platz, auch in eine
  andere Reihe. Außerhalb einer Reihe losgelassen bleibt der Schrank stehen, ein kurzer Hinweis sagt es. Am Touchscreen den Griff erst lange drücken, dann ziehen; ein normaler Wisch verschiebt immer
  nur die Fläche. Ganz herausgezoomt gibt es keinen Griff. Per Tastatur: Fokus auf den Schrank, **Alt + Pfeil links/rechts** verschiebt um einen Platz.
  Oder **Verschieben …** in der Tabelle „Schränke im Raum“ bzw. im Schrank unter Mehr › **Im Raum
  verschieben …**: Raum, Reihe und Platz wählen, auch „Ohne Raum“. Die Nachbarn rücken nach.
- **Neuer Schrank im Raum**: **+ Schrank in diesem Raum** legt ihn am rechten Ende der gewählten Reihe
  an. **Vorhandenen Schrank hineinstellen …** holt einen Schrank aus einem anderen Raum oder ohne Raum.
- **Standort**: Ein Schrank im Raum steht am Standort des Raums. Kommt er aus einem anderen Standort,
  übernimmt er den des Raums (der Dialog sagt es vorher, der Verlauf hält es fest); seinen Standort
  einzeln zu ändern lehnt doku ab, solange er im Raum steht.
- **Im Schrank** steht der Raum im Pfad (Kunde › Schränke › Raum › Schrank), darunter die
  **Nachbarschränke** links und rechts als Links; **beide zeigen** stellt den Nachbarn daneben.
- **3D**: der ganze Raum mit Boden, Reihen und Namensschildern über den Türen. **Raum** und **Vorn**
  wählen den Blick, **Hinein in** fährt vor einen Schrank. Klick auf ein Namensschild öffnet den
  Schrank. Weit entfernte Schränke zeigen ihre Geräte ohne Frontzeichnung, damit die Ansicht flüssig
  bleibt.
- **Raumblatt drucken** (Mehr): die Reihen von vorn (jedes Gerät mit einer Nummer), die Liste
  „Geräte im Bild“ zu diesen Nummern, die Schränke mit Belegung und Leistung und die Liste der Kabel
  zwischen Schränken.
- **Vorn/Hinten/3D** legen je einen Eintrag im Browserverlauf an: **Zurück** führt zur
  vorigen Seite, nicht aus dem Raum hinaus (im Schrank genauso). Liegen Kabel nur auf der anderen
  Seite, sagt die Reihe, wie viele es sind, mit einem Knopf dorthin.
- **Papierkorb**: Mehr › **Raum in den Papierkorb** (Recht „Löschen“). Die Schränke bleiben mit allen
  Geräten und stehen danach ohne Raum. Wiederherstellen stellt sie an ihre Plätze zurück, soweit sie
  inzwischen in keinem anderen Raum stehen.
- Lesende sehen Räume, Reihen und Kabel, können aber nichts umstellen.

## Schränke nebeneinander

Im Schrank öffnet **Schrank daneben …** die Auswahl (Nachbarn in der Reihe zuerst, dann der
Raum, der Standort, die übrigen Schränke des Kunden; nie Schränke eines anderen Kunden). Beide Schränke
stehen dann nebeneinander (Adresse `#/schrank/<a>?neben=<b>`), jeder genau so, wie er allein aussieht: mit seinen Namen,
eigenem **Vorn**/**Hinten** und allen Möglichkeiten (Geräte einbauen, verschieben, bearbeiten). Rechts steht dieselbe
Kabelübersicht, Kabel **zwischen den Schränken** zuerst.

**Weiteren Schrank daneben …** nimmt bis zu zwölf dazu, das **✕** an einem Schrank nimmt ihn wieder heraus, ein Klick auf
seinen Namen zeigt ihn allein. Das geht auch ohne Raum und für Schränke an verschiedenen Standorten. Am Handy stehen die
Schränke untereinander. Stehen sie ohne Raum, bietet Mehr **In einen Raum legen …** an.

## Patchen

Mit **Patchen** (Knopf oben rechts im Schrank, bei Schränken nebeneinander und im Raum; Adresse `?modus=patchen`) steckst
du Kabel ohne Dialog: ersten freien Anschluss anklicken, zweiten anklicken — das Kabel ist gesteckt, auch von Schrank zu
Schrank. **Fertig** beendet den Modus.

- **Was du siehst**: Lange freie Abschnitte fallen zu einem Streifen („HE 11–42 frei“) zusammen, die Anschlüsse werden
  größer. Eine Zeile unter der Leiste sagt immer, was gerade dran ist und was zuletzt geschah. Geräte lassen sich in
  diesem Modus nicht verschieben.
- **Nächstes Kabel** (rechts über der Kabelübersicht): Zweck, Farbe, Kabelart und Länge gelten für jedes neue Kabel.
  Länge „schätzen“ rechnet aus Höhe, Seite und Abstand der beiden Anschlüsse und rundet auf eine gängige
  Patchkabellänge auf; ändern lässt sie sich danach in der Verbindung.
- **Am Handy** (Bildschirm schmaler als 640 px) ist der Patch-Modus eine Liste statt der Zeichnung:
  oben auf der Schrankseite **Patchen: Anschlüsse als Liste** antippen. Zuerst stehen die Geräte des Schranks (oder der
  Schränke nebeneinander) von oben nach unten mit „belegt 12/24“, ein Gerät zeigt seine Anschlüsse als Zeilen mit Nummer,
  Zustand (Zeichen und Wort), Beschriftung und dem ganzen Weg bis zur Dose. **Alle / Frei / Belegt** grenzt ein. Stecken:
  freien Anschluss antippen, dann das Zielgerät (auch in einem anderen Schrank des Kunden) und dort einen freien
  Anschluss. Ein belegter Anschluss zeigt Gegenstelle und Weg mit **Trennen** und **Umstecken**; **Rückgängig**
  steht über der Liste, die Vorgaben für neue Kabel zum Aufklappen darunter. Ohne Schreibrecht heißt der Knopf
  **Anschlüsse als Liste** und zeigt dasselbe zum Nachschlagen. Über den Anschlüssen eines Patchfelds liegen Dosen
  und Rückseite. Reihe patchen, Viele Kabel und Drucken gibt es nur in der Zeichnung; **Fertig** führt dorthin zurück.
- **Zustände**: Nach dem ersten Klick ist der Startpunkt dunkel mit kräftigem Rahmen, passende Anschlüsse haben einen
  kräftigen Rand, solche mit Hinweis (z. B. RJ45 auf SFP) einen gestrichelten, unpassende treten zurück. Das Wort dazu
  steht im Hinweis beim Zeigen, für Vorleser am Anschluss und unter **Zeichen und Filter**; dort blenden **nur freie**
  und **nur Zweck** den Rest ab.
- Ein Klick knapp neben einen Anschluss trifft den nächstgelegenen. Tippst du mit dem Finger auf einen kleinen Anschluss,
  öffnet sich zuerst die Liste der Anschlüsse dieses Geräts. Über **Vorn/Hinten** hinweg steckst du einfach weiter, der
  Startpunkt bleibt gewählt.
- **Belegter Anschluss**: Ein Klick öffnet daneben ein kleines Fenster mit Gegenstelle und Weg, dazu **Umstecken**
  (danach den neuen Anschluss anklicken), **Trennen** (Papierkorb) und **Bearbeiten …**. Umstecken und Trennen brauchen
  wie das Löschen einer Verbindung das Recht „Einträge in den Papierkorb legen“; ohne das Recht steht dort ein Hinweis
  statt der Knöpfe.
- **Rückgängig** (Knopf oder **Strg+Z**) nimmt die letzten Schritte zurück; ein zurückgenommenes Kabel
  liegt danach im Papierkorb. Ein Kabel, das du in diesem Patch-Modus selbst gesteckt hast, nimmst du
  auch ohne Löschrecht zurück. Hat es inzwischen jemand umgesteckt oder bearbeitet, lehnt doku das
  Rückgängig mit einem Hinweis ab (nichts wird überschrieben); ein getrenntes Kabel kommt nur zurück,
  wenn beide Anschlüsse noch frei sind. Nach einem Neuladen der Seite beginnt der Stapel neu.
  **Esc** bricht die Auswahl ab.
  Ohne Maus: Tab auf den Anschluss, Enter wählt.
- **Reihe patchen …**: von Gerät und Anschluss, nach Gerät und Anschluss, Anzahl und Schritt (jeder
  oder jeder zweite). Die Vorschau zeigt jedes Kabel mit Prüfung (✓, !, ✕) und nennt oben die Zahl der
  **Konflikte**; die Konflikte stehen zuerst, dann die Zeilen mit Hinweis, dann die sauberen. Gesteckt
  wird erst, wenn kein Konflikt mehr da ist, und dann alles in einem Schritt (oder nichts). Auch hier
  gibt es den Schalter **Nur planen**.
- **Viele Kabel …** (im Patch-Modus und unter **Mehr** in Schrank, Raum und Nebeneinander-Ansicht)
  steckt eine große Menge in einem Schritt, auf zwei Wegen:
  - **Anklicken**: links und rechts je ein Gerät wählen (Vorgabe: ein Patchfeld und ein Switch mit
    freien Anschlüssen). Anschluss links anklicken, dann rechts: das Kabel ist vorgemerkt, und links
    ist der nächste freie schon gewählt, sodass rechts ein Klick je Kabel genügt. **Nächstes Paar**
    merkt das vorgeschlagene Paar vor, **Der Reihe nach auffüllen** alle freien 1:1. Ein Klick auf
    einen vorgemerkten Anschluss nimmt die Vormerkung zurück. Vorgemerktes ist noch nicht gespeichert;
    schließt du den Dialog vorher, fragt doku nach. Nach dem Stecken bleibt er für das nächste Gerät
    offen.
  - **Liste / CSV**: eine Zeile je Kabel mit *Von Gerät, Von Port, Nach Gerät, Nach Port*, dazu nach
    Wunsch Von Schrank, Nach Schrank, Zweck, Farbe, Kabelart, Länge, VLAN, Notiz, Kabelnummer. Einfügen (auch
    direkt aus Excel kopiert) oder als CSV-Datei wählen; **Vorlage herunterladen** liefert die
    Kopfzeile mit Beispielzeilen aus den Geräten des Kunden. Die Namen müssen so heißen wie in doku;
    heißt ein Gerät in zwei Schränken gleich, gehört der Schrank dazu. Ein Port ist die Nummer oder
    der Name am Gerät („14“, „SFP 1“, „LAN 2“). Länge mit Einheit („2 m“, „150 cm“); ohne Einheit
    gelten Werte bis 60 als Meter.
  Die Vorschau prüft jede Zeile (✓, !, ✕). Kabel, die genau so schon stecken, werden übersprungen;
  eine Liste lässt sich also gefahrlos noch einmal einlesen. Beim Anklicken muss jeder Fehler weg, bei
  einer Liste kannst du Zeilen mit Fehler auslassen. Mit **Nur planen** sind die Kabel danach geplant
  statt gesteckt ([Im Schrank planen](#im-schrank-planen)). Höchstens 200 Kabel je Durchgang. **Strg+Z** im
  Patch-Modus nimmt den ganzen Durchgang zurück.
- doku prüft vor dem Speichern: Anschluss belegt, gleiches Gerät, Strom nur mit Strom, Ports desselben
  Kunden. Ungewöhnliche Paare (RJ45 auf SFP, Kupfer auf Glasfaser) gehen mit **Trotzdem stecken**.
- Lesende sehen keinen Patch-Modus; Weg, Patchliste und Dosenliste stehen ihnen offen.

## Weg verfolgen

Kabelübersicht, Verbindungsfenster und die Liste am Handy zeigen zu einem gewählten Kabel den ganzen **Weg** als Bild: Dose,
Patchfeld und Gerät untereinander, dazwischen das Kabel in seiner Farbe mit Nummer, Art und Länge. Ein Patchfeld-Port gilt als
durchgehend: vorn steckt das Patchkabel, hinten liegt das Installationskabel auf (Dose oder Strecke zu einem anderen Patchfeld).
**Weg kopieren** legt ihn als Zeile in die Zwischenablage („Dose 2.14 (Büro 2) → PF1/14 → SW1/14“), **Weg zeigen** hebt alle Anschlüsse und Kabel des
Wegs hervor (doppelter Rahmen, dicke Linie), auch in der Raumansicht und in 3D. Die Geräteakte eines
Schrankgeräts listet unter **Verkabelung** den Weg je Port; die Suche findet Dosen (Treffer öffnet den
Schrank mit hervorgehobenem Weg).

## Dosen und Gebäudeverkabelung

Freiwillig: wer es nicht nutzt, sieht nichts davon. Im Menü „⋯“ eines Patchfelds öffnet **Dosen und
Rückseite …** die Liste seiner Ports mit Dose, Raum/Ort (Text), Standort und Notiz.

- **Mehrere auf einmal**: Ports von–bis, erste Dose (z. B. „2.01“, führende Nullen bleiben) und Raum —
  „1–24 → Dose 2.01–2.24, Büro 2“ ist ein Klick und Speichern.
- **Strecke zu einem anderen Patchfeld**: Ports von–bis auf ein zweites Patchfeld ab einem Port legen
  (z. B. Glasfaser zwischen zwei Verteilern); der Weg läuft dann durch beide Patchfelder.
- **Am Anschluss sichtbar**: Ein Patchfeld-Anschluss, an dem hinten eine Dose oder Strecke aufliegt, trägt
  ein kleines Zeichen links unten (hohles Quadrat = Dose, Dreieck = Strecke); im Tooltip und für
  Vorleser steht das Wort dazu („hinten: Dose 2.05, Büro 2“ bzw. „hinten: Strecke → PF extern/3“). Ist der
  Schrank groß genug gezeichnet (**+** in der Leiste), steht im hellen Streifen unter der Buchse die Nummer der Dose. Das
  gilt auch im Patch-Modus; in der 3D-Ansicht steht es in der Infozeile des gewählten Patchfelds.
- **Etagenverteiler abbilden**: Ein Port hat hinten entweder eine Dose oder eine Strecke, nie beides.
  Lege die **Dosen am Etagen-Patchfeld** an (Ports 1–24 → „2.01“ …) und führe die **Strecke** von
  den übrigen Ports des Etagen-Patchfelds auf ein **zweites Patchfeld im Hauptverteiler** (z. B. Glasfaser
  oder Kupfer zum Serverraum). Von dort steckst du mit einem normalen Patchkabel auf den Switch. Der
  Weg zeigt dann „Dose → Etagen-Patchfeld → Switch“ bzw. „Switch → Etagen-Patchfeld → Strecke →
  Haupt-Patchfeld → Switch“.
- **Dosenliste** (Mehr im Schrank oder im Raum): alle Dosen des Kunden, suchbar, druckbar und als CSV.
- **Dosenliste** als CSV braucht das Recht „Alles exportieren“ (wie die übrigen Exporte); Ansehen und
  Drucken gehen ohne.
- **Rechte**: neue Dosen und Strecken anlegen und Texte ändern geht mit Schreibrecht. Eine vorhandene
  Dose oder Strecke abnehmen (Bezeichnung leeren, **Strecke lösen**) oder durch etwas anderes ersetzen
  braucht „Einträge in den Papierkorb legen“. Ersetzt das Speichern etwas, das du nicht ausdrücklich
  abgenommen hast – etwa eine Dose am anderen Patchfeld einer neuen Strecke –, fragt doku vorher nach.
- Abgenommenes geht in den **Papierkorb** (Eintrag „Dose/Strecke“) und kommt von dort zurück; eine
  Strecke nur als Ganzes, also nur, wenn hinten an beiden Enden noch nichts Neues aufliegt.
- Dosen stehen im Verlauf, gehen mit Patchfeld oder Schrank in den Papierkorb und kommen mit ihm zurück
  (Strecken auch dort nur mit beiden Enden), stehen im Gesamtexport (Dosenliste.csv, dazu Kabelliste.csv
  und „Räume und Schränke.pdf“) und verschwinden mit dem Kunden.

## Dose anschließen

**Mehr › Dose anschließen …** (im Schrank, bei Schränken nebeneinander und im Raum) steckt das Patchkabel zu einer Dose, ohne
dass du ihren Anschluss am Patchfeld kennen musst: Dose oder Raum eintippen, doku kennt den Weg bis zum Patchfeld und schlägt den
nächsten freien Switch-Anschluss vor, Switches im selben Schrank zuerst. **Nur Switches mit PoE** grenzt für Kamera, Access Point
oder Telefon ein (PoE ist je Gerät eingetragen), ein VLAN gibst du gleich mit an. Der ganze Weg steht als Vorschau da, **Kabel
stecken** legt das Kabel an; Zweck, Farbe, Kabelart und Länge kommen aus „Nächstes Kabel“. Eine Dose, die schon angeschlossen ist,
zeigt ihren Weg. Reservierte und defekte Anschlüsse schlägt doku nicht vor, auch keinen, an dem laut
[Switch-Abgleich](kapitel:kunden-dokumentieren#schraenke-und-netzwerkplan) schon etwas steckt.

## Gerät außerhalb des Schranks anschließen

Geht ein Kabel vom Switch direkt zu einem PC, Drucker, Access Point oder einer Kamera, die nicht im Schrank hängen: freien Anschluss
anklicken, dann in der Zeile, die erscheint, **Gerät außerhalb …**. Schneller geht es mit **Rechtsklick** auf den Anschluss ›
**Gerät außerhalb anschließen …**, am Handy ist es die erste Zeile unter „Ziel: Gerät wählen“. Das Gerät wählst du aus dem Inventar oder
tippst einen Namen ein, dazu Raum, VLAN, Zweck, Farbe und Länge wie bei jedem Kabel.

- **Der Anschluss ist danach belegt** und zeigt, wohin es geht. **Bearbeiten …** ändert Gerät, Raum und Angaben, **Umstecken** setzt
  das Kabel auf einen anderen Anschluss, **Trennen** legt es in den Papierkorb.
- **Zu finden** sind diese Kabel in der Kabelübersicht unter „Geräte außerhalb“, in Patchliste, Kabelliste und Schrank-PDF, im
  Netzwerkplan und bei „Was hängt daran?“. Auf der Seite des Geräts steht unter „Schrank“, an welchem Anschluss es hängt.
- **Mit Patchfeld und Dose dazwischen** trägst du es wie bisher ein: hinten am Patchfeld die Dose, vorn das Kabel zum Switch. Am
  Patchfeld gibt es „Gerät außerhalb …“ deshalb nicht.

## Anschlüsse markieren

Ein Anschluss lässt sich **reservieren** (für etwas, das noch kommt) oder als **defekt** markieren, beides mit Grund („Kamera
Lager“, „Buchse wackelt“). Er zählt dann nicht mehr als frei: „Freien Port finden“, „Dose anschließen“, „Der Reihe nach
auffüllen“ und das nächste Paar lassen ihn aus.

- **Markieren**: „⋯“ am Gerät › **Anschlüsse markieren …** für mehrere auf einmal, sonst **Rechtsklick** auf den Anschluss; am
  Handy der Knopf über der Anschlussliste. Reservieren geht nur an freien Anschlüssen.
- **Zeichen**: gelbe Ecke = reserviert, rotes Kreuz = defekt. Zustand und Grund stehen im Hinweis beim Zeigen, in der Liste am
  Handy und auf dem Schrank-PDF.
- **Stecken**: An einem defekten Anschluss lässt sich nichts stecken. Bei einem reservierten fragt doku nach; steckt das Kabel,
  ist die Reservierung eingelöst und verschwindet. Rückgängig bringt sie zurück.
- Ein Klick auf einen markierten Anschluss nennt den Grund und bietet **Kabel stecken**, **Markierung ändern …** und
  **Aufheben** bzw. **Wieder in Ordnung** an.

## Im Schrank planen

Was erst noch kommt, trägst du als geplant ein und hakst es vor Ort ab: ein neuer Switch, seine Kabel, der Umbau nächste Woche.

- **Planen**: Der Schalter **Nur planen** steht beim Einbauen eines Geräts (dazu „Für wann oder wofür“), beim Verbinden, bei „Dose
  anschließen“, „Reihe patchen“ und „Viele Kabel“ und im Patch-Modus. Dort gilt er für jedes Kabel, bis du ihn ausschaltest oder den Modus
  beendest. Kabel an einem geplanten Gerät sind von selbst geplant, Geräte auf einem geplanten Fachboden auch.
- **In der Zeichnung** ist Geplantes gestrichelt und trägt das Wort „geplant“, in 3D ist es durchscheinend. In ganz kleinen Zeichnungen steht
  das Wort nur, wo neben den Anschlüssen Platz ist, sonst beim Zeigen auf das Gerät. Es belegt seinen Platz und seine Anschlüsse, zählt
  sonst aber nirgends als vorhanden: nicht in der Stromsumme, bei „Was hängt daran?“, im Netzwerkplan, im
  Switch-Abgleich und bei der Prüfung vor Ort. Der Schalter **Geplant** neben „VLAN-Farben“ zeichnet geplante Kabel ein.
- **Planliste**: Der Link **Planung** unter dem Namen des Schranks (oder **Mehr › Planung: Liste zum Abhaken**) zeigt Geräte und Kabel mit
  Nummer, Anschlüssen, Länge und Farbe, am Handy zum Antippen. Darunter steht, welche **Kabel du mitnehmen** musst, gezählt nach Art, Länge
  und Farbe. Es gibt sie auch für alle Schränke des Kunden, als CSV und zum Drucken.
- **Abhaken** macht aus Geplantem Vorhandenes, sofort für alle. Mit einem Kabel gilt auch das Gerät an seinem Ende als eingebaut, seine
  übrigen Kabel bleiben offen. Nimmst du den Haken am Gerät versehentlich weg, gelten auch seine Kabel als geplant; hakst du das Gerät
  wieder ab, ist alles wie vorher. Sonst bleibt Geplantes geplant, bis es jemand abhakt, auch wenn du das Kabel umsteckst oder das Gerät
  umstellst. Wurde etwas umgeplant, während du davorstehst, sagt dir das der Haken, statt den neuen Platz als erledigt einzutragen.
- **Im Schrank** hakst du mit **Ist gesteckt** am Kabel und **Ist eingebaut** im Menü „⋯“ des Geräts ab. Im Patch-Modus nimmt **Strg+Z** den
  Haken zurück, solange sich daran nichts geändert hat. Erledigtes bleibt 14 Tage in der Liste stehen.
- **Ein eingebautes Gerät** kannst du in „Gerät bearbeiten“ wieder auf **Nur planen** stellen, zum Beispiel wenn es vorübergehend ausgebaut
  ist. So lange stehen auch seine Kabel in der Planliste. Wieder eingebaut: Hakst du das Gerät ab, stecken alle Kabel wieder wie vorher;
  gehst du Kabel für Kabel vor, hakst du jedes einzeln ab.
- Ein gestecktes Kabel lässt sich nicht auf ein geplantes Gerät umstecken, erst muss das Gerät eingebaut sein. Beim
  [Tauschen](#geraet-tauschen) kannst du ein geplantes Gerät als neues wählen; es gilt danach als eingebaut. Nimmst du den Tausch zurück, ist
  es wieder geplant. Hat sich daran inzwischen etwas geändert, bleibt es eingebaut, und doku sagt es.

## Was hängt daran?

Vor einem Neustart oder Umbau zeigt „⋯“ am Gerät › **Was hängt daran? …**, was mit ausfällt: Geräte **ohne Strom**, **ohne Netz**
und **ohne Internet**, Dosen nach Raum, virtuelle Maschinen laut Inventar – und was **weiterläuft**, etwa ein Server mit zweitem
Netzteil oder zweitem Uplink. Was nur als Text dasteht (beschrifteter Anschluss ohne Kabel, „Stromquelle: USV 1“), ist eigens als
**nicht sicher eingetragen** aufgeführt. **Im Schrank zeigen** markiert die Geräte in der Zeichnung mit Rahmen und Wort, bis du es
ausblendest; **Text kopieren** gibt die Liste zum Weitergeben, zum Beispiel für die Ankündigung beim Kunden.

Gerechnet wird mit dem, was in der Doku steht. Kabel mit dem Zweck Management, HA/Cluster und Storage halten kein Gerät „am Netz“,
wenn es auch Datenkabel hat; USB- und Konsolenkabel sind kein Netz. Mehrere Wege erkennt doku nur, wenn sie eingetragen sind.

## Gerät tauschen

„⋯“ am Gerät › **Gerät tauschen …** ersetzt ein Gerät, ohne dass du alle Kabel neu eintragen musst.

1. **Neues Gerät wählen**: aus dem Inventar, den Vorlagen, der Modellbibliothek, ein Gerät mit freiem Namen (mit so vielen
   Anschlüssen wie das alte, änderbar) oder eines, das **schon in diesem Schrank steckt** – dann wandern die Kabel auf dessen freie
   Anschlüsse. Das neue Gerät übernimmt Platz und Namen des alten, beides änderbar.
2. **Anschlüsse zuordnen**: doku schlägt gleiche Namen („LAN 1“, „WAN“) und gleiche Nummern vor, SFP auf SFP und Strom auf Strom.
   Was keinen Platz hat, steht als **offen** da: links den alten Anschluss wählen, rechts seinen Platz. **Rest auffüllen** setzt
   alle offenen auf freie Anschlüsse gleicher Art, **Nicht übernehmen** lässt ein Kabel weg (es liegt danach mit dem alten Gerät im
   Papierkorb). Solange etwas offen oder falsch ist, lässt sich nicht tauschen.

Mit umziehen: Kabel mit Zweck, VLAN, Farbe, Länge und Notiz, aufgelegte Dosen und Strecken, eigene Beschriftungen, Reservierungen,
Stromquelle, Anleitung, Verknüpfungen, Dokumente und (abwählbar) der Inventareintrag. Das alte Gerät liegt danach mit seinen
Fotos im Papierkorb.

- **Jetzt tauschen** stellt die Doku sofort um. Über dem Schrank stehen dann **Umsteckliste** und **Zurücknehmen**; später findest
  du beides im Menü „⋯“ des neuen Geräts. Zurücknehmen geht, solange das alte Gerät im Papierkorb liegt, auch wenn am neuen
  Gerät umgesteckt wurde; nur was dort neu dazukam, muss vorher weg. Einzeln aus dem Papierkorb kommt ein getauschtes Gerät nicht.
  Wurden zwei Geräte gegen dasselbe neue getauscht, nimmst du erst den späteren Tausch zurück. Findet ein Kabel dabei keinen Platz
  mehr, nennt doku es, und es bleibt als eigener Eintrag im Papierkorb.
- **Für später vorbereiten** lässt die Doku, wie sie ist, und legt nur die **Umsteckliste** an: je Kabel alter Anschluss, neuer
  Anschluss, Gegenstelle, Farbe, Länge und VLAN. Vor Ort hakst du am Handy ab, auch zu zweit an derselben Liste, oder druckst sie
  aus. **Tausch abschließen** stellt die Doku um. Bis dahin steht am Schrank, dass ein Tausch vorbereitet ist. Die Liste nennt immer
  die Gegenstelle von heute; steckt am alten Gerät inzwischen ein Kabel mehr oder ein anderes, oder ist dort ein Anschluss neu
  reserviert oder beschriftet, sagt sie es.
- **Rechte**: vorbereiten und abhaken geht mit Schreibrecht. Tauschen, abschließen und zurücknehmen brauchen „Einträge in den
  Papierkorb legen“, weil das alte Gerät dorthin geht.

## Schrank vor Ort prüfen

Mit **Mehr › Vor Ort prüfen …** gleichst du die Doku mit dem echten Schrank ab, am Handy als Liste, am Rechner mit der Zeichnung
daneben. Jeder Anschluss sagt, was laut Doku dort steckt; **✓** heißt „stimmt“, **✕** „weicht ab“ mit einer kurzen Notiz. Stimmt
der Rest eines Geräts, bestätigt **Rest stimmt** alles auf einmal.

- **Merken und gleich berichtigen …** öffnet die Verbindung bzw. beginnt am freien Anschluss ein Kabel. Alles andere bleibt nach der
  Prüfung unter dem Namen des Schranks stehen (**! 2 Abweichungen**); ein Klick zeigt die Liste zum Berichtigen und Abhaken.
- **Später weiter** unterbricht: über dem Schrank steht dann der Stand mit **Weiter prüfen**, auch für Kollegen. Je Schrank läuft
  höchstens eine Prüfung, an der mehrere gleichzeitig arbeiten können; **Rest stimmt** ändert nie, was schon beantwortet ist.
- Nach **Prüfung abschließen** steht unter dem Namen des Schranks, wann und von wem er zuletzt geprüft wurde, ebenso auf
  Schrankblatt, Ansicht und Schrank-PDF. Aufgehoben werden die letzten fünf Prüfungen je Schrank.
- **Nächste Prüfung**: Beim Abschließen fragt ein kleines Fenster, wann der Schrank wieder dran ist (nicht erinnern, in 3, 6, 12 oder
  24 Monaten), vorbelegt mit dem Wert des Schranks. Denselben Abstand stellst du unter **Schrank bearbeiten › Vor Ort prüfen** ein.
  Unter dem Namen steht dann „nächste Prüfung 15.12.2027“, und ist sie fällig, **! Prüfung vor Ort fällig seit 12 Tagen** mit Link zur
  Prüfung. Gerechnet wird ab dem Tag des Abschlusses, bei einem nie geprüften Schrank ab dem Tag, an dem er angelegt wurde; eine laufende
  Prüfung ändert den Termin nicht. Ohne Abstand bleibt alles wie bisher.

## Switch-Abgleich

Fragt ein Agent am Standort den Switch ab ([SNMP](kapitel:ueberwachen-und-alarmieren#checks-auf-geraeten-mit-agent)) und
ist das Schrankgerät mit seinem Inventargerät verknüpft, klappt unter der Kabelübersicht der **Switch-Abgleich** auf: Anschlüsse, die **am Switch aktiv, hier aber frei** sind –
da steckt etwas, das niemand eingetragen hat –, eingetragene, die am Switch abgeschaltet sind, und solche gerade ohne Verbindung
(oft nur ein ausgeschalteter Rechner). Ein Klick auf die Nummer zeigt den Anschluss im Schrank. Derselbe Zustand steht im Hinweis
beim Zeigen und in der Prüfung vor Ort; „Dose anschließen“ schlägt einen aktiven Anschluss nicht als ersten vor.

Der Stand ist so alt, wie darunter steht. Bei Switches im Stapel und bei unklaren Portnamen ordnet doku nichts zu und sagt das.
Den Abgleich sieht, wer das RMM sehen darf.

## Patchliste und Kabel-Beschriftung

Mehr › **Patchliste dieses Schranks …** (im Raum: **Patchliste des Raums …**) zeigt je Weg Dose,
Patchfeld, aktives Gerät, Zweck und Weg (bei einer Strecke stehen beide Patchfeld-Anschlüsse und beide
aktiven Geräte in ihren Spalten, getrennt durch „↔“), sortiert **nach Patchfeld** oder **nach Switch**, und druckt
sie schwarz-weiß. **Kabel-Beschriftung drucken** gibt für jedes Kabel zwei kurze Schilder aus (beide
Enden: „hier → dort“, dazu Nummer, Farbe und Länge) zum Ausschneiden. Für Etikettendrucker nimmst du
[Etiketten](#kabelnummern). Die Patchliste eines Geräts (Menü „⋯“) hat zusätzlich die Spalte
„Weg, Dose“, sobald ein Weg über mehr als ein Kabel führt oder eine Dose aufliegt.

# Fristen im Blick

Lizenzen, Verträge, Garantien und fällige Passwortwechsel haben Ablaufdaten. Die **Fristen-Leiste**
in den Reitern **Lizenzen** und **Assets** zeigt, was in den nächsten 30 Tagen fällig oder schon überfällig ist; im Überblick
steht es in der Karte **Läuft ab**. Über alle Kunden zeigt es
**Fristen** (Seitenleiste); die Vorlaufstufen der Fristen-Erinnerungen stellen Admins unter
**Dokumentations-Einstellungen → Fristen-Erinnerungen** ein. Erinnerungen kommen gestaffelt vorher als Sammelmail.

Ablaufdatum und Garantie nehmen `2026-12-31` oder `31.12.2026` an und speichern immer das erste
Format. Ein Datum, das es nicht gibt (etwa der 30. Februar), wird beim Speichern abgelehnt.

**Anschaffungsdatum und Hardwarealter**: Im Geräteformular steht neben „Garantie bis“ das Feld
**Anschaffungsdatum** (`2023-05-31` oder `31.05.2023`, gespeichert wird `JJJJ-MM-TT`). Daraus rechnet doku das
**Alter** in Jahren, in Berliner Ortszeit; ein Datum in der Zukunft zählt nicht. Das Alter wird **nie
geschätzt**: ohne Anschaffungsdatum gibt es kein Alter, auch nicht aus dem BIOS-Datum des Agenten. Der
**Excel-Import** liest Spalten wie „Anschaffungsdatum“ oder „Kaufdatum“ (ein ungültiges Datum macht die Zeile
zum Fehler, wie bei „Garantie bis“); der kombinierte Geräte-Import übernimmt ein Datum aus dem Windows-Export
(`purchaseDate`) oder einer RMM-CSV-Spalte „Kaufdatum“ nur beim **Neuanlegen** eines Geräts, ein
vorhandenes Gerät behält sein Datum. Die Auswertung steht im
[Monatsbericht](kapitel:berichte#hardwarealter-im-rmm-monatsbericht).

**Garantie als Frist**: Das Feld „Garantie bis“ eines Geräts ist eine eigene Fristart („Garantie“). Sie erscheint in
**Fristen** (Art „nur Garantien“), im Wochen-Digest und in „Heute“, sobald sie in 30 Tagen
abläuft. Die Vorlaufstufen der Erinnerung sind **90 und 30 Tage** (eine Garantie verlängert man früh und mit
Angebot); Admins stellen sie wie bei den anderen Fristarten unter „Fristen-Erinnerungen“ ein, einzelne Geräte lassen
sich über den Stift in der Liste abweichend einstellen oder abschalten. Garantien, die länger als 30 Tage
abgelaufen sind, zählen nicht mehr als Termin und stehen nicht in der Liste.

**Schrankprüfung als Frist**: Hat ein Schrank einen Prüfabstand ([Schrank vor Ort prüfen](#schrank-vor-ort-pruefen)), ist der Termin der nächsten
Prüfung eine eigene Fristart („Schrankprüfung“, Titel ist der Schrankname). Sie steht in **Fristen** (Art „nur Schrankprüfungen vor Ort“), in der Karte
**Läuft ab**, im Wochen-Digest und in der Kundenakte; die Erinnerung kommt **30 und 7 Tage** vorher und danach nicht noch einmal, nach der
nächsten Prüfung gilt der neue Termin. Anders als eine Garantie bleibt eine überfällige Prüfung in der Liste stehen, bis geprüft ist.

Alle Fristen **eines Kunden** aus allen Werkzeugen (Verträge, Domains, Zertifikate, Notfallkarte) stehen gesammelt in
der Kundenakte, siehe [Fristen der Kundenakte](kapitel:kundenstamm#fristen-der-kundenakte).

# Werkzeuge aus dem Bestand

- **Doku-Reifegrad**: eine Kennzahl, wie vollständig die Dokumentation eines Kunden ist, mit Prüfliste in der Karte Dokumentation im Überblick. Der Reifegrad misst nur die Qualität der Dokumentation (Schrankgeräte zählen als Geräte); was bei der Einrichtung des Kunden fehlt, steht in der Karte **Einrichtung** im Kundenstamm.
- **Notfallblatt**: druckbare Übersicht mit oder ohne Passwörter. Wer es mit Passwörtern druckt,
  steht im Verlauf. Das ausführliche Notfallhandbuch liegt in einer eigenen App (siehe
  [IT-Notfall](kapitel:it-notfall)).
- **Off-/Onboarding-Checkliste** je Benutzer: erzeugt aus den Verknüpfungen eines Mitarbeiters
  (Konten, Geräte, Lizenzen) eine Aufgabenliste, nie mit Passwörtern.
- **Alles exportieren**: der ganze Kunde als ZIP oder PDF.

Notfallblatt, Netzwerkplan als SVG/PDF, Asset-CSV, Dokumente als PDF/Markdown und „Alles
exportieren“ brauchen das Recht **Exportieren**. Ohne das Recht fehlen diese Menüeinträge.

# Der Agent (Pilotbetrieb)

Auf Windows-Geräten der Kunden kann ein **Agent** laufen, der Inventar, Messwerte und
Prüfergebnisse an die Dokumentation meldet. Die Geräteseite zeigt dann Auslastung, installierte
Software und Patches, und das Monitoring kann darauf alarmieren. Der Agent ist im
**Pilotbetrieb** und noch nicht für die breite Verteilung an Kunden freigegeben. Befehle wie
Dienst- oder Geräteneustart sind eigene Rechte.

# Microsoft 365 abgleichen

Ist der Kunde in den [Einstellungen](app:settings) mit Microsoft 365 verbunden, stehen im Reiter
**Microsoft 365** unter **Benutzer** die Konten aus seinem Tenant. Du siehst, ob ein Konto aktiv
ist, ob MFA eingerichtet ist (**✓ MFA**, **! ohne MFA**, **? unbekannt**), welche Lizenzen es hat,
welche Administratorrollen und wann es sich zuletzt angemeldet hat. Die Filter zeigen zum
Beispiel „Ohne MFA“ oder „Deaktiviert, aber lizenziert“. „Unbekannt“ heißt: Der Tenant hat kein
Entra ID P1, Microsoft liefert den MFA-Stand dann nicht.

Unter **Lizenzen** stehen im selben Reiter die gekauften Abonnements mit Menge und Verlängerungsdatum.
Der Überblick des Kunden zeigt in der Karte Dokumentation die Zeile **MFA (Microsoft 365)**: „6 von 12 aktiven Konten“ mit MFA,
dazu, wie viele keine haben (**ohne MFA** öffnet genau diese Konten hier im Reiter Microsoft 365) und wie viele unbekannt sind.
Verlängerungen erscheinen unter
**Fristen** und in den Fristen-Erinnerungen.

Der Abgleich läuft jede Nacht und auf Knopfdruck (**Jetzt abgleichen**). Er ändert deine
Dokumentation nie von selbst. Was abweicht, steht als **Vorschlag** da:

- **Neuer Benutzer**: Ein aktives, lizenziertes Konto ist noch nicht dokumentiert.
- **Verknüpfen**: Ein dokumentierter Benutzer hat dieselbe Adresse wie ein Konto.
- **Offboarding prüfen**: Ein verknüpftes Konto wurde im Tenant deaktiviert oder gelöscht.
  „Checkliste öffnen“ springt zum Benutzer mit seiner Offboarding-Checkliste.
- **Neue Lizenz** oder **Lizenz aktualisieren**: gekaufte Menge oder Verlängerung weicht ab.

**Übernehmen** legt an bzw. ändert genau das Beschriebene, **Ignorieren** blendet den Befund aus,
bis sich die Werte ändern. Mehrere neue Benutzer oder Lizenzen lassen sich auf einmal übernehmen.
Wie jeder Lauf ausging, steht im aufklappbaren **Abgleich-Protokoll**.

# Wer darf was

Lesen darf jeder mit Zugang zur Dokumentation. Schreiben, Passwörter sehen, Passwörter ändern,
Löschen, Exportieren und Microsoft 365 abgleichen sind einzelne Rechte in den Rollen. Näheres
unter [Benutzer und Rechte](kapitel:benutzer-und-rechte).
