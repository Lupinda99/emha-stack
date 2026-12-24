"use strict";
// Schrank Stufe 1, Schrankblatt: public/racks-print-ui.js in einer Attrappe ausführen und das Blatt
// prüfen (beide Seiten, andere Seite angedeutet, Stromsumme, Kabelliste mit Zweck als Wort).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const read = (f) => fs.readFileSync(path.join(__dirname, f), "utf8");

function load() {
  const window = { dokuRackModel: require("./public/racks-model.js"), dokuRackCables: require("./public/racks-cables.js"), dokuRackShelf: require("./public/racks-shelf.js"), dokuRackLibrary: require("./public/racks-library.js"), dokuRackPanel: require("./public/racks-panel.js") };
  const ctx = {
    window,
    document: {},
    history: {},
    TYPE_LABELS: { server: "Server", switch: "Switch", other: "Sonstiges" },
    escapeHtml: (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
    rackPeerFor: () => null,
    rackCheckedText: () => " · vor Ort geprüft 24.12.2026",
  };
  vm.createContext(ctx);
  vm.runInContext(read("public/racks-view-ui.js"), ctx);
  vm.runInContext(read("public/racks-print-ui.js"), ctx);
  return ctx;
}

test("Schrankblatt: vorn und hinten, Kabelliste mit Zweck, Strom", () => {
  const ctx = load();
  const rack = { id: 1, name: "Rack <1>", customer_name: "Kunde", height_u: 4, depth_mm: 800 };
  const devices = [
    { id: 1, name: "srv", type: "server", position_u: 1, height_u: 2, mount_side: "front", power_w: 250, port_count: 2,
      ports: [{ id: 11, port_number: 1, kind: "rj45" }, { id: 12, port_number: 3, kind: "power" }] },
    { id: 2, name: "PDU", type: "other", position_u: 4, height_u: 1, mount_side: "rear", port_count: 0, power_port_count: 8,
      ports: [{ id: 21, port_number: 1, kind: "power" }] },
  ];
  const conns = [{ id: 5, port_a_id: 12, port_b_id: 21, purpose: "strom_b", length_cm: 100, cable_type: "" }];
  const html = ctx.rackSheetHtml(rack, devices, conns);
  assert.match(html, /Schrankblatt · Rack &lt;1&gt;/);
  assert.match(html, /4 HE · 800 mm tief · Stand [\d.]+ · vor Ort geprüft 24\.12\.2026/);
  assert.match(html, /<figcaption>Vorderseite<\/figcaption>/);
  assert.match(html, /<figcaption>Rückseite<\/figcaption>/);
  assert.match(html, /class="rs-dev is-other"[^>]*>\s*<span class="rs-name"><strong>PDU<\/strong><\/span> <span class="rs-facts">von hinten/);
  assert.match(html, /<span class="rs-name"><strong>srv<\/strong><\/span> <span class="rs-facts">Server · 250 W/);
  assert.match(html, /<table class="data-table rs-cables">/);
  assert.match(html, /<td>srv<\/td>\s*<td>Strom 1<\/td>\s*<td>PDU \(hinten\)<\/td>\s*<td>Strom 1<\/td>\s*<td>B · Strom B<\/td>/);
  assert.match(html, /<td>1 m<\/td>/);
  assert.match(html, /Summe<\/span><span class="rack-power-w">250 W/);
  assert.match(ctx.rackSheetHtml(rack, [], []), /Keine Verbindungen in diesem Schrank/);
});

test("Schrankblatt: ein Gerät der anderen Seite auf derselben HE wird nicht über das eigene gedruckt", () => {
  const ctx = load();
  const rack = { id: 1, name: "R", customer_name: "K", height_u: 4, depth_mm: 800 };
  const devices = [
    { id: 1, name: "sw", type: "switch", position_u: 2, height_u: 1, mount_side: "front", port_count: 0, ports: [] },
    { id: 2, name: "PDU", type: "other", position_u: 2, height_u: 1, mount_side: "rear", port_count: 0, ports: [] },
  ];
  const html = ctx.rackSheetHtml(rack, devices, []);
  const [front, rear] = html.split("<figcaption>Rückseite</figcaption>");
  assert.ok(front.includes("<strong>sw</strong>") && !front.includes("<strong>PDU</strong>"), "vorn: nur sw, PDU nicht darüber");
  assert.ok(rear.includes("<strong>PDU</strong>") && !rear.includes("<strong>sw</strong>"), "hinten: nur PDU, sw nicht darüber");
});

test("Schrankblatt: im Werkzeugmenü, eigener Druckbereich, Patchliste mit Zweck", () => {
  assert.match(read("public/app-racks.js"), /id: "rack-sheet-btn"/);
  assert.match(read("public/app-racks.js"), /printRackSheet\(rack, devices, connections\)/);
  assert.ok(read("public/index.html").includes("/racks-print-ui.js?v=__BUILD__"));
  const css = read("public/styles.css");
  assert.match(css, /#patchlist-print,\n#rack-sheet-print,/);
  assert.match(css, /#rack-sheet-print \{ display: block; \}/);
  assert.match(read("public/rack-tools.js"), /<th>Zweck<\/th>/);
});
