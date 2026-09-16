# Sicherheitsaudit 2026-09-16

Vollständige Prüfung des Stacks in vier getrennten Durchgängen (doku/RMM-Kern, Perimeter und
Plattform, die zehn übrigen Anwendungen, Abhängigkeiten und Windows-Agent), anschließend
Behebung. Alle Befunde unten sind **behoben und nachgeprüft**, sofern nicht ausdrücklich als
offen markiert.

Die Prüfung lief gegen das laufende Produktivsystem, ausschließlich lesend; die Behebung danach
mit Tests und Ende-zu-Ende-Nachweis je Befund.

## Kurzfassung

Der Anwendungscode hat sich gut gehalten: keine SQL-Injection (alle dynamischen Tabellen- und
Spaltennamen stammen aus fest verdrahteten Registern), keine Kommando-Injection (überall
`execFile` mit Argument-Array, nirgends eine Shell), kein XSS, keine umgehbare SSRF-Sperre, kein
Path-Traversal, keine Header-Fälschung, kein Cross-Agent-Zugriff, `npm audit` sauber in allen elf
Anwendungen, keine Secrets in der Git-Historie oder in Logs.

Die schweren Befunde lagen drumherum: an der SSH-Konfiguration des Hosts, an der Ausgabe der
RMM-Enrollment-Token, an der Vertrauensgrenze zwischen den Containern und an einer
Fehlerbehandlung, die im Ernstfall Kundenpasswörter überschrieben hätte.

## Behobene Befunde

### Host und Perimeter

| | Befund | Behebung |
|---|---|---|
| KRITISCH | Root war per **Passwort aus dem Internet** erreichbar. `/etc/ssh/sshd_config.d/50-cloud-init.conf` überstimmte mit `PasswordAuthentication yes` die Distributionsvorgabe in `60-cloudimg-settings.conf` (sshd nimmt den ersten Treffer, `50-` sortiert vor `60-`). 15.197 Fehlversuche in 24 h, davon 3.497 gegen root, kein fail2ban. | `PasswordAuthentication no`, `PermitRootLogin prohibit-password`, fail2ban mit steigenden Sperrzeiten (1 h → 7 d). Nachweis: neue Verbindung mit Schlüssel geht, Passwortversuch bekommt `Permission denied (publickey)`. Keine Kompromittierung feststellbar — alle erfolgreichen Anmeldungen der letzten 7 Tage stammen von der eigenen Leitung. |
| MITTEL | Der Perimeter schrieb **kein Zugriffsprotokoll**. Nach einem Vorfall wäre nichts zu rekonstruieren gewesen. | JSON-Zugriffsprotokoll für alle 15 Site-Blöcke in ein eigenes Volume `caddy_logs`, rollierend (20 MiB × 10, 30 Tage). Cookies, `Authorization` und `X-Internal-Auth` werden gefiltert, `?_gk=` ersetzt. Tokens im Pfad bleiben bewusst stehen — ohne sie wäre das Protokoll für die öffentlichen Pfade wertlos; die Datei ist dafür nur für root erreichbar. |
| MITTEL | Der **Staging-Block** war der einzige Caddy-Block ohne `strip_client_identity` — eingehende `X-Authentik-*` wurden unverändert durchgereicht. Nicht ausnutzbar, weil die zweite Instanz nachher strippt, aber deren Caddyfile wird von einem Skript erzeugt. | `strip_client_identity` und `security_headers` an der Kante ergänzt. |
| NIEDRIG | `www.emha.app` lieferte die Weiterleitung ohne Sicherheitsheader, als einziger Host ohne HSTS. | `security_headers` ergänzt. |
| NIEDRIG | `auth.emha.app` sendete `X-Frame-Options`, `X-Content-Type-Options` und `Referrer-Policy` **doppelt** (einmal Caddy, einmal Authentik). Bei doppelter Referrer-Policy ist das Ergebnis nicht vorhersagbar. | Neuer Snippet `security_headers_hsts_only`. Authentiks eigene Werte sind strenger (`DENY` statt `SAMEORIGIN`, `same-origin` statt `strict-origin-when-cross-origin`) und bleiben allein stehen; HSTS bringt Authentik hinter dem Proxy nicht mit und kommt weiter von Caddy. |
| NIEDRIG | Jede App-Rolle durfte sich mit **jeder fremden App-Datenbank** verbinden (`CONNECT` war nie von `PUBLIC` entzogen). Inhalte blieben verwehrt, Katalogdaten lagen offen. | `REVOKE CONNECT … FROM PUBLIC` für alle App-Datenbanken, `GRANT` nur an die jeweils eigene Rolle. Per `has_database_privilege` als saubere Diagonale nachgewiesen. Backups laufen weiter (Superuser umgeht ACLs). |
| NIEDRIG | Die CSP war als „report-only" kommentiert, wurde aber durchgesetzt. | Kommentar korrigiert. Die Richtlinie selbst unverändert — `style-src 'unsafe-inline'` durch Hashes zu ersetzen gehört in einen eigenen Durchgang. |
| NIEDRIG | Datenbank-Dumps in den Backups auf 644, Backup-Ordner seit dem 14.09. auf 755. | `umask 077` in `scripts/backup.sh` — und zusätzlich **im Container**, denn das umask der Host-Shell wirkt nicht auf Dateien, die ein Containerprozess anlegt (genau daran hingen die zehn Volume-Archive). Bestehende Backups nachgezogen. |

