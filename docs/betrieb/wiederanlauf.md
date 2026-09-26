# Wiederanlauf nach Ausfall oder Restore

Stand 2026-09-26 (Tiefen-Audit A8, Pakete P0-2, P1-5, P1-7). Gilt für doku/RMM auf dem VPS; für
das Zurückspielen selbst siehe [backup.md](backup.md).

## Was der Server von selbst tut

| Lage | Erkennung | Verhalten |
|---|---|---|
| **doku/VPS war weg** (Absturz, Neustart nach Pause, Restore) | Beim Start liest `rmm-monitor.noteStartup()` das letzte Lebenszeichen eines Agenten. Liegt es mehr als 3 min vor dem Start, war der Eingang unterbrochen. | Offline-Zeiten zählen ab dem Start neu; 3 min Schonfrist ganz ohne Offline-Alarme. Ein Server, der schon vorher tot war, alarmiert Schwelle (15 min) nach dem Start. Audit `intake-restart`. |
| **Eingang gestört im laufenden Betrieb** (Zertifikat, Caddy-Route, Netz des VPS) | Seit 3 min kein einziges Lebenszeichen (mindestens 3 Agenten bei mindestens 2 Kunden), oder mehr als 30 % der Server bei mindestens 3 Kunden gleichzeitig still (ab 10 Servern). | Keine Offline-Alarme (auch nicht für veraltete SNMP-Ziele). EINE Meldung „Agent-Eingang gestört" an alle kundenübergreifenden Alarmregeln (RMM → Benachrichtigungen, Kunde „alle"), kritisch, Entwarnung bei Ende. Hinweis über der RMM-Übersicht. Audit `intake-gap` / `intake-restored`. |
| **Standort offline** (Stromausfall, Leitung beim Kunden) | Grundgesamtheit: alle aktiven Agenten des Standorts (in den letzten 7 Tagen gesehen), mindestens 3. Mindestens 60 % davon still, und gleichzeitig verstummt (innerhalb von 6 min) mindestens 60 % der Server — ohne Server 60 % aller. Offline bleibt der Standort, solange mindestens die Hälfte der damals Verstummten still ist; ein einzelner Agent an USV oder LTE-Router, der weiter meldet, schließt den Sammelalarm nicht. | Einzelne Offline-Alarme angehalten; stattdessen EIN Alarm „Standort offline" je Standort (Gerät = Standortname, Detail nennt die betroffenen Server). Ein Ticket statt n, wenn einer der Checks „Ticket anlegen" trägt. Schließt sich, wenn der Standort wieder meldet; wer dann noch fehlt, bekommt ab der Rückkehr seine 15 Minuten. |
| **Uhr eines Agenten falsch** | Agenttypische Abweichung (`rmm_agents.clock_offset_seconds`): das Minimum aus Empfangszeit − `collectedAt`; kleiner wird es sofort, größer nur, wenn zwei Pakete im normalen Takt (≥ 1 min auseinander) dieselbe größere Abweichung zeigen. Nachgereichte Pakete aus der Warteschlange des Agenten (Schlag auf Schlag, älter gesammelt als das letzte) zählen nicht. | Gespeichert wird die korrigierte Sammelzeit (`collectedAt` + Abweichung): Checks urteilen trotz falscher Uhr weiter, nachgereichte Pakete stehen mit ihrem echten, alten Zeitpunkt da und urteilen nicht. Check-Typ `clock_skew` (Vorlagen: Warnung ab 5 min), Anzeige ab 2 min in der Geräteakte. |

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
   Einmal-Token (4 h, nur für die gewählten Agenten, keine wiederherstellbare Kopie auf dem Server)
   und ein PowerShell-Skript. Es wird genau einmal angezeigt.
4. Skript in **MeshCentral** ausführen: einzelnes Gerät über „Terminal öffnen" (PowerShell) oder
   für viele Geräte über „Befehle ausführen" (Typ PowerShell) in der Gerätegruppe. Das Skript legt
   das bisherige `credential.bin` beiseite, legt den Token für die Dauer des Aufrufs in
   `HKLM\SOFTWARE\EMHA\Collector\EnrollmentToken` (derselbe Weg wie beim MSI-Paket; der Agent kann
   keine Datei lesen), ruft `EmhaCollector.exe --enroll` **ohne** Token auf der Kommandozeile auf,
   entfernt den Wert wieder und legt das alte Credential bei einem Fehlschlag zurück.
5. Die Wiederanmeldung findet die Identität (MachineGuid/SMBIOS-UUID): **derselbe Agent**, Gerät,
   Verlauf und Checks bleiben, nur das Credential wird getauscht (Audit `credential-rotated`,
   „Wiederanlauf über MeshCentral"). Der Dienst übernimmt es innerhalb einer Minute.

Sicherheitsregeln dabei:
- Das Profil ist dauerhaft als Wiederanlauf-Profil markiert (`purpose = 'recovery'`,
  `recovery_agent_ids`, Migration 041). Der Token gilt nur für diese Agenten (gefunden über
  MachineGuid/SMBIOS-UUID); jede andere Identität, auch ein weiterer Rechner desselben Kunden,
  bekommt 403 (Audit `enroll-denied`). Nach der Wiederanmeldung fällt der Agent aus der Liste.
- Ohne Freigabe geht die Wiederanmeldung nur, wenn der Agent sich seit dem Ausstellen **nicht**
  erfolgreich gemeldet hat. Ein Agent, der doch noch spricht, landet wie jede Übernahme einer
  lebenden Identität in der Freigabe (Kunde → Agenten → wartende Wiederanmeldungen).
- **ScriptBlock-Logging:** Ist PowerShell-ScriptBlock-Logging aktiv (Ereignis 4104 im Protokoll
  „Microsoft-Windows-PowerShell/Operational", oft per GPO für EDR/SIEM), steht das Skript samt
  Token dort und ggf. im SIEM. Der Token taugt nur für die gewählten Agenten, einmal je Agent und
  4 Stunden; wer das Risiko weiter senken will, widerruft das Profil nach dem Lauf (Kunde → Agenten
  → Enrollment-Profile) und lässt ungenutzte Tokens nicht liegen.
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
