"use strict";
// Was hängt an einem Gerät? (2026-12-24, public/racks-impact.js): Ausfall im Netz und im Strom, zweiter Weg, Dosen, Patchfelder
// ohne Dosen, Text zum Weitergeben.
const test = require("node:test");
const assert = require("node:assert/strict");
const I = require("./public/racks-impact.js");

const { net } = require("./test/rack-net.js");
const at = (n, name) => I.impactOf(n.g, n.id(name));
const names = (rows) => rows.map((r) => r.name);

// FW – SW1 – SRV, SW1 – SW2 – FW (Ring), NAS an beiden Switches, Patchfeld mit zwei Dosen am SW1, eine an SW2.
const ring = () => net({
  devices: { FW: ["firewall", 4], SW1: ["switch", 24], SW2: ["switch", 24], SRV: ["server", 2], NAS: ["server", 2], PF: ["patchpanel", 24] },
  cables: ["FW:1-SW1:24", "FW:2-SW2:24", "SW1:23-SW2:23", "SW1:1-SRV:1", "NAS:1-SW1:2", "NAS:2-SW2:2", "PF:1-SW1:5", "PF:2-SW1:6|Access Point", "PF:3-SW2:5"],
  outlets: { "PF:1": ["1.01", "Büro 1"], "PF:2": ["1.02", "Flur"], "PF:3": ["1.03", "Büro 1"] },
});

test("Switch fällt aus: wer nur an ihm hängt, ist ohne Netz; zwei Wege halten; Dosen nach Raum", () => {
  const r = at(ring(), "SW1");
  assert.deepEqual(names(r.offline), ["SRV"]);
  assert.equal(r.offline[0].via, "Port 1");
  assert.deepEqual(names(r.stays), ["NAS"], "SW2 hängt selbst an der Firewall und braucht keinen Umweg");
  assert.equal(r.stays[0].via, "Netz über SW2");
  assert.deepEqual(r.leaves.map((l) => l.text), ["Dose 1.01", "Dose 1.02"]);
  assert.deepEqual(I.leafGroups(r.leaves), [{ title: "Büro 1", items: ["Dose 1.01"] }, { title: "Flur", items: ["Dose 1.02 (Access Point)"] }]);
  assert.equal(I.summary(r), "Ein Gerät und 2 Dosen ohne Netz");
  assert.equal(r.none, false);
  assert.deepEqual([r.noPower.length, r.noInternet.length], [0, 0]);
});

test("Einziger Router fällt aus: das Netz bleibt, aber ohne Internet", () => {
  const r = at(ring(), "FW");
  assert.deepEqual(r.offline, []);
  assert.deepEqual(names(r.noInternet), ["NAS", "SRV", "SW1", "SW2"]);
  assert.deepEqual(r.leaves, [], "im eigenen Netz geht es an den Dosen weiter");
  assert.equal(I.summary(r), "4 Geräte ohne Internet");
});

test("Router vor der Firewall: fällt einer der beiden aus, fehlt allen dahinter das Internet; mit zweitem Anschluss geht es weiter", () => {
  const devices = { FB: ["router", 4], FW: ["firewall", 4], SW: ["switch", 8], SRV: ["server", 1] };
  const cables = ["FB:1-FW:1", "FW:2-SW:8", "SW:1-SRV:1"];
  const n = net({ devices, cables });
  assert.deepEqual(names(at(n, "FW").noInternet), ["SRV", "SW"]);
  assert.deepEqual(names(at(n, "FB").noInternet), ["FW", "SRV", "SW"]);
  assert.deepEqual([at(n, "FW").offline.length, at(n, "FB").offline.length], [0, 0]);
  const two = net({ devices: { ...devices, FB2: ["router", 4] }, cables: [...cables, "FB2:1-FW:3"] });
  const r = at(two, "FB");
  assert.deepEqual([r.noInternet.length, r.offline.length, r.none], [0, 0, true]);
});

test("Management, HA und Storage tragen kein Gerät, das ein richtiges Netzkabel hat; hat es keines, zählen sie", () => {
  const n = net({
    devices: { FW: ["firewall", 4], SW: ["switch", 8], MGMT: ["switch", 8], SRV: ["server", 4], NAS: ["server", 2], USV: ["ups", 1] },
    cables: ["FW:1-SW:8", "FW:2-MGMT:8||management", "SW:1-SRV:1", "MGMT:1-SRV:2||management", "SRV:3-NAS:1||storage", "MGMT:2-USV:1||management"],
  });
  const r = at(n, "SW");
  assert.deepEqual(names(r.offline), ["NAS", "SRV"], "der Server hat nur noch seine Fernwartung, das NAS hängt an ihm");
  assert.deepEqual(r.stays, []);
  assert.deepEqual(names(at(n, "MGMT").offline), ["USV"], "die Karte der USV hängt nur dort");
  assert.deepEqual(names(at(n, "SRV").offline), ["NAS"]);
});

