---
titel: API und Webhooks
teil: verwaltung
reihenfolge: 7
zielgruppe: admin
kurz: Den Service Desk mit n8n, eigenen Skripten und anderen Werkzeugen verbinden: API-Schlüssel mit Bereichen, REST-API v1 mit curl-Beispielen, Webhooks mit Signaturprüfung.
---

Über die **REST-API** lesen und schreiben Werkzeuge wie n8n oder eigene Skripte Tickets,
Kommentare und Zeiten im [Service Desk](app:tickets), lesen Kunden und Geräte und arbeiten im RMM der Dokumentation. Über
**Webhooks** meldet der Service Desk selbst, wenn etwas passiert — etwa jedes neue Ticket an einen
n8n-Ablauf. Beides richtest du im Service Desk unter **Einstellungen → Erweitert → API & Webhooks** ein
(Recht „SLA, Signatur und automatische Monatsberichte einstellen“).

# Das Wichtigste zur Sicherheit

- **Ein Schlüssel handelt immer in deinem Namen.** Er darf nur, was du beim Anlegen als Bereich
  ankreuzt **und** was du laut deiner Rolle darfst. Ändert sich deine Rolle, ändert sich der
  Schlüssel mit. Die Admin-Gruppe gilt für Schlüssel nicht: auch als Administrator bekommt ein
  Schlüssel höchstens die Rechte deiner Rolle (ohne Rolle: die Standardrechte).
- **Wirst du deaktiviert, gilt dein Schlüssel nicht mehr** (und deine Webhooks schalten sich ab).
- Der Schlüssel wird **nur einmal angezeigt** und nur als Prüfsumme gespeichert. Verloren?
  Widerrufen und neu anlegen.
- Setz ein **Ablaufdatum** und, wenn das Werkzeug eine feste Adresse hat, eine **IP-Freigabe**.
- Jeder Aufruf steht im **Aufrufprotokoll** (Zeit, Endpunkt, Ergebnis, IP) — ohne Inhalte.

# API-Schlüssel anlegen

1. **API & Webhooks** öffnen, **API-Schlüssel anlegen**.
2. Namen vergeben (z. B. „n8n Ticket-Import“), Bereiche ankreuzen, optional **Gültig bis** und
   **IP-Freigaben** (eine Adresse oder ein Netz je Zeile, z. B. `203.0.113.0/24`).
3. Den angezeigten Schlüssel mit dem Kopieren-Knopf übernehmen und im Werkzeug hinterlegen.

| Bereich | Schlüssel (in der API und in Skripten) | erlaubt | braucht in deiner Rolle |
|---|---|---|---|
| Tickets lesen | `tickets:read` | Liste, einzelne Tickets, Kommentare | – (du siehst, was du auch in der Oberfläche siehst) |
| Tickets anlegen und Status ändern | `tickets:write` | neues Ticket, Status | „Tickets anlegen“ bzw. „Tickets bearbeiten“ |
| Kommentare schreiben | `comments:write` | interne Notiz oder öffentlicher Kommentar | „Kommentare und Antworten schreiben“ |
| Zeiten erfassen | `time:write` | Tätigkeit am Ticket (immer auf dich) | „Tätigkeiten und Zeiten erfassen“ |
| Kunden lesen | `customers:read` | Name, Kennung, offene Tickets | – |
| Geräte lesen | `devices:read` | Name, Art, Standort, Link aus der [Dokumentation](app:doku) | – |
| Geräte: Seriennummer und IP-Adresse | `devices:details` | zusätzlich Seriennummer und IP | – |
| RMM lesen | `rmm:read` | Inventar, Software, Richtlinie, Alarme, Skripte (ohne Skripttext), Befehle, Jobs, Kundenzähler | „RMM ansehen“ (Software zusätzlich „Software lesen“) |
| RMM: Alarme quittieren und auflösen | `rmm:alerts` | Alarm quittieren oder auflösen | „Alarme bestätigen“ |
| RMM: Befehle am Gerät | `rmm:actions` | Neustart, Herunterfahren, Wecken, Updates suchen/installieren, Inventar, Messwerte, Dienst neu starten — nur zusammen mit „Geräte lesen“ | je Befehl das Recht wie in der Oberfläche (z. B. „Geräte neu starten“) |
| RMM: Jobläufe starten | `rmm:jobs` | einen vorhandenen Job laufen lassen (höchstens 50 Geräte) | „Jobs und Massenaktionen“ und das Recht jedes Schritts |
| RMM: Skripte aus der Bibliothek ausführen | `rmm:scripts` | ein Bibliotheksskript auf einem Gerät — nur zusammen mit „Geräte lesen“ | „Skripte ausführen“ |