### doku und der RMM-Kern

| | Befund | Behebung |
|---|---|---|
| KRITISCH | **Enrollment-Token ohne Rechteprüfung lesbar.** Fünf Leserouten (`/api/enrollment-profiles/:id/{msi,package,script}`, `/api/{customers,locations}/:id/agent-msi`) prüften kein Recht; die globale Schreibsperre greift bei GET nicht. Ein Konto mit `doku-readonly` bekam eine MSI mit eingesetztem Klartext-Token — `/script` lieferte ihn wörtlich. `/msi` schrieb als einzige der drei nicht einmal einen Verlaufseintrag. | Alle token-materialisierenden Routen hinter `rmm.enrollment.manage`, die reine Liste hinter `rmm.view`, fehlender Audit-Eintrag ergänzt. Bewusst nicht `isAdminReq`: ein `rmm-admin` ohne die Gruppe `admins` könnte sonst Token ausstellen, aber nicht herunterladen. |
| KRITISCH | `tokenForLocation()` prüfte `isAdmin` **nur beim Anlegen** — ein bereits vorhandenes Profil wurde vorher zurückgegeben. Der Schutz griff also nur beim allerersten Aufruf. | Prüfung an den Anfang der Funktion gezogen. |
| HOCH | **`INTERNAL_SECRET` allein genügte für alle Datenrouten.** `go` und `status` besitzen Dokus Secret (sie brauchen die Kundenliste bzw. `/metrics`); Dokus API akzeptierte es ohne jede `X-Authentik-*`-Identität. Aus dem `go`-Container heraus: alle 126 Geräte, Standorte, Verbindungen, Enrollment-Profile und `export-all` — ohne Login, unter Umgehung der gesamten Rechte-Matrix. | Anfragen ohne Identität erreichen nur noch `GET /metrics`, `GET /api/customers` und `/api/agent/v1/*`. Die Allowlist ist eine feste Aufzählung, kein Präfix. Ohne neue Umgebungsvariable. |
| HOCH | **Agentenübernahme durch Wiederanmeldung.** Eine Wiederanmeldung auf eine bereits registrierte `machine_guid` tauschte den `credential_hash` ohne Nachweis des alten Credentials und setzte `status='active', revoked_at=NULL`. Die nötige GUID lieferte `/api/customers/:id/agents` an jeden Angemeldeten. | Dreiteilig: eine Sperre (`revoked`/`disabled`) wird durch Enrollment **nie** aufgehoben (403, Verlaufseintrag); trifft die Identität einen lebenden Agenten (`active`, jünger als 24 h) oder einen in Quarantäne, wandert die Anmeldung in `rmm_agent_reenrollments` und wartet auf Freigabe (Migration 013, neue Oberfläche, Recht `rmm.agent.link`); jeder Credential-Tausch bekommt einen eigenen Verlaufseintrag. Der anfragende Rechner erhält sein Credential sofort (202), es ist nur bis zur Freigabe wirkungslos — ein echter Neuinstall braucht damit keinen zweiten Gang zur Maschine. |
| HOCH | **Stiller, unwiederbringlicher Verlust von Kundenpasswörtern.** `decryptField` gab bei jedem Fehler die Zeichenkette `"(nicht entschlüsselbar)"` zurück, die Oberfläche setzte sie als `value` in ein normales Eingabefeld, und der PATCH verschlüsselte sie bedingungslos neu. Falscher Schlüssel (Restore einer alten `.env`, Rotation ohne Eintrag in `DOKU_ENCRYPTION_KEYS_RETIRED`) → der nächste Speichervorgang ersetzt das echte Chiffrat durch eine Verschlüsselung des Platzhaltertextes. Auch mit dem richtigen Schlüssel ist das Passwort dann weg, und der Verlauf zeigt ein gewöhnliches „geändert". | Sentinel mit U+FFFD statt eines Satzes, der wie ein Wert aussieht; die Ablehnung (409) sitzt in `encryptField()` selbst und deckt damit jeden heutigen und künftigen Schreibpfad ab; einmalige laute Logzeile beim ersten Fehlschlag; Selbsttest beim Start, der auch den heimtückischen Fall findet (gültiger, aber falscher Schlüssel) und `/readyz` auf `false` setzt. Der AAD-lose Rückfall für Altwerte bleibt erhalten. |
| MITTEL | **Geräteidentität an jeden Angemeldeten.** `machine_guid`, `smbios_uuid`, `serial` ohne Rechteprüfung — die halbe Miete für die Übernahme oben. | Nur noch für Inhaber von `rmm.agent.link`. Die Oberfläche rendert diese Felder nirgends, funktioniert also unverändert. |
| MITTEL | **Ein Agent konnte den Aufräumjob dauerhaft lahmlegen.** `disks` wurde ungeprüft als JSON gespeichert, `retention.js` castete daraus hart nach `real`. Ein `"freeGb":"pwn"` bringt `AGGREGATE_HOURLY` zum Werfen — die erste Anweisung des Jobs, danach laufen auch die sechs Lösch-Anweisungen und das endgültige Löschen vorgemerkter Kunden nicht mehr. | Drei Schichten: Normalisierung beim Eingang, `jsonb_typeof`-Wächter für Altzeilen, und jede Anweisung des Jobs einzeln gekapselt mit `ROLLBACK`. |
| MITTEL | **`port_count` unbegrenzt.** Ein Request mit 50 Mio. Ports hält eine der zehn Poolverbindungen stundenlang und füllt `ports` mit Millionen Zeilen. | Grenzen 512 / 64 (dieselben, die der Assistenten-Validator längst benutzt), auch auf `POST /api/device-templates` — sonst wäre die Grenze über den Umweg Vorlage umgehbar. Die Schleife ist durch `INSERT … SELECT generate_series(…)` ersetzt. |
| NIEDRIG | `POST /api/agents/:id/create-device` prüfte nur `canWrite` und umging damit `rmm.agent.link`, das die Schwesterroute `/link` verlangt. Beide setzen dasselbe Feld. | Recht ergänzt, ebenso bei `POST /api/suggestions/:id/decide` (dort eröffnet `accept_always` einen stehenden Schreibkanal für eine Maschine). `POST /api/inventory-uploads/:id/status` bewusst nicht — die Route übernimmt nichts, sie hakt einen Eingang ab. |
| NIEDRIG | `/api/agent/v1/enroll` zählte nur pro Token-Hash; jeder geratene Token bekam einen eigenen Eimer. | Zusätzlicher herkunftsbasierter Eimer (120/min) vor dem Tokeneimer — großzügig, weil hinter Kunden-NAT alle Geräte eines Standorts dieselbe Adresse haben. |

