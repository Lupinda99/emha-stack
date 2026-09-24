// customers/lib/portal-context.js ist die kanonische Fassung (siehe Dateikopf); tickets hält eine
// BYTE-IDENTISCHE Kopie unter tickets/lib/portal-context.js. Driftet sie, bricht dieser Test — und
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
const COPY = path.join(__dirname, "..", "..", "tickets", "lib", "portal-context.js");

test("lib/portal-context.js exportiert die vereinbarten Namen", () => {
  const mod = require(CANONICAL);
  assert.equal(typeof mod.sign, "function");
  assert.equal(typeof mod.verify, "function");
});

test("tickets/lib/portal-context.js ist byteweise identisch", (t) => {
  if (!fs.existsSync(COPY)) {
    if (process.env.CI === "1") {
      assert.fail("tickets/lib/portal-context.js fehlt, obwohl das ganze Repo sichtbar ist (CI=1) — kein Skip erlaubt");
    }
    t.skip("tickets/ liegt nicht daneben (Image-Kontext)");
    return;
  }
  const bytes = fs.readFileSync(CANONICAL);
  assert.ok(
    bytes.equals(fs.readFileSync(COPY)),
    "tickets/lib/portal-context.js weicht von customers/lib/portal-context.js ab — Datei erneut kopieren"
  );
});
