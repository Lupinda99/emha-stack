---
titel: Berichte und Monatsbericht
teil: ablaeufe
reihenfolge: 11
kurz: Der Kundenbericht für einen Monat mit Tickets, SLA, Zeiten, Verfügbarkeit, Geräten und Sicherheit, Fristen und Zufriedenheit, die Monatsübersicht aller Kunden als CSV, ZIP und der automatische Versand.
---

Der **Monatsbericht** ist der eine Bericht über einen Kunden und einen Kalendermonat. Er sammelt, was
sonst in verschiedenen Apps steht: Tickets und SLA, Zeiten und Verträge aus dem
[Service Desk](app:tickets#/monatsbericht), die Verfügbarkeit aus der Überwachung, Geräte und Sicherheit
aus der Dokumentation, Fristen und, wenn es die Auswertung gibt, die Zufriedenheit. Ablegen und
weitergeben geht als PDF und CSV. Der Bericht wird nur erzeugt und abgelegt, an Kunden verschickt
er sich nie von selbst.

# Bericht öffnen

[Service Desk](app:tickets#/monatsbericht) → Auswertung → **Monatsberichte**. Kunde und Monat wählen
(Vorgabe ist der Vormonat), **„Anzeigen“**. Oben stehen **PDF** (mit Logos) und **Drucken**. Das PDF
ist dasselbe wie die Ansicht auf dem Bildschirm. Zum Öffnen reicht das Recht „Leistungsnachweis,
Monatsberichte und Auswertungen sehen“.

# Was im Bericht steht

Die Reihenfolge ist im PDF und auf dem Bildschirm dieselbe.

| Abschnitt | Inhalt | Woher |
|---|---|---|
| **Zusammenfassung** | je eine Zeile pro Bereich: Tickets, SLA, erfasste Zeit, Verfügbarkeit, Patch-Stand, Datensicherung, Virenschutz, Fristen, Zufriedenheit | alle Quellen |
| **Tickets und SLA** | neu, gelöst, zurzeit offen, Reaktions- und Lösungszeit (Median, 90. Perzentil), SLA-Einhaltung als Wort, Ticketliste | Service Desk |
| **Zeiten** | Verträge und Kontingent, Tätigkeiten je Zeitart und je Mitarbeiter | Service Desk |
| **Verfügbarkeit** | Gesamtverfügbarkeit, je überwachtem Dienst Verfügbarkeit, Störungen und Ausfallminuten | [Überwachung](app:status) |
| **Geräte und Sicherheit** | Geräte gesamt und mit Agent, Patch-Stand, Datensicherungsläufe (erfolgreich, Warnung, fehlgeschlagen), Virenschutz-Funde, am Monatsende offene Alarme und — wenn beim Kunden Soll-Vorgaben gelten — der **Sicherheits-Grundschutz** (Prozentwert des letzten Abgleichs, je Vorgabe die Geräte, die erfüllen, abweichen oder unbekannt sind) | [Dokumentation](app:doku) |
| **Fristen** | alles, was in den nächsten 90 Tagen abläuft oder schon überfällig ist: Verträge, Lizenzen, Zugangsdaten-Erneuerung, Garantie, Domains | Service Desk und Dokumentation |
| **Zufriedenheit** | Durchschnitt, Zahl der Bewertungen, Antwortquote | Service Desk (nur wenn vorhanden) |
| **Hinweise** | Quellen ohne Daten und wie die Zahlen gemeint sind | |

Zahlen stehen mit Einheit (Prozent, Stunden, Minuten), Daten als TT.MM.JJJJ in deutscher Ortszeit.
Zustände stehen als Wort und Zeichen, nie nur als Farbe: „✕ überfällig seit 4 Tagen“, „! in 20 Tagen“,
„✓ in 86 Tagen“.

> [!hinweis] **„Keine Daten verfügbar“** heißt: Die Quelle war beim Erstellen nicht erreichbar, kennt den
> Kunden nicht oder bietet die Auswertung noch nicht an. Der Bericht entsteht trotzdem, der Abschnitt
> zeigt den Grund. Eine Zahl wird dann nie geraten: weder 0 noch 100 Prozent. Fehlt die
> **Zufriedenheit** ganz, gibt es die Auswertung (noch) nicht oder dein Konto darf sie nicht sehen. Dann
> entfällt der Abschnitt.

**Wie die Zahlen gemeint sind:**

- **Verfügbarkeit**: Anteil der erfolgreichen Prüfungen aller überwachten Dienste (Website, Mailserver,
  Port, Ping, DNS), gewichtet nach der Zahl der Prüfungen. Zertifikate, Domain-Ablauf, Backup-Signale und
  Mail-Sicherheit gehören nicht dazu. Der Monat läuft von Mitternacht bis Mitternacht in Ortszeit.
- **Patch-Stand**: Anteil der Geräte mit Agent ohne ausstehendes Update, Stand der Berichtserstellung.
  Dasselbe gilt für Online-Zahlen und offene Tickets. Das sind keine Monatswerte.
- **Offene Alarme am Monatsende**: zum Monatsende noch nicht gelöst. Zurückgestellte Alarme und interne
  Sonderalarme (Vorfall-Modus, Gesundheits-Tor, Standort offline) zählen nicht.
- **Fristen**: gerechnet ab dem Tag der Erstellung, nicht ab dem Berichtsmonat.
- **Sicherheits-Grundschutz**: der Kundenbericht ist eine Lieferung an den Kunden, kein RMM-Werkzeug. Wer ihn
  erzeugen darf („Leistungsnachweis, Monatsberichte und Auswertungen sehen“), sieht den Block auch ohne das
  Recht „RMM ansehen“. Ohne Soll-Vorgaben beim Kunden fehlt er ganz.

# Hardwarealter im RMM-Monatsbericht

Der **RMM-Monatsbericht** (PDF je Kunde, [Dokumentation](app:doku) → RMM → Monatsberichte oder im Kundenkopf
„Monatsbericht“) hat den Abschnitt **Hardwarealter**. Er rechnet aus dem **Anschaffungsdatum** der
dokumentierten Geräte, gezählt ab dem Tag der Erstellung (Berliner Ortszeit), und zeigt:

- die **Verteilung**: unter 3 Jahre, 3 bis 5 Jahre, über 5 Jahre, dazu in der Übersicht die Zeile „Hardware
  älter als 5 Jahre: n von m Geräten mit Anschaffungsdatum“;
- die **ältesten zehn Geräte** mit Anschaffung, Alter in Jahren und **Garantie-Stand** („Garantie bis …“,
  „Garantie abgelaufen am …“ oder „Garantie unbekannt“).

Ist bei keinem Gerät des Kunden ein Datum gepflegt, steht nur der Satz **„Keine Anschaffungsdaten
gepflegt.“**. Geräte ohne Datum zählen nirgends mit, das Alter wird nie geschätzt. Das Datum pflegst du im
Geräteformular, über den Excel-Import oder den kombinierten Geräte-Import; siehe
[Kunden dokumentieren](kapitel:kunden-dokumentieren). Auf der Seite „Kunden mit Agent“ des RMM-Lagebilds steht dazu die Spalte
**> 5 Jahre**, sobald irgendwo ein Datum steht; die Zahl führt in die Gerätetabelle des Kunden mit dem Filter
„Älter als 5 Jahre“.

# Monatsübersicht aller Kunden (CSV)

Im Reiter Monatsberichte: **„Monatsübersicht (CSV)“** neben „Alle als ZIP“. Die Datei hat **eine Zeile je
Kunde** mit den Kennzahlen aller Abschnitte, Semikolon-getrennt mit Umlauten für Excel, Dezimalzeichen
Komma. Sie zeigt alle aktiven Kunden, auch ohne Aktivität im Monat. Kunden im Papierkorb fehlen.

- **Leere Zelle** heißt: keine Daten (nicht 0). Die letzte Spalte **Datenstand** nennt, was fehlte,
  zum Beispiel „ohne Verfügbarkeit“.
- Es stehen **keine Beträge** darin. Dafür reicht das Recht zum Ansehen der Berichte, nicht „Preise
  sehen“.

# ZIP, Kundenportal und automatischer Versand

- **Alle als ZIP**: ein PDF je Kunde mit Aktivität im Monat. Kunden ohne Ticket oder erfasste Zeit
  bekommen kein leeres PDF.
- **Im Kundenportal zeigen**: schreibt die jetzige Fassung des Berichts fest (mit allen Abschnitten).
  Der Kunde sieht sie unter „Berichte & Nachweise“. Spätere Nachbuchungen ändern sie nicht. Kontakte mit
  dem Zugang „alle Tickets“ sehen sie.
- **Automatischer Versand** ([Einstellungen](app:settings) im Service Desk, Vorgabe aus): am 1. des Monats
  zwischen 6 und 8 Uhr geht der Bericht jedes Kunden mit Aktivität im Vormonat als PDF an alle mit dem
  Recht zum Ansehen der Berichte, nie an Kunden. **Doppelversand-Schutz**: Der Versand merkt sich den
  Monat in der Datenbank. Ein Neustart im Sendefenster verschickt nicht noch einmal. Scheitert ein
  Kunde, versucht es der nächste Takt im Fenster erneut, ohne die schon zugestellten Berichte zu
  wiederholen.
