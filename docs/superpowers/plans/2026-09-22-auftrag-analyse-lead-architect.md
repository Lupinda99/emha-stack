# Auftrag: Lead Architect (Analysephase)

Rahmen: `docs/superpowers/plans/2026-09-22-ops-console-agent-rahmen.md` (zuerst lesen).
Bericht: `docs/plans/2026-09-22-ops-console-architektur.md`. Nur lesen; einzige geschriebene Datei
ist der Bericht. Sprache Deutsch, mit Dateipfaden und Zeilenangaben.

## Fragen, die der Bericht beantworten muss

1. **Kunden-ID-Modell (Ist, exakt)**: Wie synchronisieren die Apps Kunden heute? Lies
   `customers/client/customers-sync.js` vollständig, `customers/server.js` (interne API, match,
   merge, trash), `customers/lib/merge.js`, je App den Sync-Aufruf (`grep -rn createCustomerSync`)
   und die Variante-B-Proxys (know/go/lookup/labels). Beantworte: Ist `central_id` überall stabil
   und unveränderlich? Wo entstehen noch Dubletten (z. B. doku „Neuer Kunde", tickets Sammelkunde,
   Adoption über Namen)? Wo fehlen Fremdschlüssel/Uniqueness? Welche Deep-Links (`?customer=`)
   werden von welcher App wirklich ausgewertet (grep in `<app>/public/app.js`)? Ergebnis: Tabelle
   je App: lokale ID-Spalte, central_id-Spalte, Anlage-Pfad, Deep-Link-Unterstützung, Lücken.
2. **Zielmodell + Migrationsstrategie**: Was fehlt noch für „globale unveränderliche Customer-ID,
   zentrale Hoheit, keine manuellen Mappings, Dubletten-/Konflikterkennung, Reconciliation-
   Dashboard, Syncfehler nachvollziehbar, Ereignisse bei Kundenänderungen"? Konkrete Schritte mit
   Dateien; für doku (Postgres, echte Daten) nur additive Migration `017_*.sql`, mit Probe auf
   Wegwerf-Kopie, Vorher/Nachher-Zählung, Prüfbereich für mehrdeutige Zuordnungen, kein Auto-Merge
   bei unsicheren Treffern. Sag klar, was NICHT nötig ist (kein Blind-Rewrite).
3. **Console-API und Shell-Erreichbarkeit**: Prüfe die Hypothese aus dem Rahmen (Snippet
   `console_api` in Caddy, `/api/console/*` → customers, Rechtefilter nach Gruppen). Lies
   `caddy/Caddyfile` ganz, `customers/server.js` (Auth-Middleware Zeile ~97), die Blueprints in
   `authentik/blueprints/` (welche Gruppen/Policies je App). Entscheide: welcher Dienst hostet die
   Console-API, wie werden Rechte je Modul ermittelt (Gruppenliste je Modul als Tabelle in
   customers/lib), was passiert bei Apps ohne `/api/internal/attention`, Timeouts, Caching (z. B.
   Attention 30 s serverseitig). Nenne die exakte Caddy-Snippet-Fassung und die Import-Stelle je
   Host (auch `{$DOMAIN}` Dashboard und `pass`).
4. **Ereignis-Struktur**: Entwirf `stack.event/1` (Felder, Typenliste aus dem Nutzerauftrag,
   Idempotenz, Retry/Dead-Letter, Audit, keine Geheimnisse), Speicherort (customers SQLite
   `events` + je App Outbox), Client-Bibliothek `customers/client/stack-events.js` mit Kopien-
   Test wie `client-copies.test.js`. Welche Apps emittieren in dieser Runde welche Events
   (mindestens: customer.created/updated/merged/deleted aus customers, ticket.created/closed/
   sla_at_risk aus tickets, monitor.failed/recovered aus status, device.offline/agent.alert.created
   aus doku, runbook.overdue/completed aus runbooks, license.expiring aus doku-Ablauf).
5. **Modulübergreifende Kommunikation heute**: Liste aller App-zu-App-Aufrufe (grep `http://`
   + `:3000` in Servern), Secrets, Timeouts. Risiken (Fan-out-Latenz, fehlende Circuit-Breaker).
6. **Umsetzungsplan Phase A/B/C** mit Dateien, Abhängigkeiten, Risiken, Reihenfolge, und
   welche Arbeitspakete parallel laufen können ohne Dateikonflikte (Dateihoheit je Paket).

Konkret sein: Für jede Empfehlung Datei + Skizze der Änderung. Keine Umsetzung in dieser Phase.
