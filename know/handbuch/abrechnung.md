---
titel: Zeiten und Abrechnung
teil: ablaeufe
reihenfolge: 8
kurz: Zeit richtig erfassen, Verträge mit Pauschale, Mehrstunden und Preis je Gerät/Benutzer, SLA-Pause, Abrechnungslauf zum Monatsende, Export nach DATEV, CSV, lexoffice und sevDesk.
---

Abgerechnet wird, was im [Service Desk](app:tickets) als Zeit und Material an Tickets steht, dazu
die Pauschalen und Mehrstunden der Verträge. Die Rechnung mit Rechnungsnummer stellt weiter das
Buchhaltungssystem aus. Der Service Desk liefert den festgeschriebenen **Abrechnungslauf** und
daraus die Datei oder den Rechnungsentwurf.

# Zeit erfassen

- An jedem Ticket: das Formular unter **„Tätigkeiten“** in der Mitte der Akte (Minuten, Datum, Beschreibung,
  abrechenbar ja/nein) oder die Stoppuhr **„Zeit messen“** im Menü **Aktionen**.
- Die Beschreibung steht später beim Kunden auf dem Leistungsnachweis. Schreib sie so, dass er sie
  versteht.
- **Nicht abrechenbar** (Kulanz, eigener Fehler) steht trotzdem auf dem Nachweis, mit Betrag null.
  So sieht der Kunde, was wir für ihn getan haben.
- Eine Zeitbuchung löschen verlangt eine Bestätigung und steht danach im Verlauf des Tickets.

# Serviceverträge und Kontingent

| Vertragsart | Wie abgerechnet wird |
|---|---|
| Stundenpaket | Pauschale je Periode (falls eingetragen). Zeit im Kontingent ist damit bezahlt („im Vertrag enthalten“). Was über das Kontingent der Periode hinausgeht, sind **Mehrstunden** zum Mehrstundensatz (ohne eigenen Satz zum Stundensatz). |
| Flatrate | Pauschale je Periode. Die Zeit ist enthalten und dient dem Überblick. |
| Einzelabrechnung | Jede abrechenbare Minute × Stundensatz, optional zusätzlich eine Pauschale. |

Im Vertrag stehen außerdem Steuersatz (19 %, 7 % oder 0 %) und optional ein Artikel für das
Buchhaltungssystem. Beträge sieht und ändert nur, wer das Recht „Stundensätze und Materialpreise
sehen“ hat.

**Kontingent-Übertrag** (Schalter am Vertrag, Vorgabe aus): ungenutzte Stunden einer Periode kommen
in der nächsten Periode dazu, genau eine Periode weit. Der Balken zeigt dann „davon … Übertrag“.

Der Kontingentbalken zeigt Prozent und Wort: „verfügbar“, „fast aufgebraucht“ (ab 80 %),
„überschritten“. Läuft ein Vertrag in 30 Tagen ab, steht „läuft bald ab“ daneben. Ein
**abgelaufener** Vertrag wird neuen Tickets nicht mehr automatisch zugeordnet; ausdrücklich
wählen geht weiter.

**Vertragsablauf in Stufen**: Hat ein Vertrag ein Ablaufdatum, meldet er sich **60, 30 und 7 Tage vorher**.
In der Vertragsliste steht die Stufe als Wort unter dem Datum („läuft in 20 Tagen ab · Stufe 30 Tage“). Je Stufe
geht einmal eine Sammelmail mit Glocke an alle mit dem Recht „Abrechnung ansehen“ und an die Administratoren
(Ereignis „Vertrag läuft bald ab“, im [Profil](app:profile) unter „Benachrichtigungen“ je Kanal abwählbar); zusätzlich steht der Vertrag in „Heute“ und
in der Aufmerksamkeitsliste des Dashboards. Wird das Ablaufdatum verlängert, laufen die Stufen von vorn. Verträge,
die schon länger als 14 Tage abgelaufen sind, melden nichts mehr — sie stehen weiter als „überfällig“ in den
Fristen der Kundenakte; ein nicht mehr benötigter Vertrag lässt sich deaktivieren.

## Kunde oder Vertrag am Ticket ändern

Wechselt am Ticket der Kunde oder der Vertrag, gilt das für **neue** Zeiten und neues Material.
Bestehende bleiben beim bisherigen Kunden und Vertrag, damit Kontingent und Nachweise vergangener
Monate stimmen. Sollen sie mit, im Dialog „Bestehende, noch nicht abgerechnete Tätigkeiten und
Material mitnehmen“ ankreuzen. Schon abgerechnete gehen nie mit. Der Verlauf nennt, was mitging
und was blieb.