Zugangsdaten und Passwörter gibt die API nie heraus — auch keine BitLocker-Schlüssel, keine
LAPS-Kennwörter und keinen Skripttext.

# Die API benutzen

Die Adresse und die OpenAPI-Beschreibung stehen auf der Seite **API & Webhooks** zum Kopieren.
n8n, Postman und viele andere Werkzeuge lesen die OpenAPI-Datei direkt ein. In den Beispielen
steht `$API` für diese Adresse (sie endet auf `/api/public/v1`) und `$KEY` für deinen Schlüssel.
Jeder Aufruf trägt den Schlüssel in der Kopfzeile:

```
curl -H "Authorization: Bearer $KEY" "$API/me"
```

**Offene Tickets eines Kunden:**

```
curl -H "Authorization: Bearer $KEY" \
  "$API/tickets?customerId=12&status=neu,offen&limit=50"
```

Die Antwort hat `data` (die Tickets) und `nextCursor`. Ist `nextCursor` nicht leer, gibt es eine
weitere Seite: denselben Aufruf mit `&cursor=<nextCursor>` wiederholen. Für einen regelmäßigen
Abgleich `order=updated&updatedSince=2026-09-30T00:00:00Z` nutzen.

**Ticket anlegen** (mit `Idempotency-Key`: wiederholt das Werkzeug die Anfrage nach einem
Netzfehler, entsteht trotzdem nur ein Ticket):

```
curl -X POST -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -H "Idempotency-Key: import-4711" \
  -d '{"customerId":12,"title":"Drucker im 2. OG druckt nicht","priority":"hoch","reporterEmail":"it@kunde.example"}' \
  "$API/tickets"
```

**Kommentar** (ohne Angabe eine interne Notiz; `"internal": false` macht ihn öffentlich,
`"notifyReporter": true` schickt ihn zusätzlich an den Melder):

```
curl -X POST -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"body":"Backup-Job neu gestartet, läuft wieder."}' \
  "$API/tickets/345/comments"
```

**Status ändern** (`neu`, `offen`, `wartet_kunde`, `geloest`, `geschlossen`):

```
curl -X POST -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"status":"geloest"}' "$API/tickets/345/status"
```

Hat die Ticket-Vorlage „Aufgaben müssen vor dem Schließen erledigt sein“ eingeschaltet und sind
noch Aufgaben offen, antwortet der Aufruf mit `409` (`conflict`). Erst die Aufgaben abhaken
(siehe unten), dann schließen.

**Aufgaben eines Tickets** lesen und abhaken (Bereich `tickets:read` bzw. `tickets:write`; `done`
ist optional, `false` öffnet die Aufgabe wieder; wiederholen ändert nichts):

```
curl -H "Authorization: Bearer $KEY" "$API/tickets/345/tasks"
curl -X POST -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{}' "$API/tickets/345/tasks/17/done"
```

Die Antwort nennt je Aufgabe `id`, `position`, `text`, `done`, `doneAt`, `doneBy` und unter `summary`
den Fortschritt (`total`, `done`, `open`, `requiredBeforeClose`). Webhooks melden das Abhaken als
`ticket.updated`.

**Zeit erfassen:**

```
curl -X POST -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"minutes":30,"description":"Drucker neu eingerichtet","workedOn":"2026-09-30"}' \
  "$API/tickets/345/time"
```

**Kunden und Geräte:** `GET /customers?q=Muster`, `GET /customers/12`, `GET /customers/12/devices`.

