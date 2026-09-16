# Änderungen am EMHA-Masterplan — Version 0.3 (Umsetzungsstand 2026-09-16)

Dieses Dokument ist der Änderungslog zur `EMHA_MASTERPLAN.md` des Auftraggebers, im Stil von
Kap. 146. Es nennt, **wo die Umsetzung vom Plan abweicht** und warum — nach Kap. 147 markiert,
nicht still entschieden. Alles, was hier nicht steht, ist wie geplant gebaut oder noch offen
(siehe `current-state.md`, Teil B).

## Vereinbarte Abweichungen (vom Auftraggeber freigegeben, 2026-09-16)

| Kap. | Plan | Umsetzung | Grund |
|---|---|---|---|
| 47, 55, 141 | Tabelle `sites`, Spalte `site_id` | `locations`, `location_id` | existierte produktiv mit 4 FK-Beziehungen; die Oberfläche sagt ohnehin „Standort". Nur Benennung. |
| 145 Phase 1 | ein Agent | **1a Collector** (einmaliger Lauf, geplante Aufgaben, Version 1.x) und **1b Agent** (Dienst, Heartbeat, Befehle, Version 2.0) | Der eigentliche Antrieb war das Importproblem; der Collector löste es sofort, der Dienst kam danach. Beides ist dieselbe EXE. |
| 156 | vierstufige Teststrategie | `node:test` für reine Module + API-Negativtests gegen Wegwerf-DB/Wegwerf-Kunden | Ein Techniker, ein Kunde in der Testphase. Die Pflichtfälle aus Kap. 156 (falscher Kunde, falscher Agent, abgelaufenes Token, Replay, fehlendes Recht) sind abgedeckt. |
| 149 | Verzeichnisstruktur `apps/ services/ agent/ …` | **nicht umgesetzt** | 14 Dienste mit eigenen Dockerfiles, Bind-Mounts und Caddy-Bezügen; ein Verschiebe-Commit wäre ~60 Pfadänderungen ohne fachlichen Nutzen. Die Sicherheitsgrenze, die Kap. 149 mit `apps/agent-api` will, ist durch das getrennte Modul `doku/agent-api.js` und den eigenen Caddy-`handle`-Block erreicht. Wiedervorlage, wenn `apps/worker` mehr als zwei Intervalle ist. |
| 150 | Migrationstool | eigener Runner in `server.js` (`schema_migrations` mit SHA-256, unveränderlich, eine Transaktion je Datei) | kein neues Werkzeug für 12 Dateien; der Runner bricht bei nachträglich geänderter Migration hart ab. |

## Konkretisierungen (im Plan offen gelassen, hier entschieden)

