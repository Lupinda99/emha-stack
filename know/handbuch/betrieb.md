---
titel: Betrieb, Sicherung und Updates
teil: verwaltung
reihenfolge: 5
zielgruppe: admin
kurz: Was täglich gesichert wird, was im Ernstfall unersetzlich ist, wie Updates kommen und wo die technische Dokumentation liegt.
---

Dieses Kapitel ist die Kurzfassung für Administratoren. Die ausführliche technische Dokumentation
(Installation, Wiederherstellung Schritt für Schritt, Sicherheitskonzept) liegt im Repository im
Ordner `docs/betrieb/`, die Beschreibung jeder App in `docs/module/`.

# Sicherung

- **Täglich um 03:15 Uhr** werden alle Datenbanken, Datenordner und die Konfiguration gesichert.
- **14 Tage** werden aufbewahrt.
- **Einmal im Monat** spielt ein automatischer Test eine Sicherung probeweise zurück.
- Höchstens ein Tag Datenverlust, etwa zwei Stunden bis alles wieder läuft (Richtwerte).

> [!gefahr] Die Sicherungen liegen auf demselben Server. Fällt der Server ganz aus, sind sie mit
> weg. Eine Kopie an einem zweiten Ort (Speicher mit Schutz gegen Löschen) ist Sache des Betreibers.

> [!gefahr] Die Datei mit den Geheimnissen des Servers (`.env`) ist der wichtigste Teil der
> Sicherung. Ohne den Schlüssel darin sind alle verschlüsselten Passwörter der Dokumentation und
> der Einstellungen **für immer unlesbar**, auch mit perfekt wiederhergestellter Datenbank. Diese
> Datei gehört zusätzlich getrennt und sicher verwahrt.

# Geheimnisse und ihre Rotation

Jedes Geheimnis des Servers (Schlüssel, Passwörter der Apps untereinander) ist mit Zweck,
Herkunft und empfohlenem Wechselintervall beschrieben (`docs/betrieb/secrets.md`). Gewechselt wird
auf dem Server mit fertigen Skripten; jede Rotation wird mit Datum vermerkt, nie mit dem Wert.

- **[Einstellungen](kapitel:einstellungen) → System** zeigt je Schlüssel, wann er zuletzt gewechselt
  wurde, und markiert mit **„! fällig“**, was älter als empfohlen ist. Fällige Schlüssel stehen für
  Administratoren zusätzlich in der Aufmerksamkeit.
- **„– nur bei Verdacht“** heißt: Dieser Schlüssel wird nicht turnusmäßig gewechselt, weil ein
  Wechsel Daten unlesbar machen kann (etwa der Schlüssel der verschlüsselten Passwörter).
- **„– nicht protokolliert“** heißt: Für diesen Schlüssel gibt es noch keinen Eintrag, oft weil er
  gar nicht gesetzt ist.
- Kein Geheimnis landet im Protokoll der Apps: Werte werden vor dem Schreiben durch `[entfernt]`
  ersetzt.

# Updates

Neue Fassungen kommen als Versionen (`v2026.09`, Nachlieferungen `v2026.09.1`). Was sich geändert
hat, steht im `CHANGELOG.md` des Repositorys.

Ein Update legt vorher selbst eine Sicherung an, baut nur die geänderten Apps neu, spielt die
Anmelde-Einstellungen neu ein und prüft danach, ob alle Apps gesund sind. Während des Neustarts
sind einzelne Apps kurz nicht erreichbar. Deshalb außerhalb der Hauptzeiten einspielen.

# Wenn etwas nicht geht

1. **Eine App zeigt „nicht erreichbar“ im Cockpit**: Die anderen laufen weiter. Im
   [Monitoring](app:status) zeigt die Übersicht unter „Details“ den Zustand aller Dienste.
2. **Niemand kommt mehr rein**: Die Anmeldung selbst prüfen. Der Notfallzugang (Bootstrap-Konto)
   ist für genau diesen Fall da und gehört sicher verwahrt.
3. **Mails kommen nicht an**: [Einstellungen](kapitel:einstellungen) → E-Mail → „Verbindung
   testen“. Viele Hoster sperren ausgehend Port 25, dann über 587 oder 465 senden.
4. **Ein Kunde ist „verschwunden“**: im Papierkorb von Kunden nachsehen oder „Inaktive anzeigen“
   einschalten.

# Voraussetzungen des Servers

Ein Linux-Server (empfohlen 4 Kerne, 8 GB Arbeitsspeicher, 80 GB Platte), Docker, von außen
erreichbare Ports 80 und 443, ein DNS-Eintrag für die Domain und einen Platzhalter `*.<domain>`.
Für Websites zusätzlich `*.sites.<domain>`. Zertifikate holt der Server selbst.