## RMM: Geräte, Alarme, Skripte, Jobs

Seit Oktober 2026 kann ein Schlüssel auch das RMM der [Dokumentation](app:doku) lesen und —
mit deinen Rechten — dort handeln. **Jede Handlung läuft durch dieselben Wächter wie die
Oberfläche:** dein Recht, die Richtlinie des Geräts, Notaus, Vorfall-Modus, Funktionsschalter und
die Bedenkzeit. Im Verlauf der Dokumentation steht sie mit deinem Namen und „via api
(Name des Schlüssels)“. Zusätzlich gilt für die API:

- **Demo-Kunden** lassen sich lesen, aber Handlungen antworten `403` (`forbidden`).
- **Notaus** und **Vorfall-Modus** lehnen eine Handlung ab (`policy_denied`), statt sie still in die
  Warteschlange zu legen.
- Ein **Joblauf** trifft höchstens **50 Geräte** — auch mit dem Recht „Massenaktionen ohne
  Grenze“. Mit `deviceIds` oder `groupId` grenzt du die Ziele des Jobs ein, nie darüber hinaus.
- Handlungen haben ein eigenes Rate-Limit: **60 je Minute und Schlüssel**.

Ein Gerät heißt in der API wie in `GET /customers/12/devices` (`key`, z. B. `g41`); einen Agenten
ohne dokumentiertes Gerät erreichst du mit `a<Agent-Nummer>`. Seriennummer, IP- und MAC-Adressen im
Inventar gibt es nur mit dem Bereich „Geräte: Seriennummer und IP-Adresse“.

**Inventar eines Geräts** (Identität, Betriebssystem, Hersteller/Modell, Agent mit „online“,
letzte Messwerte, ausstehende Updates, Virenschutz- und Datensicherungs-Ampel als Wort,
Gesundheitsscore):

```
curl -H "Authorization: Bearer $KEY" "$API/devices/g41/inventory"
curl -H "Authorization: Bearer $KEY" "$API/devices/g41/software"
curl -H "Authorization: Bearer $KEY" "$API/devices/g41/policy"
```

Die Richtlinie kommt mit Wert und Herkunft je Einstellung (z. B. „gesetzt durch: Richtlinie Kunde
Musterbau“); ändern lässt sie sich nur in der Oberfläche.

**Alarme** (Vorgabe `status=open`; `severity` mehrere mit Komma; seitenweise mit `nextCursor`):

```
curl -H "Authorization: Bearer $KEY" "$API/alerts?customer=12&severity=critical,error&since=2026-10-01T00:00:00Z"
curl -X POST -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"note":"Schaue ich mir an"}' "$API/alerts/88/ack"
curl -X POST -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" -d '{}' "$API/alerts/88/resolve"
```

Sonderalarme (Vorfall, Gesundheits-Tor, Standort offline) schließen nur mit ihrem Zustand:
`resolve` antwortet dann `409` (`not_resolvable`); in der Liste tragen sie `"resolvable": false`.

**Befehl am Gerät** (`type`: `reboot`, `shutdown`, `wake`, `patch_scan`, `patch_install`,
`inventory`, `metrics`, `service_restart`):

```
curl -X POST -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -H "Idempotency-Key: neustart-g41-2026-10-02" \
  -d '{"type":"reboot"}' "$API/devices/g41/actions"
curl -X POST -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"type":"service_restart","params":{"service":"Spooler"}}' "$API/devices/g41/actions"
curl -X POST -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"type":"patch_install","params":{"updateIds":["<GUID>"],"reboot":"policy"}}' "$API/devices/g41/actions"
```

Die Antwort ist `201` mit `{"data":{"commandId":"…","status":"queued"}}`. Greift die
**Bedenkzeit** (z. B. Neustart eines Servers bei einem Kunden mit Bedenkzeit), kommt `202` mit
`"status":"held"` und `releaseAt` (Zeitpunkt in UTC): der Befehl läuft dann, falls in der Oberfläche
niemand abbricht. Den Zustand fragst du ab mit:

```
curl -H "Authorization: Bearer $KEY" "$API/commands/<commandId>"
```