## SLA-Pause bei „Wartet auf Kunde“

Standard: die SLA-Fristen laufen auch weiter, wenn das Ticket auf den Kunden wartet. Am Vertrag
lässt sich das ändern: **„SLA-Uhr anhalten, solange das Ticket auf den Kunden wartet“**. Dann
steht die Uhr ab dem Wechsel auf „Wartet auf Kunde“ (Anzeige „‖ pausiert“). Sobald das Ticket den
Zustand verlässt, auch durch eine Antwort des Kunden, verschieben sich die offenen Fristen um die
Wartezeit. Beides steht im Verlauf. Eine schon überschrittene Frist bleibt überschritten.
Rechnet der Vertrag in **Geschäftszeit**, zählt auch die Wartezeit nur in Geschäftszeit: eine Pause
über das Wochenende verschiebt die Frist nur um die Stunden, die in die Geschäftszeit fielen.

## Pauschalen je Gerät und je Benutzer

Wie bei NinjaOne oder Datto kann ein Vertrag einen **Monatspreis je verwaltetem Gerät** und
**je Benutzer** tragen. Im Vertragsdialog, Abschnitt **„Pauschalen je Gerät/Benutzer“**, stehen
fünf Zeilen: Server, Arbeitsplatz, Netzwerkgerät, sonstiges Gerät und Benutzer. Je Zeile:

- **Preis je Monat**: leer heißt, diese Klasse wird nicht berechnet.
- **Mindestmenge**: berechnet wird mindestens diese Zahl, auch wenn weniger gezählt sind
  (Position „… (gezählt 7, Mindestmenge 10)“).
- **Staffel** (optional), zum Beispiel `ab 25: 17,00; ab 50: 15,00`. Der Preis der höchsten
  erreichten Stufe gilt für alle Einheiten.
- **Artikel** für das Buchhaltungssystem; leer heißt, es gilt der Artikel des Vertrags.

Darüber wählst du den **Stichtag** der Zählung (Monatsletzter, Monatserster oder der 15.), die
**Zählbasis** (nur aktive, freigegebene RMM-Agenten, oder zusätzlich die dokumentierten Geräte ohne
Agent, zum Beispiel Switch und Firewall) und woher die **Benutzerzahl** kommt: Benutzer in der
IT-Doku, M365 lizenzierte Benutzer oder eine feste Zahl. Wie die anderen Beträge speichert sich
dieser Abschnitt erst mit **„Fertig“**. Die Beträge siehst und änderst du nur mit dem Recht
„Stundensätze und Materialpreise sehen“.

**Gezählt** wird in der [IT-Doku](app:doku), einmal je Monat. Vor dem Stichtag ist die Zählung
**vorläufig** und frischt sich täglich auf; ab dem Stichtag wird sie einmal genommen und bleibt
stehen. In der Vertragsliste steht die aktuelle Zählung mit dem voraussichtlichen Monatsbetrag,
**„Zählung ansehen“** zeigt die Zählliste mit allen Gerätenamen, **„Jetzt zählen“** holt den Stand
neu, solange der Monat nicht festgeschrieben ist. Auch die Kundenakte im Kundenstamm zeigt die
Zählung und, mit Preisrecht, den Monatsbetrag.

Welche Gerätetypen als Server, Netzwerkgerät oder Arbeitsplatz zählen, legst du unter
**Abrechnung → Geräteklassen** fest (Suchbegriffe, kommagetrennt). Ein RMM-Agent ohne Treffer zählt
als Arbeitsplatz, ein dokumentiertes Gerät ohne Treffer als sonstiges Gerät. Eine Änderung gilt ab
der nächsten Zählung.

Im **Abrechnungslauf** erscheinen die Pauschalen als Positionen wie „Geräte-Pauschale Server
09/2026“ mit Menge 5 und Einzelpreis 49,00 €. Festschreiben geht erst, wenn der Stichtag erreicht
ist. Mit dem Festschreiben hängt die Zählung am Lauf und lässt sich nicht mehr ändern; der Knopf
**„Zählliste (CSV)“** in der Laufakte liefert sie als Anlage. Nach einem Storno übernimmt der
nächste Entwurf die Zählung des stornierten Laufs, statt neu zu zählen. Ein Monat wird je Klasse
nie doppelt berechnet. Demo-Kunden zeigen die Pauschalen nur in der Vorschau, festgeschrieben
werden sie nie.

# Zum Monatsende: der Abrechnungslauf

Seitenleiste → **Auswertung** → Reiter **Abrechnung** (Recht „Abrechnungsläufe“).

