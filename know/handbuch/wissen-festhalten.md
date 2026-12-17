---
titel: Wissen festhalten
teil: ablaeufe
reihenfolge: 4
kurz: Einträge erfassen und strukturieren lassen, gut finden, aktuell halten, im Wissensportal ordnen und einzeln an Kunden freigeben.
---

Die [Wissensdatenbank](app:know) sammelt, was wir im Alltag herausfinden: Störungen und ihre
Lösung, Anleitungen, Kundenbesonderheiten. Jeder Eintrag hat dieselbe Form: **Problem** und
**Lösung in Schritten**.

> [!hinweis] Das Handbuch, in dem du gerade liest, gehört nicht zu den Einträgen. Es erklärt das
> System selbst und wird mit der Software ausgeliefert. Einträge schreibt ihr, das Handbuch nicht.

# Einen Eintrag erfassen

1. **„Eintrag erfassen“** oben rechts.
2. Eine **Vorlage** wählen: Störung & Lösung, Anleitung, Checkliste, Kundenspezifische
   Besonderheit oder Bekanntes Problem.
3. Problem und Lösung **in eigenen Worten** eintippen, ruhig ungeordnet.
4. **„Strukturieren lassen“**: die KI macht daraus Titel, Kategorie, Tags, Problem und Schritte.
   Es öffnet sich eine Vorschau.
5. In der Vorschau alles prüfen und korrigieren. Die Liste **„Ähnliche Einträge“** zeigt, ob es
   das schon gibt.
6. **Sichtbarkeit** wählen: *intern* (allgemein), *kundenspezifisch* (mit Kunde) oder *gilt für
   alle Kunden*.
7. **Speichern**.

Ein geöffneter Eintrag hat eine eigene Adresse (`?entry=…` in der Adressleiste): **Zurück** im Browser schließt ihn, und **Mehr** → *Link kopieren* gibt die Adresse an Kollegen weiter. Dort stehen auch PDF, Verlauf, Freigeben, Anpinnen, *Zum Wissensportal* und als letzter, roter Eintrag Löschen; **Bearbeiten** bleibt als Hauptknopf daneben.

Nach dem Speichern kannst du den Eintrag bearbeiten, Bilder direkt aus der Zwischenablage
einfügen, Anhänge hochladen und über **„Siehe auch“** mit anderen Einträgen verknüpfen.

Aus einem gelösten Ticket geht es noch schneller, siehe [Eine Störung
bearbeiten](kapitel:stoerung-bearbeiten#nach-der-loesung-wissen-festhalten).

> [!warnung] Keine Passwörter in Einträge schreiben. Die Erfassung warnt, wenn etwas wie ein
> Passwort aussieht. Zugangsdaten gehören in die Dokumentation.

# Suchen und fragen

Die Suche versteht mehr als Stichwörter. Die Kurzform steht als Hinweis unter dem Suchfeld:

| Eingabe | findet |
|---|---|
| `Drucker scan` | Einträge mit beiden Wörtern |
| `"SIP Trunk"` | genau diese Wortfolge |
| `kategorie:Netzwerk` | nur diese Kategorie |
| `tag:3CX` | nur Einträge mit diesem Tag |
| `kunde:Musterbau` | nur Einträge dieses Kunden, auch unter einem früheren Namen |
| `-Fritzbox` | ohne dieses Wort |

**„Mit KI fragen“** beantwortet die Frage im Suchfeld direkt aus unseren Einträgen und nennt die
Quellen. Die Sprechblase unten rechts öffnet den Assistenten als Seitenpanel und führt ein Gespräch mit Rückfragen; die Seite daneben bleibt bedienbar, **Esc** schließt das Panel. Beide antworten nur aus
unseren Einträgen, nie aus allgemeinem Wissen, und sagen dazu, wie verlässlich die Quellen sind.

# Aktuell halten

- Jeder Eintrag hat einen **Prüfzyklus** je Kategorie (Vorgabe zwölf Monate). Überfällige Einträge
  tragen „Prüfung fällig“. „Als geprüft markieren“ setzt den Zyklus neu. Einträge, die aus einem
  Ticket entstanden sind, stehen sofort dort und bleiben es, bis jemand sie geprüft hat.
- Unter **Mehr** gibt es die Listen *Prüfung fällig*, *Kritisches Feedback* (als nicht hilfreich
  bewertet) und *Wissenslücken* (Fragen an den Assistenten, zu denen es keinen Eintrag gab).
- Jede Bearbeitung legt eine **Version** an. Die Versionsliste zeigt Wort für Wort, was sich
  geändert hat, und stellt alte Stände wieder her.
- Hat jemand anderes den Eintrag gespeichert, während du ihn bearbeitet hast, speichert die
  Wissensdatenbank nicht still darüber, sondern zeigt einen Hinweis und lädt auf Wunsch die aktuelle
  Fassung.
- Kundeneinträge hängen am Kunden aus dem Kundenstamm, nicht am Namen. Wird ein Kunde umbenannt
  oder zusammengeführt, bleiben seine Einträge im Filter und im Assistenten. Ältere Einträge ohne
  Verknüpfung ordnet die Wissensdatenbank über den Namen zu, wenn er eindeutig ist. Was sie nicht
  eindeutig zuordnen kann, steht unter **Mehr** → *Kundenzuordnung prüfen*: Eintrag öffnen,
  bearbeiten und den Kunden aus der Liste wählen.

Bearbeiten darf jeder. Löschen darf nur, wer den Eintrag angelegt hat, oder ein Administrator.

# Das Wissensportal: eigene Startseite

Der Reiter **Wissensportal** (neben **Suche**, dem ersten Reiter) ist deine eigene Startseite in der Wissensdatenbank. Du legst **Bereiche**
an und legst dort Einträge, Links, Notizen und gespeicherte Suchen ab, zum Beispiel „Telefonie“
oder „Kunde Musterbau“.

- Beim Anlegen wählst du **„Nur für mich“** oder **„Mit allen Kollegen teilen“**.
- Geteilte Bereiche ändert, wer sie angelegt hat, und wer das Recht dazu hat.
- Geteilte Bereiche, die dich nicht betreffen, kannst du ausblenden. Du kannst sie auch als eigene
  Kopie übernehmen.
- In der Detailansicht eines Eintrags legt **Mehr** → *Zum Wissensportal* ihn in einen Bereich.

# An Kunden weitergeben

Einen einzelnen Eintrag kannst du über einen **Freigabelink** ohne Anmeldung lesbar machen, mit
Ablaufdatum. Der Link lässt sich jederzeit widerrufen und zählt die Aufrufe. Bei internen und
kundenspezifischen Einträgen fragt die Wissensdatenbank vorher nach, ob der Link wirklich raus
soll. Solange ein Freigabelink gilt, ändern nur der Ersteller und Admins den Inhalt des Eintrags —
der Empfänger sieht den Eintrag live. Alternativ gibt es
jeden Eintrag als **PDF** mit beiden Logos.

# Import und Export

Unter **Mehr** → Importieren nimmt die Wissensdatenbank CSV, Excel, PDF und Text an. Aus Excel,
PDF und Text macht die KI Vorschläge, die du einzeln prüfst, bevor etwas gespeichert wird. Zeilen,
die die Prüfung nicht bestehen (etwa ein zu langer Titel), werden mit Grund gemeldet statt
gespeichert.
„Exportieren (CSV)“ gibt alle Einträge aus.
