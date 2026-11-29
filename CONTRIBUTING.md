# Mitmachen / Contributing

Beiträge sind willkommen: Fehlerberichte, Verbesserungsvorschläge, Doku und Code.
Contributions are welcome. Issues and pull requests in English or German are fine.

## Fehler und Wünsche

- Fehler und Ideen bitte als **GitHub-Issue** melden: was du getan hast, was du erwartet hast, was
  passiert ist, Modul und Version (Commit).
- **Sicherheitslücken nicht als öffentliches Issue melden**, sondern wie in [SECURITY.md](SECURITY.md)
  beschrieben.

## Pull Requests

1. Fork anlegen und einen Branch erstellen (`feat/…`, `fix/…`, `docs/…`).
2. Änderungen klein und auf ein Thema beschränkt halten.
3. Tests ergänzen oder anpassen und lokal ausführen:
   - volle Prüfung: `scripts/ci.sh` (braucht Docker und für die DB-Tests eine `.env`)
   - ohne Docker mindestens `node --test` in jeder geänderten App und
     `node --test scripts/test/ui-conventions.test.js`
4. Commit-Nachrichten im Format `<app>: <was>`, z. B. `tickets: Filter nach Kategorie`.
5. Pull Request gegen `main` öffnen und kurz beschreiben, was sich ändert und wie man es prüft.

## Aufbau und Regeln

- Jedes Modul ist ein eigener Node/Express-Dienst in seinem Verzeichnis (`<modul>/`), gemeinsamer
  Servercode liegt in `packages/stack-core`, die gemeinsame Oberfläche in `shared/`.
- Die Bauregeln (Sicherheit, Head-Reihenfolge, CSP ohne Inline-Scripts, Migrationen, UI-Komponenten)
  stehen in [CLAUDE.md](CLAUDE.md) und [docs/ui-playbook.md](docs/ui-playbook.md); der Katalog der
  UI-Komponenten ist `shared/design.html`.
- Neue Datenbank-Migrationen nur als `<app>/migrations/YYYYMMDDHHMM_name.sql|js`, siehe
  [docs/betrieb/migrationen.md](docs/betrieb/migrationen.md). Bestehende Migrationsdateien nie ändern.
- Keine Geheimnisse, Hostnamen oder echten Kunden- und Personendaten in Code, Tests oder Doku.
- `scripts/test/ui-conventions.test.js` prüft die UI-Regeln. Wenn er rot ist, den Code anpassen,
  nicht die Prüfung.

## Lizenz

Mit einem Beitrag stimmst du zu, dass er unter der [GNU AGPL-3.0](LICENSE) veröffentlicht wird.
