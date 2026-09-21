# Auftrag: App — Daten gelöschter Kunden ausblenden, endgültiges Löschen mittragen (2026-09-21)

Gilt für genau EINE App (im Aufruf genannt; Variante-A-App mit lokaler Kundentabelle und
`lib/customers-sync.js`). Zuständigkeit: nur `<app>/` und `docs/module/<app>.md` (falls
vorhanden). Keine Commits. `lib/customers-sync.js` NICHT anfassen (byteidentische Kopie; sie
wurde zentral um `adapter.purge()` erweitert: ein Kunde mit `purgedAt` im Pull löscht die lokale
Kundenzeile und alle Zeilen der in `refs` angegebenen Tabellen/Spalten in einer Transaktion).

Anforderung des Nutzers: Was im Kundenstamm gelöscht wird, verschwindet überall (Papierkorb
30 Tage, dann endgültig). Heute setzt der Pull nur `active = 0` — die Datensätze des Kunden
(Tickets, Durchläufe, Monitore, Notfallpläne, Ansagen) bleiben in Listen und Zahlen sichtbar.

1. **Ausblenden**: Alle Listen, Übersichten, Kennzahlen, Berichte, Auswahlfelder und
   Hintergrundjobs der App behandeln Datensätze eines Kunden mit `active = 0` wie nicht
   vorhanden — JOIN auf customers mit `active = 1` (oder `customer_id IS NULL`). Ein zentraler
   Helfer (SQL-Fragment/Funktion) statt verstreuter Bedingungen. Direktaufruf eines solchen
   Datensatzes per ID: 404 mit Meldung „Kunde im Papierkorb". Der Kunden-Reiter zeigt inaktive
   Kunden weiterhin unter „Inaktive anzeigen" mit dem Wort „im Papierkorb" und Link zum
   Kundenstamm (Wiederherstellen passiert dort).
2. **Hintergrundjobs** (status: Scheduler/Checks/Alarme/Statusseiten; tickets: SLA, Mail-
   Eingang-Zuordnung, Wartungspläne; runbooks/emergency: keine) überspringen Datensätze
   inaktiver Kunden; offene Alarme/Vorgänge werden beim Inaktivwerden nicht neu erzeugt.
   Öffentliche Seiten (status `/p/<token>`, tickets `/f/<token>`) eines inaktiven Kunden → 404.
3. **`refs` vollständig**: prüfe per grep, dass JEDE Tabelle mit `customer_id` in `refs`
   steht (sonst bleiben Waisen nach dem Purge; bei FK ohne ON DELETE CASCADE schlägt der Purge
   fehl). Kindtabellen ohne eigene customer_id (z. B. ticket_comments → tickets) müssen über
   `ON DELETE CASCADE` an ihrem Elternteil hängen — prüfe das Schema und ergänze fehlende
   Kaskaden per additivem `migrate()`-Schritt (SQLite: Tabellen-Neuaufbau nur, wenn wirklich
   nötig; sonst reicht es, in `purge`-relevante Tabellen `refs` aufzunehmen).
4. **Tests** (≥ 6): inaktiver Kunde verschwindet aus Liste/Kennzahlen/Auswahl, 404 bei
   Direktaufruf, öffentliche Seite 404, Job überspringt, Purge über den Pull entfernt Kunde und
   alle Kinddaten (Zähler vorher/nachher je Tabelle), Restore (active = 1) macht alles wieder
   sichtbar.

Prüfung: portables Node 22 im Scratchpad, `--test "test/*.test.js"`. Abgabe: geänderte Dateien,
wörtliche Schlusszeilen der Tests, Liste der gefilterten Abfragen, `refs`-Liste.
