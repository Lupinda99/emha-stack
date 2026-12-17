"use strict";
// Regressionslauf 2026-09-30 (F3, F6, F7): Quelltext- und vm-Prüfungen der Browser-Datei public/app.js.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const src = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");
function fn(name) {
  const at = src.indexOf(`function ${name}(`);
  assert.ok(at >= 0, `${name} fehlt`);
  const end = src.indexOf("\n}\n", at);
  return src.slice(at, end + 3);
}
function sandbox(hash, extra = "") {
  const ctx = vm.createContext({ location: { hash }, URLSearchParams, TABS: ["tickets", "angebote", "projekte", "abrechnung", "new"], escapeHtml: (x) => String(x), meta: { categories: [] }, window: { ticketsWorkShell: require("../public/work-shell-map.js") } });
  vm.runInContext(`${fn("parseHash")}\n${fn("categoryOptionsHtml")}\n${extra}`, ctx);
  return ctx;
}

test("F7: #/angebote/6 öffnet dasselbe wie #/angebote?id=6", () => {
  const p = JSON.parse(JSON.stringify(sandbox("#/angebote/6").parseHash()));
  assert.deepEqual(p, { unknown: false, tab: "angebote", sub: "", id: null, query: "id=6" });
  // Einstellungsbereiche: das zweite Segment ist die Unterseite, keine Kennung (W1-T).
  const set = sandbox("#/eingang/telefonie").parseHash();
  assert.equal(set.sub, "telefonie");
  assert.equal(set.id, null);
  assert.equal(new URLSearchParams(sandbox("#/angebote?id=6").parseHash().query).get("id"), "6");
  assert.equal(sandbox("#/angebote/6?version=2").parseHash().query, "id=6&version=2");
  assert.equal(sandbox("#/angebote/6?id=9").parseHash().query, "id=9", "ausdrückliches id= gewinnt");
  assert.equal(sandbox("#/angebote").parseHash().query, "");
  assert.equal(sandbox("#/angebote/abc").parseHash().query, "");
  assert.equal(sandbox("#/tickets/12").parseHash().id, 12, "Ticketakte unverändert");
});

test("F6: Kategorie-Vorschläge erscheinen je Name genau einmal", () => {
  const ctx = sandbox("#/tickets");
  ctx.meta.categories = ["Störung", "Anfrage", "Störung", "störung", "Alarm", "Anfrage", "Alarm", " "];
  const html = ctx.categoryOptionsHtml();
  assert.equal((html.match(/<option /g) || []).length, 3);
  assert.equal(html, '<option value="Störung"></option><option value="Anfrage"></option><option value="Alarm"></option>');
  assert.doesNotMatch(src, /meta\.categories\.map\(\(\w\) => `<option value/, "alle Datalists über categoryOptionsHtml()");
});

test("F6: /api/meta liefert Kategorien ohne Doppelte", () => {
  const server = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  assert.match(server, /seenCategory/);
  // shared/combobox.js prüft scripts/test/shared-w0c.test.js (App-Tests sehen ../shared in der CI nicht).
});

test("F3: #/new ohne Recht tickets.anlegen öffnet keinen Anlegedialog", () => {
  const body = fn("renderNewTicketRoute");
  const guard = body.indexOf('if (!can("tickets.anlegen"))');
  assert.ok(guard > 0, "Recht wird geprüft");
  assert.ok(guard < body.indexOf("openTicketDialog("), "Prüfung vor dem Dialog");
  assert.match(body.slice(guard, body.indexOf("openTicketDialog(")), /return;/);
});

test("RA-01: nur eine wirklich fremde Adresse ist unknown; leere Adresse, Übersicht und Bekanntes bleiben still", () => {
  const unknown = (hash) => sandbox(hash).parseHash().unknown;
  assert.equal(unknown("#/gibtsnicht"), true);
  assert.equal(unknown("#/gibtsnicht/5?x=1"), true);
  assert.equal(unknown(""), false);
  assert.equal(unknown("#/"), false);
  assert.equal(unknown("#/overview"), false);
  assert.equal(unknown("#/tickets/12"), false);
  assert.equal(unknown("#/angebote?id=6"), false);
  assert.match(src, /parsed\.unknown && window\.stackShell && window\.stackShell\.unknownRoute[\s\S]{0,120}home: "#\/tickets"/);
});