### Die übrigen Anwendungen

| | Befund | Behebung |
|---|---|---|
| MITTEL | **share: Dateityp-Filter mit angehängtem Punkt umgehbar.** `evil.hta.` ergab eine leere Endung, `x.zip.` verlor zusätzlich die ZIP-Inhaltsprüfung. Betraf den anonym erreichbaren Datei-Anfrage-Pfad. | Gemeinsame `normalizeFilename()` für Anzeigename und Endungsprüfung: abschließende Punkte und Leerzeichen, unsichtbare Zeichen und Bidi-Overrides raus. Zusätzlich gefunden und geschlossen: Windows-Alternate-Data-Streams (`evil.exe:harmlos.pdf`). |
| MITTEL | **go: die vier öffentlichen GET-Träger waren ungedrosselt** und schrieben je Aufruf einen Datensatz samt GeoIP/ASN-Auswertung. 80 Anfragen, kein einziges 429. | Harte Grenze (300/min/IP) für `/px`, `/i`, `/f`; für den Kurzcode-Catch-All bewusst eine **weiche** Bremse, die nie ablehnt, sondern oberhalb der Grenze nur die teure Protokollierung auslässt — ein echter Kundenklick darf nicht an der Bremse scheitern. Dazu eine Entprellung für `/px` je (Token, IP, Minute). |
| MITTEL | **Das Assistenten-Widget zeigte zur Bestätigung die Beschreibung des Modells, feuerte aber dessen Aktion.** Methode und Pfad sah der Mensch nie. | Karte zeigt jetzt `METHODE /pfad` und die Parameter (Geheimnisse maskiert); davor eine clientseitige Freigabeliste, die nur die tatsächlich vorgesehenen Aktionen und nur relative Pfade zulässt. Passt nichts, entsteht gar kein Bestätigen-Knopf. |
| NIEDRIG | **Vier Dienste ohne Absturz-Netz** (nicht zwei, wie zunächst angenommen: auch `share` und `pass`), und **keiner der zehn** hatte eine zentrale Fehler-Middleware — `pass` lieferte bei kaputtem JSON einen Stacktrace mit Dateipfaden nach außen. | In allen zehn Diensten: Umhüllung der Routenregistrierung (ohne die bringt die Middleware in Express 4 nichts), zentrale Fehlerbehandlung, die nie `err.message` herausgibt, und das fehlende `unhandledRejection`-Netz. In `pass` mit Tests belegt, dass die Umhüllung die Unterbrechungsfreiheit von `reveal()` nicht antastet — daran hängt die Einmaligkeit eines Geheimnisses. |
| NIEDRIG | **authbrand zeigte einen frei aus der URL wählbaren Ziel-Hostnamen** auf der echten Anmeldeseite — eine Phishing-Vorlage auf gültigem TLS. | Angezeigt wird der Host nur noch bei `emha.app` oder `*.emha.app`, sonst der Standardtext. Staging funktioniert weiter. |
| NIEDRIG | **share: Logo und QR-Code** wurden auch nach Ablauf, Sperre und Passwortsperre ausgeliefert und `serveLogo` hatte als einzige öffentliche Route gar keine Bremse. | `isPubliclyServable()` wie überall sonst, plus Limiter. |
| NIEDRIG | **go: `/api/hits/:token/gps`** ohne Zeitfenster und ohne Prüfung auf GPS-Modus, während die Geschwisterrouten beides haben. Der Treffer-Token reist als `?_gk=` an die Ziel-URL mit. | Gleiches Ein-Stunden-Fenster, Prüfung auf `capture_mode='gps'`, und eine Konversion je Treffer und Label. |
| NIEDRIG | **know: kein Ratenlimit auf dem Assistenten**, während doku 15/min hat. | Übernommen, dazu `/api/structure` (15/min) und `/api/import` (10/min, der teuerste Modellaufruf der App). |
| NIEDRIG | **know: Freigabelinks ohne Eigentümerprüfung** — jeder Angemeldete konnte für jeden Eintrag einen dauerhaft öffentlichen Link erzeugen, auch für einen anderen Kunden zugeordneten. | Ersteller-oder-Admin beim Erzeugen. Widerrufen bleibt für alle offen — das nimmt nur Zugriff weg. |
| NIEDRIG | share: Staff-Chunk-Routen ohne Besitzprüfung; speak: Stimmen-Whitelist über nackten Objektzugriff (`constructor` traf `Object.prototype`); labels: Ghostscript ohne Zeitlimit; convert: OCR-Seitengrenze griff erst nach dem vollständigen Rastern. | Alle vier behoben. |

