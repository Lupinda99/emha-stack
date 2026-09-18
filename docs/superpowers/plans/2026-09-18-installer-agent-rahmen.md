# Rahmen für die Agenten der Installer-Runde (2026-09-18)

Lies zuerst `docs/superpowers/specs/2026-09-18-installer-design.md` vollständig, dann
`docs/superpowers/specs/2026-09-18-whitelabel-domain-branding-design.md` (Vorstufe) und
`~/.claude/CLAUDE.md`. Repo: `C:\Users\User\emha-stack`, Branch `feat/installer`.

## Regeln

1. **Keine Git-Befehle.** Der Hauptagent committet.
2. Nur die dir zugewiesenen Dateien/Verzeichnisse anfassen. Andere Agenten arbeiten parallel im selben Klon.
3. **Nie** `/opt/stack`, `/opt/stack-staging`, `/opt/work/*` oder eine `.env` auf dem Server verändern
   oder lesen. Lesende SQL-Abfragen gegen die Produktions-Authentik-DB sind erlaubt
   (`ssh -i ~/.ssh/emha_ed25519 root@217.154.168.105 "cd /opt/stack && docker compose exec -T postgresql psql -U authentik -d authentik -Atc \"SELECT …\""`),
   niemals UPDATE/DELETE. Falls die Sandbox SSH blockiert: nicht umgehen, im Bericht vermerken,
   der Hauptagent prüft dann selbst.
4. Shell-Skripte: `#!/bin/bash`, `set -euo pipefail`, Funktionen klein, deutsche Kommentare wie im
   Repo, keine Heredocs mit unquoted Delimitern für Nutzereingaben. Lokal gibt es `bash` (Git Bash)
   für `bash -n` und für den Testlauf `scripts/install/test.sh`; Docker gibt es lokal nicht.
5. Nichts vereinfachen oder umbauen, was nicht Teil des Auftrags ist.

## Abschlussbericht (letzte Nachricht)

Geänderte/neue Dateien; was geprüft wurde und wie (Befehl, Ergebnis); offene Punkte und alles,
was der Hauptagent auf dem Server nachziehen muss (z. B. Blueprint auf Staging anwenden).
