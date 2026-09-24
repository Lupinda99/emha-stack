# Versionen und Auslieferung

Wie aus dem Stand auf `main` eine Version wird, die eine Kundeninstallation mit `update.sh`
übernehmen kann.

## Schema

- `vJJJJ.MM` — Monatsversion, z. B. `v2026.09`.
- `vJJJJ.MM.N` — Nachlieferung innerhalb des Monats (Fehlerbehebung, Sicherheitsfix), z. B.
  `v2026.09.1`.

Tags sind annotiert und zeigen immer auf einen Commit, der auf `main` liegt und durch die volle CI
gelaufen ist. Ein einmal veröffentlichter Tag wird nie verschoben; ein Fehler wird mit der
nächsten Nachlieferung behoben.

## Version erstellen (Betreiber)

1. `CHANGELOG.md`: einen Abschnitt `## [vJJJJ.MM] — JJJJ-MM-TT` mit Hinzugefügt / Geändert /
   Behoben / Migrationen anlegen, committen und pushen.
2. Auf dem Server im eigenen Arbeitsklon (nicht in `/opt/stack`; der Klon braucht wie für die CI
   einen Verweis auf die `.env`, z. B. `/opt/work/vendor`):
   `scripts/release.sh vJJJJ.MM`
   Das Skript prüft, dass der Arbeitsbaum sauber ist, `HEAD` dem Stand von `origin/main`
   entspricht, der Changelog-Abschnitt existiert und der Tag noch nicht vergeben ist, lässt die
   volle CI laufen (`--ohne-ci` überspringt das, wenn sie für genau diesen Commit gerade lief),
   legt den annotierten Tag an und pusht ihn.
3. Produktion folgt wie immer über `scripts/promote.sh` (die eigene Installation läuft auf `main`,
   nicht auf Tags).

## Version übernehmen (Kundeninstallation)

```
cd /opt/stack
./update.sh v2026.09        # auf eine bestimmte Version
./update.sh                 # auf origin/main (nur für Testsysteme)
```

`update.sh` sichert zuerst (`scripts/backup.sh`), holt die Tags, spult per fast-forward auf die
Version vor, baut nur die geänderten Dienste neu, startet sie und prüft die Gesundheit (siehe
`scripts/install/lib.sh`, `stack_aktualisieren` — dieselbe Funktion wie `promote.sh`). Hinweise
zu Migrationen stehen im Changelog unter „Migrationen".

## Was eine Version nicht enthält

Geheimnisse (`.env`), Kundendaten und Kundenwebsites (`/opt/client-sites`) — die bleiben bei der
Installation. Der RMM-Agent (MSI) hat eigene Versionsnummern (`agent/`) und wird über das
Selbstupdate der Agenten verteilt.