| Kap. | Entscheidung |
|---|---|
| 19 | Erste Befehlsstufe = genau **vier** Typen: `RUN_INVENTORY`, `RUN_METRICS`, `RESTART_SERVICE`, `REBOOT`. Kein `COLLECT_LOGS`, `START/STOP_SERVICE`, `SHUTDOWN`, Windows-Update, `UPDATE_AGENT`, `ROTATE_AGENT_CREDENTIAL` — das ist der nächste Plan. Der Agent kennt dieselbe Liste; Unbekanntes wird mit `failed` beantwortet. |
| 28, 78 | Zwei neue Authentik-Gruppen `rmm-operator` und `rmm-admin`; Matrix in `doku/permissions.js`, Tabelle in `docs/betrieb/rechte.md`. `admins` bleibt Superuser. Rechte heißen `rmm.command.<typ>`, `rmm.agent.*`, `rmm.enrollment.manage`, `rmm.versions.edit`, `rmm.flags.edit`, `rmm.checks.edit`, `rmm.alerts.ack`. |
| 54 | „Für dieses Feld künftig automatisch übernehmen" = Tabelle `rmm_sync_field_rules` je Gerät (oder kundenweit). Nur Felder aus `IMPORT_FIELDS`; Passwörter strukturell ausgeschlossen. |
| 56 | Live-Inventar zeigt nur `server`/`collector` des letzten Uploads — **keine Benutzerlisten** (Kap. 163). Die bleiben im Prüfpfad des Eingangskorbs. |
| 101 | Intervalle: Heartbeat 60 s ±25 %, Befehle 20 s ±25 %, Messwerte 300 s ±10 %, Inventar täglich 03:xx (Minute aus dem Rechnernamen). Der Server schickt sie in der Heartbeat-Antwort; der Agent klemmt sie auf 15–600 / 5–300 / 60–3600 s. |
| 103/104 | Queue in Postgres, Zustellung per Poll. Der Agent bekommt `queued` **und** `delivered` erneut und entscheidet über seine lokale Historie (`commands.json`, letzte 1000 IDs). |
| 112 | `session_id` = SHA-256-Präfix der Authentik-UID, nie der Cookie. `source_ip` sieht nur ein Admin (Kap. 163). |
| 113 | append-only per `REVOKE UPDATE, DELETE, TRUNCATE ON audit_log FROM doku` + `GRANT UPDATE (customer_id)` für das `ON DELETE SET NULL`. Fundstück: ohne den Spalten-Grant scheitert **jede** Kundenlöschung, auch als Superuser (Postgres führt FK-Aktionen mit den Rechten des Tabellenbesitzers aus). |
| 128 | Ablauf je Typ: Inventar 24 h, Messwerte 30 min, Dienst-Neustart 30 min, Neustart 10 min. |
| 130 | Limits: Heartbeat 4 KB, Parameter 4 KB, Ergebnis-Ausgabe 16 KB, Messwerte 64 KB, Inventar 8 MB. |
| 131 | Rohwerte 30 Tage, Stundenwerte 365 Tage, Befehle 90 Tage nach Abschluss, geprüfte/verworfene Eingänge 90 Tage, entschiedene Vorschläge 180 Tage, aufgelöste Alerts 365 Tage. **Audit nie.** |
| 153 | Matrix `rmm_agent_versions` (eine Zeile). Leere Matrix ⇒ jede Version gilt als `current` (frisch migrierte Systeme blockieren nichts). |
| 154 | Flags `reboot_command` (Standard **aus**), `service_restart_command` (an), `auto_remediation` (aus, noch ohne Wirkung). Ebenen global/Kunde/Standort/Gerät, spezifischste gewinnt. |
| 158 | `/readyz` = DB-Ping 2 s + alle Migrationen angewendet; `/metrics` nur ohne Authentik-Identität (für status.emha.app). |
| 162 | Massenschaden-Bremse erste Stufe: max. 20 offene `REBOOT` je Kunde; Rate-Limits je Nutzer (Exporte 3/min, Importvorschauen 10/min, Befehle 30/min, Token 10/min). |
| 66–69 | Sieben Check-Typen auf vorhandenen Messwerten (`disk_free_percent`, `cpu_percent`, `mem_percent`, `agent_offline_minutes`, `pending_reboot`, `defender_off`, `firewall_off`). Unbekannt ist nicht kaputt: ohne Messwert kein Fehlschlag. Alert-Zustände open → acknowledged → resolved, plus suppressed mit Frist (Standard 24 h). |
| 63–65 | Gruppen als `{all:[…]}`/`{any:[…]}` über eine Feld-Whitelist; leere Regel matcht **nie** (keine versehentliche Alle-Geräte-Gruppe). Noch **keine** Massenaktion aus einer Gruppe heraus — das braucht Preview/Target-Count/Circuit-Breaker aus Kap. 162 in voller Form. |

## Nicht in diesem Stand (nächster Plan)

Policies und Vererbung (58–62), Remediation und Onboarding-Tasks (71–73), Script Library /
PowerShell / CMD (86–89), Patch Management (90–95), Remote Tools und Remote Desktop (74–86),
Massenaktionen aus Gruppen (65), Agent-Auto-Update-Ausführung (96–98, blockiert durch das
Code-Signing-Zertifikat), Secret-Service-Prozesstrennung (27), Netzsegmentierung (4.2),
Linux-Agent (136), MFA-Step-Up (111, wartet auf die Entscheidung TOTP/WebAuthn), Soft Delete (34),
Off-Site-Backup und Staging (159, 157 — warten auf die Entscheidungen zu Ziel und Host).

## Fundstücke dieser Runde (damit sie nicht noch einmal jemanden kosten)

- BusyBox-`wget` im Alpine-Image kann kein `--method=PUT`; Tests von innen laufen mit `node` (fetch).
- Screenshots über die Chrome-Fernsteuerung frieren gelegentlich ein; `get_page_text` und `find` bleiben zuverlässig.
- Der Collector 1.x pollt keine Befehle: ein aus der Oberfläche erteilter Befehl an einen 1.x-Agenten wartet bis zum Ablauf. Die Oberfläche zeigt Dienst-Befehle deshalb nur für `service_mode`-Agenten.
- `System.ServiceProcess.ServiceController` liefert `ServiceBase` mit — kein `Microsoft.Extensions.Hosting` nötig; hält die EXE bei 17 MB.
