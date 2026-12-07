// Papierkorb des Kundenstamms: was dort gelöscht wird, verschwindet hier überall.
//
// Der Pull setzt einen gelöschten Kunden zunächst nur auf `active = 0` (30 Tage Papierkorb; erst
// danach kommt der endgültige Purge). Bis dahin dürfen seine Tickets, Verträge, Zeiten und
// Wartungspläne in keiner Liste, keiner Kennzahl, keinem Bericht, keinem Auswahlfeld und in
// keinem Hintergrundjob mehr auftauchen — sonst stünde ein gelöschter Kunde weiter in den Zahlen.
//
// Damit das nicht als Dutzend verstreuter Bedingungen endet, steht hier EIN Fragment, das jede
// Abfrage einbaut, und EINE Prüffunktion für den Direktaufruf per Kennung.
//
// COALESCE(active, 1): Zeilen aus der Zeit vor dem Kundenstamm haben kein `active` — sie gelten
// als aktiv, nicht als gelöscht.
const TRASH_MESSAGE = "Kunde im Papierkorb";

// Kundenkreis (Spec 2026-12-07, 4.1): jeder Baustein bekommt den Kundenkreis als PFLICHTargument —
// `req.scope` im Handler, `SYSTEM` (ausdrücklich „alle") in Hintergrundjobs und Dienstpfaden ohne
// Benutzer. Ein Aufruf ohne Kreis wirft; ein statischer Test (test/scope-static.test.js) verbietet
// solche Aufrufe zusätzlich im Quelltext. So bleibt keine Stelle still offen.
const { SYSTEM, createScope } = require("@emha/stack-core/stack-scope");

function requireScope(scope, fn) {
  if (!scope || typeof scope.sql !== "function" || typeof scope.has !== "function") {
    throw new TypeError(`visibility.${fn}: Kundenkreis fehlt (req.scope oder SYSTEM mitgeben)`);
  }
}

// SQL-Fragment für ein WHERE: „der Kunde dieser Zeile ist nicht im Papierkorb UND im Kundenkreis".
// `column` ist die Spalte mit der Kundenkennung, optional mit Tabellen-Alias ("t.customer_id").
// Der Unterabfrage-Alias `vc_` kollidiert mit keinem Alias in diesem Projekt. Für unbeschränkte
// Konten ist der Text unverändert wie vor dem Kundenkreis.
function activeCustomerSql(column, scope) {
  requireScope(scope, "activeCustomerSql");
  const active = `EXISTS (SELECT 1 FROM customers vc_ WHERE vc_.id = ${column} AND COALESCE(vc_.active, 1) = 1)`;
  const inScope = scope.sql(column);
  return inScope === "TRUE" ? active : `(${inScope} AND ${active})`;
}

// Fertiges WHERE-Fragment mit führendem AND, für Abfragen, die schon ein WHERE haben.
function andActiveCustomer(column, scope) {
  return ` AND ${activeCustomerSql(column, scope)}`;
}

function isActiveCustomerId(db, customerId) {
  if (customerId == null) return true;
  const row = db.prepare("SELECT active FROM customers WHERE id = ?").get(customerId);
  if (!row) return false;
  return row.active == null ? true : !!row.active;
}

// Für den Direktaufruf eines Datensatzes per Kennung: sichtbar oder 404 mit klarer Meldung. Nicht
// 403 — für den Aufrufer ist ein Datensatz im Papierkorb schlicht nicht mehr da, und die Meldung
// sagt ihm, warum er ihn nicht mehr findet.
//
// Einen Kunden, den es gar nicht gibt, lässt diese Prüfung durch: dafür hat der Aufrufer seine
// eigene, genauere Meldung („Kunde nicht gefunden"). Hier geht es nur um den Papierkorb.
// Kundenkreis: ein Kunde außerhalb des Kreises antwortet ebenfalls 404 — mit der Antwort des Riegels
// („Nicht gefunden"), nicht mit der Papierkorb-Meldung, damit nichts über fremde Kunden verraten wird.
// `null` (kein Kunde) bleibt erlaubt wie bisher; Kunden im RUMPF prüft der Handler mit
// req.scope.require() (Ticket ohne Kunde gilt dort als außerhalb).
function guardCustomer(db, customerId, res, scope) {
  requireScope(scope, "guardCustomer");
  if (customerId == null) return true;
  if (!scope.has(customerId)) {
    res.status(404).json({ error: "Nicht gefunden" });
    return false;
  }
  const row = db.prepare("SELECT active FROM customers WHERE id = ?").get(customerId);
  if (!row || row.active == null || row.active) return true;
  res.status(404).json({ error: TRASH_MESSAGE });
  return false;
}

