"use strict";
// Schrank Stufe 1, Vorder-/Rückansicht: Quelltext-Prüfungen der Oberfläche (Adresse, Umschalter,
// angedeutete Geräte der anderen Seite, Stromanschlüsse an der Blende).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = (f) => fs.readFileSync(path.join(__dirname, f), "utf8");

test("Adresse merkt die Ansicht: ?seite=hinten wird gelesen und beim Umschalten geschrieben", () => {
  assert.match(read("public/app.js"), /side: seite === "hinten" \? "rear" : seite === "3d" \? "3d" : "front"/);
  assert.match(read("public/app.js"), /view3d: query\.get\("blick"\)/, "?seite=3d&blick=… (Stufe 3)");
  const ui = read("public/racks-view-ui.js");
  assert.match(ui, /\?seite=hinten/);
  assert.match(ui, /history\.replaceState/);
  assert.match(ui, /class="segmented" role="group"/);
  assert.match(ui, /aria-pressed="\$\{on\}"/);
  assert.match(ui, /\?seite=3d/, "dritter Reiter 3D");
});

test("Schrankansicht: andere Seite angedeutet, nur zugewandte Ports, Geräte der Seite voll", () => {
  const src = read("public/app-racks.js");
  assert.match(src, /ghostDevices\.map\(\(d\) => renderDevice\(d, connections, rack, false, \{ ghost: true, ports: facing\(d\), layout: layouts\.get\(d\.id\), face: side \}\)\)/);
  assert.match(src, /shownDevices\.map\(\(d\) => renderDevice\(/);
  assert.ok(src.indexOf("ghostDevices.map(") < src.indexOf("shownDevices.map("), "angedeutete Geräte liegen unter den vollen");
  // Seit Stufe 2 entscheidet portPositions (ohne Modell dieselbe Regel wie RM.portFace, getestet in racks-library.test.js).
  assert.match(src, /pl\.rackFace === side/);
  assert.match(src, /von vorn eingebaut/);
  assert.match(src, /Strom " \+ displayLabel\.slice\(1\)/, "Stromanschluss im title als Wort");
  const css = read("public/styles.css");
  assert.match(css, /\.device\.is-ghost \{[^}]*pointer-events: none/);
  assert.match(css, /\.device\.is-ghost :where\(\.device-name, \.device-more-btn, \.device-know-link, \.port\) \{ pointer-events: auto; \}/);
});

test("Stromsumme: Summe, ohne Angabe mit Zeichen und Wort, Kreise erst mit Stromkabeln", () => {
  const vm = require("node:vm");
  const ctx = { window: { dokuRackModel: require("./public/racks-model.js") }, document: {}, history: {} };
  vm.createContext(ctx);
  vm.runInContext(read("public/racks-view-ui.js"), ctx);
  const power = (id) => ({ id, port_number: id, kind: "power" });
  const devices = [
    { id: 1, name: "srv", type: "server", power_w: 1200, power_port_count: 2, ports: [power(11), power(12)] },
    { id: 2, name: "sw", type: "switch", power_w: null, ports: [] },
    { id: 3, name: "pp", type: "patchpanel", power_w: null, ports: [] },
    { id: 4, name: "PDU A", type: "other", power_port_count: 8, ports: [power(41)] },
  ];
  const html = ctx.rackPowerHtml(devices, []);
  assert.match(html, /1\.200 W/);
  assert.match(html, /1 von 2 mit Angabe/, "Patchfeld und Leiste zählen nicht als Verbraucher");
  assert.match(html, /st-warn">! 1 Gerät ohne Angabe/);
  assert.match(html, /Kreis A\/B erscheint/);
  const withA = ctx.rackPowerHtml(devices, [{ port_a_id: 11, port_b_id: 41, purpose: "strom_a" }]);
  assert.match(withA, /Kreis A<\/span><span class="rack-power-w">1\.200 W<\/span><span class="muted">1 Gerät/);
  assert.match(withA, /Kreis B<\/span><span class="muted">nichts zugeordnet/);
  assert.equal(ctx.rackPowerHtml([], []), "");
  assert.match(read("public/app-racks.js"), /\$\{rackPowerHtml\(devices, connections\)\}/);
});

test("Live-Prüfung 12-19: Portnamen je Art in Auswahl und Texten, Stromkabel ohne Netzwerkfelder, Fokus nach dem Einbau", () => {
  const tools = read("public/rack-tools.js");
  assert.match(tools, /portDisplay\(asPort\(p\)/, "Gegenstellen-Auswahl nennt SFP/Strom je Art ab 1 wie die Ansicht");
  assert.ok(!tools.includes("Strom Nr."), "nicht mehr die durchlaufende Portnummer der Datenbank");
  const app = read("public/app-racks.js");
  assert.match(app, /id="conn-net-fields"\$\{aPower \? " hidden" : ""\}/, "Stromkabel: VLAN, Geschwindigkeit, Kabeltyp ausgeblendet");
  assert.match(app, /cable_type: aPower \? "" : fd\.get\("cable_type"\)/, "kein Cat7 an einem Stromkabel");
  assert.ok(!/Port \$\{[a-zA-Z.]*port\.port_number\}/.test(app.replace(/portDisplay/g, "")), "Texte nennen Ports über portDisplay");
  assert.match(app, /rack-slot\[tabindex="0"\]'\)\?\.focus\(\)/, "nach dem Einbau: Fokus auf die nächste freie HE");
});
