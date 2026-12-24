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
  assert.deepEqual(r.stays.map((x) => [x.name, x.via]), [["NAS", "Netz über SW2"], ["SW2", "Netz über FW"]], "wer ein Kabel dorthin hat, fehlt nie");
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
  assert.deepEqual([r.noInternet.length, r.offline.length, r.none], [0, 0, false]);
  assert.equal(I.summary(r), "Nichts fällt mit aus, ein Gerät läuft über einen zweiten Weg weiter");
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
    "Fällt „SW1“ aus: Ein Gerät und 2 Dosen ohne Netz, ein Gerät läuft darauf.", "",
    "Ohne Netz:", "- SRV – Port 1", "",
    "Dosen und Anschlüsse ohne Netz:", "- Büro 1: Dose 1.01", "- Flur: Dose 1.02 (Access Point)", "",
    "Läuft darauf:", "- DC01 (Virtuelle Maschine)", "",
    "Läuft weiter:", "- NAS – Netz über SW2", "- SW2 – Netz über FW",
  ].join("\n"));
});

test("Server an zwei Switches, die Firewall nur an einem: fällt der andere aus, läuft der Server weiter und steht da", () => {
  const n = net({ devices: { FW: ["firewall", 4], SW1: ["switch", 8], SW2: ["switch", 8], SRV: ["server", 2] }, cables: ["FW:1-SW2:8", "SW1:1-SRV:1", "SW2:1-SRV:2"] });
  assert.deepEqual(at(n, "SW1").stays.map((x) => [x.name, x.via]), [["SRV", "Netz über SW2"]]);
  // Der Switch, von dem SW1 selbst sein Netz bekommt, ist dagegen keine Nachricht.
  const up = net({ devices: { FW: ["firewall", 4], SW2: ["switch", 8], SW1: ["switch", 8], PC: ["server", 1] }, cables: ["FW:1-SW2:8", "SW2:1-SW1:8", "SW1:1-PC:1"] });
  assert.deepEqual([names(at(up, "SW1").offline), at(up, "SW1").stays], [["PC"], []]);
});

test("Nur ein einziges Kabel, keine Mitte zu erkennen: das Gerät am anderen Ende ist abgeschnitten und wird genannt", () => {
  const n = net({ devices: { SW: ["switch", 8], SRV: ["server", 2] }, cables: ["SW:1-SRV:1"] });
  assert.deepEqual(at(n, "SW").offline.map((x) => [x.name, x.via]), [["SRV", "Port 1"]]);
});

test("USB- und Konsolenkabel sind kein Netz", () => {
  const n = net({ devices: { FW: ["firewall", 4], SW1: ["switch", 8], SW2: ["switch", 8], NAS: ["server", 2], USV: ["ups", 2] }, cables: ["FW:1-SW1:8", "FW:2-SW2:8", "SW1:1-NAS:1", "USV:1-SW2:1", "NAS:2-USV:2"] });
  n.dev("NAS").ports[1].kind = "usb";
  n.dev("USV").ports[1].kind = "usb";
  assert.deepEqual(names(at(n, "SW1").offline), ["NAS"], "über das USB-Kabel zur USV kommt kein Netz");
  assert.deepEqual([at(n, "NAS").none, names(at(n, "NAS").offline)], [true, []]);
});

test("Eingang der USV: eine Leiste speist sie, der Server hängt an beiden – jede Seite für sich darf ausfallen", () => {
  const n = net({ devices: { Leiste: ["other", 0, 0, 8], USV: ["ups", 0, 0, 5], SRV: ["server", 0, 0, 2] }, cables: ["Leiste:S1-USV:S5", "USV:S1-SRV:S1", "Leiste:S2-SRV:S2"], labels: { "USV:S5": "AC-Eingang" } });
  assert.deepEqual([at(n, "USV").noPower, at(n, "USV").stays.map((x) => [x.name, x.via])], [[], [["SRV", "Strom über Leiste"]]]);
  assert.deepEqual(names(at(n, "Leiste").noPower), ["SRV", "USV"], "ohne Leiste läuft auch die USV irgendwann leer");
});

test("Beschriftung „Firewall Eingang“ ist ein Steckplatz, kein Stromeingang; „Netz-Eingang“ und „Eingang 2“ sind einer", () => {
  const site = (label) => net({ devices: { USV: ["ups", 0, 0, 4], Leiste: ["other", 0, 0, 8], FW: ["firewall", 4, 0, 1] }, cables: ["USV:S1-Leiste:S1", "Leiste:S2-FW:S1"], labels: { "Leiste:S2": label } });
  for (const label of ["Firewall Eingang", "AP Eingangsbereich", "Input Rack 2"]) assert.deepEqual(names(at(site(label), "USV").noPower), ["FW", "Leiste"], label);
  // Am Eingang der USV kommt der Strom herein: dann versorgt die Leiste sie, nicht umgekehrt.
  const fed = (label) => net({ devices: { USV: ["ups", 0, 0, 4], Leiste: ["other", 0, 0, 8] }, cables: ["USV:S1-Leiste:S1"], labels: { "USV:S1": label } });
  for (const label of ["Netz-Eingang", "Eingang 2", "AC-Eingang", "Einspeisung"]) assert.deepEqual([names(at(fed(label), "USV").noPower), names(at(fed(label), "Leiste").noPower)], [[], ["USV"]], label);
});

