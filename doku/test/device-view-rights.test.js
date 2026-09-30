"use strict";
// Geräteansicht ohne RMM-Rechte (Rollen-Nachtest N1–N4): Quelltext-Prüfungen, kein Browser nötig.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const app = read("public/app.js");
const detail = app.slice(app.indexOf("async function renderDeviceDetail("));
const body = detail.slice(0, detail.indexOf("\nasync function ", 10));

test("N1: alle RMM-Hintergrundaufrufe der Geräteansicht hängen an can(rmm.view)", () => {
  const gate = body.indexOf('const rmmView = can("rmm.view")');
  assert.ok(gate > 0, "Gate fehlt");
  for (const fn of ["mountDeviceQuickActions", "mountDeviceSnmp", "mountDeviceBackup", "mountDeviceAv", "mountDevicePolicy", "mountDeviceMaintenance", "mountDeviceIncident", "mountDevicePerformance"]) {
    const at = body.indexOf(`${fn}(`);
    assert.ok(at > gate, `${fn} muss nach dem Gate stehen`);
    const before = body.slice(gate, at);
    assert.match(before, /if \((data\.agent && )?rmmView\)|if \(rmmView\)/, `${fn} nicht durch rmmView geschützt`);
  }
  // Nichts anderes ruft RMM-Routen ungeschützt auf.
  assert.doesNotMatch(body.replace(/if \(rmmView\) \{[\s\S]*?\n  \}\n/g, ""), /mountDevice(QuickActions|Snmp|Backup|Av|Policy|Maintenance|Incident)\(/);
});

test("N2: Reiter Werkzeuge und Richtlinie fehlen ohne RMM-Recht", () => {
  assert.match(body, /data\.agent && rmmToolsAvailable\(\)\s*\?\s*\[\{ key: "werkzeuge"/);
  assert.match(body, /can\("rmm\.view"\)\s*\?\s*\[\{ key: "richtlinie"/);
  assert.match(read("public/rmm-tools-ui.js"), /function rmmToolsAvailable\(\)\s*\{\s*return RMM_TOOLS\.some\(\(t\) => can\(t\.perm\)\)/);
});

test("N3: Ticket anlegen nur über den geprüften Knopf (Kopf und Schrankgerät)", () => {
  assert.doesNotMatch(body, /href="\$\{ticketHref\}">Ticket anlegen/);
  assert.match(body, /mountNewTicketButton\(document\.getElementById\("dev-ticket-new"\)/);
  const file = read("public/device-file-ui.js");
  assert.doesNotMatch(file, /href="\$\{ticketHref\}">Ticket anlegen/);
  assert.match(file, /mountNewTicketButton\(target\.querySelector\("#dev-ticket-new"\)/);
});

test("N3: tickets meldet canCreate, doku reicht es fail-closed durch", () => {
  const routes = read("device-file-routes.js");
  assert.match(routes, /canCreate: !!\(data && data\.canCreate === true\)/);
  assert.match(routes, /out\.canCreate = results\.some\(\(r\) => r\.canCreate === true\)/);
  // Die tickets-Seite prüft scripts/test/device-tickets-cancreate.test.js: im CI-Container von doku
  // gibt es kein ../tickets.
});

test("N4: ohne Aktionsknopf heißt der Verlauf „Befehle ansehen“", () => {
  assert.match(app, /const historyLabel = b\.length === 0 \? "Befehle ansehen" : "Befehle"/);
  assert.match(app, /open && can\(perm\) \? `<button[^`]*cmd-cancel-btn/);
});

// Regressionslauf 2026-09-30 (F2): Compliance-Bericht nur mit rmm.view.
test("F2: Knopf Compliance-Bericht der Geräteliste hängt an can(rmm.view)", () => {
  assert.match(app, /\$\{can\("rmm\.view"\) \? `<a class="btn btn-ghost" href="#\/kunden\/\$\{customerId\}\/geraete\/bericht">Compliance-Bericht<\/a>` : ""\}/);
});
