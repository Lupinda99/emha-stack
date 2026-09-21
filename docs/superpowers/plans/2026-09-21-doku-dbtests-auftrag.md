# Auftrag: doku — sechs fehlgeschlagene Datenbanktests in der CI beheben (2026-09-21)

Zuständigkeit: `doku/` (Tests und Code). Keine Commits. Die CI auf dem Server (`/opt/work/ci`,
Branch feat/verkaufsreife, Commit ace2d4b) führt die doku-DB-Tests gegen eine Wegwerf-Datenbank
aus; sechs davon schlagen fehl. Lokal gibt es kein Postgres — die Tests laufen nur dort.

## Fehlschläge (aus /tmp/ci-runde2.log auf dem VPS, `not ok`-Zeilen)

1. `assets-db.test.js` — „eine Verknüpfung ist ungerichtet: sie erscheint an beiden Enden gleich":
   `TypeError: Cannot read properties of undefined (reading 'name')`.
2. `assets-db.test.js` — „der CSV-Export je Typ und Kunde liefert eine Datei mit aufgelösten
   Verweisen": Assertion false.
3. `central-db.test.js` — „expiringCredentialRows-Muster: fällige Rotation erscheint, ferne
   nicht": expected 1, actual 2.
4. `documents.test.js` — „die globale Suche findet Dokumente über Titel und Text": false.
5. `rmm-visibility-db.test.js` — „vor dem Löschen: Kunde erscheint in Alerts, Checks, Gruppen,
   Übersicht": false.
6. `rmm-visibility-db.test.js` — „nach Restore: taucht wieder überall auf": false.

## So läuft der Test auf dem Server (Bash-Tool, SSH-Schlüssel `~/.ssh/emha_ed25519`, Host
`root@217.154.168.105`)

Geänderte doku-Dateien hochladen (Beispiel) und die fünf DB-Testdateien im doku-Image ausführen:

```
scp -i ~/.ssh/emha_ed25519 doku/<datei> root@217.154.168.105:/opt/work/ci/doku/<datei>
ssh -i ~/.ssh/emha_ed25519 root@217.154.168.105 'cd /opt/work/ci && sed -i "s/\r$//" doku/<datei> && set -a && . ./.env && set +a && docker build -q -t stack-doku doku >/dev/null && PGPASSWORD="$PG_PASS" docker run --rm --network stack_internal -e TEST_DB=1 -e PGHOST=postgresql -e PGUSER=authentik -e PGPASSWORD -v "$PWD/doku/agent-api.test.js:/app/agent-api.test.js:ro" -v "$PWD/doku/documents.test.js:/app/documents.test.js:ro" -v "$PWD/doku/assets-db.test.js:/app/assets-db.test.js:ro" -v "$PWD/doku/central-db.test.js:/app/central-db.test.js:ro" -v "$PWD/doku/rmm-visibility-db.test.js:/app/rmm-visibility-db.test.js:ro" -v "$PWD/doku/test-db.js:/app/test-db.js:ro" -w /app stack-doku node --test agent-api.test.js documents.test.js assets-db.test.js central-db.test.js rmm-visibility-db.test.js 2>&1 | grep -E "^(not ok|ok|# (pass|fail))" | head -80'
```

Für volle Fehlerausgabe `grep -A30 "^not ok"` statt der Kurzfilter. `.env` nie ausgeben.
Falls das Bash-Tool SSH verweigert: aus dem Code heraus beheben und in der Abgabe sagen, dass der
Serverlauf aussteht.

## Vorgehen

- `doku/test-db.js` lesen: wie die Wegwerf-DB entsteht (Template? leere DB mit Migrationen?),
  ob Tests sich Daten teilen (Zähler-Assertions wie „expected 1, actual 2" deuten auf fehlende
  Isolation — dann im Test auf die eigenen Zeilen filtern statt zu zählen).
- Je Fehlschlag entscheiden, ob Test oder Code falsch ist; Code-Fehler sind wichtiger (z. B.
  Suche: `to_tsvector('german', …)` vs. Abfrage; Verknüpfungen: Auflösung der Gegenseite;
  RMM-Sichtbarkeit: die Übersicht/Alerts-Abfragen nach dem heutigen Umbau).
- Nach jeder Korrektur den Serverlauf wiederholen, bis alle fünf Dateien `# fail 0` melden.
- `cd doku && node --test` (lokal, ohne DB) muss weiterhin grün sein.

Abgabe: je Fehlschlag Ursache (Test oder Code) und Fix, geänderte Dateien, wörtliche
Schlusszeilen des Serverlaufs.
