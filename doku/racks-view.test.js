"use strict";
// Schrank Stufe 1, Vorder-/Rückansicht: Bausteine der Oberfläche (Adresse, Umschalter, freie HE, Stromsumme).
// Die Zeichnung selbst (andere Seite angedeutet, Rechte, Größe) prüft racks-stage.test.js.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = (f) => fs.readFileSync(path.join(__dirname, f), "utf8");

test("Adresse merkt die Ansicht: ?seite=hinten wird gelesen und beim Umschalten geschrieben", () => {
  // Ohne Seite in der Adresse: vorn; mit ?weg=<Port> entscheidet der Port (renderRackEditor).
  assert.match(read("public/app.js"), /side: seite === "hinten" \? "rear" : seite === "3d" \? "3d" : patchUi\.pathPortId \? undefined : "front"/);
  assert.match(read("public/app.js"), /view3d: query\.get\("blick"\)/, "?seite=3d&blick=… (Stufe 3)");
  const ui = read("public/racks-view-ui.js");
  assert.match(read("public/racks-patch-ui.js"), /seite", "hinten"/);
  // Seit 2026-12-21 ein eigener Verlaufseintrag je Seitenwechsel (Zurück führt zur vorigen Seite, wie in der Raumansicht).
  assert.match(ui, /history\.pushState/);
  assert.match(ui, /class="segmented" role="group"/);
  assert.match(ui, /aria-pressed="\$\{on\}"/);
  assert.match(ui, /\?seite=3d/, "dritter Reiter 3D");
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
  assert.match(read("public/racks-side-ui.js"), /rackPowerHtml\(x\.devices, ws\.connections\)/, "Klappzeile „Strom“ der Kabelübersicht");
});

test("Live-Prüfung 12-19: Portnamen je Art in Auswahl und Texten, Stromkabel ohne Netzwerkfelder, Fokus nach dem Einbau", () => {
  const tools = read("public/rack-tools.js");
  assert.match(tools, /portDisplay\(asPort\(p\)/, "Gegenstellen-Auswahl nennt SFP/Strom je Art ab 1 wie die Ansicht");
  assert.ok(!tools.includes("Strom Nr."), "nicht mehr die durchlaufende Portnummer der Datenbank");
  const app = read("public/app-racks.js");
  assert.match(app, /id="conn-net-fields"\$\{aPower \? " hidden" : ""\}/, "Stromkabel: VLAN, Geschwindigkeit, Kabeltyp ausgeblendet");
  assert.match(app, /cable_type: aPower \? "" : fd\.get\("cable_type"\)/, "kein Cat7 an einem Stromkabel");
  assert.ok(!/Port \$\{[a-zA-Z.]*port\.port_number\}/.test(app.replace(/portDisplay/g, "")), "Texte nennen Ports über portDisplay");
  assert.match(read("public/racks-stage-ui.js"), /onDone: async \(\) => \{\s*await rackReload\(\);[\s\S]*?next\.focus\(\{ preventScroll: true \}\)/, "nach dem Einbau: Fokus auf die nächste freie HE, ohne dass die Seite springt");
});

// ---------------------------------------------------------------- Schliff 12-19

function viewCtx(canWrite, extra = {}) {
  const vm = require("node:vm");
  const ctx = { window: { dokuRackModel: require("./public/racks-model.js") }, document: {}, history: {}, meState: { canWrite }, ...extra };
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
  assert.match(read("public/app-racks.js"), /rackSkipHtml\(rack, devices, side\)\}\s*\n\s*\$\{pageHeadHtml/, "Sprungmarke steht vor dem Kopf");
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

test("Rückansicht: Anschlüsse eines vorn eingebauten Geräts über das ⋯-Menü des verdeckenden Geräts erreichbar", () => {
  const app = read("public/app-racks.js");
  assert.match(app, /function openCoveredPortsDialog\(ghost, ports, connections, ctx\)/);
  assert.match(app, /for \(const g of m\.shown\.includes\(device\) \? \[\.\.\.m\.ghosts, \.\.\.m\.ghostDesks\] : \[\]\) \{[\s\S]*openCoveredPortsDialog\(g, hiddenPorts/);
  assert.match(app, /Anschlüsse von „/);
  assert.match(app, /ctx\.clickPort\(Number\(btn\.dataset\.coveredPort\)/, "wie ein Klick auf den Anschluss");
});
