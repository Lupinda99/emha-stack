// Einordnung JEDER Route des Kundenstamms für Konten mit Kundenkreis (Spec „Rechte je Kunde" 4.2,
// Paket P4). Die erste passende Regel gilt; was hier nicht steht, ist unter /api/ für beschränkte
// Konten zu (404, fail-closed). Unbeschränkte und Superuser berührt der Riegel nicht.
//
// Der Kundenstamm führt die zentrale Kundenkennung selbst: lokale ID = zentrale ID (idType "text"),
// deshalb tragen die Pfade `:id` direkt die Kundenkennung des Kreises.
//
// Klassen (stack-scope):
//   kunde              Riegel prüft den Kunden (Pfad oder Zuordnung ID → Kunde), sonst 404 wie bei unbekannter ID
//   liste              durchgelassen; der Handler filtert JEDE Abfrage mit req.scope (Zähler, Exporte, Auswahl)
//   global             Katalog/Metadaten ohne Kundendaten, Lesen für alle
//   persoenlich        eigene Einstellungen/Zustand des Benutzers
//   nur-unbeschraenkt  kundenübergreifende Verwaltung und Änderungen an globalen Katalogen: 404
//   intern             Dienstpfade (Aufrufer-Prüfung lib/caller-auth.js) — spätere Welle, hier nicht angefasst
//
// Reihenfolge: Spezielles vor Allgemeinem (z. B. /api/contacts/export.csv vor /api/contacts/:id/…).
"use strict";