## Ausdrücklich geprüft und in Ordnung

Mandantentrennung der Agenten (Kunde und Standort kommen ausnahmslos aus dem authentifizierten
Datensatz, nie aus dem Body), kein Cross-Agent-Zugriff, Befehlsausführung des Agenten (Allowlist
mit vier Einträgen, kein Shell-Pfad, Dienstname regex-geprüft, Intervalle geklammert, Befehls-IDs
vor der Ausführung persistiert) — **ein kompromittierter Server kommt darüber nicht zu beliebiger
Codeausführung auf Kundenrechnern**. Feldverschlüsselung (AES-256-GCM, IV je Wert, AAD-Bindung an
Tabelle/Feld/Kunde, Key-ID-Präfix), Audit-Log in der Datenbank tatsächlich append-only,
SSRF-Absicherung in lookup und status (Auflösung und Verbindung auf dieselbe IP, damit
DNS-Rebinding strukturell geschlossen), Kryptographie in pass, Markdown-Renderer in know,
Header-Fälschung, Reihenfolge aller `handle`-Blöcke, offene Ports (nur 22/80/443), Netztrennung
Prod/Staging, kein Docker-Socket in einem Container, alle Node-Apps als `node`, `npm audit` in
allen elf Anwendungen, Git-Historie und Logs frei von Secrets.

