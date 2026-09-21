// alive-customer.js — gemeinsamer SQL-Baustein: "gehört zu einem nicht (soft-)gelöschten Kunden".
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
"use strict";

// `column` ist die bereits qualifizierte Spalte (z. B. "al.customer_id"), NIE Nutzereingabe —
// diese Funktion baut SQL-Text zusammen, keinen parametrisierten Wert.
function alive(column) {
  return `${column} IN (SELECT id FROM customers WHERE deleted_at IS NULL)`;
}

// Für Zeilen, die auch OHNE Kundenbezug gültig sind (customer_id NULL = global, z. B. ein
// RMM-Check oder eine Gerätegruppe "für alle Kunden") — die NULL-Zeile bleibt sichtbar, nur eine
// Zeile mit gesetzter, aber gelöschter customer_id fällt heraus.
function aliveOrGlobal(column) {
  return `(${column} IS NULL OR ${alive(column)})`;
}

module.exports = { alive, aliveOrGlobal };
