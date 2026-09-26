# Wiederanlauf nach Ausfall oder Restore

Stand 2026-09-26 (Tiefen-Audit A8, Pakete P0-2, P1-5, P1-7). Gilt für doku/RMM auf dem VPS; für
das Zurückspielen selbst siehe [backup.md](backup.md).

## Was der Server von selbst tut

| Lage | Erkennung | Verhalten |
|---|---|---|
| **doku/VPS war weg** (Absturz, Neustart nach Pause, Restore) | Beim Start liest `rmm-monitor.noteStartup()` das letzte Lebenszeichen eines Agenten. Liegt es mehr als 3 min vor dem Start, war der Eingang unterbrochen. | Offline-Zeiten zählen ab dem Start neu; 3 min Schonfrist ganz ohne Offline-Alarme. Ein Server, der schon vorher tot war, alarmiert Schwelle (15 min) nach dem Start. Audit `intake-restart`. |
| **Eingang gestört im laufenden Betrieb** (Zertifikat, Caddy-Route, Netz des VPS) | Seit 3 min kein einziges Lebenszeichen (mindestens 3 Agenten bei mindestens 2 Kunden), oder mehr als 30 % der Server bei mindestens 3 Kunden gleichzeitig still (ab 10 Servern). | Keine Offline-Alarme (auch nicht für veraltete SNMP-Ziele). EINE Meldung „Agent-Eingang gestört" an alle kundenübergreifenden Alarmregeln (RMM → Benachrichtigungen, Kunde „alle"), kritisch, Entwarnung bei Ende. Hinweis über der RMM-Übersicht. Audit `intake-gap` / `intake-restored`. |
| **Standort offline** (Stromausfall, Leitung beim Kunden) | Mindestens 3 Agenten eines Standorts, davon mindestens 60 % innerhalb von 6 min verstummt, und (falls der Standort Server hat) mindestens ein Server darunter. | Einzelne Offline-Alarme angehalten; stattdessen EIN Alarm „Standort offline" je Standort (Gerät = Standortname, Detail nennt die betroffenen Server). Ein Ticket statt n, wenn einer der Checks „Ticket anlegen" trägt. Schließt sich, wenn der Standort wieder meldet; wer dann noch fehlt, bekommt ab der Rückkehr seine 15 Minuten. |
| **Uhr eines Agenten falsch** | Abweichung Empfangszeit − `collectedAt`, bei vorgehenden Uhren am rohen Zeitstempel gemessen. | Frische und „neue Messung" hängen an der Serverzeit; Checks urteilen weiter. Check-Typ `clock_skew` (Vorlagen: Warnung ab 5 min), Anzeige ab 2 min in der Geräteakte. |

Grenzen: Wie lange ein Agent seine Messwerte zurückhält, bestimmt der Agent — heute puffert er nichts,
Messwerte der Ausfallzeit fehlen. Arbeitsplätze, die abends über Stunden verteilt ausgehen, lösen
keinen „Standort offline" aus; ein Büro, das um 17 Uhr zentral herunterfährt, wird kurz als still
geführt, bekommt aber ohne Offline-Check keinen Alarm (und ohne Server keinen Hinweis).

## Nach einem Restore: ausgesperrte Agenten

Agenten tauschen ihr Credential alle 30 Tage. Wer das **nach** dem Backup getan hat, legt nach dem
Restore ein Credential vor, das die Datenbank nicht kennt (401) — bei einem Tag altem Backup etwa
jeder dreißigste Agent. Sein Enrollment-Token ist gelöscht; von allein kommt er nicht zurück.

Der Server macht ein solches Credential **nicht** wieder gültig: gespeichert ist nur der Hash, und
ein „akzeptiere Unbekanntes" wäre ein offenes Tor. Stattdessen:

1. **doku → RMM → Agent-Lebenszyklus → „Wiederanlauf nach Ausfall"** öffnen. Der Stichtag ist das
   Ende der zuletzt erkannten Unterbrechung (oder ein eigener). Die Liste zeigt, wer vorher da war
   und sich seitdem nicht gemeldet hat; „Abgewiesene Zugänge" zeigt die 401er der letzten 24 h
   (Hash-Anfang, Herkunftsadresse, vermutlicher Kunde über die Adresse).
