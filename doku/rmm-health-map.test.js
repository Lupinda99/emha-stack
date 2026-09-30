"use strict";

// Katalog der Gerätegesundheit (public/rmm-health-map.js): Schlüssel, Gruppen und Ziele der Zahlen.
const test = require("node:test");
const assert = require("node:assert");
const M = require("./public/rmm-health-map");

test("Schlüssel eindeutig, jede Zeile in einer bekannten Gruppe, jede Art bekannt", () => {
  const keys = M.ROWS.map((r) => r.key);
  assert.equal(new Set(keys).size, keys.length);
  const groups = new Set(M.GROUPS.map((g) => g.key));
  for (const r of M.ROWS) {
    assert.ok(groups.has(r.group), r.key);
    assert.ok(["device", "alerts", "agents", "customers", "config"].includes(r.kind), r.key);
    assert.ok(r.label, r.key);
  }
  assert.deepStrictEqual(M.GROUPS.map((g) => g.title), ["Fehlerhaft", "Erfordert Aufmerksamkeit", "Routine", "Bestand"]);
});

test("Zeilen je Bereich: Konfiguration nur global, Überwachungen nur, wenn es sie gibt", () => {
  const glob = M.rowsFor("global").map((r) => r.key);
  const cust = M.rowsFor("customer").map((r) => r.key);
  assert.ok(glob.includes("checks") && glob.includes("gruppen"));
  assert.ok(!cust.includes("checks") && !cust.includes("gruppen"));
  const less = M.rowsFor("global", { backup: false, av: false, sw: false }).map((r) => r.key);
  for (const k of ["backup", "backup-warnung", "av-fehlt", "av-bedrohung", "av-veraltet", "sw-updates", "sw-fehler"]) assert.ok(!less.includes(k), k);
  assert.ok(less.includes("server-offline") && less.includes("updates"));
});

test("hrefFor: Geräteliste mit Filter, global und beim Kunden", () => {
  assert.equal(M.hrefFor("global", "av-fehlt"), "#/rmm/geraete?filter=av-fehlt");
  assert.equal(M.hrefFor("customer", "av-fehlt", { customerId: 7 }), "#/kunden/7/geraete?filter=av-fehlt");
  // Gerät × Update: die Liste dazu ist Patching (status=open ist die Zahl des Lagebilds), der Geräte-Filter bleibt gültig.
  assert.equal(M.hrefFor("global", "updates"), "#/rmm/patching?status=open");
  assert.equal(M.hrefFor("customer", "updates", { customerId: 7 }), "#/kunden/7/patching?status=open");
  assert.ok(M.isDeviceFilter("updates"));
  assert.equal(M.hrefFor("global", "neustart"), "#/rmm/geraete?filter=neustart");
  assert.equal(M.hrefFor("global", "agenten"), "#/rmm/geraete?filter=agent");
  assert.equal(M.hrefFor("customer", "online", { customerId: 7 }), "#/kunden/7/geraete?filter=online");
});

test("hrefFor: Zustandsstufen — global als ?zustand=, beim Kunden als Filter", () => {
  assert.equal(M.hrefFor("global", "kritisch"), "#/rmm/geraete?zustand=critical");
  assert.equal(M.hrefFor("global", "gesund"), "#/rmm/geraete?zustand=ok");
  assert.equal(M.hrefFor("global", "aufmerksamkeit"), "#/rmm/geraete?zustand=warning");
  assert.equal(M.hrefFor("global", "offline"), "#/rmm/geraete?zustand=offline");
  assert.equal(M.hrefFor("customer", "kritisch", { customerId: 7 }), "#/kunden/7/geraete?filter=kritisch");
});

test("hrefFor: Alarme mit Schwere, Freigaben, Kundenliste, Konfiguration", () => {
  assert.equal(M.hrefFor("global", "alarme-kritisch"), "#/rmm/alarme?schwere=critical,error");
  assert.equal(M.hrefFor("customer", "alarme-warnung", { customerId: 7 }), "#/kunden/7/alarme?schwere=warning");
  assert.equal(M.hrefFor("global", "alarme-hinweis"), "#/rmm/alarme?schwere=info");
  assert.equal(M.hrefFor("global", "freigabe"), "#/rmm/agenten");
  assert.equal(M.hrefFor("customer", "quarantaene", { customerId: 7 }), "#/kunden/7/geraete?filter=quarantaene");
  // Kein Gerät in der globalen Liste: mehrere Kunden → Kundenliste mit Filter, einer → dessen Seite.
  assert.equal(M.hrefFor("global", "ohne-geraet", { customerCount: 3 }), "#/rmm/kunden?filter=ohne-geraet");
  assert.equal(M.hrefFor("global", "ohne-geraet", { customerCount: 1, firstCustomerId: 4 }), "#/kunden/4/geraete?filter=ohne-geraet");
  assert.equal(M.hrefFor("global", "inventar", { customerCount: 1, firstCustomerId: 4 }), "#/kunden/4/geraete");
  // Beim Kunden führt Inventar in Kunde › Geräte (Hinweisleiste), nie auf die eigene Seite (Review M3).
  assert.equal(M.hrefFor("customer", "inventar", { customerId: 7 }), "#/kunden/7/geraete");
  assert.equal(M.hrefFor("customer", "ohne-geraet", { customerId: 7 }), "#/kunden/7/geraete?filter=ohne-geraet");
  assert.equal(M.hrefFor("global", "checks", { can: () => true }), "#/rmm/checks");
  assert.equal(M.hrefFor("global", "checks", { can: () => false }), "#/rmm/konfiguration");
  assert.equal(M.hrefFor("global", "gruppen", { can: () => true }), "#/rmm/gruppen");
});

test("jede Zeile hat ein Ziel, in beiden Bereichen", () => {
  for (const scope of ["global", "customer"]) {
    for (const r of M.rowsFor(scope)) {
      const href = M.hrefFor(scope, r.key, { customerId: 3, customerCount: 2, can: () => true });
      assert.match(href, /^#\//, `${scope}:${r.key}`);
    }
  }
  for (const s of M.STATES) assert.match(M.hrefFor("global", s.key), /^#\/rmm\/geraete\?zustand=/);
});

test("Geräte-Filter: Schlüssel und Beschriftung", () => {
  for (const k of ["gesund", "kritisch", "offline", "server-offline", "backup", "av-fehlt", "updates", "sw-updates", "neustart", "wartung", "online", "freigabe", "quarantaene", "ohne-geraet"]) {
    assert.ok(M.isDeviceFilter(k), k);
    assert.ok(M.filterLabel(k), k);
  }
  for (const k of ["alarme-kritisch", "checks", "inventar", "", "agent", "irgendwas"]) assert.ok(!M.isDeviceFilter(k), k);
  assert.equal(M.filterLabel("kritisch"), "Kritisch");
  assert.equal(M.filterLabel("offline"), "Offline länger als 30 Minuten", "die Zeile der Liste nennt die Schwelle");
  assert.equal(M.filterLabel("av-fehlt"), "Ohne wirksamen Virenschutz");
  assert.deepStrictEqual(M.CUSTOMER_FILTERS, ["ohne-geraet", "inventar"]);
});
