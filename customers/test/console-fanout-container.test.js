"use strict";
require("@emha/stack-core/service-auth-testkit").install("customers", { off: ["settings"] }); // Dienst-Schlüssel (vf-w3b-auth); Kundenstamm/settings wie früher nur, wenn die Datei ihr Geheimnis setzte
// Regressionstest für einen Nebenbefund beim Anschließen von sites an die Attention Queue
// (Tiefe-Audit T2, T-S2): der Modul-Slug "sites" in modules.js entspricht KEINEM Docker-Dienst
// (docker-compose.yml kennt nur `sites-gateway` und `sites-admin`) -- ohne `containerName` hätte
// der Fan-out immer "nicht erreichbar" gemeldet (DNS-Fehler auf `http://sites:3000`), die Karte
// wäre nie in "Heute" erschienen.
const test = require("node:test");
const assert = require("node:assert/strict");
const { fanout } = require("../lib/console/fanout");
const { bySlug } = require("../lib/console/modules");

test("modules.js: 'sites' hat einen containerName, weil kein Dienst 'sites' heißt", () => {
  const mod = bySlug("sites");
  assert.ok(mod, "Modul 'sites' fehlt in der Tabelle");
  assert.equal(mod.containerName, "sites-gateway");
  assert.notEqual(mod.containerName, mod.slug, "wäre containerName gleich dem Slug, bräuchte es das Feld nicht");
});

test("fanout(): ruft ein Modul über containerName auf, wenn gesetzt -- nicht über den Slug", async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    return { status: 200, ok: true, json: async () => ({ items: [] }) };
  };
  const mods = [{ slug: "sites", containerName: "sites-gateway", label: "Websites" }];
  await fanout(mods, { capability: "attention", pathname: "/api/internal/attention", secret: "x", fetchImpl });
  assert.equal(calls.length, 1);
  assert.match(calls[0], /^http:\/\/sites-gateway:3000\//, `erwartet sites-gateway im Aufruf, bekam: ${calls[0]}`);
});

test("fanout(): ein Modul ohne containerName wird weiterhin über den Slug angerufen (unverändertes Verhalten)", async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    return { status: 200, ok: true, json: async () => ({ items: [] }) };
  };
  const mods = [{ slug: "tickets", label: "Service Desk" }];
  await fanout(mods, { capability: "attention", pathname: "/api/internal/attention", secret: "x", fetchImpl });
  assert.match(calls[0], /^http:\/\/tickets:3000\//);
});