## Offen

1. **Off-Site-Backup.** Alle Kopien liegen weiter auf demselben VPS. Bei Totalverlust sind
   Datenbanken, Uploads **und** `DOKU_ENCRYPTION_KEY` in einem Zug weg — ohne den Schlüssel sind
   auch wiederhergestellte Datenbankinhalte unbrauchbar. Siehe [betrieb/backup.md](betrieb/backup.md).
2. **Code-Signing des Agenten.** Blockiert das Auto-Update (`AgentService` meldet neue Versionen,
   installiert sie ausdrücklich nicht) und lässt SmartScreen bei jeder MSI warnen. Erschwerend:
   `buildTokenizedMsi` patcht den Token **nach** dem Bau in die Datei — eine Signatur darüber wäre
   danach ungültig. Der Weg dahin ist, den Token zur Installationszeit zu übergeben (Transform-Datei
   neben der signierten MSI) statt ihn einzupatchen.
3. **Authentik-Blueprints auf `:ro`.** In `docker-compose.yml` eingetragen, greift beim nächsten
   Neustart der beiden Authentik-Container.
4. **Enrollment-Profile 15 und 16** haben weiterhin keinen Ablauf (neu erzeugte bekommen 30 Tage).
   Die Oberfläche zeigt dafür jetzt ein Warnabzeichen. Wer sie befristen oder widerrufen will, muss
   gleichzeitig die MSI auf der Kundenfreigabe ersetzen — sonst scheitert ein laufender Rollout.
5. **Agent ohne Certificate Pinning** und ohne `https`-Zwang in der Serveradresse. In Kundennetzen
   mit TLS-aufbrechendem Proxy sieht die Gegenstelle das Bearer-Credential.
6. **Enrollment-Token auf der `msiexec`-Kommandozeile**, nicht als `MsiHiddenProperties` markiert;
   und weil `RunSetup` auf `Return="ignore"` steht, bleibt er nach einer fehlgeschlagenen
   Erstregistrierung im Klartext in einem für jeden Benutzer lesbaren Registry-Schlüssel stehen.
7. **`audit_log` gehört der Rolle `doku` selbst.** Der Append-only-Schutz hält gegen Versehen und
   gegen SQL-Injection mit reinem DML, nicht gegen eine vollständig übernommene App — ein
   Eigentümer kann sich entzogene Rechte zurückgeben. Sauber wäre eine eigene Rolle als Eigentümer.
8. **`style-src 'unsafe-inline'`** in der CSP. `script-src` ist sauber, die Richtlinie greift also
   gegen eingeschleustes `<script>`; CSS-basierte Angriffe bleiben möglich.
9. **Node 20** ist laut offiziellem Zeitplan seit Ende April 2026 aus der Wartung; alle Container
   melden `v20.20.2`. Umstieg auf Node 22 einplanen.
10. **In `pass`** sehen „falsche Passphrase" (401) und „Geheimnis existiert nicht" (410) von außen
    unterschiedlich aus. Bewusst so gelassen: die Landeseite zeigt die Existenz ohnehin, die ID ist
    192 Bit und nicht aufzählbar, und wer sich vertippt, bekäme sonst „Link ist tot".