test("Kette: hinter dem ausgefallenen Switch ist alles weg, auch was erst am nächsten hängt", () => {
  const n = net({
    devices: { FW: ["router", 4], SW1: ["switch", 8], SW2: ["switch", 8], SRV: ["server", 1] },
    cables: ["FW:1-SW1:8", "SW1:7-SW2:8", "SW2:1-SRV:1"],
  });
  const r = at(n, "SW1");
  assert.deepEqual(r.offline.map((x) => [x.name, x.via]), [["SRV", "über SW2"], ["SW2", "Port 7"]]);
  assert.deepEqual(at(n, "SRV").none, true);
  assert.equal(I.summary(at(n, "SRV")), "Nach der Doku hängt kein anderes Gerät daran");
});

test("Ohne eingetragenen Router läuft der größte Rest weiter; ein Gerät allein ist abgeschnitten", () => {
  const r = at(net({
    devices: { SW1: ["switch", 8], SW2: ["switch", 8], A: ["server", 1], B: ["server", 1], C: ["server", 1] },
    cables: ["SW1:8-SW2:8", "SW2:1-A:1", "SW2:2-B:1", "SW1:1-C:1"],
  }), "SW1");
  assert.deepEqual(names(r.offline), ["C"], "SW2 mit A und B bleibt ein Netz");
  assert.deepEqual(r.noInternet, []);
  assert.deepEqual(r.stays, [], "kein zweiter Weg, SW2 war nur Nachbar");
});

test("Patchfeld fällt aus: getrennt ist, was darüber lief – Geräte wie Dosen, auch über eine Strecke", () => {
  const n = net({
    devices: { FW: ["firewall", 2], SW1: ["switch", 8], PF1: ["patchpanel", 12], PF2: ["patchpanel", 12], SW2: ["switch", 8], SRV: ["server", 1] },
    cables: ["FW:1-SW1:8", "SW1:1-PF1:12", "PF2:12-SW2:8", "SW2:1-SRV:1", "SW1:2-PF1:1"],
    trunks: ["PF1:12-PF2:12"], outlets: { "PF1:1": ["2.01", "Lager"] },
  });
  const r = at(n, "PF1");
  assert.deepEqual(names(r.offline), ["SRV", "SW2"]);
  assert.equal(r.offline[1].via, "über dieses Patchfeld");
  assert.deepEqual(r.leaves.map((l) => l.text), ["Dose 2.01"]);
  // Vom Switch aus gesehen dasselbe, über das Patchfeld hinweg mit seinem Anschluss.
  assert.deepEqual(at(n, "SW1").offline.map((x) => [x.name, x.via]), [["SRV", "über SW2"], ["SW2", "Port 1"]]);
});

test("Patchfeld ohne Dosen: seine Anschlüsse zählen, mit Beschriftung", () => {
  const r = at(net({ devices: { SW: ["switch", 8], PF: ["patchpanel", 12] }, cables: ["SW:1-PF:1", "SW:2-PF:2"], labels: { "PF:2": "Büro Chef", "SW:5": "Drucker" } }), "SW");
  assert.equal(I.summary(r), "2 Patchfeld-Anschlüsse ohne Netz");
  assert.deepEqual(I.leafGroups(r.leaves), [{ title: "Patchfeld PF", items: ["1", "2 (Büro Chef)"] }]);
  assert.deepEqual(r.labelled, ["Port 5: Drucker"], "beschriftet, aber kein Kabel eingetragen");
});

test("Strom: USV aus reißt Leiste und Geräte mit – und damit deren Netz; ein Netzteil an der zweiten Leiste hält", () => {
  const n = net({
    devices: {
      USV: ["ups", 1, 0, 4], "Leiste A": ["other", 0, 0, 8], "Leiste B": ["other", 0, 0, 8], FW: ["firewall", 4, 0, 1], SW: ["switch", 8, 0, 1],
      SRV: ["server", 2, 0, 2], PC: ["server", 1, 0, 1],
    },
    cables: ["USV:S1-Leiste A:S1", "Leiste A:S2-SW:S1", "Leiste A:S3-SRV:S1", "Leiste B:S2-SRV:S2", "Leiste B:S3-FW:S1", "FW:1-SW:8", "SW:1-SRV:1", "SW:2-PC:1"],
  });
  const r = at(n, "USV");
  assert.deepEqual(names(r.noPower), ["Leiste A", "SW"]);
  assert.equal(r.noPower[1].via, "hängt an Leiste A");
  assert.deepEqual(names(r.offline), ["PC", "SRV"], "der Server hat Strom, sein Switch nicht");
  assert.deepEqual(r.stays, [], "Strom hätte der Server noch, sein Netz ist weg");
  // Nur die Leiste A mit einem Server, dessen Netz woanders hängt: er läuft weiter.
  assert.deepEqual(at(net({
    devices: { "Leiste A": ["other", 0, 0, 8], "Leiste B": ["other", 0, 0, 8], SRV: ["server", 2, 0, 2] },
    cables: ["Leiste A:S1-SRV:S1", "Leiste B:S1-SRV:S2"],
  }), "Leiste A").stays.map((x) => [x.name, x.via]), [["SRV", "Strom über Leiste B"]]);
  assert.equal(I.summary(r), "2 Geräte ohne Netz, 2 Geräte ohne Strom");
  // Eine Leiste am Ende: nur ihre Geräte.
  assert.deepEqual(names(at(n, "Leiste B").noPower), ["FW"]);
});

