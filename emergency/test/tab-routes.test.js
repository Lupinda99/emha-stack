"use strict";
// Reiter der Kundenansicht haben eine eigene Adresse (Design-Welle 3): #/kunden/5?tab=systeme.
// parseRoute() steht in public/app.js, das ohne DOM nicht ladbar ist — herausgelöst und gegen eine
// Attrappe von location ausgeführt (Muster tel-link.test.js).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const SOURCE = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");

function load(hash) {
  const grab = (re, what) => {
    const m = SOURCE.match(re);
    assert.ok(m, `${what} fehlt in emergency/public/app.js`);
    return m[0];
  };
  const code = [
    grab(/const DEFAULT_TAB = "[a-z]+";/, "DEFAULT_TAB"),
    grab(/const TABS = \[[\s\S]*?\n\];/, "TABS"),
    grab(/function tabHash\([^)]*\) \{[\s\S]*?\n\}/, "tabHash"),
    grab(/function parseRoute\(\) \{[\s\S]*?\n\}/, "parseRoute"),
    "return { parseRoute, tabHash, TABS };",
  ].join("\n");
  return new Function("location", code)({ hash });
}

test("Kundenansicht ohne Parameter öffnet den Reiter Kontakte", () => {
  const { parseRoute } = load("#/kunden/5");
  assert.deepEqual(parseRoute(), { page: "customer", id: 5, format: "a4", tab: "kontakte" });
});

test("jeder Reiter lässt sich über ?tab= adressieren", () => {
  const first = load("#/kunden/7").TABS.map((t) => t.key);
  assert.ok(first.length >= 8);
  for (const key of first) {
    const r = load(`#/kunden/7?tab=${key}`).parseRoute();
    assert.equal(r.page, "customer");
    assert.equal(r.id, 7);
    assert.equal(r.tab, key);
    assert.equal(r.badTab, undefined);
  }
});

test("unbekannter Reiter fällt auf Kontakte zurück und wird gemeldet", () => {
  const r = load("#/kunden/7?tab=gibtsnicht").parseRoute();
  assert.equal(r.tab, "kontakte");
  assert.equal(r.badTab, "gibtsnicht");
});

test("tabHash: Vorgabe ohne Parameter, sonst ?tab=", () => {
  const { tabHash } = load("#/");
  assert.equal(tabHash(5, "kontakte"), "#/kunden/5");
  assert.equal(tabHash(5, "uebungen"), "#/kunden/5?tab=uebungen");
});

test("Druckansichten und Liste bleiben, wie sie waren", () => {
  assert.equal(load("#/kunden/5/karte").parseRoute().page, "karte");
  assert.equal(load("#/kunden/5/karte/dl").parseRoute().format, "dl");
  assert.equal(load("#/kunden/5/handbuch").parseRoute().page, "handbuch");
  assert.equal(load("#/kunden/5/handbuch?tab=systeme").parseRoute().page, "handbuch");
  assert.equal(load("#/").parseRoute().page, "list");
  assert.equal(load("#/kunden").parseRoute().page, "list");
  assert.equal(load("#/kunden?customer=abc").parseRoute().page, "customer-uuid");
  assert.equal(load("#/irgendwas").parseRoute().page, "unknown");
});
