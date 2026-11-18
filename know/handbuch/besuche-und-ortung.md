---
titel: Besuche beim Kunden automatisch erfassen
teil: ablaeufe
reihenfolge: 8
kurz: Das Handy erkennt Ankunft und Abfahrt beim Kunden. Daraus werden Besuche mit Arbeits- und Reisezeit, die du im Service Desk nur noch bestätigst.
---

Mit OwnTracks auf dem Handy merkt der [Service Desk](app:tickets), wann du bei einem Kunden ankommst und wieder
fährst. Daraus entsteht ein **Besuch**: Kunde, Datum, Zeit vor Ort, Anfahrt und Rückfahrt. Gebucht wird nichts
von allein. Du bestätigst jeden Besuch unter **Besuche** in der Leiste, wählst das Ticket (oder legst eins an) und
erst dann stehen Tätigkeit und Reisezeit am Ticket.

# Handy einrichten

1. **OwnTracks** aus dem App Store oder Google Play installieren (kostenlos).
2. Im Service Desk **Besuche → Handy einrichten → Einrichtungslink erzeugen**.
   - Am Handy geöffnet: **In OwnTracks öffnen** übernimmt alles auf einmal.
   - Am Rechner: Adresse, Benutzer und Passwort in OwnTracks unter *Einstellungen → Verbindung* eintragen,
     Modus **HTTP**. Das Passwort wird nur dieses eine Mal angezeigt.
3. In OwnTracks den Standortzugriff **„Immer“** erlauben. Sonst kommen Ankunft und Abfahrt bei gesperrtem Handy
   nicht an.

Danach musst du nichts mehr tun. Der Service Desk schickt dem Handy das Büro und die nächstgelegenen Kunden als
Bereiche (iOS erlaubt höchstens 20) und tauscht sie aus, während du unterwegs bist.

# Besuche bestätigen

Unter **Besuche** stehen alle Besuche, die noch bestätigt werden wollen. Die Zahl in der Leiste zeigt, wie viele es
sind. Ein Klick auf den Kunden öffnet **Besuch buchen**:

- **Ticket:** die offenen Tickets dieses Kunden, deine zuerst. Gibt es keins, **+ Neues Ticket anlegen** mit Titel.
- **Was wurde gemacht?** steht im Leistungsnachweis und ist Pflicht.
- **Arbeitszeit vor Ort:** vorbelegt mit dem Aufenthalt. Lässt du sie so, steht auch Von–Bis im Nachweis.
- **Anfahrt und Rückfahrt:** vorbelegt mit der gemessenen Zeit seit der Abfahrt am letzten Ort (Büro oder
  voriger Kunde). Ist sie deutlich länger als die Strecke hergibt (Tanken, Bäcker), steht dort die Schätzung.
  Die Kilometer sind geschätzt (Luftlinie × 1,3). Beides lässt sich ändern oder ausschalten.

Gebucht wird eine Tätigkeit **Vor-Ort-Service** und je Fahrt eine **Reisezeit (RZ)** mit Kilometern und Reiseart.
Besuche, die keine waren (Mittagspause neben dem Kunden), **verwirfst** du über „⋯“.

Gut zu wissen:

- Weniger als 5 Minuten an einem Ort gilt als Vorbeifahrt. Die Fahrt läuft dann einfach weiter.
- Liegen zwischen Abfahrt und Ankunft mehr als 3 Stunden, gibt es keine Anfahrt (Feierabend, privat).
- Den Beginn der ersten Anfahrt kennt der Service Desk nur, wenn das Büro einen Ort hat.

# Pausieren und löschen

Unter **Handy einrichten** kannst du die Ortung jederzeit **pausieren**, etwa nach Feierabend. In der Pause wird
nichts erfasst. **Gerät entfernen** löscht das Gerät und alle noch nicht gebuchten Besuche. Gebuchte Zeiten bleiben
am Ticket.

Gespeichert werden nur Ankunft und Abfahrt an bekannten Orten. Die letzte Position dient allein dazu, die
nächstgelegenen Kunden ans Handy zu schicken, und wird bei jeder Meldung überschrieben. Eine Bewegungsspur gibt es
nicht. Die Verwaltung sieht nur, ob und wann sich ein Handy gemeldet hat.

# Für die Verwaltung

**Einstellungen → Ortung & Besuche** (Recht „Einstellungen verwalten“):

- **Allgemein:** Ortung ein oder aus, Büroadresse (leer = Firmenanschrift aus Einstellungen ›
  Unternehmen; eine eigene Adresse oder Koordinaten weichen davon ab), Radius um einen Ort, Mindestaufenthalt, längste Fahrt,
  Aufbewahrung (unbestätigte und erledigte Besuche werden danach gelöscht) und die Vorgabe der Reiseart.
- **Kundenorte:** **Mit Kundenstamm abgleichen** liest die Adressen aus dem [Kundenstamm](app:customers) und sucht
  ihre Koordinaten bei OpenStreetMap. Wird eine Adresse nicht gefunden, setzt du die Koordinaten von Hand
  (Breite, Länge). Von Hand gesetzte Orte überschreibt kein Abgleich. Ein Kunde lässt sich auch ausschließen.
- **Geräte:** wer ein Handy eingerichtet hat, wann es sich zuletzt gemeldet hat und ob es pausiert ist. Ein Gerät
  einer ausgeschiedenen Person entfernst du hier.

Vor dem Einsatz alle Betroffenen informieren und, falls vorhanden, den Betriebsrat beteiligen.
