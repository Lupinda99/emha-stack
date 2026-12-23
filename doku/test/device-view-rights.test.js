"use strict";
// Geräteansicht ohne RMM-Rechte (Rollen-Nachtest N1–N4): Quelltext-Prüfungen, kein Browser nötig.
// Seit dem Ninja-Umbau (2026-09-30) ist die Geräteseite device-page-ui.js und Kunde › Geräte die
// Tabelle device-table-ui.js; die Reiter-/Unterpunkt-Regeln selbst prüft device-page.test.js.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const app = require("./app-source").appSource();
const page = read("public/device-page-ui.js");
const table = read("public/device-table-ui.js");
const fnBody = (src, name) => {
  const start = src.indexOf(`function ${name}(`);
  assert.ok(start > 0, `${name} fehlt`);
  const next = src.slice(start + 10).search(/\n(async )?function /);
  return src.slice(start, next < 0 ? undefined : start + 10 + next);
};

test("N1: alle RMM-Hintergrundaufrufe der Geräteseite hängen an can(rmm.view)", () => {
  const load = fnBody(page, "dpLoadDevice");
  const gate = load.indexOf('const rmm = can("rmm.view")');
  assert.ok(gate > 0, "Gate fehlt");
  for (const route of ["/agents`", "/api/rmm/fleet", "/quick-actions", "/incident`", "/api/rmm/maintenance"]) {
    const at = load.indexOf(route);
    assert.ok(at > gate, `${route} muss nach dem Gate stehen`);
    const line = load.slice(load.lastIndexOf("\n", at), at);
    assert.match(line, /rmm (\?|&&)/, `${route} nicht durch rmm geschützt`);
  }
  // Agenten ohne Gerät: ohne Recht gar kein Abruf, sondern ein Leerzustand.
  assert.match(fnBody(page, "dpLoadAgent"), /if \(!can\("rmm\.view"\)\) \{[\s\S]{0,200}dpNotFound/);
  // Reiter-Inhalte mit RMM-Abrufen nur, wenn der Reiter/Unterpunkt existiert (Recht in dpCaps).
  assert.match(fnBody(page, "dpCaps"), /rmm: ctx\.rmm/);
  assert.match(fnBody(page, "dpLoadSparks"), /if \(!ctx\.rmm \|\| !ctx\.agent/);
  assert.match(fnBody(page, "dpWireDoku"), /if \(ctx\.rmm\) \{\s*const snmp[\s\S]{0,80}mountDeviceSnmp/);
  // Details › Leistung/Virenschutz/Datensicherung, Einstellungen › Richtlinie/Wartung verlangen rmm.
  for (const key of ["leistung", "virenschutz", "datensicherung", "richtlinie", "wartung"]) {
    assert.match(page, new RegExp(`\\{ key: "${key}",[^}]*need: \\[[^\\]]*"rmm"`), key);
  }
});

test("N2: Reiter Werkzeuge und Richtlinie fehlen ohne RMM-Recht", () => {
  assert.match(page, /\{ key: "werkzeuge", label: "Werkzeuge", need: \["agent", "tools"\]/);
  assert.match(page, /RMM_TOOLS\.some\(\(t\) => t\.key === k && can\(t\.perm\)\)/);
  assert.match(page, /\{ key: "richtlinie", label: "Richtlinie", need: \["device", "rmm"\] \}/);
});

test("N3: Ticket anlegen nur über den geprüften Knopf (Kopf und Schrankgerät)", () => {
  assert.doesNotMatch(page, /href="\$\{ticketHref\}">Ticket anlegen/);
  // Geräteseite: derselbe geprüfte Knopf (deviceTickets.newTicketHtml), erst ohne Antwort
  // (deaktiviert), dann mit der Antwort des einen geteilten Ticket-Abrufs (Review B, L7).
  const head = fnBody(page, "dpWireHead");
  assert.match(head, /newTicketHtml\(ticketHref, null, "btn btn-secondary"\)/);
  assert.match(head, /dpTickets\(ctx\)\.then\(\(data\) => \{[^}]*newTicketHtml\(ticketHref, data, "btn btn-secondary"\)/);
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
test("F2: Eintrag Compliance-Bericht der Geräteliste (Menü „Werkzeuge“) hängt an can(rmm.view)", () => {
  // Seit 2026-12-23 im Kopf der Seite (dtHeadActionsHtml), nicht mehr in der Werkzeugleiste über der Tabelle.
  const bar = fnBody(table, "dtHeadActionsHtml");
  assert.match(bar, /const rmm = can\("rmm\.view"\)/);
  assert.match(bar, /\.\.\.\(rmm \? \[\{ label: "Compliance-Bericht", href: `#\/kunden\/\$\{cid\}\/geraete\/bericht` \}\] : \[\]\)/);
  assert.match(bar, /rmm && can\("rmm\.enrollment\.manage"\) \? \[\{ label: "Agent installieren"/, "Agent installieren braucht weiter das Recht zur Installation");
});

test("Gerätetabelle: Agenten, Freigaben, Inventar und Lagebild nur mit rmm.view", () => {
  const load = fnBody(table, "renderCustomerDeviceTable");
  assert.match(load, /const rmm = can\("rmm\.view"\)/);
  for (const route of ["/agents`", "/agent-reenrollments`", "/inventory-uploads`", "/api/rmm/fleet"]) {
    const at = load.indexOf(route);
    assert.ok(at > 0, route);
    assert.match(load.slice(load.lastIndexOf("\n", at), at), /rmm \?/, `${route} nicht durch rmm geschützt`);
  }
});
