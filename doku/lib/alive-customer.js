// alive-customer.js — gemeinsamer SQL-Baustein: "gehört zu einem nicht (soft-)gelöschten Kunden
// im Kundenkreis des Aufrufers".
//
// Anlass (2026-09-21): der am 2026-09-18 gelöschte Kunde "Bopp" (customers.deleted_at gesetzt)
// tauchte im RMM-Bereich weiter auf — rmm-routes.js, rmm-monitor.js und Teile von server.js lasen
// Geräte/Alerts/Checks/Gruppen ohne jeden Blick auf customers.deleted_at. Jede der betroffenen
// Abfragen bräuchte sonst ihren eigenen handgeschriebenen Filter (und einen davon zu vergessen ist
// genau das, was hier passiert ist) — ein einziger, an einer Stelle geprüfter Textbaustein macht
// das Vergessen unwahrscheinlicher.
//
// Bewusst eine Unterabfrage (`IN (SELECT id FROM customers WHERE deleted_at IS NULL)`) statt eines
// zusätzlichen JOIN: die aufrufende Abfrage hat oft schon einen anderen JOIN/Alias auf customers
// (oder gar keinen), und die Unterabfrage lässt sich an jede WHERE-Klausel anhängen, ohne von
// einem bestimmten Alias abzuhängen. customers ist winzig — der Subquery-Scan kostet nichts.
//
// Kundenkreis (Rechte je Kunde, Spec 4.1, 2026-12-07): `scope` ist PFLICHT — `req.scope` einer
// Anfrage oder ausdrücklich `SYSTEM` (@emha/stack-core/stack-scope) für Hintergrundläufe ohne
// Benutzer. Ein Aufruf ohne Kundenkreis wirft, statt still alle Kunden zu liefern; der statische
// Test (alive-scope-static.test.js) verbietet zusätzlich Aufrufe ohne zweites Argument. Bei einem
// unbeschränkten Kreis ist der Text unverändert (scope.sql() = "TRUE" wird weggelassen).
"use strict";

function checkScope(scope, fn) {
  if (!scope || typeof scope.sql !== "function" || typeof scope.sqlOrGlobal !== "function") {
    throw new TypeError(`${fn}(column, scope): Kundenkreis fehlt — req.scope oder SYSTEM übergeben`);
  }
  return scope;
}

// `column` ist die bereits qualifizierte Spalte (z. B. "al.customer_id"), NIE Nutzereingabe —
// diese Funktion baut SQL-Text zusammen, keinen parametrisierten Wert.
function alive(column, scope) {
  checkScope(scope, "alive");
  const base = `${column} IN (SELECT id FROM customers WHERE deleted_at IS NULL)`;
  const inScope = scope.sql(column);
  return inScope === "TRUE" ? base : `(${base} AND ${inScope})`;
}

// Für Zeilen, die auch OHNE Kundenbezug gültig sind (customer_id NULL = global, z. B. ein
// RMM-Check oder eine Gerätegruppe "für alle Kunden") — die NULL-Zeile bleibt sichtbar, nur eine
// Zeile mit gesetzter, aber gelöschter oder fremder customer_id fällt heraus. NUR ZUM LESEN: eine
// globale Zeile ändern dürfen allein Unbeschränkte (requireUnrestricted in lib/rmm-scope.js).
function aliveOrGlobal(column, scope) {
  checkScope(scope, "aliveOrGlobal");
  return `(${column} IS NULL OR ${alive(column, scope)})`;
}

module.exports = { alive, aliveOrGlobal };