Er liefert Zustand, Exit-Code und die Ausgabe — gekürzt auf 16 KB und nur, wenn du das Recht für
diesen Befehl hast.

**Skript aus der Bibliothek** (`GET /scripts` nennt Name, Sprache, Version und die Parameter mit
Typ; ausgeführt wird die neueste Version):

```
curl -H "Authorization: Bearer $KEY" "$API/scripts"
curl -X POST -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"params":{"Pfad":"C:\\Temp"}}' "$API/devices/g41/scripts/7/run"
```

**Jobs:**

```
curl -H "Authorization: Bearer $KEY" "$API/jobs"
curl -X POST -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"deviceIds":["g41","g42"]}' "$API/jobs/5/run"
curl -H "Authorization: Bearer $KEY" "$API/jobs/runs/<runId>"
```

**Zähler eines Kunden** (Geräte, online, offene Alarme nach Schwere, ausstehende Updates,
Virenschutz- und Datensicherungs-Ampel, Gesundheitsscore):

```
curl -H "Authorization: Bearer $KEY" "$API/customers/12/rmm"
```

## Fehler und Grenzen

Fehler kommen immer gleich: `{"error": {"code": "…", "message": "…"}}`. Häufig:

| Status | Code | Bedeutung |
|---|---|---|
| 401 | `unauthorized` | Schlüssel fehlt, falsch, abgelaufen oder widerrufen |
| 403 | `insufficient_scope` | Dem Schlüssel fehlt der Bereich |
| 403 | `forbidden` | Deiner Rolle fehlt das Recht (Feld `permission`) |
| 403 | `ip_not_allowed` / `owner_inactive` | falsche IP-Adresse / Besitzer deaktiviert |
| 403 | `owner_replaced` | Der Benutzername des Besitzers gehört inzwischen zu einem anderen Konto; Schlüssel neu ausstellen |
| 403 | `policy_denied` | RMM: Richtlinie, Funktionsschalter, Notaus oder Vorfall-Modus erlauben es nicht; der Grund steht in `message` (Felder `policy` bzw. `flag`) |
| 404 | `not_found` | gibt es nicht oder du darfst es nicht sehen (auch: Kunde nicht im Kundenstamm) |
| 400 | `validation_error` | Eingabe ungültig, `message` sagt, was |
| 409 | `conflict` | geht im aktuellen Zustand nicht (z. B. Agent in Quarantäne, Job über 50 Geräte) |
| 409 | `not_resolvable` | RMM: Sonderalarm, schließt nur mit seinem Zustand |
| 202 | `held` (kein Fehler) | RMM: Bedenkzeit, `data.status` ist `held`, `data.releaseAt` sagt ab wann |
| 422 | `idempotency_mismatch` | Idempotency-Key schon für eine andere Anfrage benutzt |
| 429 | `rate_limited` | zu viele Aufrufe; nach `Retry-After` Sekunden erneut |
| 503 | `permissions_unavailable`, `owner_unknown` | Einstellungen gerade nicht erreichbar, gleich erneut |
| 503 | `upstream_unavailable` | die Dokumentation ist gerade nicht erreichbar |

Standardgrenze: **120 Aufrufe je Minute und Schlüssel** (Kopfzeilen `X-RateLimit-Limit` und
`X-RateLimit-Remaining`), RMM-Handlungen zusätzlich **60 je Minute**. Alle Zeitpunkte sind
ISO 8601 in UTC. Die API ist für Server gedacht; aus einer fremden Webseite im Browser
heraus wird sie abgelehnt.

# Webhooks

Voraussetzung: auf dem Server ist der Schlüssel `TICKETS_WEBHOOK_KEY` gesetzt. Fehlt er, zeigt die
Seite einen Hinweis und bietet „Webhook anlegen“ nicht an.

1. **Webhook anlegen**: Name, Ziel-URL (nur `https://`), Ereignisse ankreuzen.
2. Das **Signatur-Geheimnis** wird einmal angezeigt — beim Empfänger eintragen.
3. **Test senden** (im Zeilenmenü) schickt ein Ereignis `ping`; das Ergebnis steht sofort da und
   im **Zustell-Log**.