1. Monat wählen. Die Liste zeigt je Kunde, was offen ist: Zeit, Material, Pauschale, Mehrstunden,
   Betrag, dazu Hinweise.
2. **Entwurf** je Kunde (Kundenname anklicken) oder „Entwürfe für alle erstellen“. Ein Entwurf
   markiert noch nichts.
3. Hinweise klären. **„! muss geklärt werden“** sperrt das Festschreiben: Preis offen (Material
   ohne Preis, Vertrag ohne Stundensatz) oder Tätigkeit ohne Vertrag. **„! Hinweis“** sperrt nicht:
   Ticket noch offen, Stoppuhr läuft, Nachzügler. Danach „Neu rechnen“.
4. **Festschreiben** und dabei die Exportvorlage wählen. Der Lauf bekommt eine Nummer
   (AB-JJJJ-MM-nnnn). Seine Zeiten und Materialien sind ab dann gesperrt, erkennbar an
   „✓ festgeschrieben“. Hat sich seit dem Entwurf etwas geändert, kommt eine Meldung. Dann den
   Entwurf neu rechnen.
5. **Export** (Menü **Aktionen** der Laufakte, Recht „Exportieren“): Beleg als PDF, CSV oder
   DATEV-Buchungsstapel. Wurde der Lauf schon einmal als CSV oder DATEV exportiert, fragt die Seite
   nach — ein zweiter Import bucht doppelt (ein PDF zum Nachsehen dazwischen ändert daran nichts). Lag beim Festschreiben kein Abrechnungsstamm vor, weist
   die Laufakte darauf hin (Debitor ist dann die Kundennummer bzw. der Sammeldebitor). Oder
   **„Übertragen …“** als Rechnungsentwurf nach lexoffice oder sevDesk. Jeder Lauf wird höchstens
   einmal übertragen. Während der Übertragung zeigt die Laufakte „↻ Wird gerade übertragen“;
   Stornieren geht erst danach (höchstens 5 Minuten).

**Projekte:** Gehört ein Ticket zu einem [Projekt](kapitel:projekte), steht bei seinen Positionen
„Projekt: Name“, und unter der Tabelle fasst „Nach Projekt“ Stunden und Betrag zusammen. Das ist
nur Anzeige. Die Positionen werden wie immer nach Tätigkeit und Vertrag gerechnet.

> [!warnung] **Vor der ersten echten Übertragung nach lexoffice oder sevDesk** einmal mit einem
> Sandbox- bzw. Testzugang prüfen: Kontaktsuche, Steuerart (Inland, EU-Reverse-Charge, Drittland)
> und Beträge des angelegten Entwurfs. Die Übertragung ist bisher nur im Demo-Modus und gegen
> Attrappen getestet, nicht gegen die echten Schnittstellen.

**Steuerfall:** Steht im Kundenstamm „EU-Ausland, Reverse Charge“ oder „Drittland“, rechnet der
Lauf mit 0 % Umsatzsteuer und druckt den Pflichthinweis auf den Beleg; DATEV bucht auf das
Erlöskonto dieses Steuerfalls aus der Vorlage. Fehlt der gewählten DATEV-Vorlage dieses Konto
(ältere Vorlagen), lässt sich der Lauf mit ihr nicht festschreiben — die Meldung nennt das Konto
(SKR03 8336 bzw. 8338); Vorlage in den Einstellungen ergänzen oder ohne Vorlage festschreiben. Für Reverse Charge braucht der Kunde eine USt-ID
eines anderen EU-Staats; fehlt sie oder ist sie deutsch, rechnet der Entwurf wie Inland und das
Festschreiben ist gesperrt, bis Stammdaten oder Steuerfall stimmen. Der DATEV-Export trägt die
USt-ID des Kunden dann in das Feld „EU-Land u. UStID“ ein. Wer den Steuerfall nach dem Entwurf ändert, muss den Entwurf neu rechnen.

Zeit, die jemand später mit einem Datum im schon abgerechneten Monat nachträgt, kommt als
**Nachzügler** in den nächsten Lauf. Ältere offene Zeiten aus der Zeit vor dem ersten Lauf nimmt
der erste Lauf nicht mit.

**Storno** (eigenes Recht „Abrechnungsläufe stornieren“): nur mit Grund. Die Positionen sind
danach wieder frei, der Lauf bleibt als „✕ storniert“ sichtbar. Ein übertragener sevDesk-Entwurf
wird gelöscht. Bei lexoffice erscheint der Hinweis, den Beleg dort zu stornieren. Der DATEV-Export
eines stornierten Laufs ist die Gegenbuchung.

