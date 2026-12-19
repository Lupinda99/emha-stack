// Ziel eines Suchtreffers (globalSearch in server.js — dieselbe Liste für die doku-Suche und die
// Ops-Console-Suche). Rein, getestet in search-links.test.js.
//
// Nutzermeldung 2026-09-29: ein gefundenes Gerät führte nur in die Geräteliste des Kunden (der
// Treffer zeigte auf den alten IT-Doku-Reiter „Geräte", nav-map.js leitet den ohne Geräte-ID auf
// die Liste um) bzw. in den Schrank-Editor. Jetzt direkt auf die Geräteseite.
"use strict";

// Doku-Datensatz einer Registry-Art (urlSegment wie in RECORD_TYPE_REGISTRY).
function recordHitLink(urlSegment, customerId, id) {
  if (urlSegment === "general-devices") return `/kunden/${customerId}/geraete/${id}`;
  // VLANs sind kein IT-Doku-Reiter, sondern ein Abschnitt im Reiter Netzwerk (nav-map.js).
  if (urlSegment === "vlans") return `/kunden/${customerId}/vlans`;
  // Zugänge sind seit Design-Welle 5 ein eigener Kundenreiter (DK-09), kein IT-Doku-Reiter mehr.
  if (urlSegment === "access-credentials") return `/kunden/${customerId}/zugaenge`;
  return `/kunden/${customerId}/it-doku?tab=${urlSegment}`;
}

// Gerät im Schrank: seine Zeile in Kunde › Geräte (r<id>); ist es mit einem Doku-Gerät
// verknüpft, leitet die Geräteansicht selbst dorthin weiter.
function rackDeviceHitLink(customerId, rackDeviceId) {
  return `/kunden/${customerId}/geraete/r${rackDeviceId}`;
}

// Agent ohne Doku-Gerät: seine Geräteseite heißt agent-<id> (Routenschlüssel; die Kurzform a<id>
// leitet nav-map.js dorthin um).
function agentHitLink(customerId, agentId) {
  return `/kunden/${customerId}/geraete/agent-${agentId}`;
}

module.exports = { recordHitLink, rackDeviceHitLink, agentHitLink };