// Tabellen mit einer Kundenkennung — die Liste, die customers-sync als `refs` bekommt. Beim
// endgültigen Löschen werden genau diese Zeilen entfernt, bevor der Kunde selbst verschwindet.
// Kindtabellen ohne eigene customer_id (ticket_comments, ticket_events, ticket_tags,
// ticket_checklist, ticket_protocols, attachments, ticket_watchers, notifications, ticket_links, time_timers,
// automation_runs) hängen über ON DELETE CASCADE an `tickets` und gehen dabei mit; mail_messages
// hängt mit ON DELETE SET NULL daran und behält nur noch die Message-ID zur Dublettenerkennung.
const CUSTOMER_REFS = [
  ["tickets", "customer_id"],
  ["contracts", "customer_id"],
  ["time_entries", "customer_id"],
  ["ticket_materials", "customer_id"],
  ["recurring_tickets", "customer_id"],
  // Tiefe-Runde portal-inhalte: freigegebene Monatsberichte (festgeschriebene PDFs).
  ["portal_reports", "customer_id"],
  // Projekte light (Migration 43): gehören dem Kunden — beim Löschen weg, beim Zusammenführen mit.
  ["projects", "customer_id"],
  // Routing-Regeln „Absender-Domain → Kunde“ (lib/mailboxes.js): beim endgültigen Löschen gehen sie mit,
  // beim Zusammenführen ziehen sie zum Zielkunden.
  ["mail_rules", "customer_id"],
  // 3CX-Anrufprotokoll (lib/threecx.js): Name und Rufnummer sind personenbezogen — mit dem Kunden weg.
  ["phone_calls", "customer_id"],
  // Alarmflut je Kunde und Quelle (Migration 48, lib/alerts.js): beim Löschen weg, beim Zusammenführen mit.
  ["alert_floods", "customer_id"],
  // Muster wiederkehrender Störungen (Migration 53, lib/recurrence.js): beim Löschen weg, beim Zusammenführen mit.
  ["ticket_recurrences", "customer_id"],
  // Ortung (Migration 56): Besuche gehören zum Kunden — beim Löschen weg, beim Zusammenführen mit. Die Orte
  // (ortung_places) hängen an der zentralen Kennung und werden beim Abgleich bereinigt.
  ["ortung_visits", "customer_id"],
];

// Kundenkreise ohne Anfrage (forUser) für Bibliotheken, die ohne die Kreise der App aufgebaut werden
// (Tests von public-api/webhooks): derselbe Weg über stack-scope, Kunden aus der eigenen Tabelle, der
// Sammelkunde ohne central_id fällt dabei von selbst weg. Die App reicht ihre eigenen Kreise durch.
function fallbackScopes(db) {
  return createScope({
    app: "tickets",
    isAdmin: () => false,
    username: () => "",
    localCustomers: async (centrals) => (centrals.length
      ? db.prepare(`SELECT id, central_id FROM customers WHERE central_id IN (${centrals.map(() => "?").join(",")})`).all(...centrals)
      : []),
  });
}

module.exports = { SYSTEM, fallbackScopes, requireScope, TRASH_MESSAGE, activeCustomerSql, andActiveCustomer, isActiveCustomerId, guardCustomer, CUSTOMER_REFS };
