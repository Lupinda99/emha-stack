"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { CUSTOMER_TABS, customerTabHref, legacyRedirect, customerIdFromHash } = require("./public/nav-map.js");

test("Kundenreiter in fester Reihenfolge", () => {
  assert.deepEqual(CUSTOMER_TABS.map((t) => t.key), ["ueberblick", "geraete", "it-doku", "tickets", "alarme", "rmm"]);
});
// Fix-Runde 1 (I2): Alarme-API verlangt rmm.view (rmm-routes.js) — der Reiter muss dasselbe
// Recht verlangen, sonst zeigt ein Klick ohne das Recht die generische Fehlerkarte statt gar nicht
// erst aufzutauchen.
test("Reiter Alarme und RMM-Einstellungen verlangen rmm.view, die anderen kein Recht", () => {
  const byKey = Object.fromEntries(CUSTOMER_TABS.map((t) => [t.key, t.perm || null]));
  assert.equal(byKey.alarme, "rmm.view");
  assert.equal(byKey.rmm, "rmm.view");
  assert.equal(byKey.ueberblick, null);
  assert.equal(byKey.geraete, null);
  assert.equal(byKey["it-doku"], null);
  assert.equal(byKey.tickets, null);
});
test("customerTabHref", () => {
  assert.equal(customerTabHref(7, "ueberblick"), "#/kunden/7");
  assert.equal(customerTabHref(7, "geraete", "filter=probleme"), "#/kunden/7/geraete?filter=probleme");
});
test("alte Kundenadressen", () => {
  assert.equal(legacyRedirect("/kunden/7/agenten"), "/kunden/7/geraete?filter=agent");
  assert.equal(legacyRedirect("/kunden/7/geraete-alle"), "/kunden/7/geraete");
  assert.equal(legacyRedirect("/kunden/7/alerts"), "/kunden/7/alarme");
  // I6 (Fix-Runde 1): `open=vlan|conn|plan` öffnet den passenden Abschnitt im Netzwerk-Reiter statt
  // nur auf dem Reiter zu landen (Fold blieb vorher zu).
  assert.equal(legacyRedirect("/kunden/7/vlans"), "/kunden/7/it-doku?tab=netzwerk&open=vlan");
  assert.equal(legacyRedirect("/kunden/7/verbindungen"), "/kunden/7/it-doku?tab=netzwerk&open=conn");
  assert.equal(legacyRedirect("/kunden/7/netzwerkplan?location=3"), "/kunden/7/it-doku?tab=netzwerk&open=plan&location=3");
  // Hervorhebung aus der Geräteakte ("Im Netzwerkplan zeigen") bleibt erhalten.
  assert.equal(legacyRedirect("/kunden/7/netzwerkplan?geraet=r4"), "/kunden/7/it-doku?tab=netzwerk&open=plan&geraet=r4");
  assert.equal(legacyRedirect("/kunden/7/assets"), "/kunden/7/it-doku?tab=assets");
  assert.equal(legacyRedirect("/kunden/7/dokumente"), "/kunden/7/it-doku?tab=dokumente");
  assert.equal(legacyRedirect("/kunden/7/geraet/g12"), "/kunden/7/geraete/12");
});
test("alte RMM-Adressen", () => {
  assert.equal(legacyRedirect("/rmm/verwaltung/kunde/7"), "/kunden/7/rmm");
  assert.equal(legacyRedirect("/rmm/verwaltung/kunde/7/agenten"), "/kunden/7/geraete?filter=agent");
  assert.equal(legacyRedirect("/rmm/verwaltung"), "/rmm/konfiguration");
  assert.equal(legacyRedirect("/rmm/geraete?kunde=7"), "/kunden/7/geraete");
  assert.equal(legacyRedirect("/rmm/geraete"), "/rmm?ansicht=geraete");
  assert.equal(legacyRedirect("/geraete-alle"), "/rmm?ansicht=geraete");
  assert.equal(legacyRedirect("/rmm/vorfaelle"), "/rmm/alarme?ansicht=vorfaelle");
});
test("alte Verwaltungsadressen", () => {
  assert.equal(legacyRedirect("/verwaltung"), "/datenpflege");
  assert.equal(legacyRedirect("/verwaltung/papierkorb"), "/datenpflege/papierkorb");
  assert.equal(legacyRedirect("/ablauf?tage=60"), "/datenpflege/fristen?tage=60");
  assert.equal(legacyRedirect("/vorlagen"), "/datenpflege/vorlagen");
  assert.equal(legacyRedirect("/verlauf"), "/datenpflege/verlauf");
});
test("IT-Doku-Abschnitte (Task 4) in fester Reihenfolge", () => {
  const { IT_DOKU_SECTIONS } = require("./public/nav-map.js");
  assert.deepEqual(IT_DOKU_SECTIONS, ["netzwerk", "standorte", "benutzer", "m365", "zugaenge", "lizenzen", "assets", "dokumente"]);
});
// Fix-Runde 1 (C1): reine Grundlage für den Beobachter-Schutz in customer-tabs-ui.js.
test("customerIdFromHash", () => {
  assert.equal(customerIdFromHash("#/kunden/7"), "7");
  assert.equal(customerIdFromHash("#/kunden/7/geraete/5?tab=werkzeuge"), "7");
  assert.equal(customerIdFromHash("/kunden/12/dokumente/3"), "12");
  assert.equal(customerIdFromHash("#/kunden"), null);
  assert.equal(customerIdFromHash("#/rmm"), null);
  assert.equal(customerIdFromHash("#/schrank/3"), null);
  assert.equal(customerIdFromHash(""), null);
});
test("unbekannt oder schon neu → null", () => {
  assert.equal(legacyRedirect("/kunden/7/geraete"), null);
  assert.equal(legacyRedirect("/rmm/richtlinien"), null);
  assert.equal(legacyRedirect(""), null);
});
