---
titel: Zeiten und Abrechnung
teil: ablaeufe
reihenfolge: 8
kurz: Zeit richtig erfassen, Verträge und Kontingente, Leistungsnachweis, Monatsbericht und Rechnungsexport zum Monatsende.
---

Abgerechnet wird, was im [Service Desk](app:tickets) als Zeit an Tickets steht. Eine Rechnung
schreibt das System nicht selbst. Es liefert den Leistungsnachweis und einen Export für die
Buchhaltung.

# Zeit erfassen

- An jedem Ticket: **„Zeit erfassen“** (Minuten, Datum, Beschreibung, abrechenbar ja/nein) oder
  die Stoppuhr **„Zeit messen“**.
- Die Beschreibung steht später beim Kunden auf dem Leistungsnachweis. Schreib sie so, dass er sie
  versteht.
- **Nicht abrechenbar** (Kulanz, eigener Fehler) steht trotzdem auf dem Nachweis, mit Betrag null.
  So sieht der Kunde, was wir für ihn getan haben.
- Eine Zeitbuchung löschen verlangt eine Bestätigung und steht danach im Verlauf des Tickets.

# Verträge und Kontingent

| Vertragsart | Wie abgerechnet wird |
|---|---|
| Stundenpaket | Abrechenbare Zeit läuft gegen das Kontingent der Periode (Monat, Quartal, Jahr oder einmalig). |
| Flatrate | Pauschal, kein Kontingent. Die Zeit dient dem Überblick. |
| Einzelabrechnung | Jede abrechenbare Minute × Stundensatz. |

Der Kontingentbalken zeigt Prozent und Wort: „verfügbar“, „fast aufgebraucht“ (ab 80 %),
„überschritten“. Läuft ein Vertrag in 30 Tagen ab, steht „läuft bald ab“ daneben.

# Zum Monatsende

1. Gespeicherte Ansicht **„Gelöst, nicht abgerechnet“** durchgehen: fehlen Zeiten, stimmen die
   Beschreibungen?
2. **Leistungsnachweis** (Verwaltung → Leistungsnachweis): Kunde und Zeitraum wählen. Ausgabe als
   Tabelle, **PDF** mit beiden Logos, **CSV** oder **Rechnungsexport** (eine Zeile je Zeiteintrag,
   gruppiert nach Vertrag, mit Stundensatz und Betrag) für die Buchhaltung.
3. **Monatsbericht** (Mehr → Monatsberichte): je Kunde und Monat ein PDF mit Kennzahlen, SLA-Quote,
   Ticketliste und Kontingentverbrauch. Für alle Kunden mit Aktivität gibt es „Alle als ZIP“.
   Auf Wunsch verschickt der Service Desk ihn am Monatsersten automatisch an das Team (Schalter in
   der Verwaltung, Vorgabe aus).

**Berichte** (Verwaltung → Berichte) zeigen über alle Kunden: Tickets je Kunde und Monat,
Durchlaufzeit, SLA-Quote, Auslastung und häufigste Kategorien.

> [!hinweis] Wer Preise und Beträge sehen und Exporte mit Beträgen ziehen darf, ist ein eigenes
> Recht in den Rollen (zum Beispiel für die Buchhaltung). Ohne das Recht fehlen die Beträge.
