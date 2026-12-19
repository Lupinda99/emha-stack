---
titel: Einen neuen Kunden aufnehmen
teil: ablaeufe
reihenfolge: 1
kurz: Mit „Neuen Kunden einrichten“ in einem Formular Kunde, Ansprechpartner, Standorte, Netzwerk, Zugänge, Schränke, Geräte und Vertrag anlegen; danach Notfallhandbuch und Kundenportal.
---

Ein neuer Kunde entsteht am schnellsten mit **Neuen Kunden einrichten** in der
[Dokumentation](app:doku). Das ist ein einziges Formular, das alles abfragt, was du beim
Erstgespräch oder der Bestandsaufnahme vor Ort erfährst, und mit **Alles anlegen** in einem Rutsch
in Kundenstamm, Dokumentation, Service Desk und Monitoring schreibt.

Du erreichst es über den Hauptknopf **Neuen Kunden einrichten** auf der Startseite der
Dokumentation oder über **Neuen Kunden einrichten** in [Kunden](app:customers). Starten darf, wer im
Kundenstamm Kunden anlegen und in der Dokumentation schreiben darf; sonst steht dort ein Hinweis
statt des Formulars.

> [!tipp] Willst du nur den Namen und die Stammdaten erfassen (etwa für einen Interessenten), nimm
> oben im Formular den Link **Nur Stammdaten anlegen**. Er öffnet das kurze Formular im
> Kundenstamm. Den Rest kannst du später mit dem Starter nachtragen (siehe „Bestehenden Kunden
> übernehmen“).

# Das Formular

Pflicht ist nur der **Firmenname**. Leere Abschnitte werden einfach übersprungen. Links steht eine
Leiste mit allen Abschnitten und ihrem Stand als Wort (✓ fertig, teilweise, leer); ein Klick
springt hin. Auf dem Handy wird die Leiste zur waagrechten Zeile oben.

| Abschnitt | Was du einträgst | Wohin es geht |
|---|---|---|
| Kunde | Firmenname, Kurzname, Branche, Status (aktiv oder Interessent), Telefon, E-Mail, Website, Debitorennummer, Notizen | Kundenstamm (die Debitorennummer als Zeile in den Notizen) |
| Ansprechpartner | Name, Rolle, E-Mail, Telefon, gewünschter Portal-Zugang; Schalter „Portal-Einladungen nach dem Anlegen verschicken“ | Kundenstamm |
| Standorte | Bezeichnung, Anschrift, Zugang/Schlüssel, Arbeitsplätze ca.; Haken **ist Firmenadresse** (Standort 1 ist vorausgewählt) | Dokumentation; die Firmenadresse zusätzlich in die Stammdaten |
| Netzwerk | je Standort: Internet (Provider, Anschluss, Bandbreite, öffentliche IP, Kundennummer beim Provider), LAN (Netz, Gateway, DNS, DHCP-Bereich, Domäne), VLANs, WLANs mit Passwort | Netzwerk-Übersicht, Provider, VLANs und WLANs des Standorts |
| Zugangsdaten | Wofür, Adresse, Benutzer, Passwort; vorgeschlagen sind Router/Firewall, Domänen-Admin und Microsoft-365-Admin | Zugänge, verschlüsselt |
| Schränke | Name, Standort, Höheneinheiten, Raum | Schränke |
| Geräte | Name, Typ, Hersteller/Modell, IP, Schrank, HE (einzeln wie `7` oder als Bereich wie `10–14`) | im Schrank als Schrank-Gerät, sonst als Gerät ohne Schrank |
| Vertrag & Dienste | Vertrag (oder „später“), bei Stundenpaket die Stunden, SLA, Kundengruppe; Ankreuzfelder „Agent installieren: Paket bereitstellen“ und „Website und Mail-Domain überwachen“ | Service Desk, Kundenstamm, Dokumentation (Agenten), Monitoring |
| Prüfen & anlegen | Zählübersicht, Fehler und Hinweise, Knopf **Alles anlegen** | – |

Fehlt dir ein Recht für einen Abschnitt (etwa „Passwörter ändern“ für die Passwörter oder
„Agent-Registrierung verwalten“ für das RMM-Paket), ist dieser Abschnitt gesperrt und sagt dir,
welches Recht fehlt.

**Tabellen aus Excel einfügen:** In jede Tabelle des Formulars (etwa Ansprechpartner, Zugänge,
Geräte) kannst du mehrere Zeilen aus Excel einfügen: in Excel markieren, kopieren, in das Feld
klicken, ab dem es losgehen soll, und einfügen. Jede Zeile wird eine Tabellenzeile, die Spalten in
der Reihenfolge der Tabelle; fehlende Zeilen kommen dazu.

