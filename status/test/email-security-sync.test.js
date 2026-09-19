"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

// status/lib/email-security.js ist eine byteidentische Kopie von lookup/lib/email-security.js:
// beide Apps sollen E-Mail-Sicherheit identisch bewerten, ein Fix an der Bewertung darf nicht in
// einer App hängen bleiben. Dieser Test schlägt an, sobald die Kopien auseinanderlaufen.
// Im Container-Image liegt nur die eigene App — dort gibt es nichts zu vergleichen, also skip.
const COPY = path.join(__dirname, "..", "lib", "email-security.js");
const SOURCE = path.join(__dirname, "..", "..", "lookup", "lib", "email-security.js");

test("status/lib/email-security.js ist byteidentisch mit lookup/lib/email-security.js", (t) => {
  if (!fs.existsSync(SOURCE)) {
    t.skip("lookup/lib/email-security.js nicht vorhanden (Container-Build)");
    return;
  }
  const source = fs.readFileSync(SOURCE, "utf8");
  const copy = fs.readFileSync(COPY, "utf8");
  assert.equal(copy, source, "Kopie weicht ab — lookup/lib/email-security.js erneut nach status/lib/ kopieren");
  assert.equal(fs.readFileSync(COPY).length, fs.readFileSync(SOURCE).length);
});
