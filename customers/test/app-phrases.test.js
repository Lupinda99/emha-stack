"use strict";
// Nachzug Design-Welle 3 (TX-07): Anzeigenamen der Apps stehen im Satz mit Verhältniswort und Artikel.
const test = require("node:test");
const assert = require("node:assert/strict");
const { inApp, theApp } = require("../public/app-phrases");

test("inApp: Verhältniswort und Artikel passen zum Anzeigenamen", () => {
  assert.equal(inApp("doku"), "in der Dokumentation");
  assert.equal(inApp("doku", true), "In der Dokumentation");
  assert.equal(inApp("tickets"), "im Service Desk");
  assert.equal(inApp("status"), "im Monitoring");
  assert.equal(inApp("know"), "im Bereich Wissen");
  assert.equal(inApp("emergency", true), "Im Notfallhandbuch");
  assert.equal(inApp("pass"), "in der App Passwörter");
});

test("theApp: „die App <Name>“ passt zu jedem Namen; unbekanntes Kürzel bleibt Name", () => {
  assert.equal(theApp("status", true), "Die App Monitoring");
  assert.equal(theApp("tickets"), "die App Service Desk");
  assert.equal(inApp("unbekannt"), "in der App unbekannt");
});

test("Onboarding-Texte kommen ohne nackten Anzeigenamen nach Verhältniswort aus", () => {
  const { STEPS } = require("../lib/onboarding");
  const all = JSON.stringify(STEPS || []);
  assert.doesNotMatch(all, /in Dokumentation|in Wissen|im Wissen|In Dokumentation/);
});

test("Handy-Pfad: Pfad-Links sind nicht inline-block (rtl-Zeile würde die Reihenfolge umkehren)", () => {
  const css = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "public", "styles.css"), "utf8");
  assert.doesNotMatch(css, /\.view-header \.crumb a \{[^}]*inline-block/);
});
