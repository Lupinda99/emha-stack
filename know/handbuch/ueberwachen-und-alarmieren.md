---
titel: Überwachen und alarmieren
teil: ablaeufe
reihenfolge: 5
kurz: Monitore und Heartbeats anlegen, Alarme richtig zustellen, Alarmkarten abarbeiten, Wartungsfenster und Statusseiten für Kunden.
---

Das [Monitoring](app:status) prüft dauerhaft, ob die Dienste unserer Kunden und unser eigener
Stack laufen, und meldet sich, wenn nicht. Für eine **einmalige** Prüfung („Stimmt der
SPF-Eintrag?“) ist dagegen die [Netzwerkanalyse](app:lookup) da. Eine Prüfung von dort lässt sich
als dauerhafter Monitor übernehmen.

> [!hinweis] Ansehen darf jeder. Monitore anlegen und ändern, Alarme quittieren, zuweisen und
> eskalieren dürfen Administratoren.

# Die Übersicht lesen

Die Übersicht ist nach Dringlichkeit sortiert, nicht nach Technik:

1. **Störungen und Warnungen**, je Befund eine Alarmkarte. Zustand immer mit Zeichen und Wort:
   `✕` kritisch, `!` Warnung, `i` Hinweis. Alarme mit gleicher Ursache stehen als eine Karte mit
   „n weitere“.
2. **Betroffene Kunden**: wer wie viele Störungen hat.
3. **Backup & Heartbeat**: welche Jobs sich zuletzt gemeldet haben.
4. **Zertifikate & Domains**: was als Nächstes abläuft.
5. **Ohne Befund**: alles, was läuft, zugeklappt.

# Einen Alarm abarbeiten

Auf jeder Alarmkarte:

- **Übernehmen**: du kümmerst dich.
- **Quittieren** (auf Wunsch befristet, mit Notiz): der Alarm wird leiser, verschwindet aber nicht.
  Erholt sich der Dienst, verfällt die Quittierung von selbst, damit der nächste Ausfall wieder
  laut ist.
- **Eskalieren**: an eine bestimmte Person weitergeben.
- **Ticket anlegen**: öffnet den Service Desk mit Kunde und Titel vorbelegt.

Hängt ein Monitor von einem anderen ab (etwa alle Dienste hinter einer Firewall), steht bei einem
Ausfall der Firewall nur **eine** Karte da. Die Folgeausfälle hängen als „Folge von …“ darunter und
alarmieren nicht einzeln.

# Einen Monitor anlegen

**Monitore** → „+ Monitor“:

| Art | prüft |
|---|---|
| HTTP(S) | Webseite antwortet, optional mit erwartetem Inhalt |
| TCP-Port, Ping | Server oder Dienst erreichbar |
| DNS | Eintrag löst richtig auf |
| TLS-Zertifikat | Zertifikat gültig und nicht bald abgelaufen |
| Blacklist | Mailserver steht auf keiner Sperrliste |
| Domain-Ablauf | Domain läuft nicht aus |
| E-Mail-Sicherheit | SPF, DKIM und DMARC sind in Ordnung |
| DNS-Änderung | DNS-Einträge haben sich nicht unbemerkt geändert |
| Mailserver | SMTP antwortet |

„Test“ prüft einmal, bevor du speicherst. Ordne jeden Monitor einem Kunden zu, sonst fehlt er in
dessen Statusseite, Cockpit und Bericht.

# Alarme als Tickets

Damit kein Ausfall liegen bleibt, kann ein Alarm von selbst ein Ticket im
[Service Desk](app:tickets) anlegen. Das schaltest du dort ein, wo der Alarm entsteht — überall
ist es zunächst **aus**:

| Wo | Schalter |
|---|---|
| Monitoring, Monitor bearbeiten | „Ticket anlegen bei Störung“ |
| Dokumentation, RMM → Checks | im Zeilenmenü „Ticket bei Alarm anlegen“, oder beim Anlegen des Checks |
| Dokumentation, an einem einzelnen RMM-Alarm | Knopf „Ticket anlegen“ |
| Dokumentation, RMM → Feature Flags | „Hilfe-Anfrage als Ticket“ (Hilfe aus dem Taskleistensymbol) |
| Netzwerkanalyse, Watchlist | „Ticket bei Befund“ (Zertifikat oder Domain läuft bald ab, Blacklist) |

So verhält es sich:

- Je Alarm gibt es **ein** offenes Ticket. Kommt der Alarm nach einer Erholung wieder, steht
  „Alarm erneut ausgelöst (2×)“ als interne Notiz darin, statt dass ein neues Ticket entsteht.
- Erholt sich der Dienst, steht „Erholt um …“ im Ticket. Gelöst wird von Hand, außer du schaltest
  im Service Desk unter Verwaltung → Einstellungen → „Alarme als Tickets“ das automatische Lösen
  ein.
- Die Priorität folgt der Schwere des Alarms (einstellbar an derselben Stelle), Vertrag und SLA
  gelten wie bei jedem Ticket.
- Fallen bei einem Kunden viele Dinge gleichzeitig aus (Vorgabe: mehr als 5 neue Alarm-Tickets in
  5 Minuten), sammelt ein **Sammelticket** alle weiteren Alarme als Notizen.
- Im Wartungsfenster und für Folgestörungen („Folge von …“) entsteht kein Ticket.
- Am Monitor, am RMM-Alarm und am Watchlist-Eintrag steht danach die Ticketnummer als Link.

