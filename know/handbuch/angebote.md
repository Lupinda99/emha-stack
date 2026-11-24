---
titel: Angebote und Beschaffung
teil: ablaeufe
reihenfolge: 10
kurz: Angebot mit Positionen (auch aus dem Artikelstamm) erstellen, als PDF per E-Mail senden, Annahme im Kundenportal oder von Hand eintragen, daraus Auftrag und Material am Ticket, Beschaffung je Position.
---

Ein Angebot entsteht im [Service Desk](app:tickets) über **Angebote** in der Seitenleiste oder direkt
aus einem Ticket (Menü **Aktionen → Angebot erstellen …**). Es bekommt beim ersten Versand eine eigene Nummer, hat Positionen mit Preisen,
ein Datum „Gültig bis“ und einen Status. Nimmt der Kunde es an, wird daraus ein Auftrag: die
Positionen stehen als Material am Ticket und laufen in den nächsten [Abrechnungslauf](kapitel:abrechnung).

**Rechte** (unter [Benutzer und Rechte](kapitel:benutzer-und-rechte), Bereich Service Desk →
Angebote): **Angebote ansehen**, **Angebote anlegen, ändern und Antworten des Kunden eintragen** und
**Angebote per E-Mail versenden**. Ein Angebot besteht aus Beträgen: Wer „Stundensätze und
Materialpreise sehen“ nicht hat, sieht in der Liste und in der Akte keine Beträge und darf Angebote
weder ändern noch versenden noch als PDF laden.

# Angebot anlegen

1. **Angebot anlegen** in der Liste, Kunde wählen, Betreff eintragen. Aus einem Ticket heraus
   kommen Kunde, Betreff und Ansprechpartner aus dem Ticket; das Ticket bleibt mit dem Angebot
   verknüpft.
2. In der Angebotsakte trägst du **Ansprechpartner** (aus den Kontakten des Kunden oder frei),
   **Betreff** und **Gültig bis** ein (Vorgabe: 30 Tage). Jede Änderung speichert sich selbst.
3. Unter **Positionen** fügst du Zeilen hinzu. Oben im Formular wählst du einen Artikel aus dem
   Artikelstamm (siehe unten); beim Tippen der Bezeichnung schlägt das Formular
   außerdem Artikel aus dem bisherigen Material vor (Artikelnummer, Einheit und zuletzt genutzter
   Preis werden übernommen); alles lässt sich auch **frei** erfassen. Je Position: Menge, Einheit,
   Einzelpreis netto, **Rabatt in Prozent**, Umsatzsteuer (19 %, 7 % oder 0 %) und ein Haken
   **Optionale Position**.
4. **Einleitung** und **Schlusstext** stehen im PDF. Über **Vorlage** fügst du eine Textvorlage
   ein (Art „Antwort“). Beide Texte lesen die Kunden: bitte in Sie-Form schreiben.

**Rechnen:** Die Zeile ist Menge × Einzelpreis, kaufmännisch auf den Cent gerundet; der Rabatt
wird vom Zeilenbetrag abgezogen (ebenfalls auf den Cent). Die Umsatzsteuer entsteht je Steuersatz
aus der Netto-Summe dieses Satzes, nicht je Zeile. **Optionale Positionen** stehen im Angebot, zählen
aber nicht in die Summe; sie kommen nur dazu, wenn der Kunde sie bei der Annahme wählt.

# Artikelstamm

Wiederkehrende Positionen (Hardware, Lizenzen, Pauschalen) pflegst du einmal unter
**Einstellungen → Stammdaten → Artikel** (Adresse `#/stammdaten/artikel`). Je Artikel:
**Artikel-Nr.** (eindeutig, Groß-/Kleinschreibung egal), **Bezeichnung**, **Einheit**, **Einzelpreis
netto** (leer = „Preis offen“), **Umsatzsteuer** (19 %, 7 %, 0 %), **Beschreibung** und ein Haken
**Aktiv**. Die Liste lässt sich nach Nummer und Bezeichnung durchsuchen.

- **Auswahl:** Im Dialog **Position hinzufügen** (Angebot) und **Material hinzufügen** (Ticket) steht
  oben **Aus dem Artikelstamm**, eine Liste mit Suchfeld. Die Wahl füllt Nummer, Bezeichnung,
  Einheit, Preis und – im Angebot – Beschreibung und Steuersatz aus. Beim Material gibt es keine
  Beschreibung und keinen Steuersatz, dort bleiben Notiz und Seriennummer unberührt.
