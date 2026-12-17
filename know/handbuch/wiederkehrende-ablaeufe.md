---
titel: Wiederkehrende Abläufe
teil: ablaeufe
reihenfolge: 7
kurz: Runbooks für On- und Offboarding, Wartung und Übungen, mit Zeitplänen und Nachweis; wiederkehrende Tickets im Service Desk.
---

Was regelmäßig gleich abläuft, soll jedes Mal gleich gut ablaufen, egal wer es macht. Dafür gibt
es zwei Werkzeuge:

- **Runbooks** für Abläufe mit vielen Schritten, die abgehakt und nachgewiesen werden
  (Mitarbeiter-Onboarding beim Kunden, Offboarding, Neukunden-Aufnahme, Notfallübung).
- **Wiederkehrende Tickets** im Service Desk (früher „Wartungspläne“) für Arbeiten, die als wiederkehrendes **Ticket** laufen sollen
  (monatliche Serverwartung, Quartalsprüfung).

# Runbooks: Vorlage und Durchlauf

In [Runbooks](app:runbooks) ist eine **Vorlage** die Schrittliste, ein **Durchlauf** die einzelne
Ausführung für einen Kunden.

1. **Vorlagen** → „Vorlage anlegen“ oben rechts im Kopf: Name, Kategorie, Schritte. Je Schritt Titel, Beschreibung, Rolle,
   geschätzte Minuten und ob er Pflicht ist (Pflicht ist der Normalfall und wird in der Schrittliste nicht
   eigens markiert, nur optionale Schritte tragen das Wort „optional“). Über **„Felder & Logik“** bekommt ein Schritt
   Formularfelder (Text, Zahl, Ja/Nein, Auswahl, Datum, Datei — etwa „Seriennummer“ oder „Foto vom
   Übergabeprotokoll“), eine **Bedingung** („nur zeigen, wenn in Schritt 2 ‚Postfach nötig‘ = Ja“)
   und eine **Gruppe**, die ihn allein bearbeiten darf (etwa „Buchhaltung“).
2. **Durchläufe** → „Durchlauf anlegen“ oben rechts im Kopf: Vorlage, Kunde, Betreff (etwa der Name der neuen Mitarbeiterin),
   Zuständige Person, Fälligkeitsdatum.
3. Im Durchlauf Schritte **abhaken**, Felder ausfüllen, Dateien hochladen (Bilder, PDF, Text,
   Office bis 10 MB), Notizen und einen Nachweis-Link je Schritt eintragen. Solange ein
   **Pflichtfeld** leer ist, lässt sich der Schritt nicht abhaken. Schritte, deren Bedingung nicht
   zutrifft, stehen als „– entfällt“ da und zählen nicht mit. **Überspringen …** und **Wieder öffnen**
   stehen in der Schrittliste im **⋯** der Zeile; Pflichtschritte lassen sich nur mit
   Begründung überspringen. Einen abgehakten Schritt wieder zu öffnen geht nur mit Begründung; der
   vorige Stand bleibt im **Verlauf** stehen.
4. Sind alle Schritte erledigt oder übersprungen, ist der Durchlauf automatisch „Erledigt“. Dieser
   Stand wird festgeschrieben. Ändert danach noch jemand etwas, zeigt der Durchlauf „nach Abschluss
   geändert“.
5. **Nachweis drucken**: Kunde, Betreff, Vorlagenversion, Quelle, Ticket, Gerät und je Schritt wer,
   wann, welche Notiz, welcher Nachweis-Link, die ausgefüllten Felder und hochgeladenen Dateien (mit
   Prüfsumme), dazu Änderungen nach Abschluss und Unterschriftszeilen.

**Viele Durchläufe auf einmal**: in der Liste Durchläufe ankreuzen und dann **zuweisen**, eine
**Frist setzen** oder **abbrechen** (mit Begründung). Der Filter **Quelle** zeigt etwa nur
Durchläufe aus einem Zeitplan, aus Tickets oder Notfallübungen. **CSV exportieren** (im Menü **Mehr** im Kopf der Liste, sobald es Durchläufe gibt) liefert die gefilterte
Liste für die Abrechnung oder einen Bericht. Die Liste lädt seitenweise („Mehr laden“).

**Erinnerungen**: Durchläufe, die in den nächsten 24 Stunden fällig werden, stehen unter „Heute“ und
in der Glocke. Eine Mail „morgen fällig“ bzw. „überfällig“ gibt es, wenn das Ereignis unter
[Einstellungen → Benachrichtigungen](app:settings) eingeschaltet ist (Vorgabe aus).

