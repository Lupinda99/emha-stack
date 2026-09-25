---
titel: Wiederkehrende Abläufe
teil: ablaeufe
reihenfolge: 7
kurz: Runbooks für On- und Offboarding, Wartung und Übungen, mit Zeitplänen und Nachweis; Wartungspläne im Service Desk.
---

Was regelmäßig gleich abläuft, soll jedes Mal gleich gut ablaufen, egal wer es macht. Dafür gibt
es zwei Werkzeuge:

- **Runbooks** für Abläufe mit vielen Schritten, die abgehakt und nachgewiesen werden
  (Mitarbeiter-Onboarding beim Kunden, Offboarding, Neukunden-Aufnahme, Notfallübung).
- **Wartungspläne** im Service Desk für Arbeiten, die als wiederkehrendes **Ticket** laufen sollen
  (monatliche Serverwartung, Quartalsprüfung).

# Runbooks: Vorlage und Durchlauf

In [Runbooks](app:runbooks) ist eine **Vorlage** die Schrittliste, ein **Durchlauf** die einzelne
Ausführung für einen Kunden.

1. **Vorlagen** → „+ Vorlage“: Name, Kategorie, Schritte. Je Schritt Titel, Beschreibung, Rolle,
   geschätzte Minuten und ob er Pflicht ist.
2. **Durchläufe** → „+ Durchlauf“: Vorlage, Kunde, Betreff (etwa der Name der neuen Mitarbeiterin),
   Zuständige Person, Fälligkeitsdatum.
3. Im Durchlauf Schritte **abhaken**, Notizen und einen Nachweis-Link je Schritt eintragen.
   Pflichtschritte lassen sich nur mit Begründung überspringen. Einen abgehakten Schritt wieder zu
   öffnen geht nur mit Begründung; der vorige Stand bleibt im **Verlauf** stehen.
4. Sind alle Schritte erledigt oder übersprungen, ist der Durchlauf automatisch „Erledigt“. Dieser
   Stand wird festgeschrieben. Ändert danach noch jemand etwas, zeigt der Durchlauf „nach Abschluss
   geändert“.
5. **Nachweis drucken**: Kunde, Betreff, Vorlagenversion, Quelle, Ticket, Gerät und je Schritt wer,
   wann, welche Notiz und welcher Nachweis-Link, dazu Änderungen nach Abschluss und
   Unterschriftszeilen.

Ein Durchlauf ist eine **Kopie** der Vorlage. Änderst du die Vorlage später, ändern sich laufende
Durchläufe nicht.

> [!tipp] Auf dem Handy zeigt der **Arbeitsmodus** einen Schritt pro Bildschirm, mit großen Knöpfen
> für „Erledigt“ und „Überspringen“. Praktisch vor Ort beim Kunden.

# Automatisch starten

- **Zeitplan** an einer Vorlage (wöchentlich, monatlich, quartalsweise, jährlich) mit einem oder
  mehreren Kunden: zum Termin entsteht je Kunde ein Durchlauf, die Zuständigen bekommen eine Mail.
  Der Reiter **Automatisierung** zeigt alle Zeitpläne mit dem nächsten Termin und ein Protokoll,
  wer daran etwas geändert hat.
  - **Frist je Durchlauf** (Vorgabe 7 Tage): so lange nach dem Termin ist der Durchlauf fällig,
    danach gilt er als überfällig.
  - **Zuständig** ist eine Person oder eine Gruppe. Einen Gruppen-Durchlauf sieht jedes Mitglied
    unter „Meine Durchläufe“, bis jemand ihn übernimmt.
  - **„Nicht starten, solange der vorige Durchlauf offen ist“** (Vorgabe an): ist der letzte
    Durchlauf für den Kunden noch offen, entsteht kein zweiter. Der Zeitplan zeigt den
    übersprungenen Termin, die Übersicht meldet „Vorheriger Durchlauf noch offen“.
- **Regel „Ticket-Kategorie → Vorlage“**: passt die Kategorie eines Tickets, schlägt der Service
  Desk in der Ticketakte vor, das Runbook zu starten. Gestartet wird nur auf Klick, der Durchlauf
  ist dann mit dem Ticket verknüpft.

Ein Durchlauf kann ein Gerät tragen. Er erscheint dann in dessen Geräteakte.

# Wartungspläne im Service Desk

Im [Service Desk](app:tickets) unter Verwaltung → Wartungspläne: Titel, Kunde, Takt (wöchentlich,
monatlich, vierteljährlich, jährlich). Zum Termin entsteht ein Ticket mit der Quelle
„wartungsplan“. Der **Kalender** im Service Desk zeigt alle geplanten Termine als Monats- oder
Wochenansicht.

# Was nehme ich wann?

| Situation | Werkzeug |
|---|---|
| Viele Schritte, Nachweis mit Unterschrift nötig | Runbook |
| Eine Arbeit, die Zeit kostet und abgerechnet wird | Wartungsplan (Ticket) |
| Beides: Ticket für die Zeit, Checkliste für die Schritte | Wartungsplan plus Regel „Kategorie → Vorlage“ |
