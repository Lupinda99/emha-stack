// rmm-scope.js — Kundenkreis (Rechte je Kunde, Spec 4.1/4.2) für die RMM-Routen in doku.
//
// Der Riegel (scope-map, Paket P1) setzt `req.scope` und prüft Routen mit Kunden-/Datensatz-ID im
// Pfad. Was hier steht, ist der Teil im Handler:
//   - Listen, Zähler, Dashboards filtern jede Abfrage mit scope.sql()/alive(column, scope).
//   - Ziele aus dem Rumpf (Massenaktion, Jobziele, Bulk-IDs) werden gegen den Kreis geprüft; liegt
//     EIN Ziel außerhalb, wird die ganze Anfrage abgelehnt (ScopeDeniedError → 404 über
//     scopes.errorHandler(), byte-gleich zu einer unbekannten ID).
//   - Zeilen ohne Kunden (customer_id NULL = global) lesen alle über sqlOrGlobal, ändern dürfen sie
//     nur Unbeschränkte.
// Fehlt req.scope, ist der Riegel nicht eingehängt: dann wird geworfen (500), nie still „alle".
"use strict";

const { ScopeDeniedError } = require("@emha/stack-core/stack-scope");

function scopeOf(req) {
  const s = req && req.scope;
  if (!s || typeof s.sql !== "function" || typeof s.require !== "function") {
    throw new Error("Kundenkreis fehlt (req.scope) — Riegel nicht eingehängt");
  }
  return s;
}

// Ist der Kreis unbeschränkt? Wie scope.all — im Probebetrieb (log) ist scope.all aber immer wahr,
// obwohl der gerechnete (strenge) Kreis beschränkt sein kann. Dann bleibt die Antwort true (log sperrt
// nie), die Stelle meldet aber, dass `on` hier verweigern bzw. einschränken würde (Review W1 Nr. 8:
// sonst unterschätzt der Probebetrieb, was `on` sperrt). `what` benennt die Stelle in der Meldung
// (Grund `log-<what>`). Jede Entscheidung im Handler über „alle Kunden?" läuft über diese Funktion,
// nie über scope.all direkt (statischer Test in rmm-scope.test.js).
function unrestricted(scope, what = "nur-unbeschraenkt") {
  if (!scope || !scope.all) return false;
  const strict = scope.strict;
  if (strict && strict !== scope && !strict.all) report(scope, what);
  return true;
}

// Meldung „würde verweigern" im Probebetrieb über den Melder des Kreises (stack-scope reicht ihn nur
// über _shadow heraus; Wunsch ans Fundament: öffentliches scope.report()).
function report(scope, what, customer) {
  try {
    if (typeof scope._shadow === "function") scope._shadow(what, customer == null ? null : customer);
  } catch (err) {
    console.error("kundenkreis: Meldung fehlgeschlagen:", err && err.message);
  }
}

// Zeilen ohne Kunden (global) ändern, kundenübergreifende Verwaltung: nur Unbeschränkte.
// Im Probebetrieb (log) läuft die Anfrage wie bisher, gemeldet wird die Ablehnung, die `on` träfe.
function requireUnrestricted(scope, what = "requireUnrestricted") {
  if (!unrestricted(scope, what)) throw new ScopeDeniedError();
  return true;
}

// Kunde eines Ziels aus dem Rumpf: null/leer = global → nur Unbeschränkte; sonst require().
function requireCustomerOrGlobal(scope, customerId) {
  if (customerId == null || customerId === "") return requireUnrestricted(scope, "global-aendern");
  return scope.require(customerId);
}

// Darf der Kreis einen Kunden aus dem Rumpf benutzen? null/leer = global → nur Unbeschränkte. Der
// Handler antwortet bei false GENAU wie bei einem unbekannten Kunden (eine 404-Form je Handler, keine
// Auskunft über fremde Kunden). Unbeschränkt immer true; im Probebetrieb (log) true mit Meldung.
function allows(scope, customerId) {
  if (customerId == null || customerId === "") return unrestricted(scope, "global-aendern");
  return scope.has(customerId);
}

// Tabellen, deren Zeilen eine eigene customer_id tragen. Nur feste Namen (kein Nutzertext im SQL).
const CUSTOMER_TABLES = new Set([
  "rmm_agents", "rmm_alerts", "rmm_checks", "rmm_device_groups", "rmm_maintenance", "general_devices",
  "rmm_jobs", "rmm_incidents", "rmm_policies", "rmm_automation_rules", "rmm_notification_rules",
]);

// Alle Kunden der genannten Zeilen gegen den Kreis prüfen (Sammelaktion: ganz oder gar nicht).
// Unbekannte IDs zählen nicht (der Handler behandelt sie wie bisher); globale Zeilen (NULL) nur für
// Unbeschränkte (allowGlobal: globale Zeilen gelten als sichtbar, z. B. eine Gruppe „für alle Kunden" als
// Ziel eines kundengebundenen Jobs — die Engine schneidet die Ziele dann auf den Kunden des Jobs).
// Unbeschränkt: keine Abfrage.
async function requireRows(scope, db, table, ids, { allowGlobal = false } = {}) {
  if (!CUSTOMER_TABLES.has(table)) throw new TypeError(`rmm-scope: unbekannte Tabelle ${table}`);
  if (scope.all && scope.strict === scope) return true;
  const list = (Array.isArray(ids) ? ids : [ids]).map(Number).filter((n) => Number.isInteger(n) && n > 0);
  if (!list.length) return true;
  const { rows } = await db.query(`SELECT DISTINCT customer_id FROM ${table} WHERE id = ANY($1::int[])`, [list]);
  if (!allowGlobal && rows.some((r) => r.customer_id == null)) requireUnrestricted(scope);
  const customers = rows.map((r) => r.customer_id).filter((c) => c != null);
  if (customers.length) scope.require(customers);
  return true;
}

module.exports = { scopeOf, allows, unrestricted, requireUnrestricted, requireCustomerOrGlobal, requireRows, ScopeDeniedError };
