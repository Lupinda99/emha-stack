# Backup und Wiederherstellung

Stand 2026-09-16. Masterplan Kap. 159.

## Was gesichert wird

Maßgeblich ist **`scripts/backup-scope.sh`** — eine Datei, aus der sowohl das Sichern als auch die
Prüfung liest. Was dort nicht steht, wird nicht gesichert; und was im laufenden System existiert,
aber dort fehlt, lässt `scripts/ci.sh` bei jedem Push rot werden.

| | Inhalt | Datei im Backup |
|---|---|---|
| Datenbanken | authentik, doku, know, go, profile (je `pg_dump`) | `<name>.sql.gz` |
| Cluster-Globals | Login-Rollen samt Passwort-Hashes | `globals.sql.gz` (0600) |
| Volumes | authentik_media, know_uploads, speak_library, share_files, doku_uploads, go_uploads, pass_data, labels_data, status_data, lookup_data | `<name>.tar.gz` |
| Stack selbst | `/opt/stack` inkl. `.env`, `.git`, `agent/dist` | `stack-config.tar.gz` (0600) |

Bewusst **nicht** gesichert, jeweils mit Begründung in `backup-scope.sh`: `pg_data` (durch die
Dumps abgedeckt), `caddy_data`/`caddy_config` (Zertifikate werden neu ausgestellt),
`authentik_certs`/`authentik_templates` (leer), `redis_data` (reiner Cache). Ebenfalls draußen:
`node_modules` und `agent/**/{bin,obj}` — reproduzierbar, und sie hatten das Archiv von 35 MB auf
136 MB aufgebläht.

`.env` ist der wichtigste Teil des ganzen Backups: ohne `DOKU_ENCRYPTION_KEY` ist jedes
verschlüsselte Kundenpasswort in doku dauerhaft unlesbar, auch bei perfekt wiederhergestellter
Datenbank. Dasselbe gilt für `SETTINGS_ENCRYPTION_KEY` (Mail-Konnektor und weitere Geheimnisse in
settings). Nach einer Rotation den alten Schlüssel mindestens so lange in
`SETTINGS_ENCRYPTION_KEYS_RETIRED` lassen, wie Sicherungen aufbewahrt werden, siehe
[schluesselrotation.md](schluesselrotation.md).

## Wann, wohin, wie lange

- **Täglich 03:15** per Cron: `/opt/stack/scripts/backup.sh`, Protokoll `/var/log/stack-backup.log`.
- Ziel: `/opt/backups/<JJJJMMTT-HHMMSS>/`, aktuell rund 61 MB pro Nacht.
- **14 Tage** Aufbewahrung. Gelöscht werden nur die Zeitstempel-Ordner — von Hand angelegte
  Sicherungen (`pre-migration-…`, `authentik-pre-…`) bleiben liegen.
- **Monatlich am 1. um 04:00**: `scripts/backup-restore-test.sh`, Protokoll
  `/var/log/stack-restore-test.log`. Schlägt der Regellauf fehl, meldet er das an den
  Heartbeat-Monitor „Tägliches Backup“ in status (rot bis zum nächsten gelungenen Nachtbackup).
- **Sonntags 03:35** (seit 2026-12-02): `scripts/images-auffrischen.sh` zieht die gepinnten
  Fremd-Images unter demselben Tag neu, baut alle eigenen Images mit frischem Basis-Image und
  tauscht nur Container, deren Image sich geändert hat (Protokoll `/var/log/stack-images.log`).
  Scheitert Ziehen oder Bauen, bleibt alles unverändert. Jedes eigene Image spielt dabei die
  Sicherheitsupdates seines Unterbaus selbst ein (`apk upgrade` bzw. `apt-get upgrade` gleich nach
  `FROM`); das Bau-Argument `OS_REFRESH` (Kalenderwoche) sorgt dafür, dass diese Schicht jede Woche
  neu entsteht — auch `update.sh` setzt es, damit ein Ausrollen unter der Woche nicht auf einen
  älteren Stand zurückfällt.
