---
titel: Überwachen und alarmieren
teil: ablaeufe
reihenfolge: 5
kurz: Monitore und Heartbeats anlegen, Alarme richtig zustellen, Alarmkarten abarbeiten, Wartungsfenster, Statusseiten für Kunden und das RMM mit Lagebild, Gerätegesundheit und Richtlinien.
---

Das [Monitoring](app:status) prüft dauerhaft, ob die Dienste unserer Kunden und unser eigener
Stack laufen, und meldet sich, wenn nicht. Für eine **einmalige** Prüfung („Stimmt der
SPF-Eintrag?“) ist dagegen die [Netzwerkanalyse](app:lookup) da. Eine Prüfung von dort lässt sich
als dauerhafter Monitor übernehmen: Zertifikat, Domain-Ablauf, Blacklist, Mail-Konfiguration
(SPF/DKIM/DMARC) und DNS-Änderungen, einzeln oder gesammelt. Dort übernommene Watchlist-Einträge
prüft die Netzwerkanalyse nicht mehr doppelt; ein eingeschaltetes „Ticket bei Befund“ stellt den
Monitor auf „Ticket bei Störung: immer“.

> [!hinweis] Ansehen darf jeder. Monitore anlegen und ändern, Alarme quittieren, zuweisen und
> eskalieren dürfen Administratoren.

# Die Übersicht lesen

Die Übersicht ist nach Dringlichkeit sortiert, nicht nach Technik:

1. **Störungen und Warnungen**, je Befund eine Alarmkarte. Zustand immer mit Zeichen und Wort:
   `✕` kritisch, `!` Warnung, `i` Hinweis. Alarme mit gleicher Ursache stehen als eine Karte mit
   „n weitere“.
2. **Betroffene Kunden**: wer wie viele Störungen hat (die Karte fehlt, solange kein Kunde betroffen ist).
3. **Backup & Heartbeat**: nur Signalgeber mit Abweichung (gestört, pausiert oder „– wartet auf erstes Signal“).
   Die übrigen stehen als eine Zeile „✓ ok · n weitere Signalgeber melden pünktlich“. Die Karte nennt, wie viele
   Signalgeber von Kunden und wie viele stackintern sind.
4. **Zertifikate & Domains**: nur was einen Befund hat oder in weniger als 30 Tagen abläuft; der Rest steht als
   eine Zeile mit dem nächsten Ablauf.
5. **Stack-Dienste mit Abweichung**: gestörte Dienste unseres eigenen Stacks mit Zustand und Verfügbarkeit (24 Stunden,
   7 und 30 Tage) und der Speicher, sobald die Festplatte zu 75 % voll ist. Die Karte fehlt, solange alles läuft.
6. **Ohne Befund**: immer zugeklappt. Darin die gesunden Stack-Dienste mit Zustand und Verfügbarkeit in einer Tabelle,
   der Speicher (solange er unauffällig ist) und die übrigen unauffälligen Monitore. Liegt ein gesunder Stack-Dienst
   unter 99,9 % Verfügbarkeit, steht das als Warnung „! n Stack-Dienste unter 99,9 % Verfügbarkeit“ in der Zeile zum
   Aufklappen.

Was in Ordnung ist, steht ruhig und grau als „✓ ok“ ohne Pille. Pille und Farbe tragen nur Abweichungen.

# Einen Alarm abarbeiten

Auf jeder Alarmkarte stehen **Quittieren** und **Monitor öffnen**; alles Weitere steckt im Menü **Mehr**:

- **Quittieren** (auf Wunsch befristet, mit Notiz): der Alarm wird leiser, verschwindet aber nicht.
  Erholt sich der Dienst, verfällt die Quittierung von selbst, damit der nächste Ausfall wieder
  laut ist. Ist der Alarm schon quittiert, steht an dieser Stelle **Quittierung aufheben**.
- **Mehr → Übernehmen** (danach **Zuständigkeit abgeben**): du kümmerst dich.
- **Mehr → Eskalieren**: an eine bestimmte Person weitergeben.
- **Mehr → Ticket anlegen**: öffnet den Service Desk mit Kunde und Titel vorbelegt.

Hängt ein Monitor von einem anderen ab (etwa alle Dienste hinter einer Firewall), steht bei einem
Ausfall der Firewall nur **eine** Karte da. Die Folgeausfälle hängen als „Folge von …“ darunter und
alarmieren nicht einzeln. Ist die Firewall wieder da, ein Dienst dahinter aber weiter gestört (nach
seinen eingestellten Fehlversuchen), wird daraus eine eigene Störung: Alarm, Mail und — falls
eingeschaltet — Ticket kommen dann nach, im Alarmprotokoll steht „Folge aufgehoben — Alarm
nachgeholt“. Ein Wartungsfenster an der Firewall gilt auch für alle Monitore, die von ihr abhängen.
Fehlversuche aus dem Wartungsfenster zählen dabei nicht mit: nach dem Fenster muss der Dienst erst
wieder so oft wie eingestellt fehlschlagen, bevor aus der Folge eine eigene Störung wird.

# Einen Monitor anlegen

**Monitore** → „Monitor anlegen“ oben rechts im Kopf:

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
| Mailserver | SMTP antwortet; warnt bei fehlendem STARTTLS, bald ablaufendem Zertifikat oder fehlendem PTR-Eintrag (PTR-Warnung im Monitor abschaltbar, z. B. für Cloud-Mailer) |

„Test“ prüft einmal, bevor du speicherst. Ordne jeden Monitor einem Kunden zu, sonst fehlt er in
dessen Statusseite, Cockpit und Bericht.

# Alarme als Tickets

Damit kein Ausfall liegen bleibt, legen Störungen aus dem Monitoring und Alarme aus dem RMM von
selbst ein Ticket im [Service Desk](app:tickets) an. Ob das bei einem Kunden passiert, entscheidet
zuerst der Kunde selbst: In der [Kundenakte](app:customers) stehen unter **Automatik** zwei
Schalter, beide zunächst **an**:

- **Automatische Vorgänge aus Störungen und Alarmen**: Störungen und Alarme dieses Kunden werden
  zu Tickets.
- **Automatisch schließen bei Entwarnung**: Erholen sich alle Alarme eines Alarm-Tickets, löst der
  Service Desk das Ticket selbst.

Jeder Monitor und jeder Check hat dazu eine eigene Stufe mit drei Wörtern:

| Stufe | Wirkung |
|---|---|
| **Kundenvorgabe** (Vorgabe) | folgt dem Kundenschalter. Im Editor steht dahinter „(derzeit an)“ oder „(derzeit aus)“. Ein Monitor ohne Kunden legt so kein Ticket an. |
| **immer** | legt immer ein Ticket an, auch wenn der Kunde automatische Vorgänge aus hat (etwa für die Datensicherung). |
| **nie** | legt nie ein Ticket an (etwa für eine laute CPU-Prüfung). |

Was früher eingeschaltet war, steht jetzt auf „immer“, was aus war, auf „Kundenvorgabe“.

| Wo | Einstellung |
|---|---|
| Kundenstamm, Kundenakte → Automatik | die beiden Kundenschalter (Recht „Kunden bearbeiten“) |
| Monitoring, Monitor bearbeiten | „Ticket bei Störung“: Kundenvorgabe, immer oder nie |
| Dokumentation, RMM-Einstellungen → Regeln → Checks | „Ticket im Service Desk bei Alarm“ im Check-Dialog, oder im Zeilenmenü „Ticket bei Alarm: …“ |
| Dokumentation, Richtlinien → Datensicherung bzw. Virenschutz | „bei Alarm ein Ticket anlegen“: an = Kundenvorgabe, aus = nie |
| Dokumentation, an einem einzelnen RMM-Alarm | Knopf „Ticket anlegen“ (gilt immer, unabhängig vom Kunden) |
| Dokumentation, RMM-Einstellungen → Erweitert → Funktionsschalter und Notaus | „Hilfe-Anfrage als Ticket“ (Hilfe aus dem Taskleistensymbol) |
| Netzwerkanalyse, Watchlist | „Ticket bei Befund“ (Zertifikat oder Domain läuft bald ab, Blacklist) |

So verhält es sich:

- Je Alarm gibt es **ein** offenes Ticket. Kommt der Alarm nach einer Erholung wieder, steht
  „Alarm erneut ausgelöst (2×)“ als interne Notiz darin, statt dass ein neues Ticket entsteht.
- Erholt sich der Dienst, steht „Erholt um …“ im Ticket. Ob das Ticket dann von selbst gelöst
  wird, sagt der Kundenschalter „Automatisch schließen bei Entwarnung“ des Ticket-Kunden. Nur für
  Alarm-Tickets ohne Kunden (Unzugeordnet) gilt weiter die Einstellung im Service Desk unter
  Einstellungen → Abläufe → Alarme als Tickets.
- Ist der Kundenstamm kurz nicht erreichbar, gilt der zuletzt bekannte Schalter des Kunden, sonst
  die Vorgabe (an). Eine Änderung in der Kundenakte wirkt nach spätestens einer Minute.
- Schließt sich ein RMM-Alarm nur, weil das Gerät sich 24 Stunden nicht gemeldet hat („Zustand
  unbekannt“), ist das **keine** Erholung: im Ticket steht „Alarm ohne Erholung geschlossen“, und
  es bleibt offen — die Platte kann immer noch voll sein.
- Löst du einen RMM-Alarm in der Arbeitsliste von Hand auf, steht im Ticket „Aufgelöst um …“ mit
  deinem Namen und deiner Notiz; beim Abschluss eines Vorfalls steht dort sein Ausgang.
- Umgekehrt: Mit dem Schalter „RMM-Alarm auflösen, wenn das Ticket gelöst oder geschlossen wird“
  (Vorgabe: an, in den Alarm-Einstellungen; war der Schalter dort früher ausdrücklich ausgeschaltet, bleibt er aus, bitte prüfen) löst das Schließen eines Alarm-Tickets die noch offenen
  RMM-Alarme dazu mit auf. Was dabei offen bleibt (siehe Sonderalarme unten), steht als Notiz im
  Ticket.
- Die Priorität folgt der Schwere des Alarms (einstellbar an derselben Stelle), Vertrag und SLA
  gelten wie bei jedem Ticket.
- Fallen bei einem Kunden viele Dinge gleichzeitig aus (Vorgabe: mehr als 5 neue Alarm-Tickets in
  5 Minuten), sammelt ein **Sammelticket** alle weiteren Alarme als Notizen.
- Fest dazu gilt: höchstens **20 neue Alarm-Tickets je Kunde und Quelle in einer Stunde**. Darüber
  landen weitere Alarme ebenfalls im Sammelticket, und auf der Startseite steht unter „Offene
  Probleme“ die **Alarmflut** („Alarmflut bei Kunde: n Alarme/h“, Warnung), solange das
  Sammelticket offen ist.
- Im Wartungsfenster (auch dem eines Eltern-Monitors) und für Folgestörungen („Folge von …“)
  entsteht kein Ticket. Bleibt ein Monitor gestört, nachdem sich sein Eltern-Monitor erholt hat,
  kommt das Ticket nach.
- Stellst du einen gerade gestörten Monitor auf „immer“ (oder auf „Kundenvorgabe“ bei einem Kunden
  mit automatischen Vorgängen), entsteht das Ticket sofort.
- Steht am Monitor schon ein Ticket, wird die Erholung auch dann noch gemeldet, wenn der
  Kundenschalter inzwischen aus ist.
- Solange ein Sammelticket offen ist, landen alle neuen Alarme dieses Kunden dort.
- Im Kundenportal sind Alarm-Tickets zunächst verborgen. Freigeben geht einzeln in der Ticketakte
  oder für alle unter „Alarme als Tickets“ → „Alarm-Tickets im Kundenportal zeigen“.
- Ist der Service Desk kurz nicht erreichbar, wird die Meldung später nachgeholt — in der
  richtigen Reihenfolge: Ein kurzer Ausfall hinterlässt auch dann ein Ticket (mit „Erholt um …“),
  wenn die Erholung schon da ist, bevor der Service Desk wieder antwortet.
- Watchlist: Blacklist-Einträge prüft die Netzwerkanalyse bei „Ticket bei Befund“ stündlich
  (nicht erst im Wochenbericht). Löschst du einen Eintrag mit offenem Befund, wird der Befund im
  Ticket als erledigt vermerkt.
- Am Monitor, am RMM-Alarm und am Watchlist-Eintrag steht danach die Ticketnummer als Link.

> [!hinweis] **Sonderalarme** lassen sich in der Arbeitsliste nicht von Hand auflösen, weil sie einen
> Zustand spiegeln: „Vorfall: …“ schließt mit dem Vorfall, „Update zurückgehalten“ (Gesundheits-Tor)
> mit „Halt aufheben“ unter Windows Update, „Standort offline“ von selbst, sobald sich der Standort
> meldet. Statt „Auflösen“ steht dort der passende Weg. Bestätigen und Unterdrücken gehen. Diese
> internen Alarme erscheinen auch nicht im Monatsbericht für den Kunden.

> [!hinweis] Die Anbindung braucht die Dienst-Schlüssel der Apps (`SERVICE_KEY_*`, `SERVICE_PUBKEYS`).
> Fehlen sie, zeigt der Service Desk unter „Alarme als Tickets“ „Eingang aus“, und die Einstellungen wirken
> nicht.

# Heartbeats für Backups und Skripte

Ein **Heartbeat** ist ein Monitor andersherum: Der Backup-Job ruft nach jedem erfolgreichen Lauf
eine geheime Adresse auf. Bleibt der Aufruf länger aus als eingestellt, gibt es Alarm.

**Heartbeats** → „Heartbeat anlegen“ oben rechts im Kopf. Die Adresse steht maskiert im Dialog, mit Kopieren-Knopf und
fertigen Schnipseln für PowerShell, Bash und curl. Die Zeile kommt ans Ende des Backup-Skripts. Die Adresse später noch
einmal ansehen oder den Heartbeat löschen: **⋯** am Zeilenende (Löschen steht zuletzt, rot). „Erwartet alle“ und
„Kulanz“ stehen lesbar („3 Tage“, „1 Std. 30 Min.“).

Ein Heartbeat, der noch nie etwas gemeldet hat, zeigt „– wartet auf erstes Signal“ und „noch kein Signal“. Gestört wird er
erst, wenn Intervall plus Kulanz seit dem Anlegen verstrichen sind. Unter der Liste stehen die **stackinternen
Signalgeber** (etwa „Tägliches Backup“): nur lesbar, aber in der Übersicht mitgezählt.

Scheitert der Lauf, kann das Skript das selbst melden: dieselbe Adresse mit `?fail=1` (optional `&msg=Grund`) macht den
Heartbeat sofort rot („Fehlschlag gemeldet …“), ohne die Frist abzuwarten; der nächste normale Aufruf setzt ihn zurück. Das
nächtliche Backup des Stacks (Monitor „Tägliches Backup“) meldet Erfolg und Fehlschlag von sich aus. Genauso die wöchentliche
Prüfung der Software-Stände auf bekannte Sicherheitslücken (Monitor „Image-Prüfung“): er wird rot, wenn eine verfügbare
Korrektur länger als zwei Wochen nicht eingespielt ist — dann den Betreiber ansprechen.

# Damit Alarme ankommen

> [!warnung] Ohne **Regel** wird nichts verschickt. Ein Kanal allein reicht nicht.

1. Einen **Kanal** in [Einstellungen › Kanäle](app:settings) anlegen: Microsoft Teams, Slack,
   Discord, ntfy, Webhook oder E-Mail. Der Reiter **Benachrichtigung** (früher „Alarme“) zeigt die Kanäle nur an (mit Test) und
   verlinkt dorthin; früher hier angelegte Kanäle wurden einmalig übernommen.
2. Danach eine **Regel**: welcher Monitor (oder alle) an welchen Kanal meldet, auf Wunsch mit
   Eskalationsfrist und Wiederholung. Regeln lassen sich über **⋯** am Zeilenende („Bearbeiten“, „Löschen“) ändern.
3. Mit einer echten Störung oder einem Test-Monitor prüfen, ob die Meldung ankommt. Jede Meldung
   enthält einen Link direkt auf den Monitor. Das **Änderungslog** im Reiter Benachrichtigung (zugeklappt, „Letzte Einträge anzeigen“) zeigt jeden
   gesendeten Alarm, jede Bedienhandlung und gelöschte Monitore.

> [!hinweis] Sobald du einen Alarm **quittierst**, hören Wiederholung und Eskalation auf, bis die
> Quittierung abläuft oder der Monitor wieder da ist. Im Wartungsfenster gilt dasselbe.

## Alarme der Geräte per SMS

Die Alarmregeln der Geräte (Dokumentation → RMM → **Benachrichtigungen**) kennen neben E-Mail, Teams, Push
und Webhook auch den Kanal **SMS**. Das ist der Weg für Alarme, die nachts jemanden wecken müssen.

- **Regel anlegen**: Kanal „SMS“, die **Rufnummern** im internationalen Format (zum Beispiel +491701234567,
  höchstens fünf, durch Komma getrennt) und ab welcher Schwere gemeldet wird. Eine Nummer mit führender Null
  oder ohne Landesvorwahl lehnt die Regel ab. Der Text ist ein Kurztext bis 160 Zeichen, zum Beispiel
  „[Kurzname] ✕ kritisch: Festplatte voll – SRV-01 (Muster GmbH)“. Eine Behoben-Meldung kommt nur, wenn die Regel
  „Melden, wenn der Alarm behoben ist“ hat.
- **Gateway nötig**: SMS gehen über ein SMS-Gateway, das die Administration einmalig einrichtet. Solange keins
  eingerichtet ist, steht beim Kanal **„nicht eingerichtet“**. Die Regel lässt sich trotzdem anlegen; im
  Versandprotokoll steht dann **„übersprungen“**, und es wird nichts gesendet.
- **Kosten**: Jede SMS kostet Geld, deshalb gibt es zwei Bremsen. Erinnerungen („solange unbestätigt“) gehen per
  SMS **höchstens alle 6 Stunden** raus, auch wenn die Regel häufiger sagt. Und je Regel gibt es einen
  **Tagesdeckel** (Vorgabe 50 Zustellungen pro Tag, deutscher Kalendertag). Ist er erreicht, steht an der Regel
  **„Tagesdeckel erreicht“**, weitere Meldungen erscheinen im Versandprotokoll als „übersprungen“ mit Grund und
  gehen nicht nachträglich raus.
- **Test senden** prüft die ganze Kette mit einer echten SMS (zählt gegen den Tagesdeckel). Das Protokoll zeigt
  Kanal, „gesendet“, „übersprungen“ oder „fehlgeschlagen“ und eine gekürzte Antwort des Gateways, nie das Passwort
  und nie die volle Rufnummer.

## Bereitschaft und Eskalation

Für die Geräte-Alarme lässt sich festlegen, **wer wann Dienst hat** und **was passiert, wenn niemand
bestätigt**. Beides steht in der Dokumentation unter RMM → **Benachrichtigungen**.

**Bereitschaftsplan** (Abschnitt „Bereitschaftspläne“ → „Plan anlegen“):

- **Schichten**: Person mit E-Mail-Adresse und/oder Rufnummer, Wochentage und Uhrzeit von–bis in deutscher
  Ortszeit (Sommer- und Winterzeit sind eingerechnet). Endet eine Schicht vor ihrem Beginn, etwa 22:00–06:00, läuft
  sie über Mitternacht bis zum Folgetag; gleiche Zeiten (00:00–00:00) heißen 24 Stunden. Schichten dürfen sich
  überschneiden, dann haben beide Dienst.
- **Ausnahmen** für Urlaub oder Krankheit: Vertretung mit Zeitraum von–bis. Steht bei „Vertritt“ ein Name, übernimmt
  die Vertretung genau dessen Schichten im Zeitraum. Bleibt das Feld leer, hat im Zeitraum nur die Vertretung Dienst,
  rund um die Uhr.
- **Rückfall-Empfänger**: bekommt die Meldung, wenn gerade niemand Dienst hat (oder die Person im Dienst keine
  Rufnummer für eine SMS-Stufe hinterlegt hat). Fehlt auch er, bleibt die Stufe unzugestellt, der Verlauf des Alarms
  sagt es, und der Plan zeigt **„zuletzt niemand erreicht“**.
- **Vorschau** zeigt, wer jetzt Dienst hat und wer in den nächsten sieben Tagen. Zeiten ohne Dienst und ohne
  Rückfall stehen am Plan als **„Lücke ohne Rückfall“**. Ein Plan, den eine Regel nutzt, lässt sich erst löschen,
  wenn die Stufe nicht mehr auf ihn zeigt.
- **Wer was sieht**: Namen, Zeiten und die Vorschau sieht jeder mit Zugang zum RMM. Die Adressen und Rufnummern der
  Bereitschaft sieht nur, wer Pläne pflegen darf: das Recht „Benachrichtigungen bearbeiten“ und ein Kundenkreis
  ohne Beschränkung.
