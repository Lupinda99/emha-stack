# Review-Runde 2 (nach den Korrekturen) — gezielt, letzte Runde

Branch `feat/ops-console`, Arbeitsbaum `C:\Users\User\emha-stack`. Basis der Korrekturen: Commit
`3d154c4` (Stand nach Runde 1). Diff der Korrekturrunde: `git diff 3d154c4..HEAD`. Berichte der
Runde 1: `docs/plans/2026-09-22-review1-{sicherheit,frontend,fachlogik}.md`; die Agenten haben ihre
Korrekturen je in `docs/plans/2026-09-22-umsetzung-*.md` unter „Korrekturrunde 1" beschrieben.
**Nur lesen, eigenen Bericht schreiben, keine weiteren Agenten.** Maximal 15 Befunde je Bericht,
nur mit Beleg (Datei:Zeile, Codeauszug) und konkretem Fix; Schwere P1/P2/P3. Abschluss mit einem
klaren Satz: „Freigabe für main: ja / nein, weil …".

Prüffragen (beide Reviewer, jeweils für die eigenen Pfade):
1. Ist jeder P1 aus Runde 1 wirklich behoben (nicht nur umbenannt/kommentiert)? Je P1 eine Zeile
   „behoben / teilweise / nicht" mit Beleg.
2. Haben die Korrekturen neue Fehler eingeführt (Regressionen, Randfälle, Tests, die nur die
   Implementierung nachbeten)?
3. Offene P2 aus Runde 1, die bewusst nicht behoben wurden: ist die Begründung tragfähig?

## Reviewer D — Sicherheit + Fachlogik (Opus) → `docs/plans/2026-09-22-review2-backend.md`
Pfade: `customers/`, `doku/` (server.js Übernahme/Umschlüsselung, central-customers.js, agent-api.js
Rotation, feature-flags.js Veto), `tickets/lib/console.js` + Events, `status/lib/*` + Scheduler,
`caddy/Caddyfile` (customers `/api/internal/*` 404, console_api), `know/server.js`, `speak/server.js`
(neue Suche), `runbooks/`, `go/`, `emergency/`.
Besonders: Umschlüsselung — alle AAD-gebundenen Spalten erfasst? Transaktion/Rollback? Test mit
echten Chiffraten? Rotation — kann sich ein Agent noch aussperren? Veto-Logik — Ebenen? Purge —
was bleibt (Grabstein) und ist das vertretbar? Rate-Limits — Schlüssel je Nutzer, kein DoS-Vektor
über Fan-out? Cache-Schlüssel mit Gruppen — Leak möglich?

## Reviewer E — Shell/Frontend/A11y (Opus) → `docs/plans/2026-09-22-review2-frontend.md`
Pfade: `shared/`, `dashboard/`, alle `<app>/public/`.
Besonders: `.row-link`-Fläche (td/th), unbekannte Module in der Nav (`moduleAllowed` Vorgabe true —
ist das sicher? Server liefert `allowed` je Modul), Kundenzeile/Kopfzeilenhöhe, Ctrl+K vs. offene
Dialoge, `--on-accent` beide Themen, Dashboard mit Shared-Klassen (keine lokalen Kopien mehr),
`?customer=` aus `location.search` in go/speak/runbooks/labels/customers, Fokusfallen-Stapel in
tickets, Emojis (Regex-Sweep `[\x{1F300}-\x{1FAFF}\x{2600}-\x{27BF}]` über alle public/), Inline-
Scripts/Handler (CSP), `textContent` statt innerHTML für API-Texte, Skip-Link/main-id in allen 16
Apps nach dem Entfernen der „← Dashboard"-Knöpfe (nav darf nicht leer/inkonsistent sein).
