"use strict";
// rl-fix1: Handbuch und Oberfläche der API-Schlüssel bleiben im Gleichschritt mit den Bereichen.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const read = (...p) => fs.readFileSync(path.join(__dirname, "..", "..", ...p), "utf8");

test("Handbuch api-und-webhooks nennt jeden Bereich mit seinem Schlüssel", () => {
  const { SCOPES } = require("../../tickets/lib/api-keys");
  const md = read("know", "handbuch", "api-und-webhooks.md");
  for (const s of SCOPES) assert.ok(md.includes(`\`${s.key}\``), `Schlüssel ${s.key} fehlt im Handbuch`);
});

test("API-Schlüssel-Tabelle: Bereiche stehen umbrechend in .chips (kein Querscroll bei 1366 px)", () => {
  assert.match(read("tickets", "public", "api-webhooks.js"), /<td><div class="chips">\$\{k\.scopes\.map/);
});
