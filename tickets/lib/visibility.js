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

// SQL-Fragment für ein WHERE: „der Kunde dieser Zeile ist nicht im Papierkorb".
// `column` ist die Spalte mit der Kundenkennung, optional mit Tabellen-Alias ("t.customer_id").
// Der Unterabfrage-Alias `vc_` kollidiert mit keinem Alias in diesem Projekt.
function activeCustomerSql(column) {
  return `EXISTS (SELECT 1 FROM customers vc_ WHERE vc_.id = ${column} AND COALESCE(vc_.active, 1) = 1)`;
}

// Fertiges WHERE-Fragment mit führendem AND, für Abfragen, die schon ein WHERE haben.
function andActiveCustomer(column) {
  return ` AND ${activeCustomerSql(column)}`;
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
function guardCustomer(db, customerId, res) {
  if (customerId == null) return true;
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

module.exports = { TRASH_MESSAGE, activeCustomerSql, andActiveCustomer, isActiveCustomerId, guardCustomer, CUSTOMER_REFS };
