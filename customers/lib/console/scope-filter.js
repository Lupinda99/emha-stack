// Kundenkreis in der Console (Spec „Rechte je Kunde" 4.4/4.5, Paket P4).
//
// Zwei Aufgaben:
//   1. circleKey(scope): Anteil des Cache-Schlüssels. Für Unbeschränkte (und bei off/log) ist er leer,
//      damit sich an den bisherigen Schlüsseln nichts ändert; für Beschränkte steht ein Hash der
//      sichtbaren Kunden darin — zwei Konten mit anderem Kundenkreis teilen nie einen Eintrag.
//   2. Schutznetz: das zusammengeführte Ergebnis der Module wird für beschränkte Aufrufer ein zweites
//      Mal nach Kundenkreis gefiltert, falls ein Modul (noch) nicht selbst filtert. Ein Eintrag OHNE
//      Kunde zählt für Beschränkte als nicht sichtbar (wie Tickets ohne Kunde, Entscheidung 6).
//
// `scope` ist req.scope aus stack-scope. Fehlt es (interne Aufrufer, Tests), wird nichts gefiltert; die
// Routen übergeben es immer. Im Probebetrieb (log) lässt filterRows alles durch und meldet, was der
// strenge Kreis verborgen hätte.
"use strict";

const crypto = require("crypto");
const { SYSTEM } = require("@emha/stack-core/stack-scope");

// "" = unbeschränkt (Schlüssel unverändert), sonst "c:<16 Hex>" über die sortierten sichtbaren IDs.
function circleKey(scope) {
  if (!scope || scope.all) return "";
  const ids = [...scope.localIds].map(String).sort();
  return `c:${crypto.createHash("sha256").update(ids.join("|")).digest("hex").slice(0, 16)}`;
}

const orSystem = (scope) => scope || SYSTEM;

// Einträge mit `customer: { id } | null` (Attention, Suche, Fristen).
function filterByCustomerRef(items, scope) {
  return orSystem(scope).filterRows(items, (i) => (i && i.customer && i.customer.id ? i.customer.id : null));
}

// Einträge mit `customerId` (Ereignisse, Befunde).
function filterByCustomerId(items, scope, field = "customerId") {
  return orSystem(scope).filterRows(items, (i) => (i ? i[field] : null));
}

// Gruppen der „Verknüpft"-Antwort: die Module filtern selbst; hier bleibt als Schutznetz nur, dass für
// Beschränkte nichts von einem Kunden außerhalb des Kreises stehen kann, dessen Ref wir erkennen
// (emha:customers:customer:<id>). Einträge anderer Apps tragen keine Kundenkennung — sie zu verwerfen
// hieße, „Verknüpft" für Beschränkte abzuschalten; ihre Module filtern (P6).
function filterRelatedGroups(groups, scope) {
  const s = orSystem(scope);
  if (s.all && s.strict === s) return groups;
  const out = [];
  for (const g of groups) {
    const items = (g.items || []).filter((it) => {
      const m = it && typeof it.ref === "string" ? /^emha:customers:customer:(.+)$/.exec(it.ref) : null;
      return !m || s.has(m[1]);
    });
    if (items.length === (g.items || []).length) out.push(g);
    else if (items.length || (g.count || 0) > 0) out.push({ ...g, items, count: items.length });
  }
  return out;
}

// Einstellungen des Nutzers (Favoriten, zuletzt, aktiver Kunde): fremde Kunden fallen aus der Anzeige.
function scopePrefs(prefs, scope) {
  const s = orSystem(scope);
  if (!prefs || (s.all && s.strict === s)) return prefs;
  return {
    ...prefs,
    recentCustomers: s.filterRows(prefs.recentCustomers || [], (c) => (c ? c.id : null)),
    activeCustomer: prefs.activeCustomer && s.has(prefs.activeCustomer.id) ? prefs.activeCustomer : null,
  };
}

module.exports = { circleKey, filterByCustomerRef, filterByCustomerId, filterRelatedGroups, scopePrefs };
