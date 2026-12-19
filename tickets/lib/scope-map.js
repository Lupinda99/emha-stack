// Kundenkreis („Rechte je Kunde", Spec 2026-12-07, 4.2): Einordnung JEDER Route von tickets für den
// zentralen Riegel (`scopes.guard(...)` in server.js). Die erste passende Regel gilt; eine Route unter
// /api/, die hier fehlt, ist für beschränkte Konten 404 (fail-closed). Für unbeschränkte Konten und
// Superuser tut der Riegel nichts.
//
// Klassen (Bedeutung für ein BESCHRÄNKTES Konto):
//   kunde              der Riegel löst Pfad → Kunde auf und antwortet 404, wenn er nicht im Kreis liegt
//                      (auch bei unbekannter ID: dieselbe Antwort, byte-gleich).
//   liste              durchgelassen; der Handler filtert JEDE Abfrage mit req.scope und prüft Kunden im
//                      Rumpf mit req.scope.require().
//   global             Kataloge ohne Kundendaten, eigenes Profil.
//   persoenlich        eigene Einstellungen/Daten des Benutzers ohne Kundenbezug.
//   nur-unbeschraenkt  404 — kundenübergreifende Verwaltung, Kataloge ändern (Entscheidung 3).
//   intern/oeffentlich eigener Prüfweg (Dienst-Token, API-Schlüssel, Formular-Token) — Welle 2 (P6/P7).
//
// Pfad → Kunde: Ticket, Kind-Objekte (Anhang, Protokoll, Termin, Checkliste, Zeit, Material),
// Vertrag, Projekt (+ Aufgabe), Angebot, Abrechnungslauf, Wiederkehrendes, Störungsmuster, Besuch.
// Die Auflösung steht in lib/permissions.js (customerForPath), damit Riegel und Tests dieselbe nutzen.
"use strict";

const PERMISSIONS = require("./permissions");

