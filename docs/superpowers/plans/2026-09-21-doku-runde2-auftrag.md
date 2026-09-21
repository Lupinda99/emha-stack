# Auftrag: Dokumentation nachziehen — Runde 2 (Kundenstamm, tickets Stufe 1+2, doku-Ausbau)

Nur diese Dateien anfassen: `CHANGELOG.md`, `README.md`, `docs/produkt/modul-uebersicht.md`,
`docs/module/README.md`, `docs/betrieb/README.md`, `docs/betrieb/rechte.md` (ein Satz zu
Dokumentvorlagen/Asset-Typen nur für admins). Keine Commits. Quellen (lesen, nicht raten):
`docs/superpowers/specs/2026-09-21-kundenstamm-design.md`, `docs/module/customers.md`,
`docs/module/tickets.md`, `docs/module/doku.md`, `docs/module/runbooks.md`,
`docs/module/emergency.md`, `docs/betrieb/installation.md` (Dienste-Tabelle, Fremddienste),
`git log --oneline -15`, `git diff --stat HEAD~3` und die Modul-Handbücher.

1. `CHANGELOG.md`: neuer Abschnitt `[Unreleased] — 2026-09-21 (Runde 2)` mit Hinzugefügt
   (customers-Dienst, Kundenstamm-Anbindung aller Apps, tickets: Tags/Kategorien/Vorlagen/
   Checklisten/Anhänge/IMAP-Eingang/Antworten per Mail/Beobachter/Verwaltung + Stufe 2 laut
   docs/module/tickets.md, doku: Kundendokumente, Flexible Assets, Verknüpfungen, Ablauf-Dashboard,
   Erneuerungs-Erinnerung), Geändert (go liest Kunden aus dem Kundenstamm; `#/lizenzen-ablauf`
   → `#/ablauf`; Sammelkunde „Unzugeordnet" in tickets), Migrationen (doku 014–016), neue
   Umgebungsvariablen (CUSTOMERS_*, TICKETS_IMAP_*, ANTHROPIC_API_KEY für tickets).
2. `README.md`: Modultabelle um `customers` (an erster Stelle) ergänzen, tickets/doku-Zeilen um
   die neuen Funktionen erweitern, Abschnitt „Aufbau" um einen Satz zum Kundenstamm (eine Quelle,
   Caches in den Apps).
3. `docs/produkt/modul-uebersicht.md`: Block für `customers`; tickets- und doku-Blöcke um die
   neuen Kernfunktionen ergänzen; Tabelle „Modul × Fremddienst × Datenhaltung × öffentlich" um
   customers und die neuen öffentlichen Pfade von tickets (`/f/<token>`, `/t/<token>`) ergänzen.
4. `docs/module/README.md`: Zeile für customers; Stand-Spalte der geänderten Handbücher.
5. `docs/betrieb/README.md`: Hintergrundjobs-Tabelle um die neuen Jobs (Kundenstamm-Pull 60 s
   in jeder App, tickets IMAP-Poll 60 s, tickets Minutenjob für Wartungspläne/Automationen)
   ergänzen — nur, was die Handbücher belegen.

Abgabe: Dateien mit Zeilenzahl, drei Sätze zu bewusst Weggelassenem.
