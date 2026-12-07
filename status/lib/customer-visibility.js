// Zentraler Helfer: ein Kunde im Papierkorb (customers.active = 0) blendet alle seine Datensätze
// überall aus — Listen, Übersichten, Kennzahlen, Berichte, Auswahlfelder und Hintergrundjobs
// behandeln sie wie nicht vorhanden (siehe docs/superpowers/plans/
// 2026-09-21-kundenstamm-papierkorb-app-auftrag.md). Ein Datensatz ohne Kunden (customer_id NULL)
// ist nie betroffen. Endgültiges Löschen (Papierkorb im Kundenstamm nach 30 Tagen geleert) läuft
// separat über lib/customers-sync.js' adapter.purge() beim Pull — dieser Helfer ist nur für die
// Sichtbarkeit lebender Zeilen zuständig.
"use strict";

// SQL-Fragment für eine WHERE-Klausel, z. B. in lib/scheduler.js' Tick-Abfragen, wo ein zweiter
// Query pro Zeile (isCustomerVisible) den Tick unnötig verlangsamen würde.
// Kundenkreis (Spec 2026-12-07, 4.1): `scope` ist Pflicht — req.scope, ein Kreis aus forUser() oder
// ausdrücklich SYSTEM für Hintergrundläufe. Ohne wirft der Aufruf (und scripts/test/kundenkreis-
// static.test.js findet ihn vorher). Für unbeschränkte Kreise ist der Text unverändert wie vorher;
// für beschränkte kommt `scope.sql(column)` dazu (Zeilen ohne Kunden fallen dann weg).
function visibleCustomerSql(column, scope) {
  if (typeof column !== "string" || !column) throw new TypeError("visibleCustomerSql(column, scope): Spalte fehlt");
  if (!scope || typeof scope.sql !== "function") throw new TypeError("visibleCustomerSql(column, scope): Kundenkreis fehlt — req.scope oder SYSTEM übergeben");
  const base = `(${column} IS NULL OR ${column} NOT IN (SELECT id FROM customers WHERE active = 0))`;
  const inScope = scope.sql(column);
  return inScope === "TRUE" ? base : `(${base} AND ${inScope})`;
}

// Für Routen, die schon eine einzelne Zeile per :id geladen haben und nur noch wissen wollen, ob
// deren Kunde sichtbar ist (kein Kunde verknüpft zählt als sichtbar).
function isCustomerVisible(db, customerId) {
  if (customerId == null) return true;
  const row = db.prepare("SELECT active FROM customers WHERE id = ?").get(customerId);
  return !!row && !!row.active;
}

// Für Listen, die schon als Array vorliegen (z. B. nach anderen JS-seitigen Filtern) — eine
// Abfrage für alle inaktiven IDs statt eines Query pro Zeile.
function inactiveCustomerIds(db) {
  return new Set(db.prepare("SELECT id FROM customers WHERE active = 0").all().map((r) => r.id));
}
function filterVisibleRows(rows, inactiveIds, column = "customer_id") {
  return rows.filter((r) => r[column] == null || !inactiveIds.has(r[column]));
}

module.exports = { visibleCustomerSql, isCustomerVisible, inactiveCustomerIds, filterVisibleRows };
