// Die Apps halten BYTE-IDENTISCHE Kopien von settings/client/stack-mail.js unter <app>/lib/.
// Driftet eine Kopie, bricht dieser Test — und damit die CI (Stufe „Modulübergreifende Tests").
//
// Im App-Image liegt nur settings/, nicht der ganze Klon: fehlt das Repo daneben, wird der
// Vergleich übersprungen statt zu scheitern.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

// Alle vier sind angebunden (Teil C): eine fehlende Kopie ist ein Fehler.
const APPS = ["tickets", "status", "share", "doku"];
const CANONICAL = path.join(__dirname, "..", "client", "stack-mail.js");
const REPO = path.join(__dirname, "..", "..");

function repoAvailable() {
  return fs.existsSync(path.join(REPO, "shared")) && fs.existsSync(path.join(REPO, "docs"));
}

test("client/stack-mail.js exportiert die vereinbarten Namen", () => {
  const mod = require(CANONICAL);
  for (const name of ["mailStatus", "sendMail", "notify"]) assert.equal(typeof mod[name], "function", name);
});

test("Kopien in tickets/status/share/doku sind byteweise identisch", (t) => {
  if (!repoAvailable()) {
    t.skip("Repo liegt nicht daneben (Image-Kontext)");
    return;
  }
  const bytes = fs.readFileSync(CANONICAL);
  for (const app of APPS) {
    const copy = path.join(REPO, app, "lib", "stack-mail.js");
    assert.ok(fs.existsSync(copy), `${app}/lib/stack-mail.js fehlt — aus settings/client/ kopieren`);
    assert.ok(bytes.equals(fs.readFileSync(copy)), `${app}/lib/stack-mail.js weicht ab — aus settings/client/stack-mail.js erneut kopieren`);
  }
});
