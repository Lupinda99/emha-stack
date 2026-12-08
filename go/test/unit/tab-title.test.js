"use strict";
// Durchklick 2026-12-07/08 (go › Detailansichten): der Tab-Titel blieb auf jeder Unterseite
// „Kampagnen · <Marke>“. pageHead setzt jetzt den Ansichtsnamen davor, die Detailansichten ersetzen
// ihn nach dem Laden durch den Namen des Eintrags. core.js läuft hier in einer Minimalumgebung.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const PUBLIC = path.join(__dirname, "..", "..", "public");

function loadCore() {
  const document = {
    title: "Kampagnen · emha.app",
    getElementById: () => null,
    createElement: () => ({ set textContent(v) { this._t = v; }, get innerHTML() { return String(this._t ?? ""); } }),
  };
  const window = { stack: { name: "emha.app", appName: () => "Kampagnen" } };
  const sandbox = { window, document, setTimeout, console };
  vm.runInNewContext(fs.readFileSync(path.join(PUBLIC, "core.js"), "utf8"), sandbox);
  return { go: window.go, document };
}

test("pageHead: Ansichtsname steht im Tab-Titel vor App und Marke", () => {
  const { go, document } = loadCore();
  go.pageHead("Mailing", { active: "mailings", crumb: '<a href="#/mailings">Mailings</a>' });
  assert.equal(document.title, "Mailing · Kampagnen · emha.app");
});

test("pageHead: auf dem Hauptreiter mit App-Namen als Überschrift bleibt der Grundtitel", () => {
  const { go, document } = loadCore();
  go.pageHead("Kampagnen", { active: "campaigns" });
  assert.equal(document.title, "Kampagnen · emha.app");
});

test("setDocTitle: Name des Eintrags ersetzt den Ansichtsnamen; ohne Namen bleibt der Titel", () => {
  const { go, document } = loadCore();
  go.pageHead("Kampagne", { active: "campaigns", crumb: "x" });
  go.setDocTitle("Frühjahrsaktion");
  assert.equal(document.title, "Frühjahrsaktion · Kampagnen · emha.app");
  go.setDocTitle("");
  assert.equal(document.title, "Frühjahrsaktion · Kampagnen · emha.app");
});

test("alle Detailansichten setzen den Eintragsnamen in den Tab-Titel", () => {
  const read = (f) => fs.readFileSync(path.join(PUBLIC, f), "utf8");
  assert.match(read("views-campaigns.js"), /g\.setDocTitle\(data\.item\.name\)/);
  assert.match(read("views-carriers.js"), /g\.setDocTitle\(/);
  assert.match(read("views-mailings.js"), /g\.setDocTitle\(m\.name\)/);
  assert.match(read("views-mailings.js"), /g\.setDocTitle\(r\.pseudonymized_at \? "" : r\.email\)/);
});
