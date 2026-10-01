// doku und tickets halten BYTE-IDENTISCHE Kopien von customers/client/assistant-handoff.js unter
// <app>/lib/ (Übergabe-Vorschläge des Assistenten, Paket P5). Driftet eine Kopie, bricht dieser Test.
// Im Image liegt nur customers/ — fehlt das Repo daneben, wird übersprungen.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const FILE = "assistant-handoff.js";
const APPS = ["doku", "tickets"];
const CANONICAL = path.join(__dirname, "..", "client", FILE);
const REPO = path.join(__dirname, "..", "..");

test("client/assistant-handoff.js exportiert die vereinbarten Namen", () => {
  const mod = require(CANONICAL);
  for (const name of ["validateAction", "sanitizeCatalog", "promptSection", "validateParams", "buildUrl", "resolveHandoff", "isHandoffKey", "APP_SLUGS"]) {
    assert.ok(mod[name], `Export ${name} fehlt`);
  }
});

test("Die assistant-handoff-Kopien in doku und tickets sind byteweise identisch", (t) => {
  if (!fs.existsSync(path.join(REPO, "shared")) || !fs.existsSync(path.join(REPO, "docs"))) {
    t.skip("Repo liegt nicht daneben (Image-Kontext) — Kopien können nicht verglichen werden");
    return;
  }
  const bytes = fs.readFileSync(CANONICAL);
  for (const app of APPS) {
    const copy = path.join(REPO, app, "lib", FILE);
    assert.ok(fs.existsSync(copy), `${app}/lib/${FILE} fehlt — Datei aus customers/client/ kopieren`);
    assert.ok(bytes.equals(fs.readFileSync(copy)), `${app}/lib/${FILE} weicht von customers/client/${FILE} ab — Datei aus customers/client/ erneut kopieren`);
  }
});
