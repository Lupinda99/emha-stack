// Kundenkreis (Spec 2026-12-07): kleine Helfer für die Einordnung der Wartungsfenster. Ein Fenster
// hängt direkt an einem Kunden und/oder an einem Monitor, der selbst zu einem Kunden gehört.
"use strict";

// `monitorCustomer(id)` liefert die Kunden-ID des Monitors (oder null: unbekannt/ohne Kunde).
// ids    = Kunden, an denen das Fenster hängt (direkt und über den Monitor)
// orphan = hängt an einem Monitor ohne Kunde oder an einem unbekannten Monitor → Beschränkten unsichtbar
// global = hängt an nichts („für alle“) → lesbar, nicht änderbar
function windowLinks(monitorCustomer, w) {
  const ids = [];
  let orphan = false;
  if (w.customer_id != null) ids.push(w.customer_id);
  if (w.monitor_id != null) {
    const c = monitorCustomer(w.monitor_id);
    if (c != null) ids.push(c);
    else orphan = true;
  }
  return { ids, orphan, global: ids.length === 0 && !orphan };
}

// Sieht ein Konto mit diesem Kundenkreis das Fenster? (Lesen)
function windowVisible(scope, monitorCustomer, w) {
  const links = windowLinks(monitorCustomer, w);
  if (links.orphan) return scope.has(null);
  return links.global || links.ids.every((id) => scope.has(id));
}

module.exports = { windowLinks, windowVisible };
