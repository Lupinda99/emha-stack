// Nahtstellen R3 (S2-Audit Bug 7): seit der zweiten Glocke in tickets (shell-ux) landen Meldungen
// nur noch im zentralen Posteingang, und dorthin kommt tickets nur über settings mit
// SETTINGS_INTERNAL_SECRET. Fehlt es im Dienst, wären Zuweisungen, Kundenantworten, Termine und
// SLA-Warnungen still unsichtbar. Ebenso muss CONTACT_SCRUB_SECRET bei customers UND tickets
// ankommen, sonst bleibt die DSGVO-Anonymisierung im Service Desk liegen (customers zeigt das
// zusätzlich in „Heute" an).
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..", "..");
const compose = fs.readFileSync(path.join(root, "docker-compose.yml"), "utf8");

function serviceBlock(name) {
  const lines = compose.split("\n");
  const start = lines.findIndex((l) => l === `  ${name}:`);
  if (start < 0) return null;
  const out = [];
  for (let i = start + 1; i < lines.length; i++) {
    if (/^  \S/.test(lines[i]) || /^\S/.test(lines[i])) break;
    out.push(lines[i]);
  }
  return out.join("\n");
}

test("tickets bekommt SETTINGS_INTERNAL_SECRET (zentraler Posteingang)", () => {
  const block = serviceBlock("tickets");
  assert.ok(block, "Dienst tickets fehlt");
  assert.match(block, /^\s+SETTINGS_INTERNAL_SECRET:\s*\$\{SETTINGS_INTERNAL_SECRET\}/m);
});

test("customers und tickets bekommen dasselbe CONTACT_SCRUB_SECRET", () => {
  for (const app of ["customers", "tickets"]) {
    assert.match(serviceBlock(app) || "", /^\s+CONTACT_SCRUB_SECRET:\s*\$\{CONTACT_SCRUB_SECRET(:-)?\}/m, app);
  }
});
