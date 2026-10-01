// customers/lib/portal-context.js ist die kanonische Fassung (siehe Dateikopf); tickets, know,
// runbooks und emergency (Tiefe-Runde portal-inhalte) halten je eine BYTE-IDENTISCHE Kopie unter
// <app>/lib/portal-context.js. Driftet sie, bricht dieser Test — und
// damit die CI. Im (App-eigenen) Image liegt nur customers/, nicht der ganze Klon: fehlt tickets/
// daneben, wird der Vergleich übersprungen statt zu scheitern.
//
// Review 2026-09-24 ("CI"): in scripts/ci.sh läuft dieser Test jetzt zusätzlich im
// "Modulübergreifende Tests"-Schritt (ganzes Repo sichtbar, CI=1 gesetzt) -- dort GIBT es
// tickets/ daneben, ein Skip wäre also nie berechtigt und würde eine echte Drift verdecken. Mit
// CI=1 wird ein fehlendes tickets/lib/portal-context.js deshalb zum Fehlschlag, nicht zum Skip.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const CANONICAL = path.join(__dirname, "..", "lib", "portal-context.js");
// P9 portal-eins: status (Statusseite im Portal) und share (Dateien im Portal) prüfen den Kontext
// seither ebenfalls selbst.
const COPIES = ["tickets", "know", "runbooks", "emergency", "status", "share"].map((app) => [app, path.join(__dirname, "..", "..", app, "lib", "portal-context.js")]);

test("lib/portal-context.js exportiert die vereinbarten Namen", () => {
  const mod = require(CANONICAL);
  assert.equal(typeof mod.sign, "function");
  assert.equal(typeof mod.verify, "function");
  assert.equal(typeof mod.hasSection, "function");
});

for (const [app, copy] of COPIES) {
  test(`${app}/lib/portal-context.js ist byteweise identisch`, (t) => {
    if (!fs.existsSync(copy)) {
      if (process.env.CI === "1") {
        assert.fail(`${app}/lib/portal-context.js fehlt, obwohl das ganze Repo sichtbar ist (CI=1) — kein Skip erlaubt`);
      }
      t.skip(`${app}/ liegt nicht daneben (Image-Kontext)`);
      return;
    }
    const bytes = fs.readFileSync(CANONICAL);
    assert.ok(
      bytes.equals(fs.readFileSync(copy)),
      `${app}/lib/portal-context.js weicht von customers/lib/portal-context.js ab — Datei erneut kopieren`
    );
  });
}
