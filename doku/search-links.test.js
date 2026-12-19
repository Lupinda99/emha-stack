"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { recordHitLink, rackDeviceHitLink, agentHitLink } = require("./lib/search-links");
const nav = require("./public/nav-map.js");

test("Suchtreffer Gerät führt direkt auf die Geräteseite, nicht in die Liste", () => {
  assert.equal(recordHitLink("general-devices", 4, 17), "/kunden/4/geraete/17");
  // Kein Umweg über eine alte Adresse, die nav-map.js erst umleiten müsste.
  assert.equal(nav.legacyRedirect("/kunden/4/geraete/17"), null);
  assert.equal(rackDeviceHitLink(4, 9), "/kunden/4/geraete/r9");
});

test("übrige Treffer: IT-Doku-Reiter bzw. VLANs wie bisher", () => {
  assert.equal(recordHitLink("access-credentials", 2, 5), "/kunden/2/zugaenge");
  assert.equal(recordHitLink("licenses", 2, 5), "/kunden/2/it-doku?tab=licenses");
  assert.equal(nav.legacyRedirect("/kunden/2/zugaenge"), null, "die neue Adresse leitet nicht weiter");
  assert.equal(recordHitLink("vlans", 2, 5), "/kunden/2/vlans");
});

test("Agent ohne Doku-Gerät: Treffer führt auf agent-<id>, ohne Umleitung", () => {
  assert.equal(agentHitLink(4, 12), "/kunden/4/geraete/agent-12");
  assert.equal(nav.legacyRedirect("/kunden/4/geraete/agent-12"), null);
  // Die Kurzform a<id> (Favoriten/Verlauf) landet auf derselben Seite.
  assert.equal(nav.legacyRedirect("/kunden/4/geraete/a12"), "/kunden/4/geraete/agent-12");
});

test("globalSearch: Agent-Suche nur mit Recht, nur ohne verknüpftes Gerät", () => {
  const fs = require("node:fs");
  // Seit Welle 3 (M7): Suche in routes/search.js, Console-Weiche in routes/internal.js (gesamter Server-Quelltext).
  const src = require("./test/server-source").serverSource();
  const fn = src.slice(src.indexOf("async function globalSearch("), src.indexOf('app.get("/api/search"'));
  assert.match(fn, /includeAgents = false/);
  assert.match(fn, /a\.general_device_id IS NULL/);
  assert.match(src, /includeAgents: hasPermission\(req, "rmm\.view"\)/);
  // Die Console-Suche (Strg+K) prüft dasselbe Recht für den mitgeschickten Aufrufer (X-Console-Actor/-Groups).
  assert.match(src, /includeAgents: await consoleMayViewAgents\(req\)/);
  assert.match(src, /hasPermission\(view, "rmm\.view"\)/);
});