- **Kopie, keine Kopplung:** Die Werte werden in die Position kopiert und lassen sich danach frei
  ändern. Eine spätere Preisänderung im Stamm ändert bestehende Angebote und Material nie.
- **Deaktivieren statt löschen:** Ein deaktivierter Artikel steht nicht mehr zur Auswahl; alte
  Angebote und Material tragen die Artikelnummer als Text weiter. Wieder aktivieren geht im Dialog
  oder im Zeilenmenü.
- **Rechte:** Anlegen, ändern und deaktivieren darf, wer **Kategorien, Tags, Vorlagen, Gruppen und
  Zeitarten verwalten** und **Stundensätze und Materialpreise sehen** hat. Die Auswahl in Angebot und
  Material steht allen offen, die dort arbeiten dürfen; ohne „Preise sehen“ fehlen dabei die Preise.

# Nummer und Status

Die Nummer folgt dem Kreis **AN-JJJJ-####** (zum Beispiel AN-2026-0007), je Jahr lückenlos. Sie wird
erst beim **ersten Versand** vergeben, zusammen mit dem Festschreiben der Version. Bis dahin heißt
das Angebot in Liste und Akte einfach **„Entwurf“**, und ein verworfener oder stornierter Entwurf
reißt keine Lücke in den Nummernkreis. Ein gescheiterter Versand (zum Beispiel noch nicht
versandfertig) verbraucht keine Nummer. Versendete Angebote werden nie gelöscht, nur storniert; eine
neue Version behält ihre Nummer.

| Status | Bedeutung |
|---|---|
| – Entwurf | Wird bearbeitet, der Kunde sieht es nicht. |
| → Versendet | Die Version ist festgeschrieben und beim Kunden. Im Kundenportal kann er antworten. |
| ✓ Angenommen | Der Kunde hat zugesagt (Portal oder von dir eingetragen). Der Auftrag ist angelegt. |
| ✕ Abgelehnt | Der Kunde hat abgelehnt. Mit einer neuen Version lässt sich erneut anbieten. |
| ! Abgelaufen | „Gültig bis“ ist vorbei, ohne Antwort. Im Portal nicht mehr annehmbar. |
| ✕ Storniert | Von uns zurückgezogen (mit Grund). |

# Versionen

Mit dem Versand wird die **Version festgeschrieben**: Positionen, Texte, Gültigkeit und der
Firmenstand (Name, Anschrift, USt-ID aus den Einstellungen) sind danach unveränderlich, auch in
der Datenbank. Eine Änderung nach dem Versand ist eine **neue Version** (**Neue Version …**): sie
startet als Kopie, die alte Version bleibt in der Akte lesbar (**Versionen → Ansehen / PDF**).
Solange die neue Version nicht versendet ist, ist das Angebot im Kundenportal nicht sichtbar;
**Überarbeitung verwerfen** stellt den vorigen Stand wieder her. Ein angenommenes Angebot ist
endgültig: Änderungen gehören dann an den Auftrag (das Ticket).

# PDF und Versand

- **PDF ansehen** (Menü **Aktionen** und in der Versionsliste): öffnet das Angebot im Firmen-Layout in einem
  neuen Browser-Tab; **PDF herunterladen** (Menü **Aktionen**) speichert die Datei. Ein Entwurf ist eine
  Vorschau mit dem Vermerk „ENTWURF“. In der Versionsliste steht bei der gerade angezeigten Version
  „✓ Wird angezeigt“, die übrigen öffnest du mit **Ansehen**.
- **Versenden …** öffnet die Rückfrage: Empfänger, Betreff und Text der Mail (mit Anhang, PDF) stehen
  zur Kontrolle und lassen sich ändern; danach fragt der Dialog noch einmal **„Jetzt senden“**. Beim
  ersten Versand steht in Betreff, Text und Dateiname noch der Platzhalter **[Angebotsnummer]** — er
  wird beim Senden durch die dann vergebene Nummer ersetzt. Ist
  der Ansprechpartner Portalkontakt, enthält der Text den Link zum Kundenportal. Deine Signatur
  aus den Einstellungen wird angehängt.