- **Keine beschränkten Konten im Plan**: Bereitschaft gilt für alle Kunden. Trägst du ein Konto ein, das auf
  bestimmte Kunden beschränkt ist (Einstellungen → Benutzer → Kundenkreis), lehnt das Speichern ab und der Editor
  nennt die Person („! beschränktes Konto … gehört nicht in einen Plan“). Ersetze sie durch ein Konto ohne
  Beschränkung. Erkannt wird ein Konto nur über den **Anmeldenamen** oder genau die **Firmenmail** aus den
  Einstellungen; wer nur mit privater Mail, Spitznamen oder Rufnummer eingetragen ist, wird nicht erkannt. Trag
  deshalb im Plan immer den Anmeldenamen oder die Firmenmail ein. Gleicht nur der Anzeigename einem beschränkten
  Konto, zeigt der Plan **„? Zuordnung unsicher“**: der Eintrag wird weder abgelehnt noch übersprungen, mit
  Anmeldename oder Firmenmail wird die Zuordnung eindeutig. Wird ein Konto erst später beschränkt, bleibt der Eintrag stehen und ist mit
  „! beschränkt, wird nicht alarmiert“ markiert (Plan und Vorschau); bei einem Alarm überspringt die Eskalation
  ihn, vermerkt im Protokoll der Stufe „übersprungen (beschränktes Konto)“ und geht auf den Rückfall-Empfänger
  bzw. „niemand erreicht“. Die Verwaltung bekommt dazu je Plan und Konto höchstens einmal am Tag eine Meldung
  („Bereitschaftsplan enthält ein beschränktes Konto“). Das gilt erst, wenn der Kundenkreis durchgesetzt wird.
  Sind die Einstellungen nicht erreichbar und der Kundenkreis deshalb nicht prüfbar, wartet die Eskalation
  höchstens **fünf Minuten** nach der Fälligkeit einer Stufe. Danach bekommt der Rückfall-Empfänger die Meldung
  (ohne Rückfall gilt die Stufe als unbesetzt und die nächste folgt); das Protokoll vermerkt „Kundenkreis nicht
  prüfbar“. Ein Alarm bleibt also nie stumm.

**Eskalationsstufen** an einer Alarmregel (Regel bearbeiten → „Eskalationsstufen“, höchstens fünf):

- **Stufe 1** geht sofort raus, jede weitere nach der eingestellten Wartezeit (1 bis 1440 Minuten nach der
  vorherigen Stufe), solange niemand den Alarm bestätigt hat. Je Stufe wählst du **„wer gerade Dienst hat“** aus
  einem Plan oder **feste Empfänger** (Adressen, Gruppen bzw. Rufnummern) und den Kanal **E-Mail** oder **SMS**.
- Die Stufen kommen **zusätzlich** zur normalen Zustellung der Regel. Eine Regel ohne Stufen meldet wie bisher.
  Ein typischer Aufbau: Regel an den Teams-Kanal des Teams, Stufe 1 per SMS an die Bereitschaft, Stufe 2 nach
  30 Minuten an die Leitung.
- **Bestätigen** oder **Auflösen** beendet die Kette. Nach dem Auflösen bekommt jede Stufe, die zugestellt wurde,
  eine Entwarnung, wenn die Regel „Melden, wenn behoben“ hat. Scheitert der Versand der Entwarnung, wird er wie
  bei einer Stufe bis zu dreimal versucht.
- **Angehalten** wird die Kette im Wartungsfenster (wie die normale Meldung), bei einem gezogenen **Notaus**, solange
  der **Agent-Eingang gestört** ist und für die Einzelalarme eines Standorts, der gerade **komplett offline** ist (der
  Sammelalarm des Standorts eskaliert). Danach geht es mit der nächsten fälligen Stufe weiter, eine Stufe pro Minute.
- Die **Ruhezeit** der Regel gilt für die Stufen nicht — wer erreichbar ist, sagt der Bereitschaftsplan.
  SMS-Stufen zählen zum **Tagesdeckel** der Regel.
- Jede Stufe geht je Alarm **höchstens einmal** raus, auch nach einem Neustart. Scheitert die Zustellung, wird sie
  bis zu dreimal versucht. Im **Verlauf des Alarms** (Alarme → Alarm öffnen) steht unter „Eskalationsstufe“, welche
  Stufe wann an wen ging; das Versandprotokoll der Benachrichtigungen zeigt sie ebenfalls.

# Geplante Arbeiten und Störungsmeldungen

- **Wartungsfenster** (einmalig oder wöchentlich, je Monitor oder Kunde): in dieser Zeit gibt es
  keine Alarme, und die Zeit zählt nicht gegen die Verfügbarkeit. Ein Fenster an einem Monitor gilt
  auch für alle, die (direkt oder über mehrere Stufen) von ihm abhängen. Vor jedem geplanten Neustart
  anlegen. Die Uhrzeit wöchentlicher Fenster gibst du in deutscher Ortszeit ein, Sommer- und
  Winterzeit werden berücksichtigt; ein Fenster darf über Mitternacht gehen. Ältere Fenster mit
  dem Zusatz „UTC“ laufen noch in Weltzeit, bei Bedarf neu anlegen.
- Beide legst du im Kopf des Reiters **Wartung & Störungen** an („Wartungsfenster anlegen“, daneben „Störung melden“);
  „Löschen“ und „Auf Ortszeit umstellen“ stehen im **⋯**-Menü der Zeile.
- **Störungsmeldung**: für alles, was kein Monitor sieht. Sie erscheint mit Verlauf
  (untersucht → Ursache erkannt → wird beobachtet → behoben) auf der Statusseite des Kunden.

# Statusseite für Kunden

Unter **Kunden-Seiten** bekommt ein Kunde eine öffentliche Statusseite mit ausgewählten Monitoren,
90 Tagen Verlauf, offenen Störungen und Wartungsfenstern, oben mit seinem Logo. Auswählen lassen
sich nur Monitore dieses Kunden oder ohne Kunde. Den Link geben wir dem Kunden. Wird er
weitergereicht, lässt er sich zurückziehen und neu erzeugen („Widerrufen“, „Wieder freigeben“, „Logo-Einstellungen“ und „Löschen“ stehen im
**⋯**-Menü der Seite).

**Im Kundenportal** gibt es zusätzlich den Bereich **Status**, ohne öffentlichen Link, nur für
angemeldete Ansprechpartner. Im Monitor-Dialog schaltest du **„Im Kundenportal zeigen“** ein und
vergibst einen **„Name im Kundenportal“** (leer = Monitorname). Das geht nur mit zugeordnetem
Kunden. Der Kunde sieht Name, Zustand als Wort (In Betrieb, Gestört, Eingeschränkt, Wartung, Noch
keine Daten), seit wann, die Verfügbarkeit der letzten 30 Tage, offene Störungsmeldungen und
laufende oder geplante Wartungsfenster, nie Ziel, Adresse oder Fehlertext. Pausierte Monitore
erscheinen nicht. In der Monitor-Ansicht steht „Kundenportal: ✓ sichtbar als …“. Den Bereich selbst
schaltet die Kundenakte frei ([Kundenportal einrichten](kapitel:kundenportal-einrichten)).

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
eingerichteten **Checks** (RMM-Einstellungen → Regeln → Checks), etwa Plattenplatz, CPU, Dienste oder Prüfskripte. So
entsteht daraus ein Alarm:

- Der Agent misst alle fünf Minuten. Die **Fehlerschwelle** zählt Messungen, nicht Minuten:
  „3“ heißt drei Messungen hintereinander, also rund 15 Minuten. Eine einzelne CPU-Spitze löst
  damit keinen Alarm aus.
- Ist die letzte Messung älter als 15 Minuten (Gerät aus, Agent gestoppt), steht der Check auf
  **unbekannt**. Ein offener Alarm bleibt dann erst einmal stehen und schließt sich nach 24 Stunden
  ohne neue Messung von selbst — ein Ticket dazu bleibt aber offen (siehe „Alarme als Tickets“).
  Ob ein Gerät offline ist, meldet der eigene Check „Agent offline“.
- Maßgeblich ist unsere Uhr, nicht die des Geräts: die Messzeit wird um die übliche Abweichung
  des Geräts korrigiert. Geht die Uhr eines Geräts falsch, prüfen die Checks trotzdem weiter, und
  Messwerte, die ein Gerät nach einer Störung nachreicht, zählen als alt; der Check „Uhrzeit weicht ab" (in beiden
  Grundschutz-Vorlagen, ab 5 Minuten) meldet das, und die Geräteseite (Überblick) zeigt ab 2 Minuten „Uhrzeit:
  geht … vor/nach". Eine falsche Uhr lässt Befehle an das Gerät verfallen.
- Löst du einen Alarm von Hand auf und der Fehler besteht weiter, öffnet die nächste Messung einen
  neuen Alarm. Ein **unterdrückter** Alarm öffnet sich wieder, sobald die Frist abläuft und der
  Fehler noch da ist.
- Eine automatische Behebung mit einem kundeneigenen Skript gehört zu diesem Kunden. Soll der
  Check für einen anderen Kunden oder für alle gelten, entferne zuerst die Behebung oder wähle ein
  Skript, das allen Kunden gehört.

## Wenn wir selbst weg waren oder ein ganzer Standort ausfällt

- **Nach einem Ausfall oder Neustart des Servers** zählt „Agent offline" erst ab dem Moment, ab
  dem wir wieder zuhören. Die ersten drei Minuten öffnet sich gar kein Offline-Alarm; die
  das RMM-Lagebild zeigt oben „Schonfrist nach Wiederanlauf". Ein Gerät, das wirklich fehlt, meldet sich
  nach der üblichen Schwelle (etwa 15 Minuten) ab dem Neustart.
- **Kommt bei uns nichts mehr an** (Zertifikat, Netz des Servers), obwohl der Server läuft, gibt
  es keine Offline-Alarme je Gerät, sondern eine Meldung „Agent-Eingang gestört" an die Alarmregeln
  für alle Kunden — und eine Entwarnung, wenn es wieder geht.
- **Fällt ein ganzer Standort aus** (Strom, Leitung), gibt es einen Alarm „Standort offline"
  statt eines Alarms je Server — und höchstens ein Ticket. Er nennt die betroffenen Server und
  schließt sich, sobald der Standort wieder meldet. Wer dann noch fehlt, alarmiert einzeln.
