# Auftrag Umsetzung: Dokumentation (`doku/`) — Console-Anbindung, Kundenstamm, UI

**Echte Kundendaten.** Keine destruktive Migration, keine Änderung an Verschlüsselung/Export/Lösch-
pfaden ohne Not; jede Schemaänderung additiv (`019_customer_merge_reconcile.sql`, Nummern 017/018
gehören dem RMM-Agenten). Lies zuerst: Rahmen, Vertrag (`docs/superpowers/specs/2026-09-22-ops-
console-design.md`, 1.1, 2.2, 2.4, 2.5), Architektur 1.3, 2.2 (Z4, Z5), 7 (Wunsch 1), UX-Konzept
9/10, Frontend-Befund 1.3, 2, 5, 6 (doku-Dialoge ohne role), Sicherheitsbericht 3.3, 4 (doku-
Zeilen), 5 (AP-7, AP-8, AP-9 — Teile in `server.js`), 6 (Formulierungen). Bericht:
`docs/plans/2026-09-22-umsetzung-doku-console.md`.

Dateihoheit: `doku/server.js`, `doku/central-customers.js`, `doku/public/*`, `doku/migrations/
019_*.sql`, `doku/*.test.js` außer agent-api/command-state/feature-flags-Tests, `docs/module/doku.md`.
**Nicht**: `doku/agent-api.js`, `command-state.js`, `feature-flags.js`, `rmm-*.js`, `checks.js`,
`migrations/017|018`, `agent/`, `doku/lib/customers-sync.js`, `doku/lib/stack-events.js`,
`doku/Dockerfile` (neue Top-Level-Dateien nur als Wunsch). Ein zweiter Agent arbeitet parallel an
den RMM-Dateien — Konflikte vermeiden, `server.js`-Änderungen an RMM-Routen nur die in AP-7/8/9
genannten Zeilen.

Tests lokal: `<node22> --test` im doku-Verzeichnis läuft nur die Unit-Tests ohne DB (welche das
sind: `scripts/ci.sh` Zeile 35–53); DB-Tests laufen in der CI auf dem VPS (Orchestrator).
Migration 019 auf Wegwerf-Kopie probt der Orchestrator — du lieferst das SQL + die
Vorher/Nachher-Abfragen (Architektur Z4) in den Bericht.

## Aufgaben

1. **Kundenverwaltung**: „Neuer Kunde" in doku entfällt. Ersatz: „Kunde anbinden" — Auswahl aus
   dem Kundenstamm (Liste aus `sync`/`/api/customers` mit `central_id`, Suche), legt die lokale
   Zeile über die vorhandene Adoption/`sync` an; Link „Neuen Kunden im Kundenstamm anlegen"
   (`https://customers.<d>/#/kunden/neu`). Lokaler Fallback bei fehlendem Secret (`server.js:741-748`)
   wird zu 503 „Kundenstamm nicht konfiguriert" (keine stillen lokalen Kunden). Papierkorb aus der
   Kundenhauptansicht in einen Bereich „Verwaltung" (Nav) verschieben; doppelte Suchfelder in der
   Kundenübersicht zusammenführen; Kundenübersicht: Risiken (ablaufende Lizenzen/Zugangsdaten,
   offline Agenten, offene Sync-Vorschläge) und letzte Aktivität je Kunde zuerst, dann Bestand.
2. **Migration 019** + `server.js:402-415`: Merge-Information in `merged_into_central_id`/
   `merge_seen_at` schreiben; Reconcile-Endpunkt `GET /api/internal/reconcile` (unadoptierte,
   Merge-Quellen mit Daten) für den Kundenstamm; UI-Aktion „Datensätze von X nach Y übernehmen"
   (Vorschau mit Zählung je Tabelle, Bestätigung mit Objekt, Audit) — bewusste Handlung, kein
   Automatismus. `sync-status`-Push macht die Kopie der Bibliothek (Customers-Agent).
