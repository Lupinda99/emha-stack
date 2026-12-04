# Notfall: der Betreiber ist nicht erreichbar

Stand 2026-12-04. Diese Seite ist für jemanden geschrieben, der den Stack **nicht gebaut hat** und
ihn trotzdem wieder zum Laufen bringen muss. Sie setzt Linux- und Docker-Grundkenntnisse voraus,
aber kein Wissen über die Apps. Alles Weitere ist verlinkt; hier steht nur die Reihenfolge.

## Was das System ist, in fünf Sätzen

Ein einzelner Linux-Server mit Docker Compose. Der gesamte Stack liegt unter `/opt/stack` (Quelltext,
`docker-compose.yml`, `.env` mit allen Geheimnissen). Caddy nimmt alle Anfragen an und holt die
Zertifikate selbst, Authentik macht die Anmeldung, Postgres und einige Volumes halten die Daten.
Jede Nacht um 03:15 entsteht ein Backup unter `/opt/backups/<Zeitstempel>/`, und ein zweiter Rechner
holt davon eine verschlüsselte Kopie ab. Auf den Kundenrechnern laufen Agenten, die sich von selbst
wieder melden, sobald der Server unter seinem Namen antwortet.

## Was du brauchst: die Notfallmappe

Diese Dinge stehen **nicht** im Repository und nicht auf dem Server. Der Betreiber hinterlegt sie
an einem Ort, den eine Vertrauensperson kennt (Tresor, Notar, versiegelter Umschlag), und prüft
einmal im Jahr, ob sie noch stimmen. Ohne die Mappe ist ein Neuaufbau nicht möglich.

| # | Was | Wofür | Hinterlegt am / bei |
|---|---|---|---|
| 1 | Zugang zum Server-Anbieter (Kundenkonto, zweiter Faktor) | Server neu starten, Konsole, neuen Server bestellen | |
| 2 | Zugang zur DNS-Verwaltung der Domain | Domain auf einen neuen Server zeigen lassen | |
| 3 | SSH-Schlüssel für `root` samt Passphrase | auf den Server kommen | |
| 4 | Privater GPG-Schlüssel der Off-Site-Kopie samt Passphrase | die abgeholte Backup-Kopie entschlüsseln | |
| 5 | Ort der Off-Site-Kopien (Rechner, Ordner, Anmeldung) | das jüngste Backup finden, wenn der Server weg ist | |
| 6 | Notfall-Anmeldung für Authentik (lokaler Verwalter, zweiter Faktor oder Wiederherstellungscodes) | sich anmelden, wenn das eigene Konto fehlt | |
| 7 | Zugang zum Git-Repository | Quelltext, falls auch das Backup des Stacks fehlt | |
| 8 | Liste: wen informieren (Kunden mit Agenten, Ansprechpartner, Reihenfolge) | Kunden Bescheid geben | |

Die `.env` selbst gehört nicht in die Mappe: sie steckt in jedem Backup (`stack-config.tar.gz`).
Wer Punkt 4 und 5 hat, hat auch sie.

## Welche Lage ist es?