- **Sonntags 04:20** (seit 2026-12-03): `scripts/image-scan.sh`, die **Image-Prüfung**, Protokoll
  `/var/log/stack-image-scan.log`. Liest aus jedem laufenden Container die Paketstände (apk, dpkg,
  `package-lock.json`) und fragt die öffentliche Datenbank [OSV](https://osv.dev), wofür es eine
  korrigierte Version gibt. Kein fremder Scanner auf dem Server: `scripts/image-scan.js` läuft in
  einem Wegwerf-Container aus dem eigenen Basis-Image, nach außen gehen nur Paketnamen und
  Versionen. Das Ergebnis geht an den gesperrten Heartbeat-Monitor „Image-Prüfung“ in status:
  gestört, sobald eine Korrektur in einem eigenen Image länger als 14 Tage offen ist
  (`IMAGE_SCAN_FRIST_TAGE`; npm nur Stufe HIGH/CRITICAL) oder in einem Hersteller-Image (caddy,
  postgres, authentik — nur per Versionssprung in `docker-compose.yml` zu beheben) länger als
  45 Tage (`IMAGE_SCAN_FRIST_FREMD_TAGE`); überfällig, wenn die Meldung 8 Tage ausbleibt. Handlauf
  jederzeit: `/opt/stack/scripts/image-scan.sh` (ändert nur den Merkzettel
  `/var/lib/emha-image-scan/state.json` und das Monitor-Signal). Einträge ohne verfügbare
  Korrektur zählt der Bericht nur, er meldet sie nicht.
- **Sonntags 05:00** (seit 2026-11-13): `scripts/docker-aufraeumen.sh` löscht Docker-Build-Cache
  älter als 7 Tage und unbenutzte Images älter als 14 Tage, Protokoll `/var/log/stack-docker-prune.log`.
  Volumes bleiben unangetastet.

### Überwachung: Heartbeat „Tägliches Backup“ (seit 2026-10-05)

status legt beim Start den gesperrten Heartbeat-Monitor „Tägliches Backup“ an (Intervall 24 h plus
4 h Frist). Bis 2026-10-05 pingte ihn nichts — er stand seit dem 16.09. auf „überfällig“. Jetzt meldet
`scripts/backup.sh` selbst, **ohne Token im Skript**:

- Am Ende (nach der Fertig-Marke `.complete`) ein Erfolgssignal, mit Ordnername und Größe als
  Meldung.
- Bei jedem vorzeitigen Abbruch (`set -e`, Fehler in einer Pipe, Signal) meldet eine EXIT-Falle
  einen **Fehlschlag**: der Monitor wird sofort rot („Fehlschlag gemeldet … Exit n“), ohne die
  28 Stunden abzuwarten. Das nächste erfolgreiche Backup setzt ihn zurück.
- Der Weg: `docker compose exec -T status node bin/heartbeat.js --monitor "Tägliches Backup" [--fail]
  [--message …]`. `status/bin/heartbeat.js` liegt im Image und benutzt denselben Codepfad wie der
  öffentliche Empfänger `/h/<token>` (`status/lib/heartbeat.js`, `recordBeat`). Die Funktionen
  stehen in `scripts/backup-heartbeat.sh` (von `backup.sh` eingebunden).
- **Best effort:** ist status nicht erreichbar, läuft der Container nicht oder hängt `docker`
  (Zeitlimit 30 s), steht eine WARNUNG im Protokoll — das Backup scheitert daran nie.
- Handprobe (auf dem Server, ändert nichts außer dem Signal): `cd /opt/stack && docker compose exec -T
  status node bin/heartbeat.js --monitor "Tägliches Backup" --message "Handprobe"` → Ausgabe `OK —
  Signal … gespeichert`; unter *status → Monitore* steht „letztes Signal gerade eben“.

Auch der öffentliche Empfänger kennt den Fehlschlag jetzt: `/h/<token>?fail=1&msg=…`.

Die Off-Site-Abholung braucht keinen zweiten Monitor von `backup-offsite.sh` aus: den pingt der
Windows-Abholer nach bestätigter Abholung, und `backup.sh` schreibt die WARNUNG ins Protokoll (siehe
unten).

### Off-Site (seit 2026-09-26)

Ein Rechner außerhalb des VPS holt das jüngste Nachtbackup ab (Pull) — anfangs der Windows-PC des
Betreibers; später besser zusätzlich eine Storage Box mit Snapshots oder ein zweiter Server.
Ablauf und Regeln stehen im Kopf von `scripts/backup-offsite.sh`, kurz:

- Der VPS verschlüsselt mit einem **öffentlichen** GPG-Schlüssel (`/opt/backups/.offsite/recipient.asc`).
  Privater Schlüssel und Passphrase liegen nur beim Betreiber (Passwortmanager + Offline-Kopie) —
  weder der VPS noch der Abholrechner können die Kopie allein entschlüsseln.
- Der Abholschlüssel steht in `/root/.ssh/authorized_keys` mit `restrict,command="…/backup-offsite.sh"`:
  er kann nur `prepare`, `get <name>` und `confirm <name> <sha256>`, keine Shell.
- Der VPS kann abgeholte Kopien weder löschen noch ändern (Schutz gegen Ransomware/Übernahme).
- Überwachung: der Abholer pingt nach bestätigter Abholung einen Heartbeat-Monitor in status;
  `backup.sh` schreibt zusätzlich eine WARNUNG ins Protokoll, wenn die letzte bestätigte Abholung
  (`/opt/backups/.offsite/last-confirmed`) älter als 3 Tage ist.

Windows-Abholer: `%USERPROFILE%\emha-backups\pull-backup.ps1`, geplante Aufgabe
„emha Offsite-Backup" (täglich und bei Anmeldung, holt nach, wenn der PC aus war), 30 Tage
Aufbewahrung, Protokoll `pull.log` daneben.

Wiederherstellen aus der Off-Site-Kopie (auf einem Rechner mit dem privaten Schlüssel):

```bash
gpg --import emha-offsite-private.asc               # einmalig, fragt nach der Passphrase
gpg --decrypt 20260926-031501.tar.gpg | tar -xf -   # ergibt den Ordner wie unter /opt/backups
```

Danach weiter wie unten („Wiederherstellung: kompletter Server").

## RPO und RTO

| | Wert | Begründung |
|---|---|---|
| RPO (maximaler Datenverlust) | **24 h** | tägliches Backup um 03:15 |
| RTO (Zeit bis wieder online) | **2 h** | Schritte unten, gemessen an einem Neuaufbau ohne Überraschungen |

## Wiederherstellung: einzelne Datenbank

```bash
cd /opt/stack
BACKUP=/opt/backups/20260916-031501          # gewünschten Stand wählen
set -a; source .env; set +a
docker compose stop doku                      # App anhalten, sonst schreibt sie dazwischen
docker exec -i -e PGPASSWORD="$PG_PASS" stack-postgresql-1 psql -U authentik -d postgres \
  -c "DROP DATABASE doku" -c "CREATE DATABASE doku OWNER doku"
gunzip -c "$BACKUP/doku.sql.gz" | docker exec -i -e PGPASSWORD="$PG_PASS" stack-postgresql-1 \
  psql -U authentik -d doku -v ON_ERROR_STOP=1
docker compose start doku
```

## Wiederherstellung: einzelnes Volume

```bash
BACKUP=/opt/backups/20260916-031501
docker compose stop status
docker run --rm -v stack_status_data:/ziel -v "$BACKUP:/backup:ro" alpine \
  sh -c 'rm -rf /ziel/* && tar xzf /backup/status_data.tar.gz -C /ziel'
docker compose start status
```

## Wiederherstellung: kompletter Server

1. **Neuen Server aufsetzen** (Debian 12), Docker Engine + Compose-Plugin installieren.
2. **Backup dorthin bringen** — solange es kein Off-Site-Ziel gibt, geht das nur, wenn der alte
   Server noch erreichbar ist. Genau das ist die Lücke oben.
3. **Stack auspacken** (enthält Quellcode, `docker-compose.yml`, Caddyfile, `.env`, `.git`):
   ```bash
   tar xzf stack-config.tar.gz -C /
   cd /opt/stack
   ```
4. **Nur Postgres starten**, damit die Apps nicht gegen leere Datenbanken laufen:
   ```bash
   docker compose up -d postgresql
   docker compose exec postgresql pg_isready -U authentik      # warten bis "accepting connections"
   ```
5. **Zuerst die Rollen**, sonst scheitert jeder Dump an `OWNER TO doku`:
   ```bash
   set -a; source .env; set +a
   gunzip -c globals.sql.gz | docker exec -i -e PGPASSWORD="$PG_PASS" stack-postgresql-1 \
     psql -U authentik -d postgres
   ```
6. **Datenbanken anlegen und einspielen**:
   ```bash
   for db in authentik doku know go profile; do
     docker exec -i -e PGPASSWORD="$PG_PASS" stack-postgresql-1 psql -U authentik -d postgres \
       -c "CREATE DATABASE $db OWNER $db" || true
     gunzip -c "$db.sql.gz" | docker exec -i -e PGPASSWORD="$PG_PASS" stack-postgresql-1 \
       psql -U authentik -d "$db" -v ON_ERROR_STOP=1 -q
   done
   ```
   (`authentik` gehört der Rolle `authentik`, die Schritt 5 mitbringt.)
7. **Volumes zurückspielen**:
   ```bash
   for vol in authentik_media know_uploads speak_library share_files doku_uploads go_uploads \
              pass_data labels_data status_data lookup_data; do
     docker volume create "stack_$vol"
     docker run --rm -v "stack_$vol:/ziel" -v "$PWD:/backup:ro" alpine \
       tar xzf "/backup/$vol.tar.gz" -C /ziel
   done
   ```
8. **DNS umziehen** — erst jetzt, sonst holt Caddy Zertifikate für einen Server ohne Daten.
9. **Stack hochfahren**: `docker compose up -d`, danach `docker compose ps` (alle healthy).
10. **Prüfen**: `scripts/backup-restore-test.sh` gegen dasselbe Backup, `curl -I https://emha.app`,
    Anmeldung über Authentik, in doku einen Kunden öffnen, in pass ein Geheimnis anlegen.
11. **Agent**: `cd agent && ./build.sh`, falls `agent/dist` neu gebaut werden muss. Die Agenten auf
    den Kundenrechnern melden sich von selbst wieder, sobald der DNS-Name wieder antwortet — ihre
    Zugangsdaten liegen lokal per DPAPI, nicht auf dem Server. **Ausnahme:** wer sein Credential
    nach dem Backup rotiert hat (alle 30 Tage), wird abgewiesen. doku hält nach dem Start
    Offline-Alarme zurück; die Betroffenen holt [wiederanlauf.md](wiederanlauf.md) über MeshCentral
    zurück. Dort auch: nach dem Backup ausgesprochene Sperren wiederholen.

## Der Restore-Test

`scripts/backup-restore-test.sh` (monatlich per Cron, jederzeit von Hand aufrufbar) prüft vier Dinge:

1. **Umfang** — jede Datenbank und jedes Volume im laufenden System ist gesichert oder begründet
   ausgenommen (`scripts/backup-scope-check.sh`, läuft auch in der CI).
2. **Lesbarkeit** — jedes Archiv lässt sich entpacken, `globals.sql.gz` enthält alle Login-Rollen,
   `stack-config.tar.gz` enthält `.env`.
3. **Echter Restore** — jeder Dump wird in eine Wegwerf-Datenbank `restoretest_<name>` eingespielt,
   Zeilen werden exakt gezählt und mit dem laufenden Betrieb verglichen; danach wird sie gelöscht
   (auch bei Abbruch, per `trap`).
4. **Stichproben** — `customers`, `general_devices` und `schema_migrations` sind gefüllt, und ein
   Passwortfeld liegt weiterhin als Chiffrat `v<n>:<base64>` vor und nicht im Klartext.

Ein Lauf dauert rund 12 Sekunden und fasst die Produktivdatenbanken nicht an.

## Was dieses Vorgehen schon gefunden hat

- **16.09.2026** — `pass_data`, `labels_data`, `status_data` und `lookup_data` waren nie gesichert.
  Die vier Volumes entstanden im Parallel-Durchlauf am selben Tag, `backup.sh` wusste nichts davon:
  Passwort-Tresor, Etikettenvorlagen, Verfügbarkeitshistorie und SSL-Wachliste wären weg gewesen.
- **16.09.2026** — die Login-Rollen fehlten im Backup komplett (`pg_dump` sichert sie nicht). Eine
  Wiederherstellung auf einem frischen Cluster wäre an der ersten `OWNER TO doku`-Zeile gescheitert.
