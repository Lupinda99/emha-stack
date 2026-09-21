# Auftrag: customers — Papierkorb mit 30 Tagen und endgültiges Löschen (2026-09-21)

Zuständigkeit: `customers/` außer `customers/client/customers-sync.js` (die Bibliothek ist bereits
angepasst: ein Kunde mit `purgedAt` im since-Pull führt in den Apps zu `adapter.purge()` — lokale
Zeile samt referenzierender Zeilen wird gelöscht) und `docs/module/customers.md`. Keine Commits.
Vorher lesen: `customers/server.js`, `customers/lib/db.js`, `customers/public/app.js`,
`customers/test/internal.test.js`, `docs/superpowers/specs/2026-09-21-kundenstamm-design.md`.

Anforderung des Nutzers: Was gelöscht wird, ist systemweit weg — aber 30 Tage lang in einem
Papierkorb „Zuletzt gelöscht" wiederherstellbar. Danach endgültig, in allen Apps.

1. Schema (neuer `migrate()`-Schritt, additiv): `customers.purged_at INTEGER NULL`,
   `meta.trash_days` (Vorgabe 30, in den Einstellungen änderbar 7–365).
2. Täglicher Job (beim Start und dann alle 24 h, `unref`; Funktion `purgeExpired(db, now)` in
   `lib/trash.js`, rein testbar): Kunden mit `deleted_at < now - trash_days` und `purged_at IS
   NULL` → `purged_at = now`, `version = next`, Kontakte des Kunden hart löschen, Notizen/
   custom_json/Adresse/E-Mail/Telefon leeren (Name und Nummer bleiben als Tombstone für das
   Protokoll), Protokolleintrag „endgültig gelöscht". Zusammengeführte Kunden (`merged_into`)
   werden nie gepurgt (ihr Tombstone ist die Weiche).
3. Interne API: `GET /api/internal/customers?since=` liefert `purgedAt` mit; gepurgte Kunden
   sind für `match` unsichtbar (Name wieder frei), `GET /api/internal/customers/:id` → 410.
4. SSO-API/UI: Papierkorb zeigt je Kunde „wird endgültig gelöscht am <Datum>" und für admins
   die Aktion „Jetzt endgültig löschen" (`POST /api/customers/:id/purge`, Bestätigungsdialog mit
   Text „In allen Modulen werden Tickets, Dokumente, Geräte und Verläufe dieses Kunden entfernt.
   Das lässt sich nicht rückgängig machen."); Wiederherstellen nur solange nicht gepurgt;
   Einstellungen: Feld „Papierkorb-Frist (Tage)". Änderungsprotokoll-Ansicht zeigt gepurgte
   Kunden ausgegraut mit Wort „endgültig gelöscht".
5. Kundenliste/Kundenakte: gelöschte Kunden nie in Auswahl/Cockpit; Cockpit einer gelöschten
   Akte zeigt Hinweis „Im Papierkorb — Cockpit ausgesetzt".
6. Tests (≥ 12): purgeExpired (Frist, Grenze, merged nie, Kontakte weg, Tombstone-Felder,
   version steigt), since-Pull mit purgedAt, match ignoriert gepurgte, 410, POST purge nur admins,
   Restore nach purge → 409, Einstellungs-Validierung.
7. `docs/module/customers.md`: Abschnitt „Papierkorb und endgültiges Löschen" (was in den Apps
   passiert: erst inaktiv/ausgeblendet, nach der Frist überall entfernt).

Prüfung: portables Node 22 aus dem Scratchpad, `--test "test/*.test.js"`. Abgabe: Dateien,
wörtliche Schlusszeilen der Tests, bewusst nicht gebaut.
