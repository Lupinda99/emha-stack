---
titel: Einen neuen Kunden aufnehmen
teil: ablaeufe
reihenfolge: 1
kurz: Vom Anlegen im Kundenstamm über Vertrag, Dokumentation und Monitoring bis zu Notfallkarte und Kundenportal.
---

Die Reihenfolge ist eine Empfehlung. Wichtig ist nur Schritt 1: Der Kunde entsteht **im
Kundenstamm**, alles Weitere hängt sich daran.

> [!tipp] Die Kundenakte führt dich mit der Karte **Einrichtung** durch diese Schritte: sie prüft,
> was in den anderen Apps schon steht, legt Portal-Einladung und Überwachung auf Knopfdruck an und
> öffnet für den Rest die richtige Stelle (siehe [Kunden](kapitel:kundenstamm), Abschnitt
> Einrichtung). Für eigene Zusatzschritte eignet sich weiter eine Runbook-Vorlage
> „Neukunden-Aufnahme“ in [Runbooks](app:runbooks).

# 1. Kunden anlegen

1. [Kunden](app:customers) öffnen → **Kunde anlegen**. Pflicht ist nur der Name, die
   Kundennummer vergibt die App selbst.
2. In der Kundenakte die **Stammdaten** ergänzen: Anschrift, Telefon, E-Mail, Website, Branche.
3. **Ansprechpartner** anlegen und genau einen als **Hauptkontakt** markieren. Er erscheint in den
   Listen aller Apps, im Notfallhandbuch und bekommt beim Kundenportal automatisch Zugang.
4. Das **Kundenlogo** hochladen (PNG oder JPEG, bis 1 MB). Es erscheint danach auf allen PDFs.
5. Passende **Tags** vergeben, etwa für Vertragsart oder Branche.

> [!warnung] Vor dem Anlegen kurz suchen, ob es den Kunden schon gibt. Doppelte Kunden lassen sich
> zwar zusammenführen, dafür braucht es aber ein eigenes Recht, und es lässt sich nicht
> rückgängig machen.

# 2. Vertrag im Service Desk

Im [Service Desk](app:tickets) unter **Serviceverträge** → „Vertrag anlegen“: Art (Stundenpaket,
Flatrate oder Einzelabrechnung), Periode, Beginn, Stundensatz und bei Bedarf eigene
SLA-Fristen je Priorität. Leere Fristen übernehmen den Standard. Neue Tickets des Kunden bekommen
den ersten aktiven Vertrag automatisch.

Soll der Kunde Störungen selbst melden, im Service Desk unter **Einstellungen → Stammdaten → Kunden-Meldeformulare** das **Meldeformular**
aktivieren und den Link weitergeben (siehe [Störung melden](kapitel:kunden-stoerung-melden)).

# 3. IT-Dokumentation beginnen

In der [Dokumentation](app:doku) den Kunden öffnen und die Bereiche füllen, am besten in dieser
Reihenfolge (die Geräte haben den eigenen Reiter **Geräte**, alles andere steht im Reiter **IT-Doku**):

1. **Netzwerk**: Standorte, Internetanschluss, IP-Bereiche, VLANs.
2. **Geräte**: Server, Firewall, Switches, Drucker, wichtige Arbeitsplätze.
3. **Zugänge**: Admin-Konten, Provider-Portale, Anwendungen. Passwörter werden verschlüsselt
   gespeichert.
4. **Benutzer** des Kunden.
5. **Lizenzen & Verträge** mit Ablaufdatum, damit die Fristen-Erinnerungen greifen.
6. **Dokumente**: Fließtext wie Netzwerkübersicht oder Backup-Konzept.

Wie das im Einzelnen geht, steht unter [Kunden dokumentieren](kapitel:kunden-dokumentieren).

# 4. Überwachung einrichten

Im [Monitoring](app:status) die wichtigsten Dienste des Kunden als Monitore anlegen: Webseite,
Mailserver, Zertifikate, Domain-Ablauf, E-Mail-Sicherheit. Für Backup-Jobs einen **Heartbeat**.
Auf Wunsch eine öffentliche **Statusseite** für den Kunden. Siehe
[Überwachen und alarmieren](kapitel:ueberwachen-und-alarmieren).

# 5. Notfallhandbuch

Im [Notfallhandbuch](app:emergency) den Kunden öffnen und im Reiter Handbuch **„Aus doku
übernehmen“** klicken. Das holt Ansprechpartner, kritische Systeme, Internet, Backup und
Dienstleister aus der Dokumentation. Danach Szenarien einfügen, prüfen, **Notfallkarte drucken**
und dem Kunden übergeben. Siehe [Einen IT-Notfall vorbereiten](kapitel:it-notfall).

# 6. Optional: Kundenportal

Soll der Kunde seine Tickets online sehen, schaltet ein Administrator in der Kundenakte das
**Kundenportal** ein und lädt die Ansprechpartner ein. Siehe
[Kundenportal einrichten](kapitel:kundenportal-einrichten).

# Checkliste

- Kunde im Kundenstamm, Hauptkontakt gesetzt, Logo hochgeladen
- Vertrag angelegt, Meldeformular aktiv (falls gewünscht)
- Dokumentation: Netzwerk, Geräte, Zugänge, Lizenzen erfasst
- Monitore und Heartbeats laufen, Alarmregel greift
- Notfallhandbuch vollständig, Notfallkarte beim Kunden
- Kundenportal eingeschaltet und Einladungen verschickt (falls gewünscht)