module.exports = function scopeMap(db) {
  const contactStmt = db.prepare("SELECT customer_id FROM contacts WHERE id = ?");
  // Ansprechpartner → Kunde. Unbekannter Kontakt → null (Riegel: 404, byte-gleich zu einem fremden).
  const contactCustomer = (p) => {
    const row = contactStmt.get(p.id);
    return row ? row.customer_id : null;
  };

  return [
    // --- Dienstpfade (eigene Aufrufer-Prüfung, kein Benutzerkontext) --------------------------------
    { path: "/api/internal/*", class: "intern", note: "Dienst-Token + Allowlist (lib/caller-auth.js, Portal: eigene Sperre); spätere Welle" },

    // --- Console (/api/console/*): jede Route filtert selbst + Schutznetz in console-api.js ---------
    { method: "GET", path: "/api/console/nav", class: "persoenlich", note: "Einstellungen gefiltert (scopePrefs)" },
    { method: "GET", path: "/api/console/attention", class: "liste", note: "Ergebnis der Module zusätzlich nach Kundenkreis gefiltert" },
    { method: "GET", path: "/api/console/my-tickets", class: "liste", note: "Zahlen vom Service Desk für den Aufrufer; fremder Kunde im Filter = 404; Cache-Schlüssel mit Kreis" },
    { method: "GET", path: "/api/console/related", class: "liste", note: "fremder Kunde als Referenz = leer; Gruppen gefiltert" },
    { method: "GET", path: "/api/console/assistant-catalog", class: "global", note: "Übergabe-Ziele der Apps, keine Kundendaten" },
    { method: "GET", path: "/api/console/search", class: "liste", note: "eigene Kundensuche per scope.sql, Modul-Treffer gefiltert" },
    { method: "GET", path: "/api/console/deadlines", class: "liste", note: "fremder Kunde im Filter = 404; Fristen gefiltert vor den Zählern" },
    { method: "GET", path: "/api/console/customers/:id/quick", class: "kunde", customer: "id" },
    { method: "GET", path: "/api/console/prefs", class: "persoenlich", note: "Einstellungen gefiltert (scopePrefs)" },
    { method: "PUT", path: "/api/console/prefs", class: "persoenlich", note: "Antwort gefiltert (scopePrefs)" },
    { method: "POST", path: "/api/console/recent", class: "persoenlich", note: "Antwort gefiltert (scopePrefs)" },
    { method: "GET", path: "/api/console/timeline", class: "liste", note: "Ereignisse per scope.sql; ohne Kunde unsichtbar" },
    { method: "GET", path: "/api/console/today", class: "liste", note: "über attention(); gefiltert" },
    { method: "GET", path: "/api/console/bell", class: "liste", note: "Zähler über today() gefiltert; Posteingang-Zähler per scope.sqlOrGlobal (nur Zeilen mit scoped = 1)" },
    { method: "POST", path: "/api/console/attention/state", class: "persoenlich", note: "nur eigener Zustand" },
    { method: "GET", path: "/api/console/inbox", class: "liste", note: "eigene Meldungen; Liste, Seiten und Zähler per scope.sqlOrGlobal(customer_id), Zeilen ohne scoped = 1 für Beschränkte unsichtbar" },
    { method: "POST", path: "/api/console/inbox/read", class: "persoenlich", note: "markiert nur eigene, sichtbare Zeilen (scope.sqlOrGlobal); changed und unread verraten nichts über unsichtbare" },
    { method: "GET", path: "/api/console/modules", class: "global", note: "Modulliste nach Gruppen" },

    // --- Eigenes Profil und Metadaten --------------------------------------------------------------
    { method: "GET", path: "/api/me", class: "persoenlich" },
    { method: "GET", path: "/api/meta", class: "global", note: "Status, Farben, Limits, Nummernpräfix: keine Kundendaten" },
    { method: "GET,PUT", path: "/api/saved-filters", class: "persoenlich", note: "gespeicherte Filter des Benutzers" },

    // --- Kundenliste und Verwandtes (S) ------------------------------------------------------------
    { method: "GET", path: "/api/customers", class: "liste", note: "Liste, Zähler (matched/total/trashCount) und Seiten per scope.sql" },
    { method: "POST", path: "/api/customers", class: "nur-unbeschraenkt", note: "neue Kunden anlegen: nur Unbeschränkte" },
    { method: "POST", path: "/api/customers/bulk", class: "liste", note: "Ziele per req.scope.require(); fremdes Ziel lehnt die ganze Anfrage ab; Papierkorb nur Unbeschränkte" },
    { method: "GET", path: "/api/owners", class: "liste", note: "Zuständige nur aus sichtbaren Kunden" },
    { method: "GET", path: "/api/staff", class: "liste", note: "Zuständige nur aus sichtbaren Kunden; Verzeichnis ohne Kundenbezug" },
    { method: "GET", path: "/api/trash", class: "liste", note: "Papierkorb per scope.sql" },
    { method: "GET", path: "/api/contacts/trash", class: "liste", note: "Papierkorb der Ansprechpartner per scope.sql" },
    { method: "GET", path: "/api/export.csv", class: "liste", note: "Kunden-CSV per scope.sql" },
    { method: "GET", path: "/api/import/template.csv", class: "global", note: "Vorlage ohne Kundendaten" },
    { method: "POST", path: "/api/import", class: "nur-unbeschraenkt", note: "Kunden-Import legt Kunden an und gleicht Namen kundenübergreifend ab" },
    { method: "GET", path: "/api/changes", class: "liste", note: "Änderungsprotokoll per scope.sql; Einträge ohne Kunde unsichtbar" },

    // --- Kundengruppen -------------------------------------------------------------------------------
    { method: "GET", path: "/api/groups", class: "liste", note: "Katalog lesen ja, Zähler nur über sichtbare Kunden" },
    { method: "POST", path: "/api/groups", class: "nur-unbeschraenkt", note: "Gruppen verwalten: nur Unbeschränkte" },
    { method: "PATCH,DELETE", path: "/api/groups/:id", class: "nur-unbeschraenkt", note: "Gruppen verwalten: nur Unbeschränkte" },
    { method: "PUT", path: "/api/customers/:id/groups", class: "nur-unbeschraenkt", note: "Gruppenzugehörigkeit speist die Kundenkreise anderer Konten (Einstellungen): nur Unbeschränkte" },

    // --- Kunde im Pfad (R) --------------------------------------------------------------------------
    { method: "GET", path: "/api/customers/:id/logo", class: "kunde", customer: "id" },
    { method: "PUT,DELETE", path: "/api/customers/:id/logo", class: "kunde", customer: "id" },
    { method: "POST", path: "/api/customers/:id/merge-preview", class: "nur-unbeschraenkt", note: "Zusammenführen: nur Unbeschränkte" },
    { method: "POST", path: "/api/customers/:id/merge", class: "nur-unbeschraenkt", note: "Zusammenführen: nur Unbeschränkte" },
    { method: "POST", path: "/api/customers/:id/purge", class: "nur-unbeschraenkt", note: "Löschen endgültig: nur Unbeschränkte (zusätzlich requireAdmin)" },
    { method: "DELETE", path: "/api/customers/:id", class: "nur-unbeschraenkt", note: "Löschen: nur Unbeschränkte" },
    { method: "GET,PUT", path: "/api/customers/:id", class: "kunde", customer: "id" },
    { method: "PUT", path: "/api/customers/:id/custom-fields", class: "kunde", customer: "id" },
    { method: "PUT", path: "/api/customers/:id/billing", class: "kunde", customer: "id" },
    { method: "PUT", path: "/api/customers/:id/automation", class: "kunde", customer: "id" },
    { method: "PUT", path: "/api/customers/:id/portal-sections", class: "kunde", customer: "id" },
    { method: "GET", path: "/api/customers/:id/changes", class: "kunde", customer: "id" },
    { method: "POST", path: "/api/customers/:id/restore", class: "kunde", customer: "id", note: "Gegenstück zum Löschen innerhalb des eigenen Kreises (Recht customers.deaktivieren)" },
    { method: "GET,POST", path: "/api/customers/:id/contacts", class: "kunde", customer: "id" },
    { method: "GET", path: "/api/customers/:id/onboarding", class: "kunde", customer: "id" },
    { method: "POST", path: "/api/customers/:id/onboarding/check", class: "kunde", customer: "id" },
    { method: "POST", path: "/api/customers/:id/onboarding/steps/:key/run", class: "kunde", customer: "id" },
    { method: "POST", path: "/api/customers/:id/onboarding/steps/:key", class: "kunde", customer: "id" },
    { method: "GET", path: "/api/customers/:id/export-packages", class: "kunde", customer: "id" },
    { method: "POST", path: "/api/customers/:id/export-package", class: "kunde", customer: "id" },
    { method: "GET", path: "/api/customers/:id/export-package/:file", class: "kunde", customer: "id" },
    { method: "GET", path: "/api/customers/:id/cockpit", class: "kunde", customer: "id", note: "Cache-Schlüssel mit Kundenkreis" },
    { method: "GET", path: "/api/customers/:id/deadlines", class: "kunde", customer: "id", note: "Cache-Schlüssel mit Kundenkreis" },

    // --- Ansprechpartner (ID → Kunde) ---------------------------------------------------------------
    { method: "GET", path: "/api/contacts/export.csv", class: "liste", note: "Kontakte-CSV per scope.sql; explizites customerId per require()" },
    { method: "GET", path: "/api/contacts/import/template.csv", class: "global", note: "Vorlage ohne Kundendaten" },
    { method: "POST", path: "/api/contacts/import", class: "nur-unbeschraenkt", note: "ordnet Zeilen kundenübergreifend per Nummer/Name zu und meldet Treffer fremder Kunden" },
    { method: "PUT,DELETE", path: "/api/contacts/:id", class: "kunde", customer: contactCustomer },
    { method: "POST", path: "/api/contacts/:id/restore", class: "kunde", customer: contactCustomer },
    { method: "POST", path: "/api/contacts/:id/anonymize", class: "kunde", customer: contactCustomer },
    { method: "POST", path: "/api/contacts/:id/merge-preview", class: "kunde", customer: contactCustomer, note: "Ziel muss laut contactMergePreview zum selben Kunden gehören" },
    { method: "POST", path: "/api/contacts/:id/merge", class: "kunde", customer: contactCustomer, note: "Ziel muss laut contactMergePreview zum selben Kunden gehören" },
    { method: "GET", path: "/api/contacts/:id/auskunft", class: "kunde", customer: contactCustomer },
    { method: "POST", path: "/api/contacts/:id/invite", class: "kunde", customer: contactCustomer },
    { method: "POST", path: "/api/contacts/:id/revoke-sessions", class: "kunde", customer: contactCustomer },
    { method: "GET", path: "/api/contacts/:id/activity", class: "kunde", customer: contactCustomer },
    { method: "GET", path: "/api/contacts/:id/activity.csv", class: "kunde", customer: contactCustomer },

    // --- Kataloge: lesen ja, ändern nur Unbeschränkte -----------------------------------------------
    { method: "GET", path: "/api/fields", class: "global", note: "Katalog der Zusatzfelder" },
    { method: "POST", path: "/api/fields", class: "nur-unbeschraenkt", note: "globaler Katalog" },
    { method: "PUT,DELETE", path: "/api/fields/:id", class: "nur-unbeschraenkt", note: "globaler Katalog" },
    { method: "GET", path: "/api/tags", class: "liste", note: "Katalog lesen ja, Zähler nur über sichtbare Kunden" },
    { method: "POST", path: "/api/tags", class: "nur-unbeschraenkt", note: "globaler Katalog" },
    { method: "PUT,DELETE", path: "/api/tags/:name", class: "nur-unbeschraenkt", note: "globaler Katalog; Umbenennen/Löschen schreibt in alle Kunden" },
    { method: "GET", path: "/api/settings", class: "global", note: "Nummernkreis-Präfix, Papierkorb-Frist, Tag-Farben" },
    { method: "PUT", path: "/api/settings", class: "nur-unbeschraenkt", note: "globale Einstellung" },

    // --- Abgleich -------------------------------------------------------------------------------------
    { method: "GET", path: "/api/reconcile", class: "nur-unbeschraenkt", note: "Befunde sind Kundenpaare (Dubletten) und Abgleichfehler der Apps; für Beschränkte nicht aufgeschlüsselt" },
    { method: "POST", path: "/api/reconcile/run", class: "nur-unbeschraenkt" },
    { method: "POST", path: "/api/reconcile/:id/ignore", class: "nur-unbeschraenkt" },
  ];
};