- Die Mail geht über den vorhandenen Mailweg (Einstellungen → E-Mail). Der **Text der Mail und der
  Anhang** stehen als Kopie im **Verlauf** des Angebots (Prüfsumme des PDF); am Ursprungsticket
  erscheint ein Verlaufseintrag.
- Scheitert die Zustellung, bleibt die Version festgeschrieben, die Nummer ist vergeben (der
  Nummernkreis bleibt lückenlos) und der Fehler steht im Verlauf. Der Dialog schließt mit der
  Fehlermeldung, die Akte zeigt einen Hinweis und **Erneut senden …** als Hauptaktion; das
  wiederholt genau diese Version, auch an eine andere Adresse. Auch als Erinnerung nutzbar
  (Menü **Aktionen**).

# Annahme

**Im Kundenportal** (Bereich **Angebote**): der Kunde sieht Positionen und Summen, lädt das PDF und
wählt **Angebot annehmen** oder **Ablehnen**. Für die Annahme gibt er seinen **vollständigen Namen** an, bestätigt
ausdrücklich, dass er berechtigt ist, und wählt gewünschte optionale Positionen. Festgehalten werden
**Name, Zeitstempel und IP-Adresse**. Er sieht nur Angebote seines eigenen Unternehmens; ein
Kontakt mit Zugang „eigene Vorgänge“ nur die, die an ihn adressiert sind. Ein abgelaufenes oder
inzwischen geändertes Angebot lässt sich nicht mehr annehmen.

**Von Hand:** **Als angenommen markieren …** (oder abgelehnt), wenn der Kunde per Telefon oder Mail
zugesagt hat. Name und Anmerkung stehen im Verlauf; auch ein abgelaufenes Angebot lässt sich so
noch annehmen.

# Auftrag und Material

Bei der Annahme entsteht der Auftrag automatisch:

- Hängt das Angebot an einem **offenen Ticket** des Kunden, kommen die Positionen dorthin. Sonst
  wird ein **neues Ticket** „Auftrag AN-…: Betreff“ angelegt (zuständig ist, wer das Angebot
  erstellt hat).
- Jede Position steht als **Material** am Ticket, **noch nicht abgerechnet**: sie erscheint im
  nächsten Abrechnungslauf des Kunden. Positionen mit Rabatt werden als **eine Pauschale zum
  Netto-Zeilenbetrag** übernommen („… (3 h à 95,00 €, 10 % Rabatt)“), damit die Abrechnung auf den
  Cent stimmt. Optionale Positionen kommen nur mit, wenn der Kunde sie gewählt hat.
- Klappt das Anlegen nicht, bleibt das Angebot angenommen und die Akte zeigt **Auftrag anlegen**;
  der Knopf wiederholt den Schritt, ohne etwas doppelt anzulegen.

**Hinweis:** Die Abrechnung nutzt für Material den Steuersatz des Vertrags, nicht den der
Angebotsposition.

# Beschaffung

Bei einem angenommenen Angebot führt die Karte **Beschaffung** je Position einen Stand: **offen**,
**bestellt**, **geliefert**. Jede Änderung steht im Verlauf. Die Beschaffung ist eine Gedächtnisstütze
und sperrt nichts: die Abrechnung des Materials hängt nicht vom Stand ab.

# Liste und Kundenakte

- Die Seite **Angebote** (Seitenleiste) zeigt alle Angebote mit Zählern je Status (**Offen**, Entwurf,
  Versendet, Angenommen, Abgelehnt, Abgelaufen, Storniert, Alle), Suche nach Nummer, Betreff und
  Kunde sowie Filter nach Kunde. Vom Ticket aus zeigt **Angebote zu diesem Ticket** die zugehörigen.
- In der [Kundenakte](kapitel:kundenstamm) steht die Kachel **Offene Angebote** (Entwürfe und
  versendete), sobald der Kunde Angebote hat; ein Klick öffnet die Liste dieses Kunden.

# Grenzen

- Aus einem Angebot entsteht keine Rechnung: die Rechnung mit Rechnungsnummer stellt weiter das
  Buchhaltungssystem aus. Eine Übergabe als **Angebot** an sevDesk oder lexoffice gibt es noch nicht.
- Keine Lieferantenbestellung und kein Wareneingang: die Beschaffung ist ein einfacher Stand je Position.
- Der Artikelstamm kennt keine Lagerbestände, Lieferanten oder Einkaufspreise und keine Staffelpreise; er ist eine Auswahlliste mit Vorgabewerten.
