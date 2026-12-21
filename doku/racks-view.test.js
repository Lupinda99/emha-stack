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
  assert.match(read("public/racks-patch-ui.js"), /seite", "hinten"/);
  // Seit 2026-12-21 ein eigener Verlaufseintrag je Seitenwechsel (Zurück führt zur vorigen Seite, wie in der Raumansicht).
  assert.match(ui, /history\.pushState/);
  assert.match(ui, /class="segmented" role="group"/);
  assert.match(ui, /aria-pressed="\$\{on\}"/);
  assert.match(ui, /\?seite=3d/, "dritter Reiter 3D");
});

test("Schrankansicht: andere Seite angedeutet, nur zugewandte Ports, Geräte der Seite voll", () => {
  const src = read("public/app-racks.js");
  assert.match(src, /ghostDevices\.map\(\(d\) => renderDevice\(d, connections, rack, false, \{ ghost: true, ports: facing\(d\), layout: layouts\.get\(d\.id\), face: side, simple: panelSimple \}\)\)/);
  assert.match(src, /shownDevices\.map\(\(d\) => renderDevice\(/);
  assert.ok(src.indexOf("ghostDevices.map(") < src.indexOf("shownDevices.map("), "angedeutete Geräte liegen unter den vollen");
  // Seit Stufe 2 entscheidet portPositions (ohne Modell dieselbe Regel wie RM.portFace, getestet in racks-library.test.js).
  assert.match(src, /pl\.rackFace === side/);
  assert.match(src, /von vorn eingebaut/);
  assert.match(src, /: window\.dokuRackModel\.portDisplay\(p, device\);/, "Anschluss im title mit dem Namen am Gerät (Strom n, LAN 1 …)");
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

// ---------------------------------------------------------------- Schliff 12-19

function viewCtx(canWrite, extra = {}) {
  const vm = require("node:vm");
  const ctx = { window: { dokuRackModel: require("./public/racks-model.js"), getComputedStyle: () => ({ paddingLeft: "24px", paddingRight: "24px" }) }, document: { getElementById: () => ({ clientWidth: 1060 }) }, history: {}, meState: { canWrite }, ...extra };
  vm.createContext(ctx);
  vm.runInContext(read("public/racks-view-ui.js"), ctx);
  return ctx;
}

test("Sprungmarke zu den freien HE: nur mit Schreibrecht und freien HE, Spalte bleibt EIN Tab-Stopp", () => {
  const rack = { id: 1, height_u: 4 };
  const dev = [{ id: 1, position_u: 1, height_u: 1, mount_side: "front" }];
  assert.match(viewCtx(true).rackSkipHtml(rack, dev, "front"), /data-rack-skip[^>]*>Zu den freien Höheneinheiten springen/);
  assert.equal(viewCtx(false).rackSkipHtml(rack, dev, "front"), "", "Lesende brauchen sie nicht");
  assert.equal(viewCtx(true).rackSkipHtml({ id: 1, height_u: 1 }, dev, "front"), "", "kein freier Platz");
  const slots = viewCtx(true).rackSlotsHtml(rack, dev, "front");
  assert.equal((slots.match(/tabindex="0"/g) || []).length, 1, "genau ein Tab-Stopp");
  assert.equal((slots.match(/tabindex="-1"/g) || []).length, 2);
  const src = read("public/racks-view-ui.js");
  for (const k of ["ArrowDown", "ArrowUp", "Home", "End"]) assert.ok(src.includes(k), k);
  assert.match(read("public/app-racks.js"), /\$\{rackSkipHtml\(rack, devices, side\)\}\s*\n\s*\$\{pageHeadHtml/, "Sprungmarke steht vor dem Kopf");
  assert.match(read("public/styles.css"), /\.rack-skip:not\(:focus\) \{[^}]*clip-path: inset\(50%\)/);
});

test("Leerer Schrank: Hinweis „Freie HE anklicken …“ statt des alten Gerätedialogs nach „Schrank anlegen“", () => {
  assert.match(viewCtx(true).rackEmptyHintHtml([]), /Freie HE anklicken/);
  assert.equal(viewCtx(true).rackEmptyHintHtml([{ id: 1 }]), "");
  assert.equal(viewCtx(false).rackEmptyHintHtml([]), "", "Lesende sehen keinen Einbauhinweis");
  const tabs = read("public/app-itdoku-tabs.js");
  assert.match(tabs, /focusFirstSlotForRack = rack\.id/);
  assert.ok(!/openAddDeviceDialog/.test(tabs.slice(tabs.indexOf("focusFirstSlotForRack") - 300, tabs.indexOf("focusFirstSlotForRack") + 300)));
  const app = read("public/app-racks.js");
  assert.match(app, /if \(focusFirstSlotForRack === rack\.id\) \{\s*focusFirstSlotForRack = null;\s*view\.querySelector\('\.rack-slot\[tabindex="0"\]'\)\?\.focus/);
  assert.ok(!app.includes("autoOpenAddDeviceForRack"));
});

test("Lesende: Gerätename nicht draggable, nicht klickbar, ohne „Ziehen“-Tooltip", () => {
  const app = read("public/app-racks.js");
  assert.match(app, /device-name \$\{meState\.canWrite \? "device-handle" : "is-static"\}"\$\{meState\.canWrite \? ` draggable="true"` : ""\}/);
  assert.match(app, /device-name:not\(\.is-static\)/);
  assert.match(app, /meState\.canWrite \? `Ziehen zum Verschieben/);
  assert.match(read("public/styles.css"), /\.device-name\.is-static[^{]*\{[^}]*cursor: default/);
});

test("Rückansicht: Anschlüsse eines vorn eingebauten Geräts über das ⋯-Menü des verdeckenden Geräts erreichbar", () => {
  const app = read("public/app-racks.js");
  assert.match(app, /function openCoveredPortsDialog\(ghost, ports, rack, devices, connections, templates\)/);
  assert.match(app, /for \(const g of ghostDevices\) \{[\s\S]*openCoveredPortsDialog\(g, hiddenPorts/);
  assert.match(app, /Anschlüsse von „/);
  assert.match(app, /onPortClick\(Number\(btn\.dataset\.coveredPort\)/, "wie ein Klick auf den Anschluss");
});

test("2D bei schmaler Seite: Schrank passt sich der Breite an, Zielangaben bekommen Platz, Übersicht stapelt statt zu rutschen", () => {
  const ctx = viewCtx(true);
  assert.equal(ctx.rackAvailableWidth(), 1060 - 48 - 72);
  const app = read("public/app-racks.js");
  assert.match(app, /while \(fitFactor > 0\.75 && widest\(fitFactor\) > room\)/);
  assert.match(app, /layoutMinWidth\(placedOnSide\(d\), portStepFor\(d\) \* f\)/);
  const cab = read("public/racks-cables-ui.js");
  assert.match(cab, /labelWidth = Math\.max\(110, Math\.min\(190, room\)\)/);
  assert.match(cab, /rackArrangeSummary\(\)/);
  assert.match(read("public/styles.css"), /\.rack-layout\.is-stacked \.device-summary \{[^}]*grid-template-columns/);
});