2. Ein paar Minuten warten: Geräte, die nur aus waren, melden sich von selbst.
3. Die übrigen ankreuzen → **„Neu registrieren über MeshCentral …"**. Je Kunde entsteht ein
   Einmal-Token (24 h, einmal je gewähltem Agenten, keine wiederherstellbare Kopie auf dem Server)
   und ein PowerShell-Skript. Es wird genau einmal angezeigt.
4. Skript in **MeshCentral** ausführen: einzelnes Gerät über „Terminal öffnen" (PowerShell) oder
   für viele Geräte über „Befehle ausführen" (Typ PowerShell) in der Gerätegruppe. Das Skript legt
   das bisherige `credential.bin` beiseite, registriert mit `EmhaCollector.exe --enroll <token>`
   und legt das alte bei einem Fehlschlag zurück.
5. Die Wiederanmeldung findet die Identität (MachineGuid/SMBIOS-UUID): **derselbe Agent**, Gerät,
   Verlauf und Checks bleiben, nur das Credential wird getauscht (Audit `credential-rotated`,
   „Wiederanlauf über MeshCentral"). Der Dienst übernimmt es innerhalb einer Minute.

Sicherheitsregeln dabei:
- Ohne Freigabe geht die Wiederanmeldung nur durch, wenn der Agent auf der Liste dieses
  Einmal-Profils steht und sich seit dem Ausstellen **nicht** erfolgreich gemeldet hat. Ein Agent,
  der doch noch spricht, landet wie jede Übernahme einer lebenden Identität in der Freigabe (Kunde →
  Agenten → wartende Wiederanmeldungen).
- Die Bindung liegt im doku-Prozess. Startet doku zwischen Ausstellen und Ausführen neu, landen die
  Anmeldungen ebenfalls in der Freigabe — sicher, nur ein Klick mehr.
- Das Credential aus dem Backup ist nach der Wiederanmeldung sofort ungültig (keine Überlappung).
- Ohne MeshCentral auf dem Gerät bleibt nur der Weg vor Ort (Paket neu ausrollen,
  `EmhaCollector.exe --setup --enroll <token>` mit einem normalen Token).

**Wichtig nach jedem Restore:** Sperren, die NACH dem Backup ausgesprochen wurden (Agent widerrufen,
außer Betrieb genommen, Profil gesperrt), sind mit dem Restore zurückgedreht. Audit-Log bzw.
Notizen der Zwischenzeit prüfen und Sperren wiederholen — vor allem nach einem Sicherheitsvorfall.

## Checkliste

1. Stack läuft, `docker compose logs --tail 50 doku` zeigt `Agent-Eingang: Wiederanlauf …`.
2. RMM-Übersicht: Hinweis „Schonfrist nach Wiederanlauf" (3 min), danach kein Alarmsturm.
3. Nach 10 bis 15 Minuten: Agent-Lebenszyklus → Wiederanlauf. Liste leer → fertig.
4. Sonst: Neu registrieren über MeshCentral (siehe oben); Geräte ohne MeshCentral notieren und vor
   Ort erledigen.
5. Gesperrte Agenten/Profile der Zwischenzeit erneut sperren (nur nach Restore).
6. Metrik `agent_auth_unknown_total` (doku `/metrics`) sollte nach dem Wiederanlauf nicht weiter
   steigen; tut sie es, meldet sich noch jemand mit einem unbekannten Credential.

## Später (Agent 2.7, Paket P1-8)

Der Agent behält das vorige Credential 48 h als Rückfall (dann kommt ein Agent, der erst nach dem
Backup rotiert hat, mit dem vorigen von selbst zurück — das kennt die zurückgespielte Datenbank noch), puffert Ergebnisse auf Platte und vergleicht Ablaufzeiten
mit der Serverzeit aus dem Heartbeat (`serverTime`, schon heute in der Antwort).