3. **Interne Endpunkte** (Vertrag 2.2, Sicherheit 3.3): `GET /api/internal/attention` → offline
   Agenten (critical > 24 h, warning > 1 h), aktive RMM-Alarme (nach Severity), ablaufende Lizenzen/
   Assets (≤ 30 Tage warning, ≤ 7 critical), Zugangsdaten mit Rotation überfällig (nur Anzahl +
   Kunde, **kein** Name der Anwendung, keine Werte), offene Sync-Vorschläge (info), Enrollment-
   Profile ohne Ablauf (info). `GET /api/internal/search` → wiederverwendet `GET /api/search`
   (`server.js:5330-5349`), **ohne** `access_credentials`, ohne `machine_guid/smbios_uuid/serial`,
   ohne Chiffrate; Header `X-Console-Groups` auswerten (Nutzer mit `doku-no-secrets` → identisch,
   da ohnehin keine Credentials). `summary` mit `kind` (`device` je Gerät offline bis 5, `count`,
   `license`, `alarm`). Deep-Links: `?customer=<uuid>` (search + Hash) → lokale ID über
   `central_id`; `kunde=` bleibt; `summary`-URLs uuid. Zugangsdaten-Aktion des Kundenchips zeigt auf
   `https://doku.<d>/?customer=<uuid>#/zugangsdaten` (Route, die die Zugangsdaten-Ansicht des
   Kunden öffnet — vorhandene Ansicht wiederverwenden; Rechteprüfung bleibt serverseitig).
4. **Sicherheit in `server.js`** (AP-7/8/9): Reveal-Audit in `decryptIfAllowed` (Eintrag
   `secret-revealed` je Datensatz und Aufruf, nie der Wert); `expiresInDays` 1–90 (Grenzen);
   `requirePermission("rmm.view")` an den in AP-9 genannten `server.js`-Zeilen (rmm-routes.js macht
   der RMM-Agent); `POST /api/enrollment-profiles/:id/revoke-agents` mit Vorschau „n Agenten
   betroffen" + Bestätigung + Audit (Route in server.js, Zustandslogik über vorhandene Funktionen
   in agent-api/command-state nur aufrufen, nicht ändern); `doku/server.js:5546` know-Aufruf mit
   `AbortController` 8 s. MSI-Download-UI: Hinweisleiste (Text aus Sicherheitsbericht Abschnitt 6
   „Für die Oberfläche"), Paket-Weg (`:3800`) als Standardknopf, MSI mit Token als Zweitweg mit
   Warnung (keine Entfernung — Eigentümerentscheidung, im Bericht vermerken).
5. **Assistent** (Vertrag 2.4): `GET /api/assistant/profile` („Dokumentations-Assistent"; Beispiele
   „Finde das Gerät sw-core-01", „Erkläre die Abhängigkeiten von <Server>", „Welche Dokumentation
   von <Kunde> ist veraltet?", „Bereite einen Neustart von <Gerät> vor (nur Vorschlag)", „Welche
   Systeme hängen an <Switch>?"); `ASSISTANT_ACTIONS` um lesende Fähigkeiten (Abhängigkeiten aus
   `device_relations`, Doku-Lücken) erweitern; Remoteaktion nur als Vorschlag mit Risiko `critical`
   → das Widget verlangt „AUSFÜHREN"; Kontext an die API weiterhin ohne Zugangsdaten/IPs.
   Aktiver Kunde aus `context.customer` (uuid) begrenzt den Kontext auf diesen Kunden.
6. **UI/A11y** (`doku/public/`): Shell-Einbindung (Vertrag 2.5), Skip-Link (main hat `id="view"`),
   `nav aria-label`; Dialoge `role="dialog" aria-modal="true"` + Fokusfalle (`window.stackDialog`
   wenn vorhanden); Tabellen `<caption class="sr-only">`/`scope="col"` (15 Renderer — mechanisch,
   Hilfsfunktion); Zeilen mit Aktion: nativer Link zuerst; hart codierte Farben durch Alias-Tokens
   (`--warning/--success/--accent-contrast/--surface-2` kommen aus tokens.css — nur prüfen, dass sie
   greifen; `app.js:6858` Inline-Style entfernen); Gruppierung Geräte/Standorte/Schränke/Assets/
   Dokumente in der Kundenakte als Tabs oder Abschnitte mit Zählern; Beziehungen: bestehende
   `device_relations` als Liste „hängt ab von / versorgt" in der Geräteansicht (keine neue
   Graphbibliothek). Mobil: Tabellen scrollen kontrolliert (`.table-wrap`), keine Seitenüberbreite.
   Massenaktionen (Tags/Standort) mit „n Objekte betroffen" im Dialog.
7. Tests: Endpunkte (Unit, mit Fake-DB wo das Muster existiert), Deep-Link-Parser, Suche ohne
   Credentials (Regressionstest: Ergebnis enthält nie `type:"access_credentials"`), Reveal-Audit.
   `docs/module/doku.md` aktualisieren (Kunden anbinden, Abgleich, Console-Endpunkte, Reifegrad-Text
   aus Sicherheitsbericht 6 im RMM-Abschnitt — der RMM-Agent schreibt `docs/betrieb/agent-sicherheit.md`).
   Screenshots (nur wenn lokal mit Mock möglich) nach `docs/plans/qa/doku/`.