**Aus Excel-Mappe vorbefüllen:** Liegt schon eine Excel-Dokumentation des Kunden vor (dieselbe
Mappe, die auch **Excel-Mappe (alle Blätter)** in der
[Dokumentation](kapitel:kunden-dokumentieren) liest), lädst du sie
über den Link oben. Sie ergänzt Geräte (gleicher Name und IP werden übersprungen), Zugänge und das
Netz von Standort 1, aber nur in leere Felder; was du schon eingetragen hast, bleibt. Passwörter
übernimmt sie nur mit dem Recht „Passwörter ändern“. Blätter, die der Starter nicht abfragt
(Benutzer, Provider, Lizenzen), nennt die Zusammenfassung; die importierst du danach wie gewohnt in
der Dokumentation.

# Entwurf

Alles, was du eintippst, wird 1,5 Sekunden nach der letzten Änderung als **Entwurf** gespeichert
(„Entwurf gespeichert · 14:32“), Passwörter darin verschlüsselt. Du kannst die Seite schließen und
Tage später weitermachen: offene Entwürfe stehen beim Öffnen von **Neuen Kunden einrichten** in
einer Liste. Jeder sieht nur seine eigenen Entwürfe. Entwürfe, die 30 Tage nicht geändert wurden,
werden gelöscht.

Hast du denselben Entwurf in zwei Fenstern offen, gewinnt nicht still das letzte: das ältere Fenster
speichert nicht mehr, meldet „Entwurf geändert“ und bietet **Neu laden** an. Was du dort seit dem
letzten Speichern getippt hast, geht dabei verloren.

# Bestehenden Kunden übernehmen

Schon beim Tippen des Firmennamens prüft das Formular, ob es den Kunden im Kundenstamm gibt —
typischerweise einen **Interessenten**, den du früher nur mit Stammdaten angelegt hast. Dann
erscheint der Hinweis **Bestehenden Kunden übernehmen**. Übernehmen heißt:

- Stammdaten werden nur in **leere** Felder geschrieben, nichts wird überschrieben.
- Der Status wechselt von Interessent auf **aktiv**.
- Ansprechpartner, Standorte, Geräte und alles andere kommen **zusätzlich** hinzu; hat der Kunde in
  der Dokumentation schon Standorte, entstehen die neuen daneben.

Willst du nicht übernehmen, ändere den Namen. Dasselbe öffnet sich, wenn du in der Dokumentation bei
einem Kunden ohne Dokumentation **Mehr → Kunde anbinden** wählst.

# Was „Alles anlegen“ tut

Der Abschnitt **Prüfen & anlegen** zeigt, was entsteht (so viele Standorte, VLANs, Geräte …), und
listet Fehler und Hinweise, etwa eine VLAN-ID doppelt, ein Gerät, das aus dem Schrank ragt, zwei
Geräte auf denselben Höheneinheiten oder eine IP zweimal. **Solange Fehler bestehen, wird nichts
gespeichert**; ein Klick auf den Fehler springt zum Feld. Hinweise halten nicht auf.

**Alles anlegen** arbeitet dann der Reihe nach:

1. Der Kunde entsteht im **Kundenstamm** und bekommt seine Kundennummer.
2. Der ganze Dokumentations-Teil (Standorte, Netzwerk, Zugänge, Schränke, Geräte) wird **ganz oder
   gar nicht** geschrieben. Geht dabei etwas schief, bleibt dort nichts halb liegen, der Entwurf
   bleibt erhalten und du kannst es nach der Korrektur einfach noch einmal anstoßen — ein zweiter
   Klick legt den Kunden nicht doppelt an.
3. Danach werden die Passwörter aus dem Entwurf gelöscht; sie stehen jetzt verschlüsselt beim
   Kunden.
4. Zuletzt die **Nebendienste**, jeder für sich:
   - Ansprechpartner im Kundenstamm,
   - Kundengruppe,
   - Vertrag im Service Desk (wenn gewählt; leere SLA-Fristen nehmen den Standard),
   - Überwachung im Monitoring: Zertifikat der Website und E-Mail-Sicherheit der Mail-Domain
     (wenn angekreuzt),
   - Agent installieren (Paket): ein Registrierungsprofil mit 30 Tagen Ablauf (wenn angekreuzt),
   - Portal-Einladungen (wenn gewünscht, siehe unten).

Das **Ergebnis** zeigt je Punkt ✓ erledigt oder ✕ Fehler mit dem Grund und einem Link zum
angelegten Objekt.

> [!warnung] Ist alles erledigt, wird der Entwurf gelöscht. Die Ergebnisansicht siehst du dann
> **nur dieses eine Mal** — öffne von dort aus, was du noch brauchst. Danach findest du alles am
> Kunden selbst.

