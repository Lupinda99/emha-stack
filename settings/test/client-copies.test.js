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

const APPS = ["tickets", "status", "share"];
const CANONICAL = path.join(__dirname, "..", "client", "stack-mail.js");
const REPO = path.join(__dirname, "..", "..");

function repoAvailable() {
  return fs.existsSync(path.join(REPO, "shared")) && fs.existsSync(path.join(REPO, "docs"));
}

test("client/stack-mail.js exportiert die vereinbarten Namen", () => {
  const mod = require(CANONICAL);
  for (const name of ["createStackMail", "mailStatus", "sendMail", "notify"]) assert.equal(typeof mod[name], "function", name);
});

test("Kopien in tickets/status/share sind byteweise identisch", (t) => {
  if (!repoAvailable()) {
    t.skip("Repo liegt nicht daneben (Image-Kontext)");
    return;
  }
  const bytes = fs.readFileSync(CANONICAL);
  // Pflicht, sobald die App angebunden ist (Agent C). SETTINGS_CLIENT_COPIES_REQUIRED=1 macht
  // fehlende Kopien zum Fehler — die CI setzt es, wenn alle drei Apps angebunden sind.
  const required = process.env.SETTINGS_CLIENT_COPIES_REQUIRED === "1";
  for (const app of APPS) {
    const copy = path.join(REPO, app, "lib", "stack-mail.js");
    if (!fs.existsSync(copy)) {
      assert.ok(!required, `${app}/lib/stack-mail.js fehlt — aus settings/client/ kopieren`);
      continue;
    }
    assert.ok(bytes.equals(fs.readFileSync(copy)), `${app}/lib/stack-mail.js weicht ab — aus settings/client/stack-mail.js erneut kopieren`);
  }
});
