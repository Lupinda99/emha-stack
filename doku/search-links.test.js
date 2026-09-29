"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { recordHitLink, rackDeviceHitLink } = require("./lib/search-links");
const nav = require("./public/nav-map.js");

test("Suchtreffer Gerät führt direkt auf die Geräteseite, nicht in die Liste", () => {
  assert.equal(recordHitLink("general-devices", 4, 17), "/kunden/4/geraete/17");
  // Kein Umweg über eine alte Adresse, die nav-map.js erst umleiten müsste.
  assert.equal(nav.legacyRedirect("/kunden/4/geraete/17"), null);
  assert.equal(rackDeviceHitLink(4, 9), "/kunden/4/geraete/r9");
});

test("übrige Treffer: IT-Doku-Reiter bzw. VLANs wie bisher", () => {
  assert.equal(recordHitLink("access-credentials", 2, 5), "/kunden/2/it-doku?tab=access-credentials");
  assert.equal(recordHitLink("vlans", 2, 5), "/kunden/2/vlans");
});
