"use strict";
// Schrank Stufe 1, Schnell-Hinzufügen: reiner Teil public/racks-quickadd.js (Suche, Typ-Vorschlag,
// Vorschau am Zielplatz, Anfragerumpf) und die Verdrahtung in der Oberfläche (Quelltext).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Q = require("./public/racks-quickadd.js");

const sources = {
  templates: [
    { id: 1, name: "Switch 24 Port 1 HE", type: "switch", height_u: 1, port_count: 24, sfp_port_count: 4, poe: true, depth_mm: 250, power_w: 40, power_port_count: 1 },
    { id: 2, name: "Steckdosenleiste 8-fach", type: "other", height_u: 1, port_count: 0, power_port_count: 8 },
    { id: 3, name: "Server 2 HE", type: "server", height_u: 2, depth_mm: 650, power_w: 350, power_port_count: 2 },
  ],
  inventory: [
    { id: 10, name: "nas01", geraetetyp: "NAS", ip_adresse: "10.0.0.5" },
    { id: 11, name: "fw-zentrale", geraetetyp: "Firewall", ip_adresse: "" },
  ],
};

test("guessType: Freitext des Inventars auf Schranktypen", () => {
  assert.equal(Q.guessType("Core-Switch"), "switch");
  assert.equal(Q.guessType("Sophos XGS"), "firewall");
  assert.equal(Q.guessType("FRITZ!Box"), "router");
  assert.equal(Q.guessType("USV 1500"), "ups");
  assert.equal(Q.guessType("Synology NAS"), "server");
  assert.equal(Q.guessType("Patchfeld"), "patchpanel");
  assert.equal(Q.guessType("Drucker"), "other");
  assert.equal(Q.guessType(""), "other");
});

test("candidates: Inventar zuerst, Suche über Name/Art/Zusatz, Anfang vor Enthält", () => {
  const all = Q.candidates(sources, "");
  assert.deepEqual(all.map((c) => c.key), ["g11", "g10", "t3", "t2", "t1"]);
  assert.equal(all.find((c) => c.key === "g10").type, "server");
  assert.equal(all.find((c) => c.key === "g10").height_u, 2);
  assert.deepEqual(Q.candidates(sources, "ser").map((c) => c.key), ["t3", "g10"], "Name beginnt vor Typwort");
  assert.deepEqual(Q.candidates(sources, "switch 24").map((c) => c.key), ["t1"]);
  assert.deepEqual(Q.candidates(sources, "10.0.0.5").map((c) => c.key), ["g10"]);
  assert.deepEqual(Q.candidates(sources, "gibtsnicht"), []);
  assert.equal(Q.candidates(sources, "", 2).length, 2);
  const m = Q.manualCandidate("  Switch Etage 2 ");
  assert.equal(m.kind, "manual");
  assert.equal(m.name, "Switch Etage 2");
  assert.equal(m.type, "switch");
  assert.equal(m.port_count, 24);
});

test("Filter „NAS“ findet auch Geräte aus Inventar und Schrank, die für die App Server sind", () => {
  const src = { ...sources, mounted: [{ id: 5, name: "Backup", type: "server", library_model: "synology-ds224p", position_u: 4, free: 1 }, { id: 6, name: "HV-01", type: "server", position_u: 6, free: 3 }] };
  assert.deepEqual(Q.candidates(src, "", 30, { category: "nas" }).map((c) => c.key), ["g10", "m5"]);
  assert.deepEqual(Q.candidates(src, "", 30, { category: "server" }).map((c) => c.key), ["m6", "t3"]);
  assert.deepEqual(["NAS-03 Büro", "nas01", "QNAP TS-253", "Kasnasser", "HV-01"].map((n) => Q.categoryOf("server", n)), ["nas", "nas", "nas", "server", "server"]);
  assert.equal(Q.categoryOf("switch", "NAS-Switch"), "switch", "nur Server können ein NAS sein");
});