test("Stromrichtung zwischen Leisten: auch über ein Kabel am Eingang; nicht durch Geräte mit zwei Netzteilen", () => {
  const chain = net({ devices: { USV: ["ups", 0, 0, 4], L1: ["other", 0, 0, 8], L2: ["other", 0, 0, 8], SRV: ["server", 0, 0, 1] }, cables: ["USV:S1-L1:S1", "L1:S2-L2:S1", "L2:S2-SRV:S1"], labels: { "L1:S1": "Eingang" } });
  assert.deepEqual(names(at(chain, "USV").noPower), ["L1", "L2", "SRV"]);
  const wall = net({ devices: { USV: ["ups", 0, 0, 4], A: ["other", 0, 0, 8], B: ["other", 0, 0, 8], B2: ["other", 0, 0, 8], SRV: ["server", 0, 0, 2] }, cables: ["USV:S1-A:S1", "A:S2-SRV:S1", "B:S2-B2:S1", "B2:S2-SRV:S2"] });
  assert.deepEqual(at(wall, "B").labelled, ["Stromkabel zu B2, Richtung nicht erkennbar"], "über den Server kommt kein Strom in die Leiste");
  assert.deepEqual(at(wall, "B2").stays.map((x) => [x.name, x.via]), [["SRV", "Strom über A"]]);
});

test("Gerät hinter einem Medienkonverter fällt aus: der Konverter ist keine Nachricht; die Überschrift verschweigt Hinweise nicht", () => {
  const n = net({ devices: { FW: ["firewall", 4], SW: ["switch", 8], MK: ["other", 2], DR: ["other", 1] }, cables: ["FW:1-SW:8", "SW:1-MK:1", "MK:2-DR:1"] });
  assert.deepEqual([at(n, "DR").stays, at(n, "DR").none], [[], true]);
  const u = net({ devices: { USV: ["ups", 0, 0, 4], A: ["other", 0, 0, 8], SRV: ["server", 0, 0, 2], S1: ["switch", 4], S2: ["switch", 4] }, cables: ["USV:S1-SRV:S1", "A:S1-SRV:S2"] });
  for (const s of ["S1", "S2"]) u.dev(s).power_source = "USV, Ausgang 2";
  assert.equal(I.summary(at(u, "USV")), "Nichts fällt sicher mit aus, ein Gerät läuft über einen zweiten Weg weiter, 2 Geräte nennen es als Stromquelle, ohne Kabel");
  u.dev("S2").power_source = "USV 2, Ausgang 1";
  assert.equal(at(u, "USV").named, 1, "„USV 2“ ist ein anderes Gerät");
});

test("Nicht sicher eingetragen: Stromquelle als Text, Stromkabel ohne erkennbare Richtung; „USV 1“ ist nicht „USV 10“", () => {
  const n = net({ devices: { "USV 1": ["ups", 0, 0, 4], "USV 10": ["ups", 0, 0, 4], SRV: ["server", 1], NAS: ["server", 1], SW: ["switch", 4, 0, 1] }, cables: ["USV 1:S1-SW:S1"] });
  n.dev("SRV").power_source = "USV 1, Ausgang 2";
  n.dev("NAS").power_source = "usv 10";
  n.dev("SW").power_source = "USV 1";
  assert.deepEqual(at(n, "USV 1").labelled, ["Strom für SRV: „USV 1, Ausgang 2“"], "der Switch steht schon unter „ohne Strom“");
  assert.deepEqual(at(n, "USV 10").labelled, ["Strom für NAS: „usv 10“"]);
  assert.deepEqual([I.summary(at(n, "USV 10")), at(n, "USV 10").none], ["Ein Gerät nennt es als Stromquelle, ohne Kabel", false]);
  const loose = net({ devices: { L1: ["other", 0, 0, 8], L2: ["other", 0, 0, 8] }, cables: ["L1:S2-L2:S1"] });
  assert.deepEqual(at(loose, "L1").labelled, ["Stromkabel zu L2, Richtung nicht erkennbar"]);
  assert.equal(I.summary(at(loose, "L1")), "Nichts sicher eingetragen, nur Hinweise");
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
  assert.doesNotMatch(html, /Ohne Strom|Ohne Internet|Nicht sicher/, "leere Gruppen fehlen ganz");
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
