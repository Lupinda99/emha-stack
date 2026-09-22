# Auftrag Umsetzung: runbooks, emergency, go, speak

Lies zuerst: Rahmen, Vertrag (`docs/superpowers/specs/2026-09-22-ops-console-design.md` 2.2, 2.4,
2.5), UX-Konzept Abschnitt 8 (Runbook-Arbeitsmodus), 9, 10, Architektur 1.3/Z5 und Wünsche 2, 3,
4b (emergency 403→404, go 404 + Indexe), Frontend-Befund 5–6. Bericht:
`docs/plans/2026-09-22-umsetzung-kleine-module.md`.

Dateihoheit: `runbooks/*`, `emergency/*`, `go/*`, `speak/*` — außer `<app>/lib/customers-sync.js`
und `<app>/lib/stack-events.js`. Ports: runbooks 4100, emergency 4101, speak 4102, customers 4103;
Dev-Proxys 9100–9102 (`--console 4103`). go braucht Postgres → nur Unit-Tests. emergency: lokal
kein better-sqlite3-Binding für Node 22 (ABI-Fehler) → Tests, die ohne DB laufen; Rest CI.

## runbooks (größter Teil)

1. Interne Endpunkte: `GET /api/internal/attention` → überfällige Durchläufe (warning; > 7 Tage
   critical), fällige Wartungs-Runbooks (info), Pflichtschritt übersprungen ohne Nachweis (info);
   `GET /api/internal/search` → Vorlagen + laufende Durchläufe; `summary` mit `kind:"runbook"`
   (laufend x/y, überfällig). Deep-Links: `?customer=<uuid>` (search + Hash) zusätzlich zu
   `customerId`; uuid → central_id; `#/runs/new?customer=<uuid>&template=` startet einen Durchlauf
   vorbelegt (Kundenchip-Aktion „Runbook starten" zeigt auf `https://runbooks.<d>/?customer=<uuid>`
   → Vorlagenwahl mit Kunde vorbelegt).
2. **Arbeitsmodus** (UX 8): Ansicht `#/runs/:id/step/:n` — aktueller Schritt groß, vorheriger/
   nächster, Gesamtfortschritt, Kunde + Objekt dauerhaft im Kopf, Beschreibung, Notiz mit
   Auto-Save-Anzeige (`.autosave-status`), Nachweis-Anhang je Schritt (Dateiupload klein, falls
   Anhänge im Datenmodell fehlen: Textnachweis + Link-Feld; keine Fake-Uploads), Überspringen mit
   Begründung (bestehend), verknüpftes Ticket (Feld `ticket_ref` am Durchlauf, Link), benötigte
   Zugangsdaten/Dokumente: nur Link zur doku-Kundenakte (`https://doku.<d>/?customer=<uuid>`),
   Unterbrechen/Fortsetzen (Durchlauf merkt `current_step`), Mobil < 640 px ist der Arbeitsmodus die
   Standardansicht laufender Durchläufe, Listenansicht über „Alle Schritte". Tastatur: Enter =
   Erledigt, Pfeile vor/zurück nur, wenn kein Feld fokussiert.
3. A11y/Shell: Vertrag 2.5, Skip-Link, `<main id="main">`, Tabellen caption/scope, kritische Aktion
   „Durchlauf abbrechen/löschen" getrennt + Bestätigung mit Objekt; Print-Hex unangetastet.
4. Assistent-Profil: „Runbook-Assistent", Beispiele „Erkläre den nächsten Schritt", „Welche
   Nachweise fehlen im Durchlauf?", „Bereite den Abschlussbericht vor". Ohne Backend nur Profil.

## emergency
`summary`: 403 → 404 (Wunsch 2); `?customer=<uuid>` Query-Variante (uuid → central_id → `#/kunden/
<lokal>`); `summary`-URLs uuid; `attention` (Handbuch unvollständig = info, Notfallkarte älter als
12 Monate = info); `search` (Kunden-Handbücher). Shell-Einbindung, Skip-Link, `<main id="main">`,
Print-Regel blendet Shell aus (`@media print .shell-nav, .shell-customer { display:none }` in
`emergency/public/styles.css`). Tabellen caption/scope.

## go
`routes/internal.js`: 404 für unbekannte `customer_central_id` (Wunsch 3); Indexe auf
`customer_central_id` für mailings/pixels/images/files/sites in `schema.sql` (idempotent `IF NOT
EXISTS`; prüfen, wie go Schemaänderungen anwendet); `attention` (fehlgeschlagene Sendungen/
abgelaufene Links = info), `search` (Kampagnen/Links); Shell-Einbindung; Tabellen caption/scope;
hart codierte Farben `styles.css:128,257,273,276` → Alias-Tokens.

## speak
`?customer=<uuid>` (uuid → central_id); `summary`-URL uuid; Shell-Einbindung mit
`data-shell-customer="off"`? Nein — speak hat Kundenbezug (Bibliothek je Kunde) → ohne Attribut.
Skip-Link, main-id, Tabellen.

Tests je App ergänzen (Endpunkte, Deep-Link-Parsing). Screenshots runbooks Arbeitsmodus
hell/dunkel/390 nach `docs/plans/qa/runbooks/`. `docs/module/runbooks.md` aktualisieren.