- **Nach einem Restore** kommen einzelne Agenten nicht von selbst zurück. Unter **RMM-Einstellungen → Erweitert → Agent-Lebenszyklus → Wiederanlauf nach Ausfall** stehen sie in einer Liste; „Neu registrieren
  über MeshCentral" liefert ein Skript, das du in MeshCentral ausführst (der Token darin gilt
  4 Stunden und nur für die gewählten Geräte). Gerät, Verlauf und Checks bleiben erhalten. Einzelheiten stehen im Betriebshandbuch („Wiederanlauf nach Ausfall").
  Ab Agent 2.7 kommen viele Agenten nach einem Restore von selbst zurück: sie behalten den
  vorherigen Agent-Schlüssel 48 Stunden und versuchen es damit, wenn der Server den neuen nicht
  kennt. Wer auch damit abgelehnt wird, fragt nur noch einmal pro Stunde nach.

## Checks anlegen und eingrenzen

Am schnellsten geht es mit einer **Vorlage** (siehe unten). Einen einzelnen Check legst du unter
**RMM-Einstellungen → Regeln → Checks** mit **Check anlegen** an. Ein Dialog führt in drei
Schritten durch:

1. **Was soll geprüft werden?** Art wählen; die passenden Felder erscheinen (Laufwerk und Grenze,
   Dienstname, Host und Port …) und werden vor dem Weitergehen geprüft. Der Name ist freiwillig —
   leer nimmt der Check Art und Werte.
2. **Für welche Geräte?** Ohne Auswahl gilt der Check für alle Geräte aller Kunden. Eingrenzen
   kannst du auf einen Kunden und eine Geräterolle, unter „Weiter eingrenzen“ auch auf eine
   Gerätegruppe oder einen Standort.
3. **Was passiert bei einem Problem?** Schwere, nach wie vielen Fehlern hintereinander ein Alarm
   entsteht (Vorgabe 3, also rund 15 Minuten), Ticket bei Alarm (Kundenvorgabe, immer oder nie,
   siehe „Alarme als Tickets“), Melden im Wartungsfenster und
   eine automatische Behebung (Dienst starten oder ein Skript aus der Bibliothek).

Ein Klick auf den Namen oder **Öffnen** im Zeilenmenü öffnet denselben Dialog mit allen drei
Abschnitten untereinander; dort lässt sich jeder Check auch **duplizieren** oder abschalten.

- **Geltungsbereich**: Kunde, dazu wahlweise eine **Geräterolle** (etwa „alle Server“), eine
  dynamische **Gruppe** oder ein **Standort**. Die Spalte „Trifft“ zeigt, auf wie viele Geräte der
  Check gerade passt. Fällt ein Gerät aus dem Bereich heraus, schließt sich sein Alarm.
- **Ausnahmen je Gerät** (Zeilenmenü → Ausnahmen): ein Gerät ganz **ausnehmen** oder ihm eine
  **eigene Schwelle** geben (etwa 99 % CPU für eine Rendermaschine).
- **Vorlagen** („Vorlage anwenden“): der MSP-Grundschutz für Server bzw. Arbeitsplätze legt die
  üblichen Checks auf einmal an. Zweimal anwenden legt nichts doppelt an. Dazu kommen:
  - **Sicherheit** (alle Geräte): Defender meldet eine Bedrohung, verdächtiges Verhalten oder eine
    gescheiterte Entfernung (sofort kritisch, mit Ticket), Echtzeitschutz abgeschaltet, Defender
    oder Firewall aus, und drei Prüfskripte: Virenschutz aktiv und Signaturen aktuell (auch
    Fremd-Virenschutz auf Arbeitsplätzen), BitLocker auf dem Systemlaufwerk, **neue** Mitglieder der
    lokalen Administratoren (der erste Lauf merkt sich den Stand; ein neues Mitglied bestätigst du,
    indem du das Skript „Prüfskript: neue lokale Administratoren“ einmal mit „Aktuelle Mitglieder
    übernehmen“ auf dem Gerät ausführst).
  - **Backup-Überwachung Server**: Veeam-Job oder Windows-Server-Sicherung fehlgeschlagen, und ein
    Prüfskript meldet, wenn die letzte erfolgreiche Sicherung älter als 26 Stunden ist.
  Prüfskripte laufen nur auf Geräten, deren Richtlinie Skripte erlaubt.
- **Plattenplatz aller Laufwerke**: Laufwerk **`*`** prüft alle festen Laufwerke, das knappste
  zählt und steht im Wert („D: 2 %“). Die Grenze gibst du in Prozent, in GB oder beides an. Mit
  beiden meldet der Check erst, wenn **beide** unterschritten sind — 5 % eines 8-TB-Datenlaufwerks
  sind 400 GB und kein Notfall. Die Server-Vorlage nutzt seit September 2026 `*` mit 10 % und
  50 GB (bzw. 5 % und 20 GB); wer sie vorher angewendet hat, stellt das Laufwerk in den beiden
  Plattenchecks von C: auf `*` um.

## SNMP: Drucker, USV, Switches und eigene Werte

Geräte ohne Agent (Drucker, USV, Switches, Firewalls, NAS, Access Points) fragt ein **Agent am Standort** per SNMP ab
(v2c, nur Lese-Community). Eingerichtet wird das auf der Geräteseite im Abschnitt **SNMP-Überwachung**
(**Einrichten** bzw. **Bearbeiten**, Recht „Checks und Gruppen bearbeiten“): Adresse, Profil (Allgemein, Drucker, USV oder Switch),
Community, der abfragende Agent und „Überwachung aktiv“. Bei einem Windows- oder macOS-Gerät ohne Agent steht der Abschnitt nur, wenn
dort schon etwas eingerichtet ist: dafür ist der Agent da. Die Community ist maskiert und wird verschlüsselt gespeichert.
Als Adresse gelten nur **private IPv4-Adressen** im Netz des Kunden (10.x, 172.16–31.x, 192.168.x) oder ein
Gerätename. doku lehnt öffentliche Adressen, Link-Local-Adressen (169.254.x), IPv6-Adressen und Adressen mit der
Endung .0 oder .255 (Netz- bzw. Broadcast-Adresse) ab; der Agent fragt solche Ziele auch nach der Namensauflösung nicht
ab. Die gespeicherte **Community** geht nur an die bisherige Adresse über den bisherigen Agenten: Änderst du die
Adresse oder den abfragenden Agenten, musst du die Community neu eingeben.

**Eigene Werte (OID-Profile, Agent ab Version 2.9).** Neben den eingebauten Profilen legst du eigene Abfragen an:
**RMM-Einstellungen → Regeln → Checks**, darunter die Karte **SNMP-Profile** mit **Profil anlegen**.

- Ein Profil hat Name, Art (Firewall, NAS, Access Point, Eigenes) und bis zu **24 OIDs**. Je OID legst du eine
  **Bezeichnung** fest, die **Wertart** (Messwert, Zähler, Text, Ja/Nein), eine Einheit und optional die Grenzen
  **Alarm über** und **Alarm unter**. Eine OID mit **Tabelle (Walk)** liest bis zu 32 Zeilen und fasst sie
  zusammen (Summe, Größter, Kleinster, Anzahl Zeilen). **Zähler** werden als Rate je Sekunde verglichen, der erste
  Wert dient nur als Ausgangspunkt; springt ein Zähler zurück (Neustart oder Zurücksetzen des Geräts), wird dieser
  Messpunkt verworfen, statt eine unsinnige Rate zu melden. OIDs gibst du numerisch ein; sie beginnen mit `1.3.6.1.`.
- Mitgeliefert sind **FortiGate**, **Synology** und **UniFi-AP** (Kennzeichen „Mitgeliefert“). Sie sind
  schreibgeschützt; für eigene Grenzen wählst du im Zeilenmenü **Kopie anlegen**. Ein Profil, das ein Gerät benutzt,
  lässt sich nicht löschen, bis dort ein anderes (oder keins) gewählt ist.
- Zuordnen: am Gerät unter **SNMP-Überwachung → Bearbeiten** im Feld **Eigene OIDs (OID-Profil, ab Agent 2.9)**.
  Der abfragende Agent muss mindestens Version 2.9 haben und fragt höchstens **zehn** Geräte mit OID-Profil ab (und
  höchstens acht SNMP-Geräte gleichzeitig). Ein Gerät hat ein SNMP-Ziel und damit höchstens ein OID-Profil. Der
  Hinweis im Gerätedialog führt mit einem Link zu **RMM-Einstellungen › Regeln › Checks**, Karte „SNMP-Profile“.
- Auf der Geräteseite steht je Wert Bezeichnung, Messwert und ein Wort: **in Ordnung**, **über n** / **unter n** oder
  **unbekannt** (mit Grund, etwa bei einer falschen OID).
- **Alarm** gibt der Check **SNMP-Wert aus dem OID-Profil außerhalb der Grenze (ab Agent 2.9)** (RMM-Einstellungen →
  Regeln → Checks → Check anlegen). Lässt du die Bezeichnung leer, prüft er alle Werte des Profils, mit einer
  Bezeichnung nur diesen einen. Liegt kein einziger Messwert vor (nur Fehler oder leer), steht der Check auf
  **unbekannt**, nicht auf „in Ordnung“. Die Spalte „Trifft“ zählt nur Geräte mit OID-Profil.
- Profile gelten für alle Kunden und enthalten keine Zugangsdaten. Ansehen darf jeder mit „RMM ansehen“, anlegen,
  ändern und löschen nur, wer „Checks und Gruppen bearbeiten“ hat und **nicht** auf Kunden beschränkt ist.

> [!hinweis] Der Agent 2.9 mit dieser Fähigkeit ist gebaut, aber noch nicht ausgeliefert. Bis dahin zeigt die
> Geräteseite für Profile „eigene OIDs nicht gemeldet (ab Agent 2.9)“.

## RMM-Alarme abarbeiten

Unter **Alarme** in der Seitenleiste (und beim Kunden im Reiter Alarme) hat jeder offene Alarm genau einen Knopf für den nächsten Schritt —
bei einem offenen Alarm **Bestätigen**, bei einem bestätigten **Auflösen**, bei einem
unterdrückten **Wieder öffnen**, bei einer Hilfeanfrage ohne Ticket **Ticket anlegen**, bei
einem Vorfall **Vorfall öffnen**. Alles andere (Unterdrücken, Ticket anlegen, Arbeitsliste mit
Notiz und Verlauf) steht im Menü **⋯** daneben. Alarme lassen sich in der Alarmliste ankreuzen
und gemeinsam bestätigen, unterdrücken oder auflösen.

**Alarme** in der Seitenleiste (derselbe Ort wie der Reiter Alarme im RMM-Lagebild; die Zeilen
„Kritische Alarme und Fehler“, „Warnungen“ und „Hinweise“ der Gerätegesundheit führen nach Schwere
gefiltert dorthin) listet alle Alarme aller Kunden in drei Teilen: **Offen**, **Vorfälle** und
**Erledigt**. Filtern kannst du nach Kunde, Schwere, Check-Art, Zustand und Alter; die Filter stehen
in der Adresse, ein Link führt also genau zu dieser Ansicht.

- Mehrere Alarme ankreuzen und gemeinsam **bestätigen** (mit Notiz), **unterdrücken** (für eine
  Dauer oder bis zu einem Zeitpunkt) oder **auflösen**.
- Je Alarm lassen sich **Notiz** und **Zuständiger** festhalten; der **Verlauf** zeigt, wer wann
  was getan hat. Die Benachrichtigungen verlinken direkt auf den einzelnen Alarm.

## Wartungsmodus

Vor geplanten Arbeiten (Serverumzug, Updates) setzt du ein Gerät, einen Standort oder einen ganzen
Kunden **in Wartung** — auf der Geräteseite (Aktionen › „Wartungsmodus …“ oder
Einstellungen › Wartung), per Auswahlleiste der Gerätetabelle („Wartungsmodus …“) oder unter
**RMM-Einstellungen → Regeln → Wartungsfenster**. Während der Wartung zählen die Checks weiter, es
öffnet sich aber kein Alarm, nichts eskaliert, keine automatische Behebung startet und keine
Benachrichtigung geht hinaus. Geräte in Wartung tragen das Zeichen „‖ Wartung“. Ein Fenster endet
von selbst (höchstens 30 Tage) oder vorzeitig über „Wartung beenden“; besteht ein Fehler danach
weiter, öffnet die nächste Messung den Alarm.

**Wartung jetzt (2 h)**: für kurze Arbeiten am Gerät steht in der Geräteakte unter **Aktionen** und in
Einstellungen › Wartung ein Knopf, der nach dem Grund fragt (darf leer bleiben) und das Gerät sofort für
zwei Stunden in Wartung setzt. Die Hinweisleiste „‖ In Wartung bis 14:35“ steht dann über der Geräteakte.

**Wöchentliche Serien**: wiederkehrende Arbeiten (jeden Sonntag Patchtag, Montag bis Freitag
Nachtsicherung) trägst du einmal als Serie ein — im Dialog „Wartungsmodus …“ unter **Wann → wöchentlich
(Serie)**: Wochentage ankreuzen, Beginn (Uhrzeit, deutsche Ortszeit), Dauer (höchstens 24 Stunden) und
auf Wunsch **Bis** (letzter Tag, an dem noch ein Termin beginnt; leer = unbefristet). Der Server legt die
Termine der nächsten sieben Tage von selbst an; jeder Termin ist ein ganz gewöhnliches Wartungsfenster und
wirkt genau wie eines. Sommer- und Winterzeit stimmen: die Dauer bleibt, auch am Umstellungstag. Eine
Serie, die rund um die Uhr an allen sieben Tagen liefe, lehnt der Dialog ab (das wäre Dauerwartung).
Eine neue Serie beginnt nie rückwirkend: der Termin, der heute schon läuft oder lief, gehört nicht mehr dazu.

**Eingaben im Dialog**: „Wartungsmodus …“ prüft vor dem Absenden, ob ein Fenster länger als 30 Tage
dauern würde (Dauerwartung), ob das Enddatum einer Serie schon vorbei ist und ob die Serie die ganze Woche
abdeckt. Der Hinweis steht im Dialog, direkt über den Knöpfen. Lehnt der Server trotzdem ab, etwa weil dir
das Recht inzwischen fehlt, bleibt der Dialog offen, deine Eingaben bleiben stehen, und der Grund steht im
Dialog — nicht in einer Meldung, die du erst wegklicken müsstest.

**Die Liste** unter **RMM-Einstellungen → Regeln → Wartungsfenster** sagt zu jeder Zeile ein Wort mit Zeichen:
**‖ aktiv** (läuft jetzt), **○ geplant** (beginnt später, auch die kommenden Termine einer Serie),
**↻ Serie** (die Serie selbst, mit ihrem Rhythmus) und **✓ beendet** (mit „Auch beendete anzeigen“).
Die Liste zeigt höchstens 200 Zeilen. Ist sie länger, steht darunter „Angezeigt werden 200 von n
Einträgen“. Gekürzt werden dann zuerst Serien und ihre geplanten Termine: jedes laufende oder geplante
Einzelfenster bleibt in der Liste, auch wenn eine Serie für viele Geräte angelegt wurde. Der
Kundenfilter macht die Liste kürzer.
Im Zeilenmenü einer Serie:

- **Serie bearbeiten …**: Enddatum setzen oder entfernen, Grund ändern, „Patches bevorzugt“ umschalten.
  Der Rhythmus selbst bleibt — für einen anderen Rhythmus legst du eine neue Serie an und beendest die alte.
- **Serie beenden**: es entstehen keine neuen Termine, die schon geplanten verschwinden; ein gerade
  laufender Termin läuft bis zu seinem Ende.
- **Serie löschen**: die Serie und alle noch nicht begonnenen Termine verschwinden; laufende und
  vergangene Termine bleiben im Verlauf.

Einen einzelnen Termin kannst du wie jedes Fenster mit **Wartung beenden** vorzeitig beenden — die
Serie legt ihn nicht wieder an.

**Patches bevorzugt in dieses Fenster**: ist der Schalter an (am einzelnen Fenster oder an der Serie), legt
das Patchmanagement die Installation und den Neustart nach Möglichkeit in dieses Fenster statt ins
Update-Fenster der Richtlinie. Läuft ein solches Fenster, wird dort installiert. Beginnt eines später,
wartet das Update darauf — aber nur innerhalb der **Ring-Frist**: ein freigegebenes Update ist ab dem
Zeitpunkt seines Rings fällig (Ring 0 sofort … Ring 3 nach 7 Tagen) und wartet höchstens 7 Tage auf ein
bevorzugtes Fenster. Beginnt das nächste später oder ist die Frist verstrichen, gilt wie bisher das
Update-Fenster der Richtlinie. Das Fenster bestimmt nur den **Zeitpunkt**; Freigaben, Halte, Beobachtungszeit
und Gesundheits-Tor gelten unverändert. Der Neustart folgt der Richtlinie „Neustart nach Updates“: bei
„im Wartungsfenster“ erfolgt er gleich nach den Updates, also im Fenster.

**Ereignisse und Aufgabenliste**: Beginn und Ende eines Fensters stehen als **Wartung begonnen** und
**Wartung beendet** in der Zeitleiste des Kunden (Webhooks `maintenance.started` und `maintenance.ended`).
Der Grund, den du bei der Wartung eingibst, steht nicht darin: er bleibt im Verlauf der Wartung und geht nicht
nach außen. Am Gerät stehen die Vorgänge als Wörter im Verlauf: „Wartung gestartet“, „Wartung beendet“,
„Wartungsserie angelegt“, „… geändert“, „… beendet“ und „… gelöscht“.
Ein **einzelnes** Fenster, das länger als 7 Tage läuft, taucht in der Aufgabenliste als **Dauerwartung
prüfen** auf — es hält Alarme länger still, als gewollt sein dürfte. Serien lösen das nie aus; sie sind
dafür gedacht, dauerhaft zu laufen.

**Gesundheitsscore**: Stunden, die ein Wartungsfenster berühren, zählen beim Offline-Anteil der letzten
7 Tage nicht mit (weder als erwartet noch als online). Ein Gerät, das für eine Migration bewusst aus war,
verliert dafür keine Punkte.

**Sicherheitsprüfungen bleiben aktiv.** Die Wartung macht die Sicherheits-Erkennung nicht blind:
Checks mit dem Schalter **„Auch im Wartungsfenster melden“** öffnen ihren Alarm und benachrichtigen
auch während der Wartung. Die Vorlagen „Sicherheit“ und „Backup-Überwachung“ setzen ihn für alle
ihre Checks, die Grundschutz-Vorlagen für „Defender aus“ und „Firewall aus“; ein neuer Check dieser
beiden Arten hat ihn von Anfang an. Du kannst ihn im Check-Dialog (Klick auf den Namen) ab- oder für eigene Checks
anschalten; die Checkliste zeigt „meldet auch in Wartung“. Ebenso melden **Vorfälle** und
**Hilfe-Anfragen** vom Gerät immer. Eine automatische Behebung startet in der Wartung trotzdem nicht.

## Automatik: Ereignis → Aktion

Unter **RMM-Einstellungen → Automatisierung → Automatik** legst du Regeln an, die auf ein Ereignis reagieren und dann
selbst handeln. Eine Regel hat drei Teile:

1. **Auslöser** — ein Ereignis, das das RMM ohnehin meldet: Alarm ausgelöst oder aufgelöst, Gerät
   offline oder wieder online, Update-Installation fehlgeschlagen, Virenschutz-Bedrohung,
   Datensicherung fehlgeschlagen, Gesundheitsscore unter 60, Software installiert oder entfernt,
   Gerät neu gestartet, Hardware geändert. Dazu der Kunde (oder „alle Kunden“ — das darf nur, wer
   Massen-Neustarts ohne Obergrenze darf).
2. **Bedingungen** — alle müssen passen, z. B. „Check-Art ist service_running“, „Geräterolle ist
   Windows-Server“, „Gerätegruppe ist Server“, „Tag ist Kasse“, „Standort ist Zentrale“ oder
   „Betriebssystem enthält Server 2019“. Ohne Bedingung gilt die Regel für jedes Ereignis dieser Art.
3. **Aktionen** — nacheinander: Skript aus der Bibliothek ausführen, Dienst starten oder neu starten,
   Job auf dem Gerät starten, Ticket anlegen, benachrichtigen (über eine Benachrichtigungsregel oder
   einen eigenen Kanal), Webhook aufrufen, Tag setzen oder entfernen, Wartung einschalten, Gerät
   aufwecken. Mit ▲▼ änderst du die Reihenfolge; „Wann“ macht eine Aktion davon abhängig, ob die
   vorige fehlschlug oder gelang. Eine Befehls-Aktion wartet, bis der Agent fertig ist.

**Schutz eingebaut.** Je Gerät läuft eine Regel höchstens alle *Abstand* Minuten (mindestens 5),
je Regel höchstens *Deckel* Läufe in der Stunde (höchstens 100). Dasselbe Ereignis löst eine Regel
nie zweimal aus, und was eine Regel selbst bewirkt, löst keine Regel aus. In einem Wartungsfenster
(außer mit „Auch im Wartungsfenster ausführen“) und im Vorfall-Modus wird ein Lauf **übersprungen** —
mit Grund im Verlauf. Beim **Notaus** (beide Stufen, auch „Skripte und Automatik“) gilt das für jede
Regel mit einer **Geräte-Aktion** (Skript, Dienst, Job, Wecken, Tag, Wartung); reine Ticket- und
Benachrichtigungsregeln (Ticket anlegen, Benachrichtigen, Webhook) laufen weiter, damit du gerade im
Notfall erfährst, was passiert. Eine Regel, die beides mischt, wird ganz übersprungen. Die
Richtlinie des Geräts gilt weiter: verbietet sie Skripte, scheitert die Skript-Aktion mit Grund.

**Neustart-Schleife ausgeschlossen.** „Gerät neu gestartet“, „Gerät offline“ und „Gerät wieder
online“ entstehen bei jedem Neustart. Eine solche Regel mit einem Skript oder Job braucht deshalb
einen Abstand je Gerät von mindestens **24 Stunden** (ein Skript könnte das Gerät selbst neu
starten) — kürzer lässt sie sich nicht speichern oder einschalten, und auch eine ältere Regel läuft
je Gerät höchstens einmal am Tag („Schleifenschutz“ im Verlauf). Ein Job mit Neustart-Schritt auf
einen dieser Auslöser wird gar nicht angenommen.

**Agent ohne Doku-Gerät.** Meldet ein Agent, der mit keinem Gerät der Doku verknüpft ist, ein
Ereignis, laufen Skript, Dienst, Job und Wecken über den Agenten. Tag setzen/entfernen und Wartung
einschalten brauchen den Geräteeintrag und scheitern mit dem Hinweis, den Agenten unter Kunde ›
Geräte (Filter „Agent ohne Gerät“) zuzuordnen.

**Nichts doppelt, nichts verloren.** Jede Aktion läuft höchstens einmal: wird doku mitten in einer
Aktion neu gestartet, findet der nächste Durchlauf einen schon eingereihten Befehl wieder, statt einen
zweiten zu schicken; wo das nicht feststellbar ist (Job, Wartung, Benachrichtigung, Webhook), steht
der Schritt als fehlgeschlagen mit Grund im Verlauf. Ist tickets kurz nicht erreichbar, wartet
„Ticket anlegen“ und versucht es mit wachsendem Abstand erneut (bis etwa zwei Stunden, der Schritt
zeigt „neuer Versuch um …“).

**Bedenkzeit.** Hat ein Kunde die Bedenkzeit eingeschaltet, wartet eine Regel mit Geräte-Aktion
beim Anlegen, beim Einschalten und bei jeder Änderung an Auslöser, Bedingungen, Aktionen oder Kunde
erst die Bedenkzeit ab (Stand „! Bedenkzeit bis …“, Admins und doku-Team bekommen eine Nachricht).
Eine Regel für alle Kunden wartet, sobald irgendein Kunde die Bedenkzeit an hat. Bis dahin löst sie
nichts aus; ein Abbruch schaltet sie aus. Name, Abstand und Deckel ändern sich ohne Wartezeit.
Skripte gehen nur als freigegebene Bibliotheksversion, Webhook-Adressen nur über https und nie an
interne Adressen; Adressen und geheime Skriptwerte sind verschlüsselt gespeichert und werden nur
maskiert gezeigt (Auge zum Aufdecken).

**Vor dem Einschalten prüfen.** „Gegen die letzten 100 Ereignisse prüfen“ zeigt, welche der
zuletzt gemeldeten Ereignisse gepasst hätten — ohne etwas auszuführen. Der **Verlauf** einer Regel
listet jeden Lauf mit seinen Schritten (erfolgreich, fehlgeschlagen, übersprungen und warum); die
Befehle stehen am Gerät unter **Aktivitäten** mit der Herkunft „Automatik: Name der Regel“.

**Vorlagen** („Aus Vorlage …“):

- *Dienst gestoppt → Dienst starten, nach 2. Fehlschlag Ticket* — Auslöser „Alarm ausgelöst“,
  Bedingung „Check-Art ist service_running“; der Dienst kommt aus dem Check. Gelingt der erste Start,
  ist Schluss; sonst ein zweiter Versuch und, wenn auch der scheitert, ein Ticket.
- *Platte unter 10 % → Temp aufräumen + Ticket* — braucht das Bibliotheksskript
  „Datenträgerbereinigung (Temp, Windows-Update-Cache)“ (unter Skripte und Bibliothek übernehmen).
- *Software XY installiert → Ticket + Teams* — Programmname anpassen und die Teams-Adresse eintragen.

**Verantwortlich und verwaist.** Automatik-Regeln und Alarmregeln (RMM → Benachrichtigungen) laufen im Namen
dessen, der sie zuletzt angelegt, geändert oder ein- bzw. ausgeschaltet hat; die Liste nennt ihn („verantwortlich:
…“), wenn es nicht der Anleger ist. Bei durchgesetztem Kundenkreis wirkt eine Regel nur für Kunden, die dieser
Verantwortliche im Kundenkreis hat. Gibt es sein Konto nicht mehr (oder ist es nicht eindeutig zu finden), steht an
der Regel **„! verwaist, läuft nicht“** und sie läuft nicht mehr. Ein Konto ohne Kundenbeschränkung klickt
**Übernehmen**, bestätigt „Regel übernehmen“ und ist danach Verantwortlicher; die Regel läuft wieder und gilt für den
Kundenkreis dieses Kontos. Bei einer Automatik-Regel für alle Kunden und beim Einschalten gelten dieselben Rechte wie
beim Anlegen. Beschränkte Konten sehen den Knopf nicht. Firmenregeln ohne Verantwortlichen sind nie verwaist. Beim
Ausscheiden eines Kollegen übergibst du seine Regeln vorher (siehe „Jemand verlässt die Firma“ unter
[Benutzer und Rechte](kapitel:benutzer-und-rechte)).

## Leistungsverlauf

Die Geräteseite zeigt für Geräte mit Agent im Überblick Prozessor und Arbeitsspeicher als Verlaufslinie
der letzten Stunde. Unter **Details › Prozessor und Speicher** steht der **Verlauf** für CPU,
Arbeitsspeicher und freien Platz auf C: mit Zeitraum nach Wahl (1 Stunde, 24 Stunden, 7 Tage, 30 Tage
oder 1 Jahr) und der Schwelle aus den geltenden Checks als gestrichelter Linie; „Als Tabelle“ nennt
Durchschnitt, Minimum und Maximum. Fällt der Plattenplatz stetig, steht dort eine Prognose („C: ist
bei diesem Trend in etwa 12 Tagen voll“) — auch für die anderen Laufwerke („D: in etwa 5 Tagen“).

## Sicherheitsvorfall (Ransomware-Verdacht)

Meldet Defender eine Bedrohung oder benennt jemand massenhaft Dateien um, zählt jede Minute. Auf der
Geräteseite steht dafür **Aktionen › „Vorfall melden …“** (nur mit dem Recht „Vorfall-Modus: Gerät isolieren und
Beweise sichern“). Nach Eintippen des Gerätenamens passiert auf einmal:

1. **Beweise sichern**: Prozessliste mit Pfaden, Defender-, Sicherheits- und Systemereignisse der
   letzten 24 Stunden und ein Snapshot mit angemeldeten Benutzern, Netzwerkverbindungen, Autostart,
   Schattenkopien und kürzlich geänderten Dateien. Der Snapshot läuft vor dem Isolieren, damit er
   die Verbindungen noch sieht. Alles bleibt in der Zeitleiste des Vorfalls, auch wenn das Gerät
   später neu aufgesetzt wird.
2. **Isolieren**: das Gerät ist nur noch für unseren Server und die Fernsteuerung erreichbar,
   Freigaben auf dem Gerät werden gestoppt. Gleich nach dem Isolieren prüft das Gerät zweierlei:
   Ist der Server noch erreichbar? (Sonst, etwa wegen eines Proxys, nimmt es die Isolierung sofort
   zurück — dann im Vorfall „Isolieren …“ mit der Proxy-Adresse wiederholen.) Und ist eine fremde
   Adresse wirklich gesperrt? (Übersteuert eine Gruppenrichtlinie oder eine andere Firewall die
   Regeln, meldet es „nicht isoliert“ und nimmt ebenfalls zurück — dann vor Ort bzw. am Switch
   trennen.)
3. **Ticket** mit Priorität kritisch, darin der Link zum Vorfall und zum
   [Notfallhandbuch](kapitel:it-notfall) des Kunden.
4. **Automatik angehalten**: für dieses Gerät starten keine Jobs, Patch-Installationen,
   Prüfskripte, automatischen Behebungen und Neustart-Fristen mehr. Was schon wartete (etwa die
   Update-Installation des nächsten Wartungsfensters oder ein geplanter Neustart), wird storniert
   und geht auch nicht mehr an das Gerät — ein Neustart würde Spuren vernichten. Werkzeuge,
   Terminal und Fernsteuerung von Hand gehen weiter (die Fernsteuerung nur mit dem Recht
   „Vorfall-Modus“).

Liegt der Agent schon in **Quarantäne** (etwa weil er dir verdächtig vorkam), musst du sie dafür
nicht aufheben: Isolieren und Beweise sichern kommen trotzdem an, sonst nichts. Nur ein Agent, der
noch auf seine Freigabe wartet, bekommt gar nichts — den vor Ort vom Netz trennen.

Die Geräteseite zeigt danach in einer Hinweisleiste „Vorfall offen seit …“ und den Stand der Isolierung. Unter **Alarme →
Vorfälle** stehen alle Vorfälle; ein Vorfall zeigt eine **Zeitleiste** mit seinen Schritten,
den Alarmen, Befehlen und Updates des Geräts ab 24 Stunden vorher, und die Beweise („Beweis
ansehen“). Dort lassen sich Beweise erneut sichern, Notizen festhalten, die Isolierung aufheben und
der Vorfall abschließen. Abschließen verlangt ein kurzes Ergebnis und, solange das Gerät isoliert
ist, entweder erst das Aufheben oder den Haken „Gerät bleibt isoliert“ (etwa, wenn es neu
aufgesetzt wird).

> [!warnung] **Totmannschalter.** Fällt unser Server später aus oder ändert sich seine Adresse,
> erreicht uns ein isoliertes Gerät nicht mehr. Damit es nicht für immer ausgesperrt bleibt, prüft
> es im laufenden Betrieb alle 15 Minuten, ob unser Server erreichbar ist. Schlägt das so lange in
> Folge fehl wie eingestellt (Vorgabe 24 Stunden, im Vorfall-Dialog unter „Totmannschalter“ änderbar,
> 0 schaltet ihn ab), hebt das Gerät die Isolierung selbst auf. Zeit, in der das Gerät aus war oder
> schlief, zählt nicht — ein Gerät, das übers Wochenende aus war, bleibt nach dem Einschalten
> isoliert. Schneller geht es mit dem **Rücknahme-Skript** (Link im Vorfall-Dialog und in der
> Vorfall-Ansicht, Recht „Vorfall-Modus“): auf einen USB-Stick laden und am Gerät als Administrator
> ausführen. Ob der Totmannschalter schon aufgehoben hat, zeigt **„Stand vor Ort prüfen“** im
> Vorfall; meldet sich das Gerät nach längerer Stille zurück, prüft doku das von selbst.

> [!hinweis] Ein gezogener Notaus hält die Befehle eines Vorfalls nicht auf: Isolieren, Aufheben
> und Beweise werden als Ausnahme trotzdem zugestellt (der Dialog sagt es dazu).

> [!hinweis] Isolieren und der Snapshot brauchen eine Richtlinie mit „Skripte und Befehle“ für das
> Gerät, Prozessliste und Ereignisse die Werkzeuge. Fehlt das, sagt der Dialog es vorher. Die
> Skripte stehen auch einzeln in der Skriptbibliothek (Kategorie „Vorfall“), ohne „Wirklich …“
> prüfen sie nur.

### Köderdateien: Frühwarnung vor Verschlüsselung (ab Agent 2.8)

Der Agent legt einige unauffällige Dateien mit verlockenden Namen ab (etwa
`!Archiv_Rechnungen_2023.xlsx`, `Zugangsdaten_alt.docx`) — in die Öffentlichen Dokumente, in die
Dokumente jedes angemeldeten Benutzers und in zusätzliche Ordner aus der Richtlinie. Niemand hat einen
Grund, sie zu ändern; eine Verschlüsselungssoftware fasst sie als erste an. OneDrive-, Netzwerk- und
Systemordner bleiben aus (die Synchronisation würde fehlalarmieren). Öffnen ohne Speichern, das Attribut
„versteckt“ oder ein Virenscanner lösen nichts aus.

**Einschalten** in der Richtlinie (Globale Einstellungen, Geräterolle, Kunde, Standort oder Gerät), Gruppe
**Köderdateien**; Vorgabe ist **aus**:

| Feld | Bedeutung |
|---|---|
| Köderdateien | an/aus |
| Bei Auslösung | **nur melden** oder **melden und Gerät isolieren** |
| Köder je Ordner | 1 bis 6 (Vorgabe 3) |
| Zusätzliche Ordner | ein lokaler Ordner je Zeile, z. B. `D:\Daten` oder `%PUBLIC%\Daten` — keine Freigaben, keine Platzhalter, höchstens 10 |
| Bedenkzeit vor dem Isolieren | 0 bis 900 Sekunden; wird die Richtlinie in der Zeit auf „nur melden“ gestellt, bricht der Agent ab |
| Beim Isolieren zusätzlich erreichbar | z. B. ein Proxy (unser Server und die Fernsteuerung bleiben immer erreichbar) |
| Totmannschalter | 0 bis 168 Stunden (Vorgabe 24, 0 = aus), wie im Vorfall |

**Was passiert**: ändert, verschiebt oder löscht etwas einen Köder, meldet der Agent das binnen Sekunden
— mit Datei, Prozess (etwa `WINWORD.EXE`) und angemeldetem Benutzer. doku öffnet dann von selbst einen
**Vorfall** (Ransomware-Verdacht, Automatik angehalten — wie oben) und einen **kritischen Alarm**
„Köderdatei ausgelöst …“, der auch im Wartungsfenster meldet; ein Ticket entsteht nach dem Schalter
„Automatische Vorgänge“ der Kundenakte. Weitere Treffer derselben Auslösung führen den Alarm nach
(„Treffer bisher: …“) statt neue zu öffnen. Ist für das Gerät schon ein Vorfall offen, hängen die Treffer
an diesem, und ein eigener Köder-Alarm sorgt dafür, dass es trotzdem jemand erfährt.

**Isolieren** nur bei „melden und Gerät isolieren“, und erst bei eindeutigem Bild: zwei verschiedene Köder
binnen 10 Minuten geändert oder umbenannt (gibt es nur einen, genügt er). Löschen und Wegverschieben
melden nur. Isoliert wird erst, wenn die Meldung bei uns angekommen ist. Der Vorfall zeigt dann
„isoliert“ (Zeitleiste: „Isoliert durch Köderdatei“); **aufgehoben wird im Vorfall** mit
„Isolierung aufheben …“ — das braucht „Skripte und Befehle“ in der Richtlinie, sonst bleiben
Totmannschalter und Rücknahme-Skript.

Die Meldung kommt **immer** an — auch von einem Agenten in Quarantäne, einem, der noch auf Freigabe
wartet (den zuerst freigeben, dann aufheben), und einem, der keinem Doku-Gerät zugeordnet ist (dann
hängt der Vorfall am Agenten und steht unter **Alarme → Vorfälle**).

**Wo du es siehst**: Geräteseite › Überblick, Karte **Köderdateien** (an/aus und woher, ob der Agent es
schon kann, offener Vorfall, Treffer der letzten 30 Tage — jeweils mit Zeichen und Wort; bei einem Agenten
vor 2.8 steht „– Köder erst ab Agent 2.8“ statt „✓ keine Auslösung“ und die Einstellung neutral „– an“ statt grün „✓ an“,
denn dort wird nichts überwacht), die Zeitleiste
des Vorfalls (Quelle „Köderdatei“), Alarmliste und „Heute“. Ein **Fehlalarm** (jemand hat die Datei
geöffnet und gespeichert): Vorfall mit Ergebnis abschließen — das schließt auch den Alarm. Der Agent legt
einen ausgelösten Köder nach einer Stunde neu; die veränderte Datei bleibt als Beweis liegen. Schaltest du die Köder aus, räumt der Agent sie weg.

## Windows Update: Notbremse und Gesundheits-Tor

- **Notbremse** (RMM-Einstellungen → Software → Windows Update, oben): hält jede Update-Installation sofort an —
  automatisch wie von Hand — für alle Kunden. Für einen einzelnen Kunden, Standort oder ein Gerät
  ziehst du sie beim Kunden unter RMM für diesen Kunden → Notaus. Wo immer sie gezogen wird: Wartende
  Installationen werden abgebrochen, schon laufende laufen zu Ende, Suchen laufen weiter. „Notbremse lösen“ gibt wieder
  frei; installiert wird dann im nächsten Wartungsfenster.
- **Gesundheits-Tor** (je Kunde): scheitern bei einem Kunden nach einem Update mindestens zwei
  Geräte (und mindestens 10 % der Geräte, die es installiert haben), bekommen einen neuen
  Fehler-Alarm (etwa einen Bluescreen-Check) oder bleiben offline, hält das RMM das Update für
  diesen Kunden an und meldet einen kritischen Alarm „Update zurückgehalten“; trifft es zwei oder
  mehr Kunden, für alle. „Offline“ zählt nur bei Geräten, die immer an sein sollen (Server), oder
  bei Geräten, die sich seit der Installation nie wieder gemeldet haben — ein Arbeitsplatz, der
  abends ausgeschaltet wird, ist kein Befund. Ist unser eigener Agent-Eingang gestört (oder gerade
  wieder da), urteilt das Tor nicht; „offline“ zählt erst ab dem Zeitpunkt, ab dem wir wieder
  zuhören. Geräte eines stillen Standorts (Stromausfall) zählen als **ohne Urteil** — weder gesund
  noch auffällig; der Grund des Halts nennt ihre Zahl. Verstummt ein Standort aber binnen 4 Stunden
  nach einer Installation dort, gilt das als Verdacht auf das Update: seine Geräte zählen als
  auffällig. Bei Geräten in Wartung zählen neue Alarme nicht (dort öffnen nur „immer melden“-Checks);
  gescheitert und offline zählen weiter, und gesunde Geräte in Wartung zählen als gesund.
- **Verpasstes Wartungsfenster**: war ein Gerät im Fenster aus oder wurde die Installation vor der
  Zustellung abgebrochen, steht das Update danach wieder auf „ausstehend“ (mit Grund in der Zeile)
  und kommt im nächsten Fenster erneut — der Versuch zählt nicht. Wurde die Installation zugestellt,
  kam aber kein Ergebnis, steht es auf „fehlgeschlagen“ und wird bis zu dreimal wiederholt.
- **Beobachtungszeit je Ring** (je Kunde): ein Gerät ab Ring 1 installiert ein Update erst, wenn
  der Ring darunter es seit 24 Stunden hat (Richtlinie „Gesundheits-Tor: niedrigeren Ring …
  Stunden beobachten“; 0 schaltet das aus). Testgeräte, die das Update gar nicht installieren
  können (abgelehnt, ohne Freigabe, Richtlinie installiert nicht, dreimal gescheitert), halten
  niemanden auf. Spätestens 72 Stunden, nachdem ein Ring zeitlich dran wäre, gibt das Tor frei.
  Am Gerät (Windows Update) steht, worauf ein freigegebenes Update gerade wartet.
- **Zurückhalten / Freigabe zurückziehen** (Zeilenmenü eines Updates): hält ein Update für alle
  oder einen Kunden an; mit „Freigabe zurückziehen“ werden wartende Installationen abgebrochen.
  Zurückgehaltene Updates stehen oben unter der Notbremse; „Halt aufheben“ gibt sie frei.
- Ein schon installiertes Update entfernt das Bibliotheksskript **„Windows-Update (KB)
  deinstallieren“** als Job. Am Offline-Alarm eines Geräts steht, was kurz vorher installiert
  wurde („Zuletzt installiert: KB…, 20 min vor dem Alarm“).

## Software-Updates (Drittanbieter)

Programme wie Chrome, Firefox, 7-Zip, Acrobat Reader oder Zoom hält das RMM über **WinGet**
aktuell — mit denselben Sicherheitsnetzen wie Windows Update. Es werden nur Pakete aus der
WinGet-Quelle aktualisiert; Apps aus dem Microsoft Store, angeheftete Pakete und Pakete, deren ID
WinGet in der Liste abgekürzt hat („…“), stehen als **nicht verwaltbar** in der Liste.

**Einstellen** (Richtlinie, Gruppe „Software-Updates“ — global, je Geräterolle, Kunde, Standort
oder Gerät):

- **Software-Updates**: *aus*, *nur melden* (Vorgabe) oder *automatisch installieren*.
- **Tag, Beginn, Dauer**: das Wartungsfenster für Programm-Updates (Vorgabe täglich 12–14 Uhr).
- **Ring** und **Verzögerung je Ring**: Ring 0 sind die Testgeräte und bekommen ein neues Update
  zuerst; Ring n wartet n × die Verzögerung (Vorgabe 2 Tage). Zusätzlich gilt das
  Gesundheits-Tor: ein Ring installiert erst, wenn der Ring darunter die Version seit 24 Stunden
  hat.
- **Freigabeliste** (nur bei „automatisch“): leer = alle Pakete, sonst nur diese Paket-IDs.
- **Ausschlussliste**: diese Paket-IDs nie aktualisieren (z. B. Fachsoftware mit fester Java-Version).
- **Neustart**: *Benutzer fragen* oder *nie, nur anzeigen*. Erzwungen wird ein Neustart nie.

Paket-IDs stehen so, wie WinGet sie nennt (`Google.Chrome`, `7zip.7zip`), mit Komma getrennt.
Andere Zeichen lehnt das Formular ab.

**Ansehen und freigeben**: Kunde → **RMM für diesen Kunden** → Abschnitt **Software-Updates**. Oben
Modus, Fenster, Ringe, Listen und Notbremse; darunter drei Ansichten:

- **Nach Paket**: wie viele Geräte ausstehen, fehlgeschlagen oder aktualisiert sind, und was die
  Richtlinie sagt. **Jetzt freigeben …** gibt die gemeldete Version für diesen Kunden frei — ohne
  Ring-Wartezeit, installiert wird im nächsten Wartungsfenster; auch im Modus „nur melden“. Eine
  neuere Version danach läuft wieder nach der Richtlinie. **Nie aktualisieren …** schließt das
  Paket bei diesem Kunden aus. Hat der Kunde die Bedenkzeit eingeschaltet, wirkt eine Freigabe erst
  nach deren Ablauf. Freigeben darf, wer „Updates freigeben“ hat (rmm-admin).
- **Nach Gerät**: je Gerät und Paket Version, Ring, Stand und der Grund, warum es (noch) nicht
  installiert wird — etwa „Ring 2 ist ab 02.10. dran“ oder „Gesundheits-Tor: Ring 0 beobachtet
  noch“.
- **Verlauf**: jede Aktualisierung mit Ergebnis und Grund als Wort („Programm läuft gerade (in
  Benutzung)“, „Paket nicht gefunden“, „erfolgreich, Neustart nötig“) — von der Richtlinie wie von
  Hand am Gerät.

**Jetzt suchen** holt die WinGet-Liste sofort von allen erreichbaren Geräten; sonst meldet jedes
Gerät sie einmal am Tag. Im RMM-Lagebild zeigt die Zeile **Ausstehende Software-Updates** der
Gerätegesundheit die Summe (Gerät × Paket), die Tabelle „Kunden mit Agent“ eine Spalte je Kunde; die
Zeile **Fehlgeschlagene Software-Updates** führt in die Geräte mit Fehlern. Am Gerät stehen sie unter
Patching › Software-Updates (WinGet), beim Kunden und im RMM-Lagebild zeigt der Reiter **Software** die
Programme mit verfügbaren Updates.

**Sicherheitsnetze**: Die **Patch-Notbremse** hält auch die Software-Updates an (auch von Hand am
Gerät), wartende werden abgebrochen. Der **Notaus „Skripte und Automatik“** und der
Vorfall-Modus halten die automatischen Updates an. Scheitert ein Paket auf einem Gerät dreimal in
Folge (einstellbar unter Erweitert), öffnet sich ein **Alarm** „Software-Update fehlgeschlagen“ —
in der Arbeitsliste mit „Ticket anlegen“; er schließt sich, sobald das Paket aktualisiert ist.
Nach drei Fehlversuchen für dieselbe Version versucht es die Richtlinie erst mit der nächsten
Version wieder oder nach „Jetzt freigeben“.

> [!hinweis] Das geht mit den heutigen Agenten ohne Update: Abfrage und Aktualisierung über WinGet
> kann der Agent seit Version 2.5, die Richtlinie wertet nur der Server aus. Die Quelle eines
> Pakets leitet der Server heute aus der Paket-ID ab (Store-Apps haben Nummern wie
> `9NKSQGP7F2NH`); Pakete mit von WinGet gekürzter ID lässt der heutige Agent ganz weg. Erst ein
> künftiges, signiertes Agent-Update kann die Rohliste mit der Spalte „Quelle“ mitschicken — der
> Server liest sie dann schon.

## Datensicherung (Backup-Überwachung)

Das RMM liest die Sicherungsjobs direkt aus **Veeam Backup & Replication**, dem **Veeam Agent for
Windows** und der **Windows-Server-Sicherung** — je Job mit Ampel, Verlauf und Alarm. Dafür
schickt der Server im eingestellten Abstand ein fest eingebautes, nur lesendes Prüfskript
(„Datensicherung überwachen“ aus der Skriptbibliothek) an das Gerät; es hat keine Parameter und
ändert nichts. Fehlt ein Sicherungsprogramm, steht es als **nicht installiert** da — das ist kein
Fehler.

**Ansehen**: Kunde → **RMM für diesen Kunden** → Abschnitt **Datensicherung**
(`#/kunden/<id>/rmm?abschnitt=datensicherung`). Jede Zeile ist ein Job mit:

- **Stand** als Wort mit Zeichen: *Erfolgreich* (✓), *Warnung* (!), *Fehler* (✕), *Überfällig*
  (✕), *Unbekannt* (–) oder *Nicht überwacht* (–), darunter der Grund in einem Satz.
- **Letzte Läufe**: die letzten 14 Läufe als Leiste, ältester links (✓ erfolgreich, ! Warnung,
  ✕ fehlgeschlagen, ▸ läuft). Zeit und Ergebnis stehen im Tooltip.
- **Letzte erfolgreiche** Sicherung mit der geltenden Schwelle und **Nächster Lauf**.
- **Details …**: Programm, Ziel, letzte Dauer und Größe, die Meldung des Programms, der Verlauf
  der letzten 30 Tage und die Alarme zu diesem Job.

Die Kennzahlen oben filtern die Liste (*Mit Problemen*, *Erfolgreich*, *Unbekannt oder aus*).
Unter **Sicherungsprogramme je Gerät** steht, was auf jedem Gerät gefunden wurde, wann zuletzt
abgefragt wurde und warum eine Abfrage nicht lief (etwa „Richtlinie erlaubt das nicht“).
**Jetzt abfragen** holt den Stand sofort von allen erreichbaren Geräten (Recht „Inventar und
Messwerte abrufen“). Am **Gerät** steht derselbe Abschnitt unter Details › Datensicherung, sobald
dort ein Sicherungsprogramm gefunden wurde (im Überblick ein Kurzstatus); im **RMM-Lagebild** zeigen
die Zeilen **Datensicherung fehlgeschlagen oder überfällig** und **Datensicherung mit Warnung** der
Gerätegesundheit die Summen, die Tabelle „Kunden mit Agent“ eine Spalte **Datensicherung**. Der **Monatsbericht** hat einen
Abschnitt Datensicherung mit Läufen, Erfolgsquote und Stand je Job.

**So wird bewertet**:

- **Fehler**: der letzte abgeschlossene Lauf ist fehlgeschlagen — Alarm sofort.
- **Überfällig**: die letzte erfolgreiche Sicherung ist älter als die Schwelle (Vorgabe
  **26 Stunden**) — Alarm sofort. Läufe mit Warnung zählen als Sicherung (Veeam legt dabei einen
  Wiederherstellungspunkt an). 26 statt 24 Stunden, damit ein täglicher Lauf auch über die
  Zeitumstellung (eine Nacht mit 25 Stunden) und bei kleinen Verspätungen nicht anschlägt.
- **Warnung**: der letzte Lauf endete mit Warnung — Alarm erst, wenn das **3-mal in Folge**
  passiert (einstellbar).
- **Unbekannt**: seit drei Abfrageintervallen kam kein Ergebnis vom Gerät, oder ein neuer Job hat
  noch keinen Lauf gemeldet. Ein offener Alarm bleibt dann stehen, ein neuer öffnet sich nicht.
  Fehler und Überfällig bleiben auch ohne neues Ergebnis stehen.
- **Nicht überwacht**: von Hand herausgenommen, im Sicherungsprogramm ist der Zeitplan aus, oder
  der Job wird nicht mehr gemeldet (gelöscht/umbenannt; nach 30 Tagen verschwindet er).

**Je Job einstellen** (Details …, Recht „Checks und Gruppen bearbeiten“): eine **eigene Schwelle** in Stunden
(z. B. 170 für eine wöchentliche Kopie; leer = Wert der Richtlinie) und **Diesen Job überwachen**
an/aus.

**Alarme**: je Job höchstens ein offener Alarm „Datensicherung: <Job>“ in der Arbeitsliste — mit
Benachrichtigung nach den Alarmregeln und, wenn die Richtlinie es sagt (Vorgabe an), einem
**Ticket** über die Ticket-Regeln des Service Desks. Ein neuer Alarm desselben Jobs landet im
offenen Ticket. Der Alarm schließt sich von selbst, sobald wieder eine Sicherung erfolgreich
gemeldet wird; wird das Ticket geschlossen, schließt sich auch der Alarm. Einen von Hand
aufgelösten Alarm öffnet die Überwachung erst wieder, wenn sich der Grund ändert (etwa von
Überfällig zu Fehler) oder nach einer Erholung.

**Richtlinie** (Gruppe „Datensicherung“ — global, je Geräterolle, Kunde, Standort oder Gerät):

- **Backup-Überwachung**: *automatisch* (Vorgabe: Server immer; andere Geräte werden einmal am
  Tag abgesucht und erst dann regelmäßig gefragt, wenn dort ein Sicherungsprogramm gefunden
  wurde), *alle Geräte* oder *aus*.
- **Abfrage alle … Minuten** (Vorgabe 120), **Schwelle** in Stunden (Vorgabe 26),
  **Alarm nach … Warnungen in Folge** (Vorgabe 3), **bei Alarm ein Ticket anlegen** (Vorgabe an; an
  heißt: der Kundenschalter „Automatische Vorgänge“ entscheidet, aus heißt: nie).

> [!hinweis] Das Prüfskript läuft wie die Prüfskripte der Checks: Es braucht in der Fernwartung
> „Skripte und Befehle“ (Stufe *Standard* oder *Voll*; bei *Eingeschränkt* bzw. der Vorlage „Nur
> überwachen“ steht unter „Sicherungsprogramme je Gerät“, dass die Richtlinie es nicht erlaubt),
> und der **Notaus „Skripte und Automatik“** sowie der Vorfall-Modus halten es an. Offline-Geräte
> werden nicht gefragt. Das geht mit den heutigen Agenten ohne Update.

> [!hinweis] Die ältere Vorlage **Backup-Überwachung Server** unter Checks (Ereignisse 190/5/49/517
> und das Prüfskript „letzte erfolgreiche Sicherung“) gibt es weiter. Auf Geräten, die die
> Datensicherung überwacht, schweigt sie: ihre Checks zeigen dort „unterdrückt: …“ und öffnen keinen
> Alarm, damit es je Problem nur einen Alarm gibt. Der Abschnitt Datensicherung weist mit
> **Doppelt überwacht** darauf hin und verlinkt zu den Checks, wo man die Vorlage entfernen kann.

> [!hinweis] Bei Demo-Kunden schreibt der Server die erfundenen Läufe einmal am Tag fort (Meldung
> „[Demo] …“), damit die Vorführung nicht veraltet; der überfällige Demo-Job bleibt überfällig.

## Virenschutz

Das RMM prüft auf jedem Windows-Gerät, **welcher Virenschutz läuft** — Microsoft Defender oder ein
Drittprodukt —, ob der **Echtzeitschutz** an ist, wie alt die **Signaturen** sind und was Defender
in den letzten 30 Tagen **gefunden** hat. Dafür schickt der Server im eingestellten Abstand ein fest
eingebautes, nur lesendes Prüfskript („Virenschutz überwachen“ aus der Skriptbibliothek) an das
Gerät; es hat keine Parameter und ändert nichts. Gelesen werden:

- das **Windows-Sicherheitscenter** (auf Arbeitsplätzen): alle dort gemeldeten Virenschutz- und
  Firewall-Produkte mit „aktiv/aus“ und „Signaturen aktuell/veraltet“;
- **Microsoft Defender**: Modus (normal oder passiv neben einem anderen Produkt), Echtzeitschutz,
  Signaturalter, letzter Schnell-/Vollscan, Manipulationsschutz, Erkennungen;
- **bekannte Drittprodukte** über ihre Dienste und die Programmliste: Sophos, ESET, Bitdefender,
  Kaspersky, Trend Micro, SentinelOne, CrowdStrike, Webroot, G DATA, Avast/AVG — installiert,
  Dienst läuft, Version.

Server haben kein Sicherheitscenter: dort zählen Defender und die Dienste der Drittprodukte
(Echtzeitschutz und Signaturen eines Drittprodukts sind dann „nicht prüfbar“). Was nicht lesbar
war, steht als Grund am Gerät — die Abfrage bricht deshalb nicht ab.

**Ansehen**: Kunde → **RMM** → Abschnitt **Virenschutz** (`#/kunden/<id>/rmm?abschnitt=virenschutz`).
Je Gerät eine Zeile mit:

- **Stand** als Wort mit Zeichen: *Geschützt* (✓), *Signaturen veraltet* (!), *Echtzeitschutz aus*
  (✕), *Kein Virenschutz* (✕), *Unbekannt* (–) oder *Nicht überwacht* (–), darunter der Grund in
  einem Satz (etwa „Microsoft Defender ist ausgeschaltet“ oder „ESET installiert, Dienst läuft nicht“).
- **Produkt** mit Version, **Signaturen** (aktuell/veraltet mit Alter), **letzter Scan**,
  **Bedrohungen (30 Tage)** mit Anzahl und schlimmstem Status (*aktiv*, *nicht entfernt*,
  *in Quarantäne*, *entfernt*, *blockiert*, *zugelassen*).
- **Details …**: alle gefundenen Programme mit Quelle, Defender-Einzelheiten, Firewall-Profile,
  die Erkennungen mit gekürztem Pfad (Laufwerk, „…“, die letzten zwei Ordner — ohne Benutzerordner)
  und die Alarme.

Die Kennzahlen oben filtern die Liste (*Ohne wirksamen Virenschutz*, *Signaturen veraltet*,
*Bedrohungen*, *Geschützt*). **Jetzt abfragen** holt den Stand sofort von allen erreichbaren Geräten
(Recht „Inventar und Messwerte abrufen“). Am **Gerät** steht derselbe Abschnitt unter
Details › Virenschutz; im **RMM-Lagebild** zeigen die Zeilen **Ohne wirksamen Virenschutz**,
**Virenschutz: aktive Bedrohungen** und **Virenschutz-Signaturen veraltet** der Gerätegesundheit die
Summen, die Tabelle „Kunden mit Agent“ eine Spalte **Virenschutz**. Der **Monatsbericht** hat einen Abschnitt Virenschutz: wie viele Geräte
wirksam geschützt sind, Stand und Signaturen je Gerät und die Erkennungen im Monat.

**So wird bewertet**:

- **Kein Virenschutz**: kein Produkt ist aktiv (Defender aus, Drittprodukt abgelaufen oder sein
  Dienst läuft nicht) — Alarm sofort (Fehler).
- **Echtzeitschutz aus**: ein Produkt ist aktiv, aber sein Echtzeitschutz ist aus oder pausiert —
  Alarm sofort (Fehler).
- **Signaturen veraltet**: Defender-Signaturen älter als die Schwelle (Vorgabe **3 Tage**) bzw. ein
  Drittprodukt meldet dem Sicherheitscenter „veraltet“ — Warnung.
- **Zwei Programme gleichzeitig aktiv**: nur ein **Hinweis** am Gerät, kein Alarm — zwei
  Echtzeit-Scanner behindern sich oft gegenseitig. Defender im Passivmodus neben einem anderen
  Produkt ist normal und zählt nicht.
- **Unbekannt**: seit drei Abfrageintervallen kein Ergebnis (Gerät aus oder offline). Ein offener
  Alarm bleibt dann stehen, ein neuer öffnet sich nicht. „Kein Virenschutz“ und „Echtzeitschutz
  aus“ bleiben auch ohne neues Ergebnis stehen.

**Alarme**: je Gerät höchstens ein offener Zustandsalarm „Virenschutz: …“ — er schließt sich von
selbst, sobald das Gerät wieder wirksamen Schutz meldet. **Bedrohungen** bekommen einen eigenen
Alarm „Bedrohung erkannt: <Name>“ (**kritisch**, sofort): für jede neue Erkennung, die noch nicht
beseitigt ist oder höchstens 72 Stunden zurückliegt; weitere Erkennungen am selben Gerät landen im
offenen Alarm. Diesen Alarm schließt ihr von Hand, wenn geklärt ist, dass nichts mehr aktiv ist.
Ältere, schon beseitigte Funde aus der ersten Abfrage stehen nur in der Liste. Tickets entstehen
über die Ticket-Regeln des Service Desks, wenn die Richtlinie es sagt (Vorgabe an); ein neuer
Alarm desselben Geräts landet im offenen Ticket.

**Schnellscan starten** (Defender): in der Tabelle und am Gerät, nur wenn Defender dort der aktive
Virenschutz ist (Recht „Dienst-Neustart anstoßen“, das auch Operatoren haben). Nach einer Rückfrage
geht das Bibliotheksskript „Defender-Schnellscan und Signaturupdate“ über die Befehlswarteschlange
an das Gerät: erst Signaturen aktualisieren, dann Schnellscan. Hat der Kunde die **Bedenkzeit** an,
wartet der Scan wie jede andere riskante Aktion und lässt sich bis dahin abbrechen. Die nächste
Abfrage rückt auf 30 Minuten danach, dann stehen letzter Scan und Funde in der Liste.

**Richtlinie** (Gruppe „Virenschutz“ — global, je Geräterolle, Kunde, Standort oder Gerät):
**Virenschutz-Überwachung** an/aus (Vorgabe an), **Abfrage alle … Minuten** (Vorgabe 240),
**Signaturen älter als … Tage** (Vorgabe 3), **bei Alarm ein Ticket anlegen** (Vorgabe an; an heißt:
der Kundenschalter „Automatische Vorgänge“ entscheidet, aus heißt: nie).

> [!hinweis] Wie bei der Datensicherung braucht das Prüfskript in der Fernwartung „Skripte und
> Befehle“, und der **Notaus „Skripte und Automatik“** sowie der Vorfall-Modus halten es an.
> Offline-Geräte werden nicht gefragt. Das geht mit den heutigen Agenten ohne Update.

> [!hinweis] Die ältere Check-Art **Defender deaktiviert** (auch in den Grundschutz-Vorlagen) schweigt
> auf Geräten, die die Virenschutz-Überwachung frisch prüft: der Check zeigt dort „unterdrückt: …“.
> So gibt es keine Fehlalarme mehr bei Geräten mit Sophos, ESET & Co. Die Ereignis-Checks der Vorlage
> „Sicherheit“, die Defender-Erkennungen melden (Bedrohung erkannt, verdächtiges Verhalten, Maßnahme
> ausgeführt, Bedrohung NICHT entfernt), alarmieren weiter binnen Minuten. Steht am Gerät schon ein
> offener Alarm aus einem dieser Checks, legt die Virenschutz-Überwachung keinen zweiten an, sondern
> ergänzt dessen Details (Name, gekürzter Pfad, Status). Nur ohne einen solchen Alarm (etwa wenn die
> Vorlage nicht angewendet ist) öffnet sie selbst „Bedrohung erkannt“.

> [!hinweis] **Hersteller-Cloud** (Sophos Central, ESET PROTECT): kommt, sobald Zugangsdaten
> vorliegen. Dann ergänzt der Stand aus der Hersteller-Konsole das, was die Überwachung am Gerät
> liest. Bis dahin gilt allein der Stand vom Gerät.

> [!hinweis] Bei Demo-Kunden wandern alle Zeitpunkte mit (Signaturen, letzter Scan, Funde), damit die
> Vorführung nicht veraltet; die absichtlich veralteten Demo-Signaturen bleiben veraltet.

# RMM: Lagebild, Geräte und Richtlinien

Das RMM steckt in der [Dokumentation](app:doku). Du erreichst es über die **Seitenleiste** (siehe
[Seitenleiste](kapitel:anmelden-und-bedienen#seitenleiste-in-der-dokumentation)): **RMM-Lagebild**,
**Geräte**, **Alarme** und **RMM-Einstellungen (alle Kunden)** gelten für alle Kunden, was nur einen Kunden betrifft,
steht bei diesem Kunden unter **RMM für diesen Kunden**. Dafür brauchst du das Recht „RMM ansehen“.

## Das RMM-Lagebild

Das **RMM-Lagebild** zeigt den Zustand aller Kunden auf einen Blick. **Jede Zahl ist ein Link** auf die
Liste, aus der sie stammt, mit demselben Filter; die Zahl und die Zeilen der Liste stimmen überein. Im
Kopf steht der Pfad (RMM › RMM-Lagebild), darunter die Reiter; die RMM-Einstellungen öffnest du über die Seitenleiste.
Über den Spalten erscheinen bei Bedarf Hinweise: ein gezogener Notaus, die „Schonfrist nach
Wiederanlauf“ oder ein gestörter Agent-Eingang (siehe „Wenn wir selbst weg waren oder ein ganzer
Standort ausfällt“). Solange noch kein Gerät einen Agenten hat, zeigt das RMM-Lagebild stattdessen die Karte „Noch kein Gerät mit Agent“ mit den drei Schritten bis zum ersten Agenten. Drei Spalten, jede scrollt für sich:

- **Links, Kunden**: alle Kunden mit Agent, die mit den meisten Problemen zuerst, dazu ab sechs Kunden das Suchfeld
  „Nach Kunden suchen“. Jede Zeile nennt die Geräte, davon mit Agent und online, und die Zähler
  ✕ kritisch, ! Aufmerksamkeit und ○ offline; jeder Zähler öffnet die so gefilterte Gerätetabelle
  dieses Kunden, ✓ heißt „alle in Ordnung“. Der Name öffnet die Kundenseite.
- **Mitte, Geräte-Betriebszustand**: „44 % gesund“ mit Balken und der Legende
  **✓ Gesund · ! Aufmerksamkeit · ✕ Kritisch · ○ Offline**, je mit Zahl und Prozent. Jeder Eintrag
  öffnet die Gerätetabelle mit diesem Zustand. Die Uhrzeit „Aktualisiert …“ sagt, wie frisch die
  Zahlen sind (höchstens etwa 30 Sekunden alt); der Knopf **Neu laden** rechnet neu.
- **Mitte, Gesundheitsscore**: wie viele Geräte gerade **gut**, zu **beobachten** oder **kritisch** sind
  (Balken und Legende mit Zeichen), dieselbe Verteilung über die Kunden und die **schlechtesten 10
  Geräte** mit ihrem Hauptgrund; ein Klick öffnet das Gerät. Wie der Wert entsteht, steht im Abschnitt
  „Gesundheitsscore“.
- **Mitte, Gerätegesundheit**: die Zahlen in vier Gruppen, jede Zeile mit Zeichen, Zahl und Link
  (Tabelle unten).
- **Rechts, Ausgeführte Aktionen** der letzten 7 Tage: Windows-Updates installiert (führt in
  Patching), Software-Updates, Skripte und Jobs, Fernsteuerungen und Neustarts (führen in
  Aktivitäten, passend gefiltert).
- **Rechts, Bedenkzeit**: die Karte erscheint nur, wenn etwas wartet. Riskante Aktionen, die ein
  Mensch anstößt, laufen bei Kunden mit eingeschalteter Bedenkzeit erst nach 10 Minuten
  (Einzelheiten im Abschnitt „Viele Geräte auf einmal“ weiter unten). Hier steht jede mit
  Restzeit, und jeder mit dem passenden Recht kann sie mit **Abbrechen** stoppen. Ein Link aus der
  Glocke hebt den betreffenden Antrag hervor.
- **Rechts, Neu gemeldet**: Agenten, die auf Freigabe warten, mit Gerät, Kunde, Standort, Version und
  Alter. **Freigeben …** gibt sie gleich hier frei (mit dem Recht „Agenten unter Quarantäne
  stellen“), sonst steht dort „Zum Freigeben fehlt das Recht.“; mehr als sechs führen über „und n
  weitere in der Agentenliste“ in die RMM-Einstellungen. Wartet keiner: „✓ Kein Agent wartet auf
  Freigabe.“

**Gerätegesundheit**, die Zeilen im Einzelnen. Die Karte zeigt nur Zeilen mit einem Wert über 0 unter ihrer Gruppe; Prüfungen ohne Befund stehen eingeklappt unter „N Prüfungen ohne Befund“, und ist nichts auffällig, steht dort „Nichts auffällig“ (nie als grüner Erfolg).

| Gruppe | Zeilen |
|---|---|
| ✕ Fehlerhaft | Server offline · Kritische Alarme und Fehler · Datensicherung fehlgeschlagen oder überfällig · Ohne wirksamen Virenschutz · Virenschutz: aktive Bedrohungen · Fehlgeschlagene Windows-Updates |
| ! Erfordert Aufmerksamkeit | Warnungen · Hinweise · Offline länger als 30 Minuten · Warten auf Freigabe · In Quarantäne · Agent ohne Gerät · Inventar wartet auf Prüfung · Virenschutz-Signaturen veraltet · Datensicherung mit Warnung · Fehlgeschlagene Software-Updates · Im Wartungsmodus |
| ↻ Routine | Ausstehende Windows-Updates · Ausstehende Software-Updates · Neustart ausstehend |
| · Bestand | Checks aktiv · Gerätegruppen · Agenten gesamt · Geräte online |

Zur Gerätegesundheit: Eine Zeile mit der Zahl 0 steht blass da. Die Zeilen zu Datensicherung, Virenschutz und
Software-Updates erscheinen nur, wenn es dort etwas auszuwerten gibt. **Wohin eine Zahl führt**:
Alarmzeilen in die Alarmliste (nach Schwere gefiltert), Gerätezahlen in die Gerätetabelle mit dem
passenden Filter, „Ausstehende Windows-Updates“ in den Reiter Patching (Status „Alle offenen“),
„Warten auf Freigabe“ und „In Quarantäne“ in die Agentenliste der RMM-Einstellungen, „Agent ohne Gerät“
und „Inventar wartet auf Prüfung“ in die Kundenliste mit Filter (ist nur ein Kunde betroffen, gleich
in seine Geräte), „Checks aktiv“ und „Gerätegruppen“ in die RMM-Einstellungen.

Fällt die Auswertung einmal aus, steht an ihrer Stelle „… konnte nicht geladen werden“ mit **Erneut
versuchen**; Bedenkzeit und Neu gemeldet bleiben trotzdem bedienbar.

## Die Reiter des RMM-Lagebilds

Reiter hat das Lagebild nur für Überblick, Patching, Software, Aktivitäten und Berichte. **Kunden mit Agent**, **Geräte** und **Alarme** öffnest du über die Seitenleiste (Kunden mit Agent außerdem über „Alle Zahlen je Kunde nebeneinander“ in der Kundenkarte des Überblicks); sie stehen deshalb ohne Reiterzeile da.

| Seite | Zeigt |
|---|---|
| Überblick | das RMM-Lagebild selbst |
| Kunden mit Agent | die Tabelle aller Kunden mit Agent: Agenten, Offline, Hinweise, Warnungen, Fehler/Kritisch, Updates ausstehend, Software-Updates, Datensicherung, Virenschutz, Ohne Gerät und Compliance (die Spalten, für die es Daten gibt). Jede Zahl führt in die passende Liste des Kunden. Mit Suche „Kunde suchen“ und CSV-Export; kommst du über eine Zahl des Dashboards, zeigt sie nur die Kunden, bei denen es zutrifft, und **Filter entfernen** zeigt wieder alle |
| Geräte (Seitenleiste) | die Gerätetabelle über alle Kunden, siehe [Geräte und Geräteseite](kapitel:kunden-dokumentieren#geraete-und-geraeteseite) |
| Patching | die Windows-Updates aller Geräte, je Zeile Update, Schwere, Freigabe, Veröffentlicht, Gerät, Kunde und Status. Umschalter Ausstehend · Installiert · Fehlgeschlagen · Abgelehnt, dazu Kategorie, Suche nach KB-Nummer oder Name und CSV-Export. Freigeben und Ablehnen gibt es hier nicht: **Freigaben und Regeln** führt in die Konfiguration (Windows Update) bzw. zu „RMM für diesen Kunden“ |
| Software | die Programme aller Kunden, zusammengefasst: Programm, Versionen, Verfügbar, Schwachstellen, WinGet-ID, Geräte. Filter Alle · Update verfügbar · Mit Schwachstellen; die Gerätezahl öffnet die Geräte mit diesem Programm, **Softwarekatalog** führt in die RMM-Einstellungen. Nur mit dem Recht „Software-Bestand ansehen“ |
| Alarme (Seitenleiste) | die Alarmliste, siehe „RMM-Alarme abarbeiten“; die Zahl an der Seitenleiste zählt die offenen |
| Aktivitäten | was zuletzt geschah: Befehle und Skripte, Alarme, Updates, was die Geräte selbst melden, Änderungen an der Dokumentation, Fernsteuerungen. Umschalter Alle · Befehle und Skripte · Alarme · Updates · Gerät · Änderungen · Fernsteuerung, Zeitraum von 24 Stunden bis 90 Tage (Vorgabe 7 Tage), **Mehr laden** |

Die Zahl an „Alarme“ in der Seitenleiste zählt die offenen Alarme. Dieselben
Listen Patching, Software und Aktivitäten gibt es beim Kunden als gleichnamige Reiter (nur dieser
Kunde) und am Gerät (nur dieses Gerät).

### Was das Gerät selbst meldet (Umschalter „Gerät“)

Jedes Gerät mit Agent bekommt eine Historie, die auch ohne dein Zutun wächst. Der Agent meldet Inventar,
Programmliste und Messwerte; doku vergleicht jede Meldung mit der vorigen und schreibt nur, was sich
geändert hat. Jeder Eintrag steht mit Zeichen und Wort da:

| Zeichen | Bedeutung |
|---|---|
| **+ installiert** | ein Programm ist neu (oder der Agent wurde installiert) |
| **− entfernt** | ein Programm ist weg |
| **↻ aktualisiert** | ein Programm oder der Agent hat eine neue Version, mit alter und neuer Version |
| **⟲ Neustart** | das Gerät wurde neu gestartet; der Zeitpunkt ist der Start, nicht die Meldung |
| **≠ geändert** | Hardware (Arbeitsspeicher, Laufwerke, Hersteller, Modell, Seriennummer), Gerätename, IP-Adresse, Betriebssystem, Domäne oder der angemeldete Benutzer |

Was du wissen solltest:

- Die **erste Meldung** eines Geräts legt nur den Ausgangsstand fest, sie erzeugt keine Einträge.
- Ein Neustart wird an der Laufzeit erkannt. Die Sommer-/Winterzeit-Umstellung und Messabweichungen bis zwei
  Minuten zählen nicht als Neustart.
- Ändert ein Softwarelauf mehr als zehn Programme desselben Geräts in derselben Minute (etwa nach einem großen
  Update), steht dort ein Eintrag **„23 Programme geändert“** mit der Aufteilung; ein Klick klappt die
  Einzelzeilen auf.
- Beim angemeldeten Benutzer zählt nur der **Wechsel** (auch Abmelden), nicht jede Meldung.
- Agenten in Quarantäne oder mit offener Freigabe erzeugen keine Einträge.
- Neustart, Hardware geändert und Programm installiert/entfernt erscheinen zusätzlich in der Zeitleiste des
  Kunden und lassen sich als Webhook abonnieren (nicht bei Demo-Kunden).
- Die Einträge bleiben **400 Tage** erhalten.

## Gesundheitsscore

Jedes Gerät mit aktivem Agent bekommt einen Wert von **0 bis 100**. Er beginnt bei 100; für jedes
Problem wird etwas abgezogen, nie unter 0. Die Stufe steht immer als Zeichen und Wort daneben:
**✓ gut** ab 85, **! beobachten** ab 60, **✕ kritisch** darunter.

| Bereich | Abzug |
|---|---|
| Erreichbarkeit | länger als 24 Stunden offline −30; in den letzten 7 Tagen mehr als 20 % der Zeit offline −10 (im Wartungsfenster zählt beides nicht) |
| Windows-Updates | kritische oder wichtige Updates, die länger als 30 Tage ausstehen −20, sonst länger als 7 Tage −10; fehlgeschlagene Updates −10. Abgelehnte Updates zählen nicht |
| Virenschutz | kein wirksamer Virenschutz oder Echtzeitschutz aus −20; offener Fund −25; Signaturen älter als 7 Tage −10 |
| Datensicherung (nur mit überwachtem Sicherungsauftrag) | letzter Lauf fehlgeschlagen −20; seit mehr als 3 Tagen kein Erfolg −15 |
| Speicher | Systemlaufwerk unter 10 % frei −15, unter 20 % frei −5 |
| Alarme | je offener Alarm mit Schwere hoch (kritisch, Fehler) −15, mittel (Warnung) −5, zusammen höchstens −25 |
| Neustart | länger als 14 Tage ausstehend −5 |
| Grundschutz (nur mit Soll-Vorgabe, siehe unten) | verbotene Software installiert −15; Pflicht-Software fehlt −10; Systemlaufwerk nicht verschlüsselt −10 |
| Garantie | abgelaufen: nur Hinweis, kein Abzug |

**Wo du ihn siehst**

- **Geräteseite › Überblick**, Karte **Gesundheit**: die Zahl, das Wort, jeder Abzug als eigene Zeile
  („Patches offen > 30 Tage (kritisch/wichtig) −20“), Hinweise und der Verlauf der letzten 30 Tage.
  Fährst du mit der Maus über die Linie, steht für jeden Tag Datum und Wert da; die gestrichelten Linien
  sind die Schwellen 85 und 60. Die Karte rechnet beim Öffnen neu.
- **Kunde › Überblick**, Karte **Gesundheitsscore**: der Mittelwert über alle aktiven Geräte des Kunden,
  der Trend gegenüber der Vorwoche (**▲ besser**, **▼ schlechter**, **– unverändert**), wie viele Geräte
  je Stufe, der Verlauf und die Geräte, die Pflege brauchen.
- **RMM › RMM-Lagebild**: Verteilung über alle Kunden und die schlechtesten 10 Geräte (siehe oben).
- **Kundenakte im Kundenstamm**: die Zeile **Gesundheitsscore** in der Kachel der Dokumentation (Wert,
  Wort, Trend, kritische Geräte); ein kritischer Wert steht auch in der Risikoliste.

**Was nicht zählt**: Agenten in Quarantäne oder vor der Freigabe bekommen keinen Wert. Ein Gerät, das im
Abgleich als „ohne Agent (begründet)“ markiert ist, hat zwar seinen eigenen Wert, fließt aber nicht in
den Kundenwert ein. Hat ein Gerät zwei Agenten, zählt es im Kundenwert einmal (mit dem schlechteren
Wert). Ein Kunde ohne aktives Gerät mit Agent hat keinen Wert.

**Tageswert und Meldungen**: Jeden Morgen um 05:30 wird für jedes Gerät und jeden Kunden ein Tageswert
gespeichert (war doku zu der Zeit aus, holt es den Lauf beim Start nach); daraus entstehen Verlauf und
Trend, aufbewahrt 400 Tage. Fällt ein Gerät dabei unter 60, entsteht **einmal** das Ereignis „Gesundheitsscore
unter 60“ (Zeitleiste des Kunden, Webhook `device.health_dropped`). Liegt ein ganzer Kunde unter 60,
steht in der Aufgabenliste „Kunde unter 60: n Geräte kritisch“. Sehen darf das alles, wer RMM ansehen
darf (auch mit Nur-Lesen-Recht).

## Alarme und RMM-Einstellungen

- **Alarme**: Offen · Vorfälle · Erledigt über alle Kunden; ein Klick auf den Kundennamen öffnet die
  Alarme dieses Kunden (dort dieselbe Liste mit Filtern und Sammelaktionen).
- **RMM-Einstellungen** (Seitenleiste, Eintrag „RMM-Einstellungen (alle Kunden)“) enthalten alles, was für alle
  Kunden gilt, in sechs Reitern unter dem Kopf — **Überblick**; **Regeln** (Richtlinien, Checks,
  Benachrichtigungen, Wartungsfenster); **Software** (Softwarekatalog, Windows Update);
  **Automatisierung** (Skriptbibliothek, Jobs, Automatik); **Geräte** (Dynamische Gruppen,
  Agent-Freigaben); **Erweitert** (Funktionsschalter und Notaus, Agent-Versionen, Signierschlüssel,
  Agent-Lebenszyklus — ein ✕ am Reiter zeigt einen aktiven Notaus). Die **Monatsberichte** stehen
  nicht mehr in den Einstellungen, sondern im RMM-Lagebild unter dem Reiter **Berichte** (gleiche Adresse
  wie bisher). Ein Bereich heißt in der Reiterzeile genauso wie seine Überschrift. Der **Überblick** beginnt mit **„So richtest du das RMM ein“** — vier
  Schritte mit Zustand und Link: Globale Einstellungen prüfen, Checks per Vorlage anlegen,
  Benachrichtigungen einrichten, Agent beim Kunden installieren. Darunter der Stand jedes Bereichs:
  Stufe der Fernwartung, ob ein Notaus oder die Patch-Notbremse greift, wer auf Freigabe wartet,
  laufende Wartungsfenster.

Was nur für einen Kunden gilt, steht **beim Kunden unter Mehr → RMM für diesen Kunden** (erster Eintrag
im Mehr-Menü des Kundenkopfs): seine Richtlinie
mit der Spalte **Woher** je Einstellung (dort **Richtlinie anlegen …** bzw. **Richtlinie bearbeiten
…**), die Richtlinien seiner Standorte und Geräte, **Agent installieren** (Installationsdatei je
Standort, Zugänge verwalten), die Zahl der Agenten (Link auf Geräte › Mit Agent), Windows Update
(Modus, Notbremse, zurückgehaltene Updates), Wartungsfenster, **Notaus** des Kunden und einzelner
Standorte oder Geräte (auslösen und lösen), die Bedenkzeit (an/aus) und „Nur für diesen Kunden“:
eigene Checks, Benachrichtigungen, Software, Skripte und Gerätegruppen. Deren Links öffnen die
Globalen Einstellungen **gefiltert auf den Kunden** („Filter entfernen“ zeigt wieder alles).

## Agent-Zuordnung: Agenten und Geräte zusammenbringen

**RMM › Agent-Zuordnung** (Seitenleiste, früher „Abgleich“) zeigt, wo RMM und Dokumentation nicht zusammenpassen. Oben wählst du
einen Kunden oder „Alle Kunden“; mit Kunde steht darunter seine **RMM-Abdeckung**, etwa „12/15 Geräte ·
2 ohne Agent · 1 bewusst ohne“. Gezählt werden Arbeitsplätze, Notebooks und Server (der Gerätetyp wie
auf der Geräteseite; NAS, Drucker und Netzwerkgeräte zählen nicht). Drei Reiter:

| Reiter | Zeigt | Was du tun kannst |
|---|---|---|
| Unverknüpfte Agenten | Agenten, die sich melden, aber an keinem Doku-Gerät hängen (nicht in Quarantäne, nicht außer Betrieb) | **Verknüpfen** beim passenden Vorschlag; im Zeilenmenü (⋯) **Gerät aus Agent anlegen** und **Mit anderem Gerät verknüpfen …** |
| Verwaiste Geräte | Arbeitsplätze, Notebooks und Server der Dokumentation ohne Agent | **Enrollment vorbereiten** (öffnet „Agent installieren“ beim Kunden, mit dem Recht „Enrollment verwalten“ gleich die Installationsdatei des Standorts); im Zeilenmenü **Ohne Agent (begründet) …** |
| Konflikte | ein Agent, der einem Gerät zugeordnet werden sollte, an dem schon ein anderer aktiver Agent hängt | **Bestehende Verknüpfung behalten**, **Auf anderes Gerät umhängen …**, **Geräte zusammenführen** |

- **Vorschläge** kommen nur aus Geräten desselben Kunden und stehen als Wort da: „✓ Seriennummer
  stimmt“ (Treffer hoch), „✓ Hostname stimmt“ oder „✓ MAC-Adresse stimmt“ (Treffer mittel). Hängt am
  vorgeschlagenen Gerät schon ein Agent, steht „! belegt von …“ statt des Knopfs. Verknüpft wird nur
  auf Knopfdruck — die Agent-Zuordnung schreibt nie von selbst in die Dokumentation.
- **Verknüpfen geht nicht**, wenn das Gerät zu einem anderen Kunden gehört, schon einen Agenten hat,
  der Agent in Quarantäne steht (erst unter RMM-Einstellungen › Geräte › Agent-Freigaben freigeben) oder außer Betrieb
  ist. Die Meldung nennt den Grund.
- **Gerät aus Agent anlegen** legt ein Doku-Gerät mit Name = Rechnername, Typ aus der erkannten Rolle
  (PC, Notebook, Server), Seriennummer, Betriebssystem, IP und MAC an und verknüpft es sofort. Gibt es
  das Gerät schon (gleiche Hardware-Kennung), bietet die Meldung an, stattdessen dort zu verknüpfen.
- **Ohne Agent (begründet)** verlangt einen Grund (etwa „Messrechner ohne Netz“). Das Gerät verschwindet
  aus der Liste, steht unter „Bewusst ohne Agent“ (aufklappen) und zählt in der Abdeckung als „bewusst
  ohne“; auf der Geräteseite steht „○ bewusst ohne Agent — Grund“. **Ausnahme aufheben** im Zeilenmenü
  nimmt es zurück; wird später ein Agent verknüpft, fällt die Ausnahme von selbst weg.
- **Konflikte** zeigen beide Seiten nebeneinander (Rechnername, Betriebssystem, Seriennummer, IP, MAC,
  zuletzt gemeldet, Zustand) und markieren Abweichungen mit „≠ abweichend“. „Behalten“ lässt das Gerät
  beim bisherigen Agenten; der andere steht danach unter „Unverknüpfte Agenten“. „Geräte
  zusammenführen“ öffnet die vorhandene Suche nach Doppel-Einträgen in den Geräten des Kunden.

Jede Handlung steht im Verlauf (Änderungsverlauf) mit Agent und Gerät. Sehen darf die Listen, wer
das RMM sehen darf; Knöpfe hat nur, wer Agenten zuordnen darf (Gruppe rmm-operator oder Admin) — wer
nur lesen darf, sieht die Listen ohne Knöpfe. In der Kundenakte im Kundenstamm steht dieselbe Zahl als
Kachel **RMM-Abdeckung**, ein Klick öffnet die Agent-Zuordnung dieses Kunden. Hat ein Kunde mehr als drei
Geräte ohne Agent, erscheint auf der Startseite unter **Offene Probleme** der Hinweis „n Geräte ohne Agent“ (einmal
je Woche, auch nach dem Quittieren).

## Aktionen am Gerät

Die Geräteseite hat im Kopf **Symbole** (Fernsteuerung, Terminal, Skript ausführen, Dateien,
Aufwecken) und das Menü **Aktionen**; den Aufbau der Seite beschreibt
[Geräte und Geräteseite](kapitel:kunden-dokumentieren#geraete-und-geraeteseite). Die Symbole öffnen
nur das Werkzeug (bzw. Details › Netzwerkadapter beim Aufwecken); was wirkt, startest du dort mit einem
eigenen Knopf. Im Menü **Aktionen** stehen **Nach Updates suchen**, **Nachricht an Benutzer …** (öffnet
Details › Benutzer und Anmeldungen), **Neustart …** und **Herunterfahren …**, **Wartung jetzt (2 h) …**,
**Wartungsmodus …** und **Vorfall melden …**. Neustart und Herunterfahren fragen vorher nach und laufen ohne Rückfrage an den
Benutzer; mit Rückfrage: Details › Benutzer und Anmeldungen › Neustart anfragen. Ist das Gerät offline (über eine Stunde
still) oder wartet dort noch eine frühere Rückfrage, geht keine neue hinaus — die Anfrage bleibt offen, unter „Letzte
Antwort“ steht der Grund, und die Rückfrage folgt, sobald sich das Gerät wieder meldet.

Angeboten wird nur, was du darfst. Was gerade nicht geht — wegen des Rechts, des Agenten (offline, nur
als geplante Aufgabe, Version), des Funktionsschalters (Neustart und Herunterfahren sind standardmäßig
aus), der Richtlinie des Geräts oder eines Notaus —, steht ausgegraut da. Ein Klick auf das Symbol,
der Hinweis am Menüeintrag und die gelbe Hinweisleiste über dem geöffneten Werkzeug nennen den Grund,
etwa „Die Richtlinie erlaubt das nicht (Live-Terminal; gesetzt durch: Globale Einstellungen)“.

### Neu ab Agent 2.9: als Benutzer ausführen, Programme, Registry-Suche, geplante Aufgaben

- **Ausführen als:** Bei Befehl und Skript wählst du **SYSTEM** (wie bisher) oder **Angemeldeter Benutzer**. Als
  Benutzer läuft es in dessen Sitzung, etwa für Drucker oder Laufwerke des Benutzers; ist niemand angemeldet, läuft
  nichts und der Befehl meldet „Kein angemeldeter Benutzer“; sind mehrere angemeldet und keiner an der Konsole
  (Terminalserver), ebenfalls nicht. Skripte mit geheimen Parametern laufen nur als SYSTEM. Der Benutzer kann sein
  Skript lesen und das Ergebnis beeinflussen — keine Kennwörter fest ins Skript schreiben.
- **Werkzeuge › Prozesse › Programm starten …** startet eine .exe aus „Programme“ oder dem Windows-Ordner, als
  SYSTEM ohne Fenster oder sichtbar beim Benutzer. Programme, die außer Administratoren jemand ändern kann (Datei
  oder Ordner darüber), lehnt der Agent ab. Braucht das Recht „Skripte ausführen“ und eine Unterschrift.
- **Werkzeuge › Registry:** **Suchen …** findet Text in Schlüsseln, Wertnamen und Daten ab dem geöffneten Schlüssel;
  **Exportieren (.reg)** lädt den geöffneten Schlüssel als .reg-Datei herunter (höchstens 4 MB). Nicht durchsucht
  und nicht exportiert werden die Kontendatenbank (SAM), die LSA-Geheimnisse (SECURITY), die Schlüssel des Agenten
  und die Benutzerprofile unter HKU. In HKLM und HKU gehen Suche und Export erst ab zwei Ebenen
  (z. B. `HKLM\SOFTWARE\Hersteller`) — eine Suche über ganz HKLM\SOFTWARE dauerte Minuten.
- **Werkzeuge › Geplante Aufgaben:** Liste mit Status, Auslöser, letztem und nächstem Lauf; **Ausführen**,
  **Aus-/Einschalten**, **Löschen …** — jeweils mit einer Unterschrift. Aufgaben von Windows nur schalten, die für
  Virenschutz, Updates und Sicherung nur ausführen und einschalten, die des Agenten gar nicht.
  **Aufgabe anlegen …** legt eine Aufgabe im Ordner des Agenten in der Aufgabenplanung an (Unterordner „Aufgaben“;
  täglich, wöchentlich, einmal, bei Anmeldung, beim Systemstart) — mit dem Recht „Skripte ausführen“ und einer
  Unterschrift. Wird der Agent deinstalliert, verschwinden diese Aufgaben mit. Kann das Programm einer
  SYSTEM-Aufgabe inzwischen jemand außer Administratoren ändern (etwa nach einem Update mit schlampigen
  Ordnerrechten), steht bei der Aufgabe **„Programm inzwischen beschreibbar“** — dann die Rechte am Ordner
  richten oder die Aufgabe ausschalten.
- **Werkzeuge › Lokale Benutzer** (Recht „Lokale Benutzer verwalten“, ab Werk nur Admins): lokale Konten des
  Geräts mit Status, Gruppen, letzter Anmeldung und Passwortablauf; **Benutzer anlegen …**, **Passwort setzen …**,
  **Sperren/Entsperren**, **Gruppen …** — jeweils mit einer Unterschrift. Das Passwort geht nur an das Gerät und
  wird danach nirgends gespeichert; wer es weitergeben muss, kopiert es vorher (Kopieren-Knopf am Feld). Nicht
  geändert werden das eingebaute Administratorkonto (dafür gibt es LAPS), Gast, DefaultAccount,
  WDAGUtilityAccount und Konten, unter denen ein Dienst läuft; das letzte aktive lokale Administratorkonto lässt
  sich weder sperren noch aus „Administratoren“ nehmen. Domänenkonten erscheinen nicht. Löschen gibt es hier nicht.
- **Werkzeuge › Zertifikate** (Recht „Dienste ansehen“): Zertifikate der Computer-Speicher (Eigene, Webhosting,
  Zwischen- und Stammzertifizierungsstellen) mit Ablauf, Aussteller, Zweck und Daumenabdruck; nur lesend — ob ein
  privater Schlüssel da ist, steht dabei, der Schlüssel selbst verlässt das Gerät nie. Zum Überwachen gibt es
  den Check **„Zertifikat im Gerätespeicher läuft in weniger als … Tagen ab“** (Speicher, Tage, optional ein Teil
  des Namens): geprüft wird je Name nur das neueste Zertifikat, ein erneuertes lässt also keinen Alarm für den
  liegengebliebenen Vorgänger aus. Mit Namensfilter und ohne passendes Zertifikat schlägt der Check an.
- **Werkzeuge › DNS & Traceroute** (Recht „Netzwerk scannen“): fragt einen Namen über die DNS-Server des Geräts
  oder einen angegebenen ab (A, AAAA, CNAME, MX, NS, PTR, SRV, TXT) und verfolgt den Weg zu einem Ziel (bis 30
  Sprünge). Dazu der Check **„DNS-Name vom Gerät aus nicht auflösbar“** (Name, Typ, optional erwarteter Wert) —
  etwa, ob ein PC seinen Domänencontroller noch findet (`_ldap._tcp.dc._msdcs.<domäne>`, Typ SRV).

Ältere Agenten zeigen diese Knöpfe ausgegraut mit „ab Agent 2.9“.

## Aus dem Ticket handeln

Die Karte **Gerät** in der Ticketakte (siehe [Gerät im Ticket](kapitel:stoerung-bearbeiten#geraet-im-ticket))
zeigt den Zustand des Geräts und hat drei Knöpfe, die auf die Geräteseite führen: **Fernzugriff** (zur
Fernsteuerung), **Neustart anfragen** (zu Details › Benutzer und Anmeldungen) und **Skript ausführen** (zu den
Skripten). Oben auf der Seite steht dann „Aus Ticket T-… geöffnet“, und das passende Feld hat den Fokus. Es ist
**noch nichts ausgeführt**: das passiert erst mit deinem Klick, mit den Rechten, Richtlinien, der Bedenkzeit und
dem Verlauf wie bei jeder anderen Handlung am Gerät. Ist die Aktion hier gerade nicht möglich (Recht fehlt,
kein Agent, Richtlinie), sagt der Hinweis das, und die Geräteakte steht trotzdem offen.

Nach einer erfolgreichen Handlung schreibt die IT-Dokumentation eine **interne Notiz ins Ticket**, zum Beispiel
„Neustart angefragt von … (Gerät …)“, „Skript „…“ gestartet von …“ oder „Fernzugriff (Desktop) gestartet von …“;
läuft bei einem Server die Bedenkzeit, steht „vorgemerkt, die Bedenkzeit läuft“. Die Notiz zählt nicht als
Antwort an den Melder, ändert den Status nicht und löst keine Benachrichtigung aus. Ist das Ticket gerade nicht
erreichbar, bleibt die Handlung trotzdem gültig und steht im Verlauf des Geräts. Die Verbindung gilt 30 Minuten
im selben Browser-Tab, und die Notiz erscheint nur, wenn das Gerät zum Ticket gehört.

## Richtlinien: was der Agent darf

Eine **Richtlinie** legt fest, was der Agent auf den Geräten darf (Fernwartung) und wie
Windows-Updates, BitLocker, LAPS und das Taskleistensymbol laufen. Es gibt nur drei Begriffe:

- **Globale Einstellungen** gelten für alle Geräte aller Kunden.
- Eine **Richtlinie** für eine **Geräterolle** (z. B. alle Windows-Server), einen **Kunden**, einen
  **Standort** oder ein einzelnes **Gerät** ändert davon nur einzelne Werte.
- Alles, was eine Richtlinie nicht ändert, ist **geerbt**: der Wert kommt von weiter oben. Überall
  steht dabei, woher — **„geerbt von: Globale Einstellungen“** oder **„geerbt von: Richtlinie Kunde
  Muster GmbH“**, und ein Klick führt dorthin. Sagt niemand etwas, gilt die **Werkseinstellung**.

Gibt es mehrere, gewinnt die genaueste: **Gerät vor Standort vor Kunde vor Geräterolle vor Globale
Einstellungen**. Auf der Geräteseite zeigt Einstellungen › **Richtlinie** für jede Einstellung Wert und Herkunft
(„an diesem Gerät eingestellt“ oder „geerbt von …“), beim Kunden unter RMM für diesen Kunden dasselbe
für den Kunden.

**Richtlinie anlegen** (RMM-Einstellungen → Regeln → Richtlinien, beim Kunden „Richtlinie anlegen
…“, am Gerät „Richtlinie für dieses Gerät anlegen …“) führt in drei Schritten durch:

1. **Für welche Geräte?** Geräterolle bei allen Kunden, alle Geräte eines Kunden, ein Standort oder
   ein einzelnes Gerät (suchen). Beim Kunden und am Gerät steht das schon fest.
2. **Vorlage wählen** — nur die, die zum Ziel passen; die empfohlene ist markiert:

   | Vorlage | Was sie einstellt | Gedacht für |
   | --- | --- | --- |
   | Leer | nichts — du änderst nur einzelne Werte | alles |
   | Arbeitsplätze pflegeleicht | Fernwartung Standard, Sicherheits-Updates automatisch, Benutzer vor dem Neustart benachrichtigen | Geräterollen Arbeitsplatz und Notebook |
   | Server vorsichtig | Updates nur nach Freigabe, nie automatischer Neustart, kein Taskleistensymbol | Server-Rollen, Standort, Gerät |
   | Nur überwachen | Fernwartung eingeschränkt, Windows Update nur erkennen | Rolle, Kunde, Standort, Gerät |
   | Voller Fernzugriff | Fernwartung Voll (auch Terminal, Dateien ändern, ohne Rückfrage) | Kunde, Standort, Gerät |
   | Sicherheit verschärft | BitLocker-Schlüssel sichern, LAPS (alle 30 Tage), nicht für Domain Controller | Kunde, Standort, Gerät |

3. **Werte prüfen und speichern.** Die Vorlage hat die Felder vorausgefüllt; jedes leere Feld sagt,
   was dann gilt und woher („geerbt: ja (von Globale Einstellungen)“). Gibt es für das Ziel schon
   eine Richtlinie, bleiben ihre Werte; die Vorlage ersetzt nur, was sie selbst einstellt.

Die Liste unter **Richtlinien** zeigt oben die Globalen Einstellungen (**Bearbeiten …**), darunter
alle Richtlinien mit dem, was sie ändern. Ein Klick öffnet sie zum Bearbeiten; im Zeilenmenü stehen
außerdem „Beim Kunden anzeigen“ bzw. „Am Gerät anzeigen“ und **Entfernen …** — danach gelten dort
wieder die geerbten Werte.

Die Fernwartung stellst du als **Stufe** ein:

| Stufe | Was geht |
| --- | --- |
| Eingeschränkt | Dienste, Prozesse, Ereignisanzeige ansehen; Fernsteuerung nur mit Zustimmung |
| Standard (Werkseinstellung) | dazu Skripte, Software, Dateien und Registry lesen; Fernsteuerung ohne Rückfrage, wenn niemand angemeldet ist |
| Voll | alles, auch Live-Terminal und Dateien/Registry ändern; Fernsteuerung immer ohne Rückfrage |

Änderst du, ob die Fernsteuerung fragt, gilt das sofort auch für Geräte, auf denen sie schon
eingerichtet ist — neu einrichten musst du nichts. Verlangt die Richtlinie neu eine Zustimmung, trennt
doku laufende Fernsteuerungen dieser Geräte; wer weitermachen will, schaltet neu auf und wird gefragt.

**„n Geräte nicht abgleichbar (Fernsteuerung)“** in der Aufmerksamkeit heißt: ein Fernsteuerungs-Recht
auf diesen Geräten ist entzogen, aber die Fernsteuerung (MeshCentral) kennt das Gerät nicht mehr —
etwa nach einer Neuinstallation des Fernwartungs-Agenten oder bei einem Demo-Gerät. Ein Gerät, das
die Fernsteuerung nicht kennt, hat dort auch keine Rechte; doku versucht den Abgleich einmal am Tag
und schließt das Entziehen nach 7 Tagen selbst ab (Eintrag im Verlauf). Kommt das Gerät vorher
zurück, wird es normal abgeglichen. Die Zahl zählt Geräte: ein entzogener oder abgemeldeter Agent, zu dem es keinen
Geräteeintrag gibt, steht in keiner Liste und zählt nicht; ein aktiver Agent ohne Geräteeintrag zählt weiter und trägt im
Titel den Zusatz „(Agent ohne Geräteeintrag)“ — er steht in der Geräteliste unter dem Filter „Agent ohne Gerät“, nicht in
der gefilterten Liste „Fernsteuerung nicht abgleichbar“.

„Individuell — jeden Schalter einzeln …“ zeigt die einzelnen Schalter. Wählst du es nach einer
Stufe, beginnen die Schalter mit deren Werten. Technisches (Intervalle, Rollout-Ringe,
Agent-Updates) steht eingeklappt unter **Erweitert**; Einstellungen, die gerade nichts bewirken
(etwa das LAPS-Konto bei ausgeschaltetem LAPS), blendet der Editor aus.

## Hardware und Software eines Geräts (ab Agent 2.9)

Ab **Agent 2.9** schickt der Agent mit dem täglichen Inventar (und mit „Inventar jetzt“) die Hardware und die
installierten Laufzeiten mit. Er liest nur — nichts wird am Gerät verändert, und er braucht dafür keine
Verbindung außer der zu doku. Du siehst es auf der **Geräteseite › Details** (Recht „RMM sehen“), jede Angabe
an genau einer Stelle:

- **Hardware und BIOS**: Prozessor, Arbeitsspeicher mit jedem Riegel (Steckplatz, Größe, Takt, Hersteller,
  Teilenummer, „2 von 4 Steckplätzen belegt“), BIOS mit Datum, **TPM**, **Secure Boot** und **Entra ID**
  mit Zeichen und Wort (✓ bereit / an / Entra ID, ✕ kein TPM / aus, – nicht ermittelbar), bei Notebooks der
  **Akku** (✓ ab 80 % gut, ! ab 50 % schwach, ✕ darunter verbraucht, dazu Kapazität und Ladezyklen),
  **Monitore** mit Größe, Baujahr und Seriennummer und die **USB-Geräte** nach Art (Massenspeicher, Drucker,
  Audio, Eingabe, Hub).
- **Laufwerke**: unter der Belegung die **physischen Datenträger** mit Typ (SSD, HDD, NVMe), Anschluss,
  Größe, Firmware und Seriennummer.
- **Netzwerkadapter**: die **physischen Adapter** mit Status (✓ verbunden mit Geschwindigkeit, – getrennt),
  MAC-Adresse, IP-Adressen, DHCP und Treiberversion.
- **Betriebssystem und Software** (neuer Unterpunkt): Edition und Build, installiert am, letzter Start,
  Gebietsschema, Zeitzone, **letzte Anmeldung** (wer sich zuletzt an der Konsole oder per Remotedesktop
  angemeldet hat), **Office**, **Browser** (Chrome, Edge, Firefox), **.NET**, **Java**, **PowerShell**,
  die eingeschalteten **Windows-Funktionen** und die **Store-Apps** (ohne Systembestandteile).

Was der Agent nicht lesen konnte, steht mit Grund da („nicht lesbar: kein Zugriff (Administratorrechte nötig)“)
statt einer leeren Zeile. Ein Gerät mit einem **älteren Agenten** zeigt an diesen Stellen „nicht gemeldet
(ab Agent 2.9)“ und die Version seines Agenten — nach dem Update kommt alles mit dem nächsten Inventar.

**Hardwarealter**: Ist am Gerät kein **Anschaffungsdatum** gepflegt (Einstellungen › Allgemein), schätzt die
Karte „Firmware und Sicherheit“ das Alter aus dem BIOS-Datum („mindestens 4,5 Jahre (geschätzt aus dem
BIOS-Datum)“ — nach einem BIOS-Update ist das Gerät älter) bzw. aus dem Baujahr des Monitors. Berichte, Suche
und „älter als 5 Jahre“ zählen weiter nur das gepflegte Anschaffungsdatum.

**Damit arbeiten**:

- **Gruppen** (RMM › Gruppen): die Felder **TPM** (bereit, nicht bereit, vorhanden, fehlt), **Secure Boot an**
  (ja/nein), **Entra ID** (entra, hybrid, registriert, keine), **Akku-Gesundheit %**, **Prozessor** und
  **Office-Version** — etwa „alle Geräte ohne TPM“ für die Windows-11-Planung. Geräte mit älterem Agent haben
  die Felder leer („ist leer“ trifft sie). Ja/Nein-Felder (Secure Boot, Neustart ausstehend, Defender, Firewall,
  Dienst) wählst du aus einer Liste **ja**/**nein** und vergleichst mit „ist gleich“, „ist nicht“ oder „ist leer“.
- **Checks**: **Kein TPM vorhanden**, **Secure Boot aus**, **Akku-Gesundheit unter …%** (aus dem täglichen
  Inventar — jedes Inventar zählt einmal, deshalb steht „Alarm nach“ beim Anlegen von selbst auf **1 Fehler**;
  3 hieße drei Tage) und **BitLocker auf dem
  Systemlaufwerk aus** (aus den Messwerten, statt des Prüfskripts). Ohne Meldung des Agenten gibt es kein
  Urteil und keinen Alarm; ist das letzte Inventar älter als drei Tage, steht der Check auf „unbekannt“.
- **Grundschutz**: die Regeln **TPM 2.0 vorhanden und bereit** und **Secure Boot an** (siehe unten).
- **Compliance-Bericht** (Kunde › Geräte › Compliance-Bericht): Spalten **TPM** und **Secure Boot** — dort nur
  „prüfen“, nie „Verstoß“ (alte Server ohne TPM sollen den Bericht nicht rot färben; verbindlich ist die
  Grundschutz-Regel), dazu der **Entra-ID-Beitritt** in der Gerätezeile und als Spalte in der CSV.
- **Zeitleiste**: ein eingebauter oder entfernter **Speicherriegel**, eine neue oder ausgebaute **Platte** und
  ein angeschlossener oder entfernter **Monitor** erscheinen als „Hardware geändert“ (Seriennummer gekürzt).
  Monitore nicht bei Notebooks — die wechseln mit der Dockingstation jeden Tag. Externe Datenträger (USB,
  SD-Karte) zählen nicht als Platte, und ein Arbeitsplatz ohne aktiven Monitor (aus oder im Ruhezustand) behält den
  zuletzt gemeldeten Stand.

## Grundschutz: Soll-Vorgaben, Abweichungen, Nachweis

Verbotene Fernwartungsprogramme, fehlender Virenschutz oder fehlende Datensicherung, alte Updates und
unverschlüsselte Festplatten sind die häufigsten Einbruchswege bei kleinen Firmen. Der **Grundschutz**
beschreibt in der Richtlinie, wie ein sicheres Gerät aussieht (**Soll-Vorgaben**), vergleicht das mit dem,
was die Geräte melden, und zeigt jede **Abweichung** mit Wort und Befund. Er **vergleicht nur** — nichts
wird automatisch deinstalliert oder behoben.

**Soll-Vorgaben festlegen**: Im Richtlinien-Editor (Globale Einstellungen, eine Geräterolle, ein Kunde,
ein Standort oder ein Gerät) gibt es den Reiter **Soll-Vorgaben**. Jede Regelart steht dort als eigener
Block: **Soll-Vorgabe** geerbt / an / aus, dazu **Schwere** (hoch, mittel, niedrig), **Gilt für** (alle
Geräte, nur Server, nur Arbeitsplätze und Notebooks) und, wo nötig, die Liste oder Zahl. Vorgabe ist
**aus**. Es vererbt sich wie die Einstellungen: die genaueste Ebene gewinnt, und „aus“ auf einer tieferen
Ebene nimmt eine Vorgabe von oben zurück (z. B. ein Kunde, der TeamViewer bewusst nutzt). Gespeichert
wird mit **Speichern** — Einstellungen und Soll-Vorgaben zusammen. Ändern darf, wer Richtlinien bearbeiten
darf. Das Fenster hat viele Regeln: **Speichern** und **Abbrechen** bleiben deshalb am unteren Rand stehen,
auch beim Blättern; auf breiten Bildschirmen stehen die Regelblöcke in Spalten, **Schwere** und **Gilt für**
nebeneinander, auf dem Handy untereinander.

**Vorlage Grundschutz übernehmen …** füllt das Formular mit einem guten Anfang (danach prüfen und
speichern):

| Vorgabe | Wert |
|---|---|
| Verbotene Software | TeamViewer*, AnyDesk*, RustDesk*, Splashtop Personal*, uTorrent* — Schwere hoch |
| Virenschutz aktiv, Signaturen höchstens 7 Tage alt | alle Geräte |
| Datensicherung erfolgreich, höchstens 3 Tage alt | nur Server |
| Windows-Updates höchstens 30 Tage offen, Neustart höchstens 14 Tage ausstehend | alle Geräte |
| BitLocker auf dem Systemlaufwerk, SMBv1 aus, Remotedesktop aus oder nur mit NLA, Manipulationsschutz von Defender an, Firewall in allen Profilen an, Bildschirmsperre nach höchstens 15 Minuten | alle Geräte |

Dazu kannst du **Pflicht-Software** (z. B. der Backup-Agent eines Herstellers), eine **Mindestversion**
(„Google Chrome = 120“) und die **erlaubten lokalen Administratoren** festlegen. Programmnamen sind Muster
wie in der Programmliste: `*` steht für beliebige Zeichen, Groß- und Kleinschreibung zählt nicht. Bei den
Administratoren zählt ohne `\` nur der Kontoname (`Administrator`), mit `\` der ganze Name
(`KUNDE\Domänen-Admins`).

**Zustand je Regel**: **✓ erfüllt**, **! Abweichung** (mit Befund, etwa „Gefunden: AnyDesk 8.0.1“) oder
**– unbekannt**. Unbekannt heißt: es gibt noch keinen aktuellen Messwert (älter als 30 Tage zählt nicht),
oder der Agent liefert das Feld noch nicht — lokale Administratoren, Remotedesktop, SMBv1 und
Bildschirmsperre kommen mit **Agent 2.8**. Unbekannt zählt nie als erfüllt und nie in den Prozentwert.
Meldet ein Agent 2.8 einen Wert nicht, steht der Grund dabei (etwa „SMBv1-Zustand nicht ermittelbar“); eine
**fehlende Bildschirmsperre** meldet er als „keine Vorgabe“ — das ist eine Abweichung, kein „unbekannt“.

**TPM und Secure Boot** (ab **Agent 2.9**, nicht in der Vorlage — für Arbeitsplätze meist sinnvoll, alte Server
haben oft kein TPM): **TPM 2.0 vorhanden und bereit** ist erfüllt bei einem eingeschalteten, aktivierten TPM 2.0;
kein TPM, TPM 1.2 oder „nicht bereit“ ist eine Abweichung. **Secure Boot an** weicht ab, wenn Secure Boot aus ist;
ein Gerät, das noch im alten BIOS-Modus startet, kann kein Secure Boot und bleibt „unbekannt“ (mit diesem Grund).
Bis zum Update auf 2.9 stehen beide auf „unbekannt – ab Agent 2.9“.

**Firewall**: ein Profil, das ausdrücklich **aus** ist, genügt für eine Abweichung — auch wenn der Agent für ein
anderes Profil nichts liefern kann; der Befund nennt dann, welche Profile fehlen („Aus: Öffentlich — Domäne,
Privat nicht gemeldet“). „Alle an“ gilt nur, wenn alle drei Profile gemeldet sind.

**Wo du es siehst**

- **Geräteseite › Überblick**, Karte **Grundschutz**: jede Regel, die für das Gerät gilt, mit Zustand,
  Befund, „seit“ und woher sie kommt (Link zur Richtlinie). Abweichungen und Unbekanntes stehen offen in der
  Karte; die erfüllten Regeln sind unter „n erfüllt“ eingeklappt und lassen sich aufklappen. Bei einer
  Abweichung führt **Skript
  ausführen** in die Skripte dieses Geräts — ausgeführt wird erst, was du dort wählst, mit Bedenkzeit
  und Rechten wie immer.
- **Kunde › RMM für diesen Kunden › Grundschutz**: **Grundschutz n %** (erfüllte Regeln über alle aktiven
  Geräte; unbekannt zählt nicht), die Abweichungen mit Schwere hoch, die Tabelle **Abweichungen** (Gerät,
  Vorgabe, seit, Schwere, Befund) und je Vorgabe die Zahl der Geräte. **Soll-Vorgaben bearbeiten …**
  öffnet den Editor der Kundenrichtlinie auf dem Reiter.
- **RMM › RMM-Lagebild**: Karte **Grundschutz** mit den Abweichungen hoch über alle Kunden. Die Zeile
  „Kunde · Vorgabe · seit“ bricht bei langen Namen um, statt abgeschnitten zu werden.
- **Kundenakte im Kundenstamm**: die Zeile **Grundschutz n %** in der Kachel der Dokumentation; Geräte
  mit verbotener Software stehen in der Aufgabenliste („n Geräte mit verbotener Software“).
- **Gesundheitsscore**: verbotene Software −15, fehlende Pflicht-Software −10, fehlende Verschlüsselung −10.

**Nachweis**: **Nachweis als PDF** (Kunde › RMM für diesen Kunden › Grundschutz) erzeugt eine Seite für den
NIS2-Fragebogen oder die Cyber-Versicherung: Datum, Richtlinie, Prozentwert, je Vorgabe die Geräteanzahl
erfüllt/abweichend/unbekannt, die Abweichungen und der Hinweis, was „unbekannt“ heißt. Der Abruf steht im
Verlauf des Kunden. Der Monatsbericht (RMM-Monatsbericht und Kundenbericht im Service Desk) hat dazu den
Abschnitt **Sicherheits-Grundschutz** mit denselben Zahlen — der Kundenbericht zeigt ihn im PDF und auf
dem Bildschirm.

**Wann abgeglichen wird**: jeden Morgen um 05:45 (beim Start von doku einmal nachgeholt), nach jedem
Inventar und jeder Programmliste eines Geräts und kurz nach jeder Änderung der Soll-Vorgaben. Wird eine
Regel mit Schwere **hoch** neu verletzt, entsteht einmal das Ereignis „Grundschutz: neue Abweichung“
(Zeitleiste des Kunden, Webhook `policy.deviation`) — nicht beim ersten Abgleich einer neuen Regel und
nicht, wenn nur die Regel geändert wurde, nie für Demo-Kunden. Sehen darf das alles, wer RMM ansehen darf.

## Signierte Befehle

Mit **signierten Befehlen** reicht ein übernommener Server oder eine gestohlene Anmeldung nicht mehr, um Code
auf Kundengeräten auszuführen: Skriptversionen und heikle Befehle tragen die Unterschrift eines Technikers,
gemacht mit **Windows Hello** (PIN, Gesicht, Fingerabdruck) oder einem **Sicherheitsschlüssel**. Der Agent ab
Version 2.8 prüft sie selbst — gegen eine **Vertrauensliste**, die nur offline auf dem Arbeitsplatz des
Betreibers signiert werden kann.

**Was eine Unterschrift braucht**: PowerShell und CMD, Skripte aus der Bibliothek (die Unterschrift hängt an der
**Version**, nicht am einzelnen Lauf), das Live-Terminal (nur das Öffnen), Dateien aufs Gerät schreiben,
umbenennen, kopieren, verschieben oder löschen, Registry ändern, „Fernsteuerung einrichten“, ab Agent 2.9 Programme
starten, geplante Aufgaben anlegen, ausführen, schalten oder löschen und lokale Benutzer ändern, und auf **Servern**
Neustart, Herunterfahren und Neustart mit Rückfrage. Ansehen, Inventar, Messwerte, Dienste neu starten,
Software aus dem Katalog und Windows-Updates brauchen keine.

### Einrichten

1. **Zwei Schlüssel anlegen.** (Die Seite öffnet, wer das Recht „Skripte ausführen“ hat. Ohne das Recht fehlt der
   Eintrag in der Seitenleiste, und über ein Lesezeichen steht dort „Kein Zugriff“ mit dem Satz „Signierschlüssel
   brauchen das Recht Skripte ausführen“.) RMM › RMM-Einstellungen › Erweitert › **Signierschlüssel** → **Schlüssel anlegen**, einen Namen
   vergeben („Arbeitsplatz – Windows Hello“), Windows Hello bestätigt. Dann einen **zweiten** anlegen —
   ein anderes Gerät oder einen Sicherheitsschlüssel, der im Tresor liegt. Ohne Zweitschlüssel lässt sich
   „erzwingen“ nicht einschalten: ein verlorener Schlüssel würde sonst den Betrieb sperren, und eine
   Notfall-Umgehung gibt es bewusst nicht.
2. **Vertrauensliste signieren** (nur Admins, auf dem Arbeitsplatz mit dem Release-Schlüssel):
   **Mindestmodus** wählen (siehe unten) und **Vertrauensliste exportieren** — das lädt `trustlist.json`. Danach
   das Signierwerkzeug für Vertrauenslisten auf die Datei anwenden (Aufruf: Entwicklerdokumentation `docs/rmm/signatur-format.md`) — es zeigt den
   Mindestmodus und jeden Schlüssel mit Benutzer, Name und Fingerabdruck. **Nur bestätigen, wenn du jeden Eintrag
   kennst.** Es schreibt `trustlist.signed.json` daneben.
3. **Hochladen**: **Signierte Liste hochladen …** und die Datei `trustlist.signed.json` wählen (nicht die
   exportierte `trustlist.json` — die ist noch nicht signiert; doku sagt dann „Die Datei ist nicht signiert – erst
   mit sign-trustlist.mjs signieren“). Die Agenten holen die Liste mit dem
   nächsten Heartbeat. Die Karte zeigt Stand, aktive Schlüssel und warnt, wenn ein registrierter Schlüssel noch
   fehlt oder ein widerrufener noch aktiv in der Liste steht — dann die Schritte 2 und 3 wiederholen.
4. **Modus wählen** in der Richtlinie (RMM-Einstellungen › Regeln › Richtlinien › Sicherheit › **Signierte Befehle**), wie jede
   andere Einstellung global, je Kunde, Standort oder Gerät:
   - **aus** (Vorgabe): wie bisher, nichts wird signiert.
   - **warnen**: wer einen Schlüssel hat, signiert; alles läuft trotzdem. Unsignierte Befehle stehen mit
     „– unsigniert“ in den Listen, das Gerät meldet „Signatur fehlt“, und die Startseite zählt
     „n unsignierte Befehle in 24 h“ je Kunde. So siehst du, was in „erzwingen“ hängen bliebe.
   - **erzwingen**: signaturpflichtige Befehle laufen nur signiert. doku legt Unsigniertes gar nicht erst an,
     der Agent lehnt es ebenfalls ab („Signatur: fehlt“, Exitcode 7). Braucht mindestens zwei aktive
     Schlüssel in der hochgeladenen Liste.

   **Vor dem Umschalten auf „erzwingen“** zeigt die Karte **Modus** auf der Seite Signierschlüssel alle Skripte,
   deren neueste Version keine gültige Signatur hat. Zuerst die signieren, auf die du dich verlässt: die
   Vorfall-Skripte (Gerät isolieren, Isolierung aufheben, Beweise sichern) und die Abfragen der Backup- und
   Virenschutz-Überwachung — sonst laufen sie im Ernstfall nicht.
5. **Mindestmodus festschreiben** (empfohlen, sobald „erzwingen“ läuft): die Richtlinie kommt unsigniert vom
   Server — ein übernommener Server oder eine gestohlene Anmeldung könnte sie auf „aus“ stellen. Deshalb trägt die
   **Vertrauensliste** einen **Mindestmodus** (aus, warnen, erzwingen), der mit ihr offline signiert wird. Jeder
   Agent ab 2.8 prüft mindestens so streng, egal was die Richtlinie sagt; doku nimmt keine schwächere Einstellung
   mehr an (Meldung „wirkt nicht: die offline signierte Vertrauensliste verlangt mindestens …“), und auf der
   Geräteseite steht beim Wert „geerbt von: Vertrauensliste (Mindestmodus …)“. Senken geht nur mit einer neu
   exportierten und signierten Liste. „erzwingen“ braucht auch hier mindestens zwei aktive Schlüssel.

### Im Alltag

- **Befehl am Gerät** (PowerShell, CMD, Terminal, Neustart eines Servers …): nach dem Klick fragt Windows
  Hello nach der PIN — fertig. Abgebrochen? Dann fragt doku, ob du erneut signieren willst; in „warnen“ kannst
  du den Befehl auch ausdrücklich ohne Signatur senden (steht mit deinem Namen im Verlauf). Sonst wird er
  verworfen. Ein Befehl wartet höchstens 5 Minuten auf die Signatur („wartet auf Signatur“, abbrechbar).
  Geht er in „warnen“ unsigniert raus (du hast keinen Schlüssel, oder der Agent ist älter als 2.8), meldet doku das
  sofort nach dem Anlegen („Unsigniert gesendet …“) — auch bei einem Gerät, das gerade aus ist, und nicht erst, wenn
  es geantwortet hat.
- **Skriptversion veröffentlichen**: direkt danach fragt Windows Hello; die Version ist dann für Läufe von Hand,
  Jobs, Prüfskripte und Abfragen signiert. Abgebrochen oder später: in der Versionsliste **Signieren …**.
  Wurde ein Schlüssel widerrufen, steht bei seinen Versionen „Signatur ungültig“ — **Neu signieren …** behebt das.
- **Automatik** (Jobs nach Zeitplan, Prüfskripte, Behebung, Backup- und Virenschutz-Abfragen) läuft in
  „erzwingen“ nur mit signierten Skriptversionen. Hängt etwas, zeigt die Startseite „n Skripte unsigniert –
  Automatik ausgesetzt“ — die Version signieren, dann läuft sie wieder. Übernimmt doku eine neue Fassung aus der
  Skriptbibliothek, ist die neue Version zunächst unsigniert.
- In den Befehlslisten steht je Befehl **„signiert von …, Schlüssel …, geprüft“** oder **„unsigniert“**, dazu ab
  „warnen“ das Ergebnis des Geräts („Gerät: Signatur gültig“, „Signatur fehlt“, „Schlüssel unbekannt oder widerrufen“ …).

### Grenzen, die man kennen muss

- **Agenten vor 2.8** prüfen keine Signaturen. In „erzwingen“ bekommen sie deshalb keine signaturpflichtigen
  Befehle mehr („Agent zu alt für signierte Befehle“) — Inventar, Messwerte und Werkzeuge laufen weiter.
- **Terminal**: signiert wird nur das Öffnen der Sitzung; was danach getippt wird, läuft über den Server.
  Ein offenes Terminal auf einem übernommenen Server bleibt ein voller Zugang — Terminals kurz halten.
- **Skriptsignatur** bindet Name, Text und Version, nicht die Argumente und nicht das Gerät. Skripte, die
  Befehle oder Pfade als Parameter nehmen, nur mit Bedacht signieren. **CMD-Skripte** setzen ihre Parameter als
  Text in die Befehlszeile — in „erzwingen“ laufen sie deshalb nur mit Werten ohne `& | < > ^ " ( ) % !`
  (auch Geheimnisse); für beliebige Werte das Skript in PowerShell schreiben.
- **Nur signieren, was du gerade selbst ausgelöst hast.** Windows Hello zeigt nicht, was unterschrieben wird.
- **Widerrufen** (Signierschlüssel → **Widerrufen …**): im Server sofort; die Geräte erfahren es erst mit der
  nächsten signierten Liste. Ein Signaturzähler, der rückwärts läuft, sperrt den Schlüssel von selbst
  (Verdacht auf Kopie) — Ereignis „Signatur abgelehnt“ in der Zeitleiste.
- Automatisch „Fernsteuerung einrichten“ und die Neustart-Steuerung auf Servern pausieren in „erzwingen“ —
  dort geht beides nur von Hand mit Signatur.
- Die **Richtlinie** kommt unsigniert; ein übernommener Server oder eine gestohlene Anmeldung mit dem Recht,
  Richtlinien zu ändern, könnte sie auf „aus“ stellen. Davor schützt nur der **Mindestmodus der Vertrauensliste**
  (Schritt 5) — und erst, wenn das Gerät eine Liste mit Mindestmodus angenommen hat: ein neu installierter Agent
  folgt bis dahin der Richtlinie. Jeder Wechsel steht im Protokoll des Geräts (ein Herabsetzen deutlich markiert)
  und im Verlauf der Richtlinie.
- Eine Vertrauensliste mit Stand **in der Zukunft** (mehr als 10 Minuten) signiert das Skript nicht, und doku und
  die Agenten nehmen sie nicht an — sonst ginge danach kein Widerruf mehr durch.

## Viele Geräte auf einmal

- **Gerätetabelle** (Seitenleiste → Geräte, oder beim Kunden der Reiter Geräte): Geräte ankreuzen,
  dann erscheint die Auswahlleiste. Mit ihr startest du gemeinsam ein Skript oder einen Befehl, setzt
  die Geräterolle (und damit die Richtlinie der Geräterolle), vergibst einen Tag oder setzt die Geräte
  in Wartung.
- **Stufenweise ausrollen** (bei Job-Start und Massenaktion): erst eine Testgruppe, der Rest wartet.
  Scheitern in der Testgruppe mehr Geräte als erlaubt, wird der Rest gestoppt; sonst gibst du ihn
  frei (oder er läuft automatisch weiter). Ein laufender Lauf lässt sich **abbrechen**; ein
  beendeter mit Fehlern über **„Fehlgeschlagene erneut“** nur auf den betroffenen Geräten
  wiederholen.
- **Windows Update**: mehrere Updates ankreuzen und gemeinsam freigeben, zurückstellen oder
  ablehnen; „Sicherheits- und kritische Updates des Monats freigeben“ erledigt die übliche
  Monatsfreigabe, ohne bestehende Ablehnungen anzutasten. Ein Klick auf ein Update zeigt, auf
  welchen Geräten es fehlt oder gescheitert ist (Fehlercode im Klartext), und installiert es dort
  auf Wunsch sofort.
- **Agent-Lebenszyklus** (RMM-Einstellungen → Erweitert → Agent-Lebenszyklus): Agenten, die seit 30/90/180 Tagen still sind,
  doppelt registrierte Geräte (geklonte Images) und ablaufende Enrollment-Profile. Nicht mehr
  gebrauchte Agenten nimmst du dort **außer Betrieb**; sie liegen 30 Tage im Papierkorb und
  kommen beim Wiederherstellen erst einmal in Quarantäne.
- **Neue Agenten freigeben**: Ein neu angelegter Installationszugang lässt neue Agenten erst einmal
  **warten** („wartet auf Freigabe“). Sie melden schon, bekommen aber keine Befehle, keine
  Onboarding-Jobs und keine Kennwörter und werden mit keinem Gerät verknüpft. Unter RMM-Einstellungen → Geräte →
  Agent-Freigaben → **Wartet auf Freigabe** stehen Name, Kunde, Zugang, Netz (IP, MAC, Herkunft),
  Hardware und das vermutlich passende Gerät; ankreuzen und **Freigeben …** (auch gesammelt, bis
  1.000 auf einmal) oder beim Kunden im Reiter Geräte in der Hinweisleiste **Freigeben …**. Auf der
  Geräteseite eines wartenden Agenten nennen auch die Reiter Patching, Software und Werkzeuge als
  Erstes „Agent wartet auf Freigabe“ — mit demselben Knopf **Freigeben …**, sofern du das Recht hast —
  und erst danach, falls er noch als geplante Aufgabe läuft, dass die Werkzeuge einen Dienst brauchen. Für einen geplanten Rollout
  lässt sich ein Zugang unter „Zugänge verwalten“ auf **Sofort aktivieren** stellen; Zugänge von
  vor diesem Update laufen weiter wie bisher (sofort aktiv).
- **Token geleakt?** Unter Kunde → RMM für diesen Kunden → Agent installieren → Zugänge verwalten → **Token geleakt …**: der Zugang wird
  gesperrt, alle seit dem angegebenen Zeitpunkt darüber registrierten Agenten warten wieder auf
  Freigabe, ihre wartenden Befehle werden zurückgezogen. Echte Geräte gibst du danach wieder frei.
- **Jeder Zugang läuft ab** (Registrierung): höchstens 90 Tage nach dem Ausstellen, unbefristete gibt
  es nicht mehr. Der Zugang beim Download je Standort gilt 30 Tage. Für einen längeren Rollout per
  Gruppenrichtlinie oder eine einmalige Aktion stellst du unter „Zugänge verwalten“ mit
  **Zugang ausstellen** einen eigenen aus: Standort, **Gültig für (Tage)** von 1 bis 90 (Vorgabe 30),
  freiwillig eine Bezeichnung. Den Abschnitt „Zugänge verwalten“ mit dem Formular sieht, wer das Recht
  „Enrollment verwalten“ hat — nicht nur die Administratorgruppe. Die Liste nennt die Restzeit als Wort („läuft ab in 12 Tagen“, „läuft
  morgen ab“); sieben Tage vorher steht der Zugang in der Aufmerksamkeit („Rollout-Paket erneuern“).
  Danach lehnt der Server neue Installationen damit ab — bereits registrierte Geräte melden weiter,
  ihr Agent hat einen eigenen Agent-Schlüssel. Zugänge, die vor dem Update unbefristet waren, gelten seitdem
  bis 90 Tage nach dem Ausstellen, mindestens aber noch 7 Tage ab dem Update (Eintrag im Verlauf).
- **Seriennummer**: Ein neuer Agent wird nur über MachineGuid, SMBIOS-UUID oder das AD-Konto
  automatisch einem Gerät zugeordnet — nie über die Seriennummer allein (sie steht auf dem
  Aufkleber). Passt nur die Seriennummer, ordnest du von Hand zu.
- **Massen-Neustart**: Neustart und Herunterfahren für viele Geräte verlangen die **Zahl der Geräte
  zum Eintippen**. Server, Domänencontroller, Terminalserver und Hyper-V-Hosts werden ausgelassen,
  außer du setzt den Haken „Server und Domänencontroller einschließen“ (nur mit dem Recht
  „Massen-Neustarts ohne Obergrenze“). Standard sind **5 Minuten Vorlauf**: bis dahin geht nichts
  raus, und „Lauf abbrechen“ in der Laufansicht nimmt alles zurück. Mehr als 100 Geräte auf einmal
  gehen nur mit demselben Recht. Die Neustart-Bremse lässt je Kunde höchstens 20 und insgesamt
  höchstens 100 Neustarts in 30 Minuten zu (auch erledigte zählen); tagsüber (Mo–Fr 7–18 Uhr) weist
  die Rückfrage auf die Geschäftszeit hin. Dasselbe gilt für **Updates mit Neustart** (auf vielen
  Geräten installieren) und für **Jobs mit Neustart-Schritt**: Server und DCs bleiben außen vor,
  außer der Job erlaubt sie ausdrücklich.
- **Notaus in zwei Stufen** (RMM-Einstellungen → Erweitert → Funktionsschalter und Notaus): **„Skripte und Automatik ausliefern“ aus** hält
  Skripte und alles an, was Jobs, Checks, Automatik und Patchverwaltung anlegen — die Werkzeuge am
  Gerät gehen weiter. **„Befehle ausliefern“ aus** hält alles an, außer **Prozesse anzeigen** und
  **Prozess beenden**: so lässt sich ein Skript, das auf vielen Geräten Amok läuft, trotzdem
  beenden. Beides gibt es global (hier) und je Kunde, Standort oder Gerät (beim Kunden unter
  RMM-Einstellungen → Notaus). Im Notaus werden offene
  Terminal-Sitzungen und Dateiübertragungen beendet, und es gibt keine Agent-Updates. **Aufheben**
  darf nur, wer das Recht „Notaus lösen“ hat (Standard: Admins).
- **Bedenkzeit für riskante Aktionen** (je Kunde, Standard aus; Kunde → RMM für diesen Kunden → Karte
  „Bedenkzeit für riskante Aktionen“, Recht „Funktionsschalter“): Ist sie an, laufen riskante Aktionen,
  die ein Mensch anstößt, erst nach **10 Minuten**. Riskant heißt: PowerShell, CMD oder Terminal
  auf einem Server, Neustart oder Herunterfahren eines Servers, ein Skript in einer Version, die bei
  diesem Kunden noch nie erfolgreich lief, eine Massenaktion oder ein Joblauf von Hand mit mehr als
  20 Geräten (auch „Update auf vielen Geräten installieren“), ein Update mit Neustart oder eine
  Neustart-Rückfrage an einen Server, Agent sperren, außer Betrieb nehmen oder deinstallieren. Beim Anlegen steht „wird um … ausgeführt“, alle
  Admins und das doku-Team (auch wer die Aktion ausgelöst hat) bekommen eine Mail und eine Nachricht in der Glocke mit Link. In der Wartezeit steht die
  Aktion auf **◷ gehalten** mit Restzeit — im Befehlsverlauf des Agenten und im RMM-Lagebild in der
  Karte **Bedenkzeit** (die Karte beim Kunden nennt die Zahl und verlinkt dorthin); im RMM-Lagebild kann
  jeder mit dem passenden Recht sie **abbrechen**. Eine
  Umgehung gibt es nicht. Nach Ablauf wird alles noch einmal geprüft (Richtlinie, Feature Flag,
  Agent noch aktiv, Neustart-Bremse), ein gezogener Notaus hält die Aktion weiter zurück.
  Automatik (Zeitpläne, Patches, Checks, automatische Behebung) läuft unverändert; stattdessen
  wartet das **Anlegen oder Ändern eines Jobs** mit Zeitplan, der so etwas täte, eines **Checks**
  mit einem Prüf- oder Behebungsskript, das beim Kunden noch nie erfolgreich lief (auch aus einer
  Vorlage), und einer **Automatik-Regel mit Geräte-Aktion** (anlegen, einschalten, Aktionen ändern)
  — bis dahin laufen sie nicht, ein Abbruch schaltet sie aus. **Ausschalten** der Bedenkzeit wartet selbst 10 Minuten
  (einschalten wirkt sofort). Im Änderungsverlauf stehen Anlage, Abbruch (mit Namen) und Ablauf.
- **Laufenden Befehl abbrechen** (ab Agent 2.7): Auf der Geräteseite unter Einstellungen › Agent › **Befehle** hat auch ein
  zugestellter oder laufender Befehl den Knopf **Abbrechen**. Der Agent beendet dann alle
  Prozesse, die der Befehl gestartet hat, und meldet ihn als „abgebrochen“. Was bis dahin
  geändert wurde, bleibt geändert. Auch bei Notaus kommt der Abbruch an. Ältere Agenten können
  nur wartende Befehle abbrechen — die Agentenliste zeigt unter der Version, was ein Agent kann.
  (Agent 2.7 ist gebaut und wird verteilt, sobald das Code-Signing-Zertifikat da ist.)
- **Agent deinstallieren** (ab Agent 2.7, Recht „Agenten per Befehl deinstallieren“): Auf der
  Geräteseite unter Einstellungen › Agent › **Deinstallieren…**, zur Bestätigung den Rechnernamen eingeben. Der Agent
  entfernt Dienst, Aufgaben, Registry-Einträge, Zugangsdaten und Programmdateien und meldet sich
  danach ab; in der Liste steht er dann auf „abgemeldet (deinstalliert)“. Das Gerät bleibt in der
  Dokumentation. Holt der Agent den Befehl nicht innerhalb von drei Tagen ab, verfällt er.
- **Ein Agent je Gerät**: An einem Gerät hängt immer nur ein aktiver Agent. Nach einem
  Hardwaretausch oder einer Neuinstallation meldet sich ein neuer Agent; er wird nicht still
  danebengelegt, sondern steht unter **Dubletten** als „Mehrere Agenten für …“. Mit
  **Ersetzen …** (dort oder beim Zuordnen unter Kunde → Geräte → „nur Agent“) übernimmt der neue Agent das
  Gerät samt Seriennummer und Kennungen; der alte geht in den Papierkorb.
- **Wie lange Messwerte bleiben**: Einzelwerte 30 Tage, Stundenwerte ein Jahr, Tageswerte fünf
  Jahre. Das Messwert-Intervall ist mindestens 5 Minuten. Agent-Inventare, die ein neueres
  Inventar ersetzt hat, verschwinden nach einer Woche; ungeprüfte nach 90 Tagen.
