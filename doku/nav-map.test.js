"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { CUSTOMER_TABS, customerTabHref, legacyRedirect } = require("./public/nav-map.js");

test("Kundenreiter in fester Reihenfolge", () => {
  assert.deepEqual(CUSTOMER_TABS.map((t) => t.key), ["ueberblick", "geraete", "it-doku", "tickets", "alarme", "rmm"]);
});
test("customerTabHref", () => {
  assert.equal(customerTabHref(7, "ueberblick"), "#/kunden/7");
  assert.equal(customerTabHref(7, "geraete", "filter=probleme"), "#/kunden/7/geraete?filter=probleme");
});
test("alte Kundenadressen", () => {
  assert.equal(legacyRedirect("/kunden/7/agenten"), "/kunden/7/geraete?filter=agent");
  assert.equal(legacyRedirect("/kunden/7/geraete-alle"), "/kunden/7/geraete");
  assert.equal(legacyRedirect("/kunden/7/alerts"), "/kunden/7/alarme");
  assert.equal(legacyRedirect("/kunden/7/vlans"), "/kunden/7/it-doku?tab=netzwerk");
  assert.equal(legacyRedirect("/kunden/7/verbindungen"), "/kunden/7/it-doku?tab=netzwerk");
  assert.equal(legacyRedirect("/kunden/7/netzwerkplan?location=3"), "/kunden/7/it-doku?tab=netzwerk&location=3");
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
test("unbekannt oder schon neu → null", () => {
  assert.equal(legacyRedirect("/kunden/7/geraete"), null);
  assert.equal(legacyRedirect("/rmm/richtlinien"), null);
  assert.equal(legacyRedirect(""), null);
});