test("Zwei Leisten hintereinander: die näher an der USV versorgt die andere; ohne USV bleibt die Richtung offen", () => {
  const devices = { USV: ["ups", 0, 0, 4], L1: ["other", 0, 0, 8], L2: ["other", 0, 0, 8] };
  const n = net({ devices, cables: ["USV:S1-L1:S1", "L1:S2-L2:S1"] });
  assert.deepEqual(names(at(n, "L1").noPower), ["L2"]);
  assert.deepEqual(names(at(n, "L2").noPower), []);
  const loose = net({ devices, cables: ["L1:S2-L2:S1"] });
  assert.deepEqual([at(loose, "L1").noPower.length, at(loose, "L2").noPower.length], [0, 0]);
});

test("Text zum Weitergeben nennt nur, was es gibt", () => {
  const text = I.impactText(at(ring(), "SW1"), ["DC01 (Virtuelle Maschine)"]);
  assert.equal(text, [
    "Fällt „SW1“ aus: Ein Gerät und 2 Dosen ohne Netz.", "",
    "Ohne Netz:", "- SRV – Port 1", "",
    "Dosen und Anschlüsse ohne Netz:", "- Büro 1: Dose 1.01", "- Flur: Dose 1.02 (Access Point)", "",
    "Läuft darauf:", "- DC01 (Virtuelle Maschine)", "",
    "Läuft weiter:", "- NAS – Netz über SW2",
  ].join("\n"));
});

test("Unbekanntes Gerät, Gerät ohne Kabel", () => {
  const n = net({ devices: { A: ["switch", 4], B: ["server", 1] } });
  assert.equal(I.impactOf(n.g, 999), null);
  assert.equal(at(n, "A").none, true);
});

// --- Oberfläche (racks-impact-ui.js) ---------------------------------------------------------------------------------------

test("Dialog: Zustand als Zeichen und Wort, Geräte mit Art und Anschluss, Dosen nach Raum; Hinweisleiste im Schrank", () => {
  const { loadRacksUi } = require("./test/racks-ui.js");
  const ui = loadRacksUi({ canWrite: false });
  const n = ring();
  const html = ui.run("patchUi.graph = __g; rackImpactGroupsHtml(window.dokuRackImpact.impactOf(__g, __id))", { __g: n.g, __id: n.id("SW1") });
  assert.match(html, /<h3>✕ Ohne Netz <span class="chip-count">1<\/span><\/h3>/);
  assert.match(html, /<strong>SRV<\/strong> <span class="muted">Server · Port 1<\/span>/);
  assert.match(html, /<strong>Büro 1<\/strong> <span class="muted">Dose 1\.01<\/span>/);
  assert.match(html, /✓ Läuft weiter/);
  assert.doesNotMatch(html, /Ohne Strom|Ohne Internet|Nur beschriftet/, "leere Gruppen fehlen ganz");
  assert.equal(ui.run("rackImpactBarHtml()"), "", "nur solange der Ausfall markiert ist");
  const bar = ui.run("rackImpactId = __id; rackImpactBarHtml()", { __id: n.id("SW1") });
  assert.match(bar, /Fällt „SW1“ aus:<\/strong> Ein Gerät und 2 Dosen ohne Netz/);
  assert.match(bar, /data-impact-clear>Ausblenden/);
});

test("Verknüpfungen aus dem Inventar: was darauf läuft oder daran hängt, jedes einmal; die Gegenrichtung zählt nicht", async () => {
  const { loadRacksUi } = require("./test/racks-ui.js");
  const ui = loadRacksUi();
  const answers = {
    "/api/general-devices/7/relations": { items: [
      { direction: "out", label: "hostet", device_id: 1, device_name: "DC01", geraetetyp: "VM" },
      { direction: "in", label: "läuft auf", device_id: 1, device_name: "DC01", geraetetyp: "VM" },
      { direction: "in", label: "hostet", device_id: 2, device_name: "Host darunter", geraetetyp: "" },
      { direction: "out", label: "Backup von", device_id: 3, device_name: "FS01", geraetetyp: "" },
    ] },
    "/api/general-devices/8/relations": { items: [{ direction: "in", label: "hängt an", device_id: 4, device_name: "Drucker", geraetetyp: "" }] },
  };
  ui.ctx.api = async (url) => { if (!answers[url]) throw new Error("404"); return answers[url]; };
  const list = await ui.run("patchUi.graph = { devices: new Map([[11, { name: 'SW2' }]]) }; rackHostedOn(__r)", {
    __r: { device: { id: 10 }, inventory: [{ deviceId: 10, inventoryId: 7 }, { deviceId: 11, inventoryId: 8 }, { deviceId: 12, inventoryId: 9 }] },
  });
  assert.deepEqual([...list], ["DC01 (VM)", "Drucker – auf SW2"]);
});