**Wem gehört ein Webhook?** Der Person, die ihn angelegt hat — er liefert mit ihren Rechten. Deshalb
kann nur sie ihn **bearbeiten** (Ziel-URL, Ereignisse, interne Notizen, wieder einschalten) und das
**Geheimnis erneuern**. Andere mit dem Recht „Einstellungen verwalten“ sehen fremde Webhooks mit
Host und maskiertem Pfad (z. B. `hooks.example.com/…`) und können sie nur **deaktivieren** oder
**löschen** — jeweils mit Rückfrage. Der Besitzer bekommt dann eine Meldung in der Glocke, und die
Aktion steht im **Verlauf** unter der Webhook-Liste. Die volle Ziel-URL deckt nur der Besitzer mit
dem Auge auf. Auch **Test senden** löst nur der Besitzer aus: die Testzustellung geht an sein Ziel
und trägt sein Geheimnis. Fremde **API-Schlüssel** lassen sich ebenso nicht ändern, nur widerrufen
(Schlüssel kann man grundsätzlich nicht bearbeiten). Widerrufene Schlüssel blendet die Liste
vorgabemäßig aus (Schalter **Widerrufene ausblenden**); ein widerrufener Schlüssel lässt sich mit
**Löschen** (mit Rückfrage) aus der Liste entfernen, seine Aufrufe bleiben im Protokoll.

**Ereignisse aus dem Service Desk** (wie bisher): `ticket.created`, `ticket.updated`,
`ticket.status_changed`, `ticket.commented`, `alert.created`. Gesendet werden nur Tickets, die
**du** sehen darfst; interne Notizen nur, wenn der Schalter „Interne Notizen mitsenden“ an ist.
Jede Zustellung ist ein POST mit JSON:

```
{"id":"…","event":"ticket.status_changed","createdAt":"2026-09-30T10:15:00.000Z",
 "data":{"ticket":{"id":345,"label":"T-1042","status":"geloest", …},"change":{"from":"offen","to":"geloest"}}}
```

## Ereignisse aus allen Werkzeugen (Katalog)

Seit Oktober 2026 kann ein Webhook auch Ereignisse der anderen Werkzeuge abonnieren — der Dialog
zeigt sie nach Werkzeug gruppiert. Sie kommen über den Kundenstamm (das gemeinsame
„Ereignis-Rückgrat“) und tragen im Rumpf statt `ticket` ein `event`:

```
{"id":"…","event":"device.offline","createdAt":"2026-10-01T08:12:00.000Z",
 "data":{"event":{"id":"…","type":"device.offline","title":"Gerät offline","ts":"…",
  "customerId":"<Kunden-uuid>","actor":{"kind":"system","name":"doku"},
  "subject":{"type":"device","id":"41","label":"SRV-01","url":"https://doku…","ref":"…"},
  "data":{"device":"SRV-01","lastSeen":"…"}}}}
```

