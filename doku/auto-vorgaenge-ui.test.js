// Paket P7 auto-vorgaenge, Oberfläche ohne Browser: Check-Editor mit Auswahl Kundenvorgabe / immer /
// nie, bei „Kundenvorgabe" der Zusatz „(derzeit an)" bzw. „(derzeit aus)"; Tabellenzelle mit Zeichen
// und Wort; Zeilenmenü und Speichern schicken die Stufe, nicht mehr den alten Wahrheitswert.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const SRC = fs.readFileSync(path.join(__dirname, "public", "rmm-checks-ui.js"), "utf8");

function sandbox() {
  const escapeHtml = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
  const calls = [];
  const ctx = { stackIcon: require("./test/stack-icon-stub.js"), escapeHtml, console, api: async (url) => { calls.push(url); return { autoTickets: url.includes("customer=7") }; } };
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx);
  ctx.calls = calls;
  return ctx;
}

test("Auswahl: drei Wörter, Kundenvorgabe mit „(derzeit an)“/„(derzeit aus)“, für alle Kunden je Kunde", () => {
  const ui = sandbox();
  const on = ui.ckTicketModeOptionsHtml("inherit", true);
  assert.equal((on.match(/<option /g) || []).length, 3);
  assert.match(on, /<option value="inherit" selected>Kundenvorgabe \(derzeit an\)<\/option>/);
  assert.match(on, /<option value="always">immer<\/option>/);
  assert.match(on, /<option value="never">nie<\/option>/);
  assert.match(ui.ckTicketModeOptionsHtml("inherit", false), /Kundenvorgabe \(derzeit aus\)/);
  assert.match(ui.ckTicketModeOptionsHtml("always", null), /Kundenvorgabe \(je Kunde nach dessen Schalter\)/);
  assert.match(ui.ckTicketModeOptionsHtml("always", null), /<option value="always" selected>immer/);
  assert.match(ui.ckTicketModeOptionsHtml("never", undefined), /<option value="inherit">Kundenvorgabe<\/option>/, "noch unbekannt: ohne Zusatz");
});

test("Tabellenzelle: Zustand mit Zeichen und Wort, nie nur Farbe", () => {
  const ui = sandbox();
  assert.match(ui.ckTicketCellHtml({ ticket_mode: "always" }), /✓ immer/);
  assert.match(ui.ckTicketCellHtml({ ticket_mode: "never" }), /– nie/);
  assert.match(ui.ckTicketCellHtml({ ticket_mode: "inherit" }), /Kundenvorgabe/);
  assert.match(ui.ckTicketCellHtml({}), /Kundenvorgabe/, "fehlt die Angabe: Vorgabe");
});

test("Kundenschalter nachladen: mit Kunde über /api/rmm/customer-automation, ohne Kunde null", async () => {
  const ui = sandbox();
  assert.equal(await ui.ckCustomerAuto("7"), true);
  assert.equal(await ui.ckCustomerAuto("8"), false);
  assert.equal(await ui.ckCustomerAuto(""), null);
  assert.deepEqual(ui.calls, ["/api/rmm/customer-automation?customer=7", "/api/rmm/customer-automation?customer=8"]);
});

test("Editor und Zeilenmenü schicken die Stufe; der alte Schalter ist ersetzt", () => {
  assert.match(SRC, /<select id="ck-ticket-mode">/);
  assert.doesNotMatch(SRC, /id="ck-ticket"[ >]/);
  assert.doesNotMatch(SRC, /create_ticket/);
  assert.match(SRC, /body: JSON\.stringify\(\{ mode: wantMode \}\)/);
  assert.match(SRC, /body: JSON\.stringify\(\{ mode: t\.dataset\.mode \}\)/);
  assert.match(SRC, /data-mode="\$\{m\}">Ticket bei Alarm: \$\{w\}<\/button>/);
});