# Nacharbeit

Schlägt ein Nebendienst fehl (etwa weil eine App den neuen Kunden noch nicht kennt), ist der Kunde
trotzdem angelegt. Der Entwurf bleibt mit dem Hinweis **Nacharbeit offen** in der Liste stehen.
Öffne ihn und klicke beim betroffenen Punkt **Erneut versuchen**, meist klappt es nach ein, zwei
Minuten. Brauchst du einen Punkt nicht, nimm **Verwerfen**; nach einer Rückfrage ist er erledigt.
Sind alle Punkte erledigt oder verworfen, verschwindet der Entwurf. Die eine Checkliste für alles, was bei einem Kunden noch fehlt, ist die Karte **Einrichtung** in der Kundenakte im Kundenstamm (siehe [Kundenstamm](kapitel:kundenstamm)); das Ergebnis des Starters verlinkt dorthin mit **Einrichtung im Kundenstamm öffnen**.

# Portal-Einladungen

Die Einladungen ins [Kundenportal](kapitel:kundenportal-einrichten) verschickt der Starter nicht
selbst, weil sie unter deinem Namen hinausgehen. Hast du bei Ansprechpartnern einen Portal-Zugang
gewählt und den Schalter eingeschaltet, steht im Ergebnis **Einladungen verschicken (n)**. Der Knopf
öffnet die Kundenakte im Kundenstamm mit den Kontakten vorausgewählt; ist das Portal des Kunden noch
aus, fragt sie, ob es eingeschaltet werden soll. Danach zeigt sie je Kontakt ✓ oder ✕. Zurück im
Ergebnis (oder im Entwurf mit „Nacharbeit offen“) hakst du den Punkt mit **Erledigt** ab.

# Was der Starter bewusst nicht abfragt

- **PCs und Laptops** — die meldet der RMM-Agent selbst, sobald er installiert ist.
- **Benutzer, Lizenzen, Drucker, Telefonanlage, Backup** — trägst du wie bisher in der
  Dokumentation nach (siehe [Kunden dokumentieren](kapitel:kunden-dokumentieren)) oder importierst
  sie aus der Excel-Mappe.
- **Bestehende Kunden bearbeiten** — dafür sind Kundenakte und Dokumentation da. Der Starter ergänzt
  nur beim Übernehmen, er überschreibt nie.

# Danach

Die Karte **Einrichtung** in der Kundenakte (siehe [Kunden](kapitel:kundenstamm#einrichtung)) zeigt,
was erledigt ist; vieles hat der Starter schon abgehakt. Offen bleiben typischerweise:

1. **Kundenlogo** in der Kundenakte hochladen (PNG oder JPEG, bis 1 MB), es erscheint auf allen
   PDFs; passende **Tags** vergeben.
2. Weitere **Monitore** im [Monitoring](app:status), etwa Domain-Ablauf oder ein **Heartbeat** für
   Backup-Jobs. Siehe [Überwachen und alarmieren](kapitel:ueberwachen-und-alarmieren).
3. Soll der Kunde Störungen selbst melden, im [Service Desk](app:tickets) unter **Einstellungen →
   Eingang → Meldeformulare** das **Meldeformular** aktivieren (siehe
   [Störung melden](kapitel:kunden-stoerung-melden)).
4. **Notfallhandbuch**: im [Notfallhandbuch](app:emergency) den Kunden öffnen, im Reiter Handbuch
   **„Aus Dokumentation übernehmen“** klicken (holt Ansprechpartner, kritische Systeme, Internet, Backup und
   Dienstleister), Szenarien ergänzen, die Notfallkarte über **Ernstfall starten › Drucken** ausdrucken und übergeben. Siehe
   [Einen IT-Notfall vorbereiten](kapitel:it-notfall).
5. **RMM-Agent** beim Kunden installieren; das Installationspaket liegt in der Dokumentation beim
   Kunden unter RMM.

Für eigene Zusatzschritte eignet sich eine Runbook-Vorlage „Neukunden-Aufnahme“ in
[Runbooks](app:runbooks).

> [!warnung] Gib den Namen genau ein und achte auf den Hinweis „Bestehenden Kunden übernehmen“.
> Doppelte Kunden lassen sich zwar zusammenführen, dafür braucht es aber ein eigenes Recht, und es
> lässt sich nicht rückgängig machen.

# Checkliste

- Kunde mit dem Starter angelegt, Ergebnis ohne ✕ (oder Nacharbeit erledigt)
- Hauptkontakt gesetzt, Logo hochgeladen
- Portal-Einladungen verschickt (falls gewünscht)
- RMM-Agent installiert, Monitore und Heartbeats laufen
- Notfallhandbuch vollständig, Notfallkarte beim Kunden