test("previewAt: passt, ragt hinaus, belegt, vorn + hinten mit Tiefe", () => {
  const devices = [
    { id: 1, name: "Server A", position_u: 5, height_u: 2, mount_side: "front", depth_mm: 700 },
  ];
  const [tpl] = Q.candidates({ templates: [sources.templates[0]] }, "");
  const ctx = { devices, rackHeight: 12, rackDepth: 1000 };
  assert.deepEqual(Q.previewAt(tpl, { ...ctx, side: "front", positionU: 1 }), { fits: true, topU: 1, bottomU: 1, message: "Passt: HE 1, vorn." });
  assert.match(Q.previewAt(tpl, { ...ctx, side: "front", positionU: 6 }).message, /„Server A“ \(vorn\)/);
  assert.equal(Q.previewAt(tpl, { ...ctx, side: "front", positionU: 6 }).conflictId, 1);
  assert.equal(Q.previewAt(tpl, { ...ctx, side: "rear", positionU: 6 }).fits, true, "250 + 700 <= 1000");
  assert.match(Q.previewAt({ ...tpl, depth_mm: 400 }, { ...ctx, side: "rear", positionU: 6 }).message, /400 \+ 700 mm/);
  assert.match(Q.previewAt(tpl, { ...ctx, side: "front", positionU: 12, heightU: 2 }).message, /ragen über HE 12 hinaus/);
  assert.equal(Q.previewAt(tpl, { ...ctx, side: "front", positionU: 0 }).fits, false);
  assert.match(Q.previewAt({ ...tpl, depth_mm: 1200 }, { ...ctx, side: "front", positionU: 1 }).message, /tiefer als der Schrank/);
  assert.equal(Q.previewAt(tpl, { ...ctx, side: "front", positionU: 3, heightU: 2 }).message, "Passt: HE 3–4, vorn.");
});

test("previewRows: Ausschnitt um den Zielplatz mit beiden Seiten", () => {
  const devices = [
    { id: 1, name: "Server A", position_u: 5, height_u: 2, mount_side: "front" },
    { id: 2, name: "Patch hinten", position_u: 4, height_u: 1, mount_side: "rear" },
  ];
  const rows = Q.previewRows(devices, { side: "front", positionU: 4, heightU: 2, rackHeight: 8 });
  assert.deepEqual(rows.map((r) => r.u), [2, 3, 4, 5, 6, 7]);
  const r4 = rows.find((r) => r.u === 4);
  assert.deepEqual(r4, { u: 4, here: "", other: "Patch hinten", target: true, clash: false });
  assert.equal(rows.find((r) => r.u === 5).clash, true);
  assert.deepEqual(Q.previewRows(devices, { side: "front", positionU: 0, rackHeight: 8 }), []);
});

test("requestBody: Vorlage trägt Ports/Tiefe/Strom, Inventar verknüpft", () => {
  const [inv] = Q.candidates(sources, "nas01");
  const b = Q.requestBody(inv, { name: " nas01 ", type: "server", positionU: 3, heightU: 2, side: "rear" });
  assert.deepEqual(b, {
    name: "nas01", type: "server", position_u: 3, height_u: 2, mount_side: "rear",
    port_count: 0, sfp_port_count: 0, poe: false, power_port_count: 0, general_device_id: 10,
  });
  const [tpl] = Q.candidates(sources, "Steckdosenleiste");
  const t = Q.requestBody(tpl, { name: "PDU A", positionU: 1 });
  assert.equal(t.power_port_count, 8);
  assert.equal(t.mount_side, "front");
  assert.equal(t.type, "other");
  assert.ok(!("general_device_id" in t));
});

test("Oberfläche: Skripte geladen, freie HE verdrahtet, Dialog ohne Inline-Handler", () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, f), "utf8");
  const html = read("public/index.html");
  const order = ["racks-model.js", "racks-quickadd.js", "racks-view-ui.js", "racks-quickadd-ui.js", "app-racks.js"].map((f) => html.indexOf(`/${f}?v=__BUILD__`));
  assert.ok(order.every((i) => i > 0), "Skript fehlt in index.html");
  assert.deepEqual([...order].sort((a, b) => a - b), order, "Ladereihenfolge");
  assert.match(read("public/racks-stage-ui.js"), /closest\("\.rack-slot"\)[\s\S]*openRackQuickAdd\(m\.rack, m\.devices,/);
  const ui = read("public/racks-quickadd-ui.js");
  assert.doesNotMatch(ui, /onclick=|<script/i);
  assert.match(ui, /role="status"/);
  assert.match(ui, /\/api\/racks\/\$\{rack\.id\}\/quick-add/);
});
