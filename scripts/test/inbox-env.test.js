// Nahtstellen R3 (S2-Audit Bug 7): seit der zweiten Glocke in tickets (shell-ux) landen Meldungen
// nur noch im zentralen Posteingang, und dorthin kommt tickets nur über settings (Dienst-Token). Fehlt es im Dienst, wären Zuweisungen, Kundenantworten, Termine und
// SLA-Warnungen still unsichtbar. Ebenso müssen customers UND tickets eingerichtet sein, sonst bleibt die DSGVO-Anonymisierung im Service Desk liegen (customers zeigt das
// zusätzlich in „Heute" an).
"use strict";
const R = String.raw;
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

// Seit vf-w3b-auth (2026-11-19) laufen beide Wege nur noch per Dienst-Token: tickets und customers
// brauchen ihren eigenen Schlüssel und SERVICE_PUBKEYS, kein geteiltes Geheimnis mehr.
const hasKeys = (app, block) => new RegExp(R`^\s+SERVICE_KEY_${app.toUpperCase()}:\s*\$\{SERVICE_KEY_${app.toUpperCase()}`, "m").test(block) && /^\s+SERVICE_PUBKEYS:\s*\$\{SERVICE_PUBKEYS/m.test(block);

test("tickets hat Dienst-Schlüssel (zentraler Posteingang über settings)", () => {
  const block = serviceBlock("tickets");
  assert.ok(block, "Dienst tickets fehlt");
  assert.ok(hasKeys("tickets", block), "SERVICE_KEY_TICKETS/SERVICE_PUBKEYS fehlt");
  assert.doesNotMatch(block.replace(/^\s*#.*$/gm, ""), /SETTINGS_INTERNAL_SECRET|CONTACT_SCRUB_SECRET/, "kein altes Dienst-Geheimnis");
});

test("customers und tickets haben Dienst-Schlüssel (DSGVO-Anonymisierung customers → tickets)", () => {
  for (const app of ["customers", "tickets"]) {
    const block = serviceBlock(app) || "";
    assert.ok(hasKeys(app, block), app);
    assert.doesNotMatch(block.replace(/^\s*#.*$/gm, ""), /CONTACT_SCRUB_SECRET/, app);
  }
});
