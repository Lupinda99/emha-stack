// „Per Einmal-Link teilen“ (TX-04): der Zweck „share“ des Einzelabrufs und der Eintrag im Zeilenmenü der Zugänge.
// Der Handschlag selbst ist in shared/handover.test.js geprüft (shared/ fehlt im Image); hier nur doku.
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const read = (p) => fs.readFileSync(path.join(__dirname, p), "utf8");

test("Zweck „share“: wird angenommen und als eigener Wortlaut protokolliert, ohne neue Aktion (keine Migration)", () => {
  const { parsePurpose, PURPOSES } = require("./secret-routes");
  assert.equal(parsePurpose({ purpose: "share" }), "share");
  assert.equal(PURPOSES.share.action, "secret-copied");
  assert.match(PURPOSES.share.verb, /Einmal-Link/);
  assert.equal(parsePurpose({ purpose: "export" }), null);
  assert.equal(parsePurpose({}), "reveal");
});

test("Zeilenmenü der Zugänge: ein Eintrag, nur mit Passwortrecht und hinterlegtem Wert, Abruf mit Zweck share", () => {
  const src = read("public/app-records.js");
  assert.match(src, /rt\.key === "access-credentials" && !!meState\.canViewSecrets && !!window\.stackHandover/);
  assert.match(src, /if \(!canShareOnce \|\| !item\.has_secret \|\| window\.stackHandover\.passAllowedNow\(\) === false\) return null;/);
  assert.match(src, /revealSecret\(`\/api\/\$\{rt\.key\}\/\$\{item\.id\}\/reveal`, "share"\)/);
  assert.equal((src.match(/Per Einmal-Link teilen/g) || []).length, 2, "Kommentar + genau ein Eintrag");
  assert.match(src, /shareEntry\(item\),\n\s*can\("doku\.delete"\)/, "vor dem roten Papierkorb-Eintrag");
});

test("index.html lädt shared/handover.js vor den App-Skripten", () => {
  const html = read("public/index.html");
  const at = html.indexOf('<script src="/shared/handover.js"></script>');
  assert.ok(at > 0);
  assert.ok(at < html.indexOf('<script src="/app.js'), "vor app.js");
});