> [!hinweis] Festgeschriebene Läufe werden nie gelöscht, auch nicht, wenn der Kunde endgültig aus
> dem Kundenstamm gelöscht wird (Aufbewahrung, GoBD). Es verschwinden nur die Rohdaten (Zeiten,
> Material). Die Prüfsumme in der Laufakte zeigt, ob der gespeicherte Lauf unverändert ist.

Weiterhin da: der **Leistungsnachweis** (Auswertung → Leistungsnachweis; Kunde und Zeitraum;
Tabelle, PDF, CSV, Rechnungs-CSV mit Pauschale und Mehrstunden, dazu der Knopf
**Rechnungs-Export (CSV)** im Kopf der Seite) und der **Monatsbericht** (Auswertung →
Monatsberichte, PDF je Kunde, „Alle als ZIP“, auf Wunsch automatisch am Monatsersten). Was im
Monatsbericht seit dem Kundenbericht alles steht (Verfügbarkeit, Geräte und Sicherheit, Fristen,
Zufriedenheit) und die Monatsübersicht aller Kunden als CSV steht im Kapitel [Berichte und
Monatsbericht](kapitel:berichte).

**Berichte** (Auswertung → Berichte) zeigen über alle Kunden: Tickets je Kunde und Monat,
Durchlaufzeit, SLA-Quote, Auslastung und häufigste Kategorien.

# Exportvorlagen einrichten (Administration)

[Einstellungen](app:settings) → **Abrechnung**. Die erste Vorlage ist der Standard.

| Art | Was sie liefert | Einzustellen |
|---|---|---|
| DATEV-Buchungsstapel | CSV für das Steuerbüro (EXTF), eine Buchung je Steuersatz, Belegfeld 1 = Laufnummer | Berater- und Mandantennummer, Wirtschaftsjahr-Beginn, Sachkontenlänge, SKR 03/04, Erlöskonto je Steuersatz, optional Sammeldebitor |
| CSV | Datei für ein Fakturaprogramm | Spalten und Reihenfolge, Trennzeichen, Dezimalzeichen, Datum, BOM |
| PDF-Beleg | Beleg zum Lauf | Kopf- und Fußtext |
| lexoffice, sevDesk | Rechnungsentwurf per API | API-Schlüssel (maskiert, nach dem Speichern nie wieder angezeigt) |

Debitor im DATEV-Export ist das **DATEV-Debitorenkonto** aus der Karte „Abrechnung“ der
Kundenakte, sonst die dort eingetragene **Debitorennummer**. Ist eine davon eingetragen, muss sie
Sachkontenlänge + 1 Ziffern haben — sonst lehnt schon das Festschreiben (mit DATEV-Vorlage) bzw. der
Export mit einem Hinweis ab, statt auf einen anderen Debitor auszuweichen. Ist nichts eingetragen,
gilt die Kundennummer, wenn sie passt, sonst der Sammeldebitor. lexoffice und sevDesk nehmen die in der Kundenakte
hinterlegte **Kontakt-Kennung**; ohne sie suchen sie den Kontakt über die Kundennummer. Ohne
eindeutigen Treffer bricht die Übertragung mit „Kontakt im Buchhaltungssystem anlegen oder
zuordnen“ ab. Angelegt wird dort nie etwas von selbst. Ein **Zahlungsziel** am Kunden gilt vor dem
der Vorlage.

Diese Angaben übernimmt der Lauf beim **Festschreiben** in seinen Beleg. Wer sie danach in der
Kundenakte ändert, ändert bereits festgeschriebene Läufe nicht — für einen neuen Debitor den Lauf
stornieren und neu festschreiben. Ist der Kundenstamm beim Festschreiben nicht erreichbar, lehnt der
Service Desk ab („Kundenstamm nicht erreichbar, bitte später festschreiben“) — ein Beleg ohne
Abrechnungsstamm ginge womöglich an den falschen Debitor.

Ohne API-Schlüssel läuft eine lexoffice- oder sevDesk-Vorlage im **Demo-Modus**: die Übertragung
wird nur simuliert. „Beispieldatei herunterladen“ zeigt, wie eine DATEV- oder CSV-Datei aussieht.
Der Schalter „Datensparsam“ schreibt statt Beschreibung und Mitarbeiter nur Zeitart, Datum und
Ticketnummer in die Positionen.

> [!hinweis] Wer Preise und Beträge sehen und Exporte mit Beträgen ziehen darf, ist ein eigenes
> Recht in den Rollen (zum Beispiel für die Buchhaltung). Ohne das Recht fehlen die Beträge.
> Abrechnungsläufe und ihr Storno sind zwei weitere Rechte, ab Werk aus.