Im Kopf eines einzelnen Durchlaufs stehen **Drucken** (Nachweis) und das Menü **Mehr**: dort liegen
**Durchlauf abbrechen …** und **Durchlauf löschen** (rot, nur Administratoren). Ein abgebrochener Durchlauf
lässt sich mit **Wieder aufnehmen** fortsetzen. Bei der **Vorlage** liegen **Versionshistorie**,
**Duplizieren** und **Archivieren** unter **Mehr**; im Reiter **Kunden** öffnet das **⋯**
einer Zeile **Durchläufe anzeigen**, **Umbenennen**, **Löschen** und **Im Kundenstamm öffnen**.

Ein Durchlauf ist eine **Kopie** der Vorlage. Änderst du die Vorlage später, ändern sich laufende
Durchläufe nicht.

> [!tipp] Auf dem Handy zeigt der **Arbeitsmodus** einen Schritt pro Bildschirm, mit großen Knöpfen
> für „Erledigt“, „Weiter →“ und „Überspringen …“ (ist der Schritt erledigt, wird **Weiter →** der
> Hauptknopf und „Wieder öffnen“ tritt zurück). **← Alle Schritte** führt in die Listenansicht.
> Praktisch vor Ort beim Kunden.

# Automatisch starten

- **Zeitplan** an einer Vorlage (wöchentlich, monatlich, quartalsweise, jährlich) mit einem oder
  mehreren Kunden: zum Termin entsteht je Kunde ein Durchlauf, die Zuständigen bekommen eine Mail.
  Der Reiter **Automatisierung** zeigt alle Zeitpläne mit dem nächsten Termin und ein Protokoll,
  wer daran etwas geändert hat. Der Hauptknopf im Kopf ist **Zeitplan anlegen**; Bearbeiten, Pausieren
  und Löschen einer Zeile stehen in ihrem **⋯**.
  - **Frist je Durchlauf** (Vorgabe 7 Tage): so lange nach dem Termin ist der Durchlauf fällig,
    danach gilt er als überfällig.
  - **Zuständig** ist eine Person oder eine Gruppe. Einen Gruppen-Durchlauf sieht jedes Mitglied
    unter „Meine Durchläufe“, bis jemand ihn übernimmt.
  - **„Nicht starten, solange der vorige Durchlauf offen ist“** (Vorgabe an): ist der letzte
    Durchlauf für den Kunden noch offen, entsteht kein zweiter. Der Zeitplan zeigt den
    übersprungenen Termin, die Übersicht meldet „Vorheriger Durchlauf noch offen“.
- **Regel „Ticket-Kategorie → Vorlage“**: passt die Kategorie eines Tickets, schlägt der Service
  Desk in der Ticketakte vor, das Runbook zu starten. Gestartet wird nur auf Klick, der Durchlauf
  ist dann mit dem Ticket verknüpft und übernimmt Zuständigen, Frist und Gerät des Tickets.
  Beginn, Abschluss und Abbruch erscheinen als **interner Kommentar im Ticket**. Mit dem Häkchen
  „Bei Abschluss Ticket auf ‚gelöst‘ setzen“ (oder später im Durchlauf unter „Bei Abschluss“)
  setzt der fertige Durchlauf das Ticket selbst auf gelöst.

Ein Durchlauf kann ein Gerät tragen. Er erscheint dann im Reiter Dokumentation der Geräteseite.

# Wiederkehrende Tickets im Service Desk

Im [Service Desk](app:tickets) unter **Einstellungen → Abläufe → Wiederkehrende Tickets**: Titel, Kunde, Takt
(wöchentlich, monatlich, vierteljährlich, jährlich), optional ein Zuständiger. Zum Termin entsteht
ein Ticket mit der Quelle „wartungsplan“. In der **Planung** (Woche oder Monat) zeigt der Schalter
„Wartungen einblenden“ alle fälligen Wartungen — mit Zuständigem in dessen Zeile neben seinen
Terminen, ohne Zuständigen gesammelt. Ein Klick öffnet den Plan zum Bearbeiten.

# Was nehme ich wann?

| Situation | Werkzeug |
|---|---|
| Viele Schritte, Nachweis mit Unterschrift nötig | Runbook |
| Eine Arbeit, die Zeit kostet und abgerechnet wird | Wiederkehrendes Ticket |
| Beides: Ticket für die Zeit, Checkliste für die Schritte | Wiederkehrendes Ticket plus Regel „Kategorie → Vorlage“ |