> [!hinweis] Die Anbindung braucht das Geheimnis `TICKETS_ALERTS_SECRET` in der Umgebung. Fehlt
> es, zeigt der Service Desk unter „Alarme als Tickets“ „Eingang aus“, und die Schalter wirken
> nicht.

# Heartbeats für Backups und Skripte

Ein **Heartbeat** ist ein Monitor andersherum: Der Backup-Job ruft nach jedem erfolgreichen Lauf
eine geheime Adresse auf. Bleibt der Aufruf länger aus als eingestellt, gibt es Alarm.

**Heartbeats** → „+ Heartbeat“. Die Adresse steht maskiert im Dialog, mit Kopieren-Knopf und
fertigen Schnipseln für PowerShell, Bash und curl. Die Zeile kommt ans Ende des Backup-Skripts.

# Damit Alarme ankommen

> [!warnung] Ohne **Regel** wird nichts verschickt. Ein Kanal allein reicht nicht.

1. **Alarme** → Kanal anlegen: Microsoft Teams, Slack, Discord, Webhook oder E-Mail (E-Mail nur mit
   eingerichtetem Mailversand).
2. Danach eine **Regel**: welcher Monitor (oder alle) an welchen Kanal meldet, auf Wunsch mit
   Eskalationsfrist und Wiederholung. Regeln lassen sich über „Bearbeiten“ ändern.
3. Mit einer echten Störung oder einem Test-Monitor prüfen, ob die Meldung ankommt. Jede Meldung
   enthält einen Link direkt auf den Monitor. Das **Änderungslog** im Reiter Alarme zeigt jeden
   gesendeten Alarm, jede Bedienhandlung und gelöschte Monitore.

> [!hinweis] Sobald du einen Alarm **quittierst**, hören Wiederholung und Eskalation auf, bis die
> Quittierung abläuft oder der Monitor wieder da ist. Im Wartungsfenster gilt dasselbe.

# Geplante Arbeiten und Störungsmeldungen

- **Wartungsfenster** (einmalig oder wöchentlich, je Monitor oder Kunde): in dieser Zeit gibt es
  keine Alarme, und die Zeit zählt nicht gegen die Verfügbarkeit. Vor jedem geplanten Neustart
  anlegen. Die Uhrzeit wöchentlicher Fenster gibst du in deutscher Ortszeit ein, Sommer- und
  Winterzeit werden berücksichtigt; ein Fenster darf über Mitternacht gehen. Ältere Fenster mit
  dem Zusatz „UTC“ laufen noch in Weltzeit, bei Bedarf neu anlegen.
- **Störungsmeldung**: für alles, was kein Monitor sieht. Sie erscheint mit Verlauf
  (untersucht → Ursache erkannt → wird beobachtet → behoben) auf der Statusseite des Kunden.

# Statusseite für Kunden

Unter **Kunden-Seiten** bekommt ein Kunde eine öffentliche Statusseite mit ausgewählten Monitoren,
90 Tagen Verlauf, offenen Störungen und Wartungsfenstern, oben mit seinem Logo. Auswählen lassen
sich nur Monitore dieses Kunden oder ohne Kunde. Den Link geben wir dem Kunden. Wird er
weitergereicht, lässt er sich zurückziehen und neu erzeugen.

# Berichte

**Berichte** erstellt je Kunde und Zeitraum einen Verfügbarkeitsbericht als Vorschau oder PDF,
etwa für das Quartalsgespräch. Die Vorlagen sind der letzte abgeschlossene **Kalendermonat** und
das letzte **Kalenderquartal**; beim freien Zeitraum zählt der Bis-Tag mit.

> [!hinweis] Ein Gerät mit privater Adresse (192.168…, 10…) lässt sich nicht aus der
> Dokumentation als Ping-Monitor anlegen — das Monitoring prüft aus dem Internet. Solche Geräte
> überwacht der RMM-Agent.

# DMARC-Berichte

Ist in den Einstellungen ein Ordner für DMARC-Berichte hinterlegt, wertet das Monitoring die
Sammelberichte der Mailanbieter aus: wer im Namen der Kundendomains Mails verschickt und ob SPF und
DKIM dabei passen.

# Checks auf Geräten mit Agent

Neben den Monitoren prüft die [Dokumentation](app:doku) auf jedem Gerät mit Agent die
eingerichteten **Checks** (RMM → Checks), etwa Plattenplatz, CPU, Dienste oder Prüfskripte. So
entsteht daraus ein Alarm:

- Der Agent misst alle fünf Minuten. Die **Fehlerschwelle** zählt Messungen, nicht Minuten:
  „3“ heißt drei Messungen hintereinander, also rund 15 Minuten. Eine einzelne CPU-Spitze löst
  damit keinen Alarm aus.
- Ist die letzte Messung älter als 15 Minuten (Gerät aus, Agent gestoppt), steht der Check auf
  **unbekannt**. Ein offener Alarm bleibt dann erst einmal stehen und schließt sich nach 24 Stunden
  ohne neue Messung von selbst. Ob ein Gerät offline ist, meldet der eigene Check „Agent offline“.
- Löst du einen Alarm von Hand auf und der Fehler besteht weiter, öffnet die nächste Messung einen
  neuen Alarm. Ein **unterdrückter** Alarm öffnet sich wieder, sobald die Frist abläuft und der
  Fehler noch da ist.
- Eine automatische Behebung mit einem kundeneigenen Skript gehört zu diesem Kunden. Soll der
  Check für einen anderen Kunden oder für alle gelten, entferne zuerst die Behebung oder wähle ein
  Skript, das allen Kunden gehört.
