# Review-Runde 1 (nach dem Hauptumbau) — drei Reviewer, getrennte Bereiche

Branch `feat/ops-console` im Arbeitsbaum `C:\Users\User\emha-stack`, Basis `main` (b1166ac).
Diff: `git diff b1166ac..HEAD -- <pfade>`. Vertrag: `docs/superpowers/specs/2026-09-22-ops-console-design.md`.
Rahmen/Bauregeln: `docs/superpowers/plans/2026-09-22-ops-console-agent-rahmen.md`, `~/.claude/CLAUDE.md`.
**Nur lesen und den eigenen Bericht schreiben.** Keine Fixes, keine weiteren Agenten.

Berichtsform (Deutsch): Tabelle je Befund mit Schwere (P1 = falsch/unsicher/Datenverlust, P2 =
Fehlverhalten in Randfällen, P3 = Stil/Vereinfachung), Datei:Zeile, Beleg (Codeauszug 1–3 Zeilen),
konkreter Fix. Danach „Geprüft und in Ordnung" (kurz), damit die Korrekturrunde weiß, was nicht
angefasst werden muss. Keine Befunde ohne Beleg im Code. Max. 25 Befunde je Bericht, priorisiert.

## Reviewer A — Sicherheit und Rechte (Opus) → `docs/plans/2026-09-22-review1-sicherheit.md`
Pfade: `caddy/Caddyfile`, `docker-compose.yml`, `customers/console-api.js`, `customers/lib/console/`,
`customers/client/stack-events.js`, `customers/lib/reconcile.js`, `customers/lib/db.js`,
`doku/central-customers.js`, `doku/server.js` (nur geänderte Stellen), `doku/agent-api.js`,
`doku/command-state.js`, `doku/feature-flags.js`, `doku/rmm-routes.js`, `doku/migrations/017-019`,
`agent/`, `know/server.js` (interne Routen), `tickets/lib/console.js`, `status/lib/attention.js`,
`status/lib/search.js`, `shared/app-shell.js` (Fetch/Redirect/XSS), `shared/assistant-widget.js`.
Fragen: X-Console-Auth fail-closed und ohne Oder-Verknüpfung? Werden nicht berechtigte Module wirklich
nie angefragt? Ist der aktive Kunde nirgends Autorisierungsquelle? Liefert irgendein Fan-out-Endpunkt
Geheimnisse/Geräte-IDs/Chiffrate? Events-Allowlist dicht (Tiefe, Größe, Schlüssel)? Migrationen rein
additiv, idempotent, keine Änderung angewendeter Dateien? Notaus wirkt im Auslieferpfad und im
Heartbeat? Credential-Rotation verliert nichts? Timing-safe Vergleiche? Rate-Limits/Größen an neuen
Routen? XSS: alle API-Texte nur als textContent? CSP-konform (kein Inline)? Caddy: route{}, handle-
Reihenfolge je Host korrekt (go @admin!)?

## Reviewer B — Shell, Design, Dashboard, A11y (Opus) → `docs/plans/2026-09-22-review1-frontend.md`
Pfade: `shared/`, `dashboard/`, alle `<app>/public/index.html`, `tickets/public/`, `status/public/`,
`know/public/`, `runbooks/public/`, `doku/public/` (geänderte Stellen), `customers/public/`.
Fragen: Markup-Vertrag 2.5 in allen 16 Apps eingehalten (Skip-Link erstes Element, main-id, nav
aria-label, app-shell.css/js an der richtigen Stelle, keine Inline-Scripts, keine Emojis als Icons —
`grep -P '[\x{1F300}-\x{1FAFF}\x{2600}-\x{27BF}]'`)? Shell: Fokusfalle/Escape/Fokusrückgabe, Tastatur
in Palette und Sheet, `aria-current`, Kontraste (Alias-Tokens beide Themen), keine Layout-Kollision mit
app-eigenen Kopfzeilen (tickets `.notif-menu`, go `.subnav`, doku Breadcrumb), Reduced-Motion-Regel
gezielt, Touch-Ziele, `data-shell-customer`. Dashboard: Zustände, `textContent`, doppelte CSS-Kopien
(`.attention-row`/`.degraded-banner` lokal vs. shared — welche gilt, Konflikt?). Tabellen: caption/scope
mechanisch korrekt (kein `scope` auf `<td>`), `.row-link` + Zeilenklick ohne Doppelnavigation. Dialoge:
`stackDialog`-Nutzung konsistent (`trap(el,{onClose,returnFocusTo})`, `release()`), keine doppelte
Falle. Deep-Link-Parser: uuid aus `location.search` UND Hash in jeder App. Know: Composer bleibt offen
beim Tippen, kein `<details>`. Runbook-Arbeitsmodus: Tastatur, Auto-Save, Mobil-Standard.

## Reviewer C — Fachlogik, Daten, Tests (Opus) → `docs/plans/2026-09-22-review1-fachlogik.md`
Pfade: `customers/` (Fan-out, Cache, Breaker, Prefs, Reconcile, Events, Timeline, Cockpit),
`tickets/` (console.js, SLA-Wache, Ansichten, Merge-Vorschau, Bulk), `status/` (attention, acks,
Migration 4, Scheduler-Events), `runbooks/` (Arbeitsmodus, Migration v3), `emergency/`, `go/`, `speak/`,
`know/` (Feedback, similar, console-search), `doku/central-customers.js`, `doku/public/deep-link.js`,
alle neuen Tests. Fragen: Cache-Schlüssel ohne Nutzer, aber Filterung beim Lesen — korrekt? Breaker/
Negativ-Cache lösen sich? Attention-Regeln fachlich stimmig (Zeitfenster, Severity, Dedupe je Ticket/
Monitor)? `since` als ISO? URLs absolut mit `?customer=<uuid>` überall? Prefs-Merge (savedFilters je
Modul) und Größenbegrenzung? Events: Idempotenz, Outbox in derselben Transaktion, Backoff, Dead-Letter,
Aufräumen 180 Tage? Reconcile: UNIQUE-Index-Anlage bei Dubletten, Levenshtein-Grenze, keine Auto-
Merges? SQLite-Migrationen idempotent (status v4, runbooks v3, customers 3/4)? Tests: prüfen sie das
Verhalten oder nur die Existenz? Fehlende kritische Tests benennen (max. 10, konkret).