| Lage | Woran du sie erkennst | Weiter bei |
|---|---|---|
| **A** Einzelne App klemmt | Server erreichbar, die meisten Seiten gehen | [A](#a-einzelne-app-klemmt) |
| **B** Alles steht, Server lebt | SSH geht, aber keine Seite antwortet | [B](#b-alles-steht-der-server-lebt) |
| **C** Server ist weg | kein SSH, Anbieter meldet Ausfall, Platte defekt, Server gelöscht | [C](#c-server-ist-weg-neuaufbau) |
| **D** Verdacht auf Einbruch | fremde Anmeldungen, unbekannte Befehle an Agenten, veränderte Dateien | [D](#d-verdacht-auf-einbruch) |

Anmelden: `ssh root@<server>` mit dem Schlüssel aus der Mappe (Punkt 3). Alles Folgende läuft in
`/opt/stack`.

## A. Einzelne App klemmt

```bash
cd /opt/stack
docker compose ps                       # wer ist nicht „healthy“?
docker compose logs --tail 100 <dienst> # was sagt er?
docker compose restart <dienst>         # Neustart schadet nie
```

Hilft der Neustart nicht: `docker compose up -d --build <dienst>` baut das Image neu. Meldet die App
beim Start einen Fehler zu einer Migration, **nichts von Hand an der Datenbank ändern** — den
Dienst gestoppt lassen und den Stand von gestern zurückholen (Abschnitt „einzelne Datenbank“ in
[backup.md](backup.md)).

## B. Alles steht, der Server lebt

```bash
df -h /                                 # Platte voll? Dann: scripts/docker-aufraeumen.sh
systemctl status docker                 # läuft Docker?
cd /opt/stack && docker compose up -d   # startet alles, was nicht läuft
docker compose ps
docker compose logs --tail 50 caddy     # Zertifikats- oder Routenfehler stehen hier
```

Reihenfolge, falls Dienste nacheinander geprüft werden müssen: `postgresql` → `authentik-server`
und `authentik-worker` → `caddy` → der Rest. Ohne Postgres startet nichts, ohne Authentik kommt
niemand hinein, ohne Caddy antwortet keine Seite. Ein Neustart des ganzen Servers (`reboot`) ist
erlaubt: Docker und alle Container starten von selbst wieder.

Danach die Checkliste in [wiederanlauf.md](wiederanlauf.md) (Schonfrist, Alarme, Agenten).

## C. Server ist weg: Neuaufbau

Ziel: zwei Stunden bis wieder online, höchstens 24 Stunden Datenverlust.

1. **Neuen Server bestellen**: Ubuntu LTS, 4 vCPU, 8 GB RAM, 80 GB Platte, Ports 80 und 443 offen.
   Docker Engine mit Compose-Plugin, `git`, `gpg` installieren (Anforderungen in
   [installation.md](installation.md)).
2. **Jüngstes Backup holen.** Lebt der alte Server noch: `/opt/backups/<jüngster Zeitstempel>/`
   kopieren. Sonst die Off-Site-Kopie (Mappe 5) entschlüsseln (Mappe 4):
   ```bash
   gpg --import offsite-private.asc
   gpg --decrypt <zeitstempel>.tar.gpg | tar -xf -      # ergibt einen Ordner <zeitstempel>/
   ```
3. **Stack auspacken und Probelauf**:
   ```bash
   tar xzf <zeitstempel>/stack-config.tar.gz -C /opt     # ergibt /opt/stack samt .env
   cd /opt/stack
   scripts/restore.sh /pfad/zu/<zeitstempel> --dry-run   # zeigt, was zurückgespielt wird
   ```
4. **Zurückspielen**: `scripts/restore.sh /pfad/zu/<zeitstempel>`. Das Skript spielt Rollen,
   Datenbanken, Volumes und Host-Pfade zurück und weigert sich, wenn das Ziel nicht leer ist.
5. **DNS umstellen** (Mappe 2): A-Record der Domain und alle Wildcard-Einträge auf die neue Adresse.
   Erst jetzt, sonst holt Caddy Zertifikate für einen leeren Server.
6. **Starten**: `docker compose up -d --build`, danach `docker compose ps` (alles „healthy“).
7. **Prüfen**: `scripts/backup-restore-test.sh /pfad/zu/<zeitstempel>`, anmelden, einen Kunden
   öffnen, ein gespeichertes Passwort aufdecken. Bleibt das Passwort unlesbar, stammt die `.env`
   nicht aus demselben Backup wie die Datenbank.
8. **Nachtjobs neu eintragen** (`crontab -e`), Zeiten und Skripte stehen in
   [backup.md](backup.md). Off-Site-Abholung neu einrichten (Kopf von `scripts/backup-offsite.sh`).
9. **Agenten und Sperren**: [wiederanlauf.md](wiederanlauf.md). Wer nach dem Backup gesperrt wurde,
   ist jetzt wieder frei, und etwa jeder dreißigste Agent muss neu registriert werden.

## D. Verdacht auf Einbruch

Reihenfolge ist wichtig: erst anhalten, dann untersuchen.

1. **Notaus für die Agenten**, damit kein Befehl mehr an Kundenrechner geht:
   [agent-sicherheit.md](agent-sicherheit.md), Abschnitt 5 und der Spickzettel am Ende.
2. **Nichts löschen, nichts neu starten**, bevor Protokolle gesichert sind:
   `docker compose logs --no-color > /root/vorfall-$(date +%F).log`, dazu `/var/log/auth.log` und
   `/var/log/audit/`.
3. **Zugänge sperren**: in Authentik das betroffene Konto deaktivieren und seine Sitzungen beenden.
   Eine laufende Sitzung an einer App kann danach noch bis zu einer Stunde gültig bleiben; in
   dieser Zeit hilft nur, die betroffene App anzuhalten (`docker compose stop <dienst>`).
4. **Geheimnisse tauschen**: [secrets.md](secrets.md) nennt jedes Geheimnis mit seinem Weg.
5. **Zentrales Protokoll prüfen**: [protokoll.md](protokoll.md), „Kette prüfen“ zeigt, ob Einträge
   nachträglich verändert wurden.
6. Sind Kundendaten betroffen, läuft eine Meldefrist von 72 Stunden bei der Aufsichtsbehörde.

## Was du nie tun darfst

- **`.env` löschen, neu erzeugen oder überschreiben.** Darin liegen die Schlüssel, mit denen
  Kundenpasswörter verschlüsselt sind. Ohne sie sind diese Daten für immer unlesbar, auch bei
  einwandfreier Datenbank.
- **`docker compose down -v`, `docker volume prune`, `docker system prune --volumes`.** Das löscht
  die Daten.
- **`install.sh` auf einem Server mit Daten.** Der Installer ist für leere Server.
- **In `/opt/stack` `git pull`, `git checkout <branch>` oder `git reset`.** Aktualisiert wird nur
  mit `./update.sh` ([installation.md](installation.md)).
- **Eine Migrationsdatei ändern**, die schon gelaufen ist ([migrationen.md](migrationen.md)).

## Einmal im Jahr: die Probe

Ein Handbuch, dem nie jemand gefolgt ist, ist eine Vermutung. Einmal im Jahr baut eine Person, die
den Stack nicht kennt, ihn nach Lage C auf einem gemieteten Server aus der Off-Site-Kopie auf, ohne
Rückfragen an den Betreiber, und stoppt die Zeit. Jede Stelle, an der sie hängen bleibt, wird hier
nachgetragen.

| Datum | Wer | Dauer bis „alles healthy“ | Hängen geblieben an |
|---|---|---|---|
| 2026-12-04 | Teilprobe: `RESTORE_PROJEKT=restoreprobe scripts/restore.sh` neben dem laufenden Stack | 29 s für die Daten (Rollen, 5 Datenbanken, 18 Volumes; Tabellen- und Dateizahl stimmen mit Betrieb und Archiv überein). **Nicht geprobt:** fremder Server, Bau und Start aller Dienste, Anmeldung | Host-Pfade: Abbruch, weil das Ziel auf dem Betriebsserver nicht leer ist (so gewollt) |
| | | | |