module.exports = function scopeMap(db) {
  const resolve = (kind) => (params) => PERMISSIONS.customerFor(db, kind, params.id);
  const ticket = resolve("ticket");
  return [
    // --- Dienstpfade und Öffentliches: eigener Prüfweg, spätere Welle -------------------------------
    { path: "/api/internal/*", class: "intern", note: "Dienst-Token; mit X-Console-Actor filtert der Handler nach dessen Kreis (consoleScope, P6)" },
    { path: "/api/public/v1/*", class: "oeffentlich", note: "API-Schlüssel; Kreis des Besitzers (req.apiKey.scope), Schreiben als Selbstaufruf durch diesen Riegel" },
    { path: "/api/public/*", class: "oeffentlich", note: "Formular-/Status-Token, Kalender-Feed per Token (P7), 3CX, OwnTracks" },

    // --- Eigenes Profil, Kataloge ------------------------------------------------------------------
    { method: "GET", path: "/api/me", class: "global" },
    { path: "/api/me/prefs/:key", class: "persoenlich" },
    { path: "/api/me/favorites/*", class: "liste", note: "Auflösung der Namen mit req.scope (user-nav.js)" },
    { path: "/api/me/recent", class: "liste", note: "Auflösung der Namen mit req.scope (user-nav.js)" },
    { method: "GET", path: "/api/users", class: "liste", note: "Arbeitszähler nur über Kunden im Kreis" },
    { method: "GET", path: "/api/branding/company-logo", class: "global" },
    { method: "GET", path: "/api/branding/customer-logo/:centralId", class: "kunde", customer: (p) => PERMISSIONS.customerFor(db, "central", p.centralId) },
    { method: "GET", path: "/api/meta", class: "global", note: "Status, Kategorien, Grenzen — keine Kundendaten" },
    { method: "GET", path: "/api/teams", class: "liste", note: "Ticketzähler je Gruppe nur über Kunden im Kreis" },
    { method: "GET", path: /^\/api\/(categories|tags|activity-types)$/, class: "liste", note: "Nutzungszähler nur über Kunden im Kreis" },
    { method: "GET", path: /^\/api\/(templates|articles|text-templates)$/, class: "global" },
    { method: "GET", path: "/api/templates/:id", class: "global" },
    { method: "POST", path: "/api/text-templates/:id/render", class: "liste", note: "Ticket-/Kundenbezug im Rumpf wird mit req.scope geprüft" },
    { method: "POST", path: "/api/text-templates/:id/use", class: "global", note: "zählt nur die Nutzung hoch" },
    { path: /^\/api\/(teams|categories|tags|templates|activity-types|articles|text-templates)\/.+$/, class: "nur-unbeschraenkt", note: "Katalog ändern (Entscheidung 3)" },
    { path: /^\/api\/(teams|categories|tags|templates|activity-types|articles|text-templates)$/, class: "nur-unbeschraenkt", note: "Katalog anlegen (Entscheidung 3)" },
    { path: "/api/settings", class: "nur-unbeschraenkt" },
    { path: "/api/settings/*", class: "nur-unbeschraenkt", note: "Einstellungen, Postfächer, Mail-Regeln (Domain → Kunde), 3CX, Ortung, API-Schlüssel, Webhooks" },
    { path: "/api/automations", class: "nur-unbeschraenkt", note: "Automatisierungen mit Kundenfiltern wirken auf alle Kunden" },
    { path: "/api/automations/*", class: "nur-unbeschraenkt" },
    { method: "GET", path: "/api/assistant/profile", class: "global", note: "festes Profil des Widgets, keine Kundendaten" },
    { method: "OPTIONS", path: "/api/assistant/interpret", class: "global", note: "Das Widget fragt per OPTIONS, ob es den Assistenten hier gibt (Allow: POST); ohne diese Zeile bliebe sein Knopf für Beschränkte verborgen (Probebetrieb 12-07). Express antwortet selbst, kein Handler, keine Daten" },
    { method: "POST", path: "/api/assistant/interpret", class: "liste", note: "Kontext (Kunden, Tickets, Suche, einzelnes Ticket) nur aus req.scope (P6); Handlungen laufen danach über die normalen Routen" },

    // --- Kunden ------------------------------------------------------------------------------------
    { method: "GET", path: "/api/customers", class: "liste" },
    { method: "POST", path: "/api/customers", class: "nur-unbeschraenkt", note: "neuer Kunde läge außerhalb jedes Kreises" },
    { method: "DELETE", path: "/api/customers/:id", class: "nur-unbeschraenkt", note: "deaktiviert im zentralen Kundenstamm (alle Apps)" },
    { path: "/api/customers/:id", class: "kunde", customer: "id" },
    { path: "/api/customers/:id/*", class: "kunde", customer: "id" },

    // --- Tickets -----------------------------------------------------------------------------------
    { method: "GET,POST", path: "/api/tickets", class: "liste", note: "POST: Kunde im Rumpf req.scope.require()" },
    { method: "GET", path: "/api/ticket-trash", class: "liste", note: "Papierkorb: Liste mit req.scope (lib/ticket-trash.js)" },
    { method: "POST", path: "/api/tickets/bulk", class: "liste", note: "alle Tickets und der Zielkunde müssen im Kreis liegen, sonst ganze Anfrage 404" },
    { path: "/api/tickets/:id", class: "kunde", customer: ticket },
    { path: "/api/tickets/:id/*", class: "kunde", customer: ticket, note: "Unterpfade mit zweiter Ticket-ID (Links, Zusammenführen, Eltern) prüft der Handler" },
    { path: "/api/attachments/:id/*", class: "kunde", customer: resolve("attachment") },
    { path: "/api/protocols/:id/*", class: "kunde", customer: resolve("protocol") },
    { path: "/api/appointments/:id", class: "kunde", customer: resolve("appointment") },
    { path: "/api/checklist/:id", class: "kunde", customer: resolve("checklist") },
    { path: "/api/time-entries/:id", class: "kunde", customer: resolve("time") },
    { path: "/api/materials/suggest", class: "liste" },
    { path: "/api/materials/:id", class: "kunde", customer: resolve("material") },
    { method: "GET", path: "/api/time-entries", class: "liste" },
    { method: "GET", path: "/api/appointments", class: "liste" },
    { method: "GET", path: "/api/notifications", class: "liste", note: "nur Benachrichtigungen zu Tickets im Kreis" },
    { method: "POST", path: "/api/notifications/read", class: "persoenlich", note: "markiert nur eigene Benachrichtigungen" },
    { method: "GET", path: "/api/timer", class: "liste", note: "eigener Timer; Ticket außerhalb des Kreises wird nicht gezeigt" },
    { method: "POST", path: "/api/timer/stop", class: "liste", note: "bucht auf das Ticket des Timers: req.scope.require()" },
    { path: "/api/views", class: "persoenlich", note: "gespeicherte Filter, keine Kundendaten" },
    { path: "/api/views/:id", class: "persoenlich" },

    // --- Verträge ----------------------------------------------------------------------------------
    { method: "GET,POST", path: "/api/contracts", class: "liste", note: "POST: req.scope.require(customerId)" },
    { path: "/api/contracts/:id", class: "kunde", customer: resolve("contract") },
    { path: "/api/contracts/:id/*", class: "kunde", customer: resolve("contract") },

    // --- Wiederkehrende Störungen ------------------------------------------------------------------
    { method: "GET", path: "/api/recurrences", class: "liste" },
    { method: "GET", path: "/api/problems", class: "liste" },
    { path: "/api/recurrences/:id", class: "kunde", customer: resolve("recurrence") },
    { path: "/api/recurrences/:id/*", class: "kunde", customer: resolve("recurrence") },

    // --- Projekte ----------------------------------------------------------------------------------
    { method: "GET,POST", path: "/api/projects", class: "liste", note: "POST: req.scope.require(customerId)" },
    { path: "/api/projects/:id", class: "kunde", customer: resolve("project") },
    { path: "/api/projects/:id/*", class: "kunde", customer: resolve("project") },
    { path: "/api/project-tasks/:id", class: "kunde", customer: resolve("projectTask") },

    // --- Disposition, Kalender ---------------------------------------------------------------------
    { path: "/api/dispatch/*", class: "liste" },
    { path: "/api/ical/feed", class: "persoenlich", note: "eigener Abo-Link des Kontos (Anlegen, Stand, Erneuern, Widerrufen) — kein Parameter nennt ein anderes Konto; auch Beschränkte (Entscheidung 2026-12-08). Der öffentliche Feed (/api/public/ical/*, Token) filtert bei jedem Abruf nach dem frischen Kreis des Besitzers" },

    // --- Angebote ----------------------------------------------------------------------------------
    { method: "GET,POST", path: "/api/quotes", class: "liste", note: "POST: req.scope.require(customerId)" },
    { path: "/api/quotes/:id", class: "kunde", customer: resolve("quote") },
    { path: "/api/quotes/:id/*", class: "kunde", customer: resolve("quote") },

    // --- Abrechnung --------------------------------------------------------------------------------
    { method: "GET", path: "/api/billing/templates", class: "global" },
    { method: "GET", path: "/api/billing/unit-classes", class: "global" },
    { method: "PUT", path: "/api/billing/unit-classes", class: "nur-unbeschraenkt", note: "globaler Katalog" },
    { method: "GET", path: /^\/api\/billing\/(overview|preview)$/, class: "liste" },
    { method: "GET,POST", path: "/api/billing/runs", class: "liste", note: "POST: Zielkunde req.scope.require(); „alle Kunden“ = alle Kunden im Kreis" },
    { path: "/api/billing/runs/:id", class: "kunde", customer: resolve("billingRun") },
    { path: "/api/billing/runs/:id/*", class: "kunde", customer: resolve("billingRun") },

    // --- Wartungspläne (Wiederkehrendes) -----------------------------------------------------------
    { method: "GET", path: "/api/recurring/calendar", class: "liste" },
    { method: "GET,POST", path: "/api/recurring", class: "liste", note: "POST: req.scope.require(customerId)" },
    { path: "/api/recurring/:id", class: "kunde", customer: resolve("recurring") },
    { path: "/api/recurring/:id/*", class: "kunde", customer: resolve("recurring") },

    // --- Berichte, Kennzahlen ----------------------------------------------------------------------
    { path: "/api/reports/*", class: "liste", note: "Kunde im Query/Rumpf: req.scope.require(); ohne Kunde nur der Kreis" },
    { method: "GET", path: "/api/csat/summary", class: "liste" },
    { method: "GET", path: "/api/dashboard", class: "liste" },

    // --- Telefon, Ortung ---------------------------------------------------------------------------
    { method: "GET", path: "/api/calls/lookup", class: "liste", note: "Anrufer-Popup: Treffer außerhalb des Kreises fallen weg" },
    { path: "/api/ortung/me", class: "persoenlich" },
    { path: "/api/ortung/me/*", class: "persoenlich" },
    { method: "GET", path: "/api/ortung/visits", class: "liste" },
    { path: "/api/ortung/visits/:id/*", class: "kunde", customer: resolve("visit") },
  ];
};