| Werkzeug | Ereignisse | Recht des Besitzers |
|---|---|---|
| Service Desk | `ticket.closed`, `ticket.sla_at_risk`, `ticket.assigned`, `ticket.csat_answered`, `ticket.recurrence_detected` (wiederkehrende Störung erkannt) | Ticket sichtbar wie in der Liste |
| Dokumentation | `device.offline`, `device.online`, `device.created`, `device.linked`, `alarm.raised`, `alarm.resolved`, `backup.failed`, `backup.ok_again`, `av.threat`, `patch.failed`, `device.health_dropped`, `device.rebooted`, `hardware.changed`, `software.installed`, `software.removed`, `policy.deviation` (neue Grundschutz-Abweichung mit Schwere hoch), `rmm.canary_triggered` (Köderdatei ausgelöst: erste Meldung und Wechsel auf „isoliert“/„gescheitert“; nur Dateiname und Prozess, nie Pfad oder Benutzer), `rmm.signature_rejected` (Signatur abgelehnt — vom Server beim Annehmen oder vom Gerät in „erzwingen“: Gerät, Klasse, wer abgelehnt hat, Befehlstyp; nie Nutzlast oder Schlüssel), `maintenance.started`, `maintenance.ended` (Wartungsfenster beginnt / endet; Serien melden jeden Termin) | RMM ansehen |
| Dokumentation | `command.finished` (Befehl von Hand oder über die API fertig: Gerät, Befehl, Zustand, Exit-Code — nie die Ausgabe), `job.finished` (Joblauf fertig: Zustand und Zähler je Ergebnis) | RMM ansehen |
| Dokumentation | `credential.viewed` (nur wer welche Zugangsdaten aufgedeckt hat, nie der Inhalt) | Passwörter sehen |
| Monitoring | `monitor.failed`, `monitor.recovered`, `backup.heartbeat.missed` | – |
| Kundenstamm | `customer.created`, `customer.updated`, `customer.merged`, `customer.deleted`, `customer.restored`, `customer.purged` | – |
| Kundenstamm | `events.dead_letter` (Ereignisse einer App nicht zustellbar) | Einstellungen verwalten |
| Wissen | `knowledge.created`, `knowledge.updated`, `knowledge.review_due` | Wissen lesen |
| Dateiversand | `share.created`, `share.downloaded` | alle Freigaben sehen |
| Passwörter | `secret.viewed` (Einmal-Geheimnis abgerufen) | alle Links sehen |
| Einstellungen | `user.role_changed` | Einstellungen verwalten |
| Kundenportal | `portal.login`, `portal.request` | Kundenportal verwalten |
| Runbooks | `runbook.started`, `runbook.finished` | Durchläufe ausführen |

**Bisherige Namen bleiben gültig.** `ticket.status_changed`, `ticket.updated` und `alert.created`
haben keinen eigenen Katalogtyp, sie entstehen weiter im Service Desk selbst. `ticket.created`
und `ticket.commented` kommen nur einmal — nie zusätzlich aus dem Rückgrat. Wer „Ticket
geschlossen“ als eigenes Ereignis will, abonniert `ticket.closed`; wer jeden Statuswechsel will,
weiter `ticket.status_changed`.

Ereignisse enthalten nur Kennungen, Zustände und kurze Bezeichnungen — nie Passwörter, Inhalte
von Zugangsdaten oder Ticketbeschreibungen. Dasselbe Ereignis kommt je Webhook höchstens einmal
(`data.event.id`). Ereignisse sind eine Anzeige, kein Prüfprotokoll: verbindlich ist der Verlauf
im jeweiligen Werkzeug.

**Signatur prüfen:** `X-Webhook-Signature` ist `sha256=` plus HMAC-SHA256 über
`<X-Webhook-Timestamp>.<Rumpf>` mit dem Signatur-Geheimnis. Beispiel in Node.js:

```
const expected = "sha256=" + crypto.createHmac("sha256", secret).update(`${req.headers["x-webhook-timestamp"]}.${rawBody}`).digest("hex");
const ok = crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(req.headers["x-webhook-signature"]));
```

Verwirf Zustellungen, deren Zeitstempel älter als fünf Minuten ist, und nutze `X-Webhook-Id`,
um eine Wiederholung zu erkennen.

**Wenn der Empfänger nicht antwortet:** Jede Zustellung wird bis zu siebenmal versucht (nach 1 min,
5 min, 30 min, 2 h, 6 h und 12 h). Scheitern **drei Zustellungen in Folge** endgültig, schaltet sich
der Webhook ab und du bekommst eine Meldung in der Glocke. Nach der Reparatur den Webhook
bearbeiten und **Aktiv** wieder einschalten; gescheiterte Zustellungen lassen sich im Zustell-Log
**erneut senden**. Adressen im internen Netz (Docker, private Netze, localhost) sind gesperrt.

# Demo

Die Demo-Daten enthalten einen Schlüssel „Demo: n8n Ticket-Import“ (ohne gültigen Klartext, er
funktioniert nie) und einen ausgeschalteten Webhook „Demo: neue Tickets an n8n“ auf
`example.invalid`. „Test senden“ scheitert dort absichtlich.
