// Modellbibliothek und Port-Layout (Schrank Stufe 2): Aufbau der Liste, Geometrie ohne Überlappung,
// Ersatzraster, Zuordnung zur Schrankseite, Suche/Filter und Prüfung der Modellkennung.
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const L = require("./public/racks-library");
const M = require("./public/racks-model");

const DEVICE_TYPES = ["switch", "patchpanel", "firewall", "router", "server", "ups", "other"];

// Gerät mit genau den Ports des Modells, nummeriert wie die Route (RJ45, dann SFP, dann Strom).
function deviceOf(model, extra = {}) {
  const c = L.modelCounts(model);
  const ports = [];
  let id = 100;
  let nr = 1;
  for (let i = 0; i < c.port_count; i++) ports.push({ id: id++, port_number: nr++, kind: "rj45" });
  for (let i = 0; i < c.sfp_port_count; i++) ports.push({ id: id++, port_number: nr++, kind: "sfp" });
  for (let i = 0; i < c.power_port_count; i++) ports.push({ id: id++, port_number: nr++, kind: "power" });
  return { id: 1, name: model.name, type: model.type, height_u: model.height_u, ...c, mount_side: "front", library_model: model.id, ports, ...extra };
}

function plainDevice({ rj = 0, sfp = 0, power = 0, heightU = 1, type = "switch", side = "front" }) {
  const ports = [];
  let id = 1;
  let nr = 1;
  for (let i = 0; i < rj; i++) ports.push({ id: id++, port_number: nr++, kind: "rj45" });
  for (let i = 0; i < sfp; i++) ports.push({ id: id++, port_number: nr++, kind: "sfp" });
  for (let i = 0; i < power; i++) ports.push({ id: id++, port_number: nr++, kind: "power" });
  return { id: 7, name: "X", type, height_u: heightU, port_count: rj, sfp_port_count: sfp, power_port_count: power, mount_side: side, ports };
}

// Kein Paar von Ports auf derselben Fläche darf sich überlappen, alle liegen in 0..1.
function assertClean(layout, what) {
  const eps = 1e-9;
  for (const p of layout.ports) {
    assert.ok(p.w > 0 && p.h > 0, `${what}: Port ${p.portNumber} hat keine Größe`);
    assert.ok(p.x - p.w / 2 >= -eps && p.x + p.w / 2 <= 1 + eps, `${what}: Port ${p.portNumber} ragt seitlich heraus (x ${p.x}, w ${p.w})`);
    assert.ok(p.y - p.h / 2 >= -eps && p.y + p.h / 2 <= 1 + eps, `${what}: Port ${p.portNumber} ragt oben/unten heraus (y ${p.y}, h ${p.h})`);
  }
  for (let i = 0; i < layout.ports.length; i++) {
    for (let j = i + 1; j < layout.ports.length; j++) {
      const a = layout.ports[i];
      const b = layout.ports[j];
      if (a.face !== b.face) continue;
      const overlapX = Math.abs(a.x - b.x) < (a.w + b.w) / 2 - eps;
      const overlapY = Math.abs(a.y - b.y) < (a.h + b.h) / 2 - eps;
      assert.ok(!(overlapX && overlapY), `${what}: Port ${a.portNumber} und ${b.portNumber} überlappen`);
    }
  }
}

test("Bibliothek: Umfang, Kennungen, Felder und Grenzen aller Modelle", () => {
  assert.ok(L.MODELS.length >= 40, `nur ${L.MODELS.length} Modelle`);
  const ids = new Set();
  const names = new Set();
  for (const m of L.MODELS) {
    assert.match(m.id, L.ID_PATTERN, m.id);
    assert.ok(!ids.has(m.id), `doppelte Kennung ${m.id}`);
    ids.add(m.id);
    assert.ok(!names.has(m.name), `doppelter Name ${m.name}`);
    names.add(m.name);
    assert.ok(DEVICE_TYPES.includes(m.type), `${m.id}: Typ ${m.type}`);
    assert.equal(m.type, L.CATEGORIES.find((c) => c.id === m.category).type, `${m.id}: Typ passt nicht zur Art`);
    assert.ok(Number.isInteger(m.height_u) && m.height_u >= 1 && m.height_u <= 20, `${m.id}: Höhe`);
    assert.ok(["full", "half"].includes(m.width), `${m.id}: Breite`);
    if (m.power_w !== null) assert.ok(Number.isInteger(m.power_w) && m.power_w >= M.LIMITS.powerW[0] && m.power_w <= M.LIMITS.powerW[1], `${m.id}: Leistung`);
    const c = L.modelCounts(m);
    assert.ok(c.port_count <= 96 && c.sfp_port_count <= 64 && c.power_port_count <= M.LIMITS.powerPorts[1], `${m.id}: Portanzahl liegt über den Grenzen der Route`);
    // Tiefe: generische Modelle immer; Herstellermodelle nur, wo das Datenblatt sie nennt.
    if (m.vendor === L.VENDOR || m.depth_mm !== null) {
      assert.ok(Number.isInteger(m.depth_mm), `${m.id}: Tiefe fehlt`);
      assert.ok(m.depth_mm >= M.LIMITS.deviceDepth[0] && m.depth_mm <= M.LIMITS.deviceDepth[1], `${m.id}: Tiefe ${m.depth_mm}`);
    }
    // Herstellermodelle (2026-12-20) kommen aus racks-vendors.js mit Quelle und Platte; ihre Prüfung steht in
    // racks-vendors.test.js. Generische Modelle tragen den Hersteller „Generisch".
    if (m.vendor !== L.VENDOR) {
      assert.ok((m.panel || m.desk) && m.quelle, `${m.id}: Herstellermodell ohne Platte oder Quelle`);
      continue;
    }
    assert.doesNotMatch(m.name, /[®™©]/, `${m.id}: keine Markenzeichen im Namen`);
    for (const g of m.ports) {
      assert.ok(["rj45", "sfp", "power"].includes(g.kind), `${m.id}: Port-Art ${g.kind}`);
      assert.ok(["front", "rear"].includes(g.face), `${m.id}: Fläche`);
      assert.ok(Number.isInteger(g.count) && g.count > 0);
    }
  }
  // Jede Art hat mindestens ein Modell.
  for (const cat of L.CATEGORIES) assert.ok(L.MODELS.some((m) => m.category === cat.id), `keine ${cat.label}`);
  // Ports gibt es nur dort, wo ein Gerät welche hat.
  for (const id of ["generic-kabelfuehrung-1u", "generic-fachboden-1u-400", "generic-blind-1u"]) assert.deepEqual(L.findModel(id).ports, []);
});

test("Bibliothek: jedes Modell legt seine Ports ohne Überlappung und innerhalb der Fläche", () => {
  for (const m of L.MODELS) {
    for (const side of ["front", "rear"]) {
      const layout = L.portPositions(deviceOf(m, { mount_side: side }));
      assert.equal(layout.source, "library", m.id);
      assert.equal(layout.ports.length, L.modelCounts(m).port_count + L.modelCounts(m).sfp_port_count + L.modelCounts(m).power_port_count, m.id);
      assertClean(layout, `${m.id} (${side})`);
    }
  }
});

test("Bibliothek: Platz im Raster — Switch 24 Port, Nummernfolge nach Spalten, Servernetzteile hinten", () => {
  const sw = L.portPositions(deviceOf(L.findModel("generic-switch-24")));
  const p = (n) => sw.ports.find((x) => x.portNumber === n);
  // Port 1 oben, Port 2 darunter in derselben Spalte, Port 3 oben in der nächsten.
  assert.equal(p(1).x, p(2).x);
  assert.ok(p(1).y < p(2).y);
  assert.ok(p(3).x > p(1).x);
  assert.equal(p(3).y, p(1).y);
  assert.equal(p(1).face, "front");
  assert.equal(p(1).rackFace, "front");
  // Netzteil (Strom) liegt auf der Rückseite des Geräts.
  assert.equal(p(25).kind, "power");
  assert.equal(p(25).face, "rear");
  assert.equal(p(25).rackFace, "rear");
  // Patchfeld 48 in 2 HE: Nummern laufen je Reihe (1–24 oben, 25–48 unten).
  const pp = L.portPositions(deviceOf(L.findModel("generic-patch-48-2u")));
  const q = (n) => pp.ports.find((x) => x.portNumber === n);
  assert.equal(q(1).y, q(24).y);
  assert.ok(q(25).y > q(1).y);
  assert.equal(q(25).x, q(1).x);
  // Server 1 HE: LAN hinten, vorn nichts.
  const srv = L.portPositions(deviceOf(L.findModel("generic-server-1u")));
  assert.ok(srv.ports.every((x) => x.face === "rear"));
  assert.deepEqual(L.portsOnRackFace(srv, "front"), []);
  assert.equal(L.portsOnRackFace(srv, "rear").length, srv.ports.length);
  assert.ok(srv.ports.some((x) => x.groupLabel === "Management"));
});

test("Bibliothek: ein hinten eingebautes Gerät zeigt seine Ports auf der Rückseite des Schranks", () => {
  const sw = L.portPositions(deviceOf(L.findModel("generic-switch-24"), { mount_side: "rear" }));
  assert.equal(sw.ports.find((x) => x.portNumber === 1).face, "front", "Gerätefront bleibt Gerätefront");
  assert.equal(sw.ports.find((x) => x.portNumber === 1).rackFace, "rear");
  assert.equal(sw.ports.find((x) => x.portNumber === 25).rackFace, "front", "Netzteil sieht nach vorn");
  // Server vorn eingebaut: LAN-Ports hinten im Schrank; hinten eingebaut: vorn.
  const front = L.portPositions(deviceOf(L.findModel("generic-server-1u")));
  const rear = L.portPositions(deviceOf(L.findModel("generic-server-1u"), { mount_side: "rear" }));
  assert.ok(front.ports.every((x) => x.rackFace === "rear"));
  assert.ok(rear.ports.every((x) => x.rackFace === "front"));
});

test("Ersatzraster: jedes Gerät ohne Modell bekommt für jeden Port einen Platz ohne Überlappung", () => {
  const cases = [
    { rj: 0 }, { rj: 1 }, { rj: 8 }, { rj: 24 }, { rj: 25 }, { rj: 48 }, { rj: 96 }, { rj: 512 },
    { rj: 24, sfp: 4 }, { rj: 48, sfp: 16, power: 2 }, { rj: 0, sfp: 12 }, { rj: 8, power: 1 }, { rj: 0, power: 8, type: "other" },
    { rj: 0, power: 96, type: "other" }, { rj: 4, sfp: 2, power: 2, heightU: 2, type: "server" }, { rj: 48, heightU: 2, type: "patchpanel" },
    { rj: 512, sfp: 64, power: 96, heightU: 1 },
  ];
  for (const c of cases) {
    const d = plainDevice(c);
    const layout = L.portPositions(d);
    assert.equal(layout.source, "fallback");
    assert.equal(layout.modelId, null);
    assert.equal(layout.ports.length, d.ports.length, JSON.stringify(c));
    assertClean(layout, JSON.stringify(c));
  }
});

test("Ersatzraster: dieselbe Schrankseite wie racks-model.js portFace (Stufe 1 bleibt unverändert)", () => {
  for (const side of ["front", "rear"]) {
    for (const c of [
      { rj: 24, sfp: 2, power: 1, type: "switch" },
      { rj: 4, power: 2, type: "server", heightU: 2 },
      { rj: 0, power: 8, type: "other" }, // Steckdosenleiste: Dosen auf der Einbauseite
      { rj: 2, power: 1, type: "other" },
    ]) {
      const d = plainDevice({ ...c, side });
      const layout = L.portPositions(d);
      for (const p of d.ports) {
        assert.equal(layout.ports.find((x) => x.portId === p.id).rackFace, M.portFace(d, p), `${JSON.stringify(c)} Port ${p.port_number} (${side})`);
        assert.equal(L.portRackFace(d, p), M.portFace(d, p));
      }
    }
  }
});

test("Port-Layout: mehr Ports als das Modell kennt → Ersatzraster; weniger → die ersten Plätze", () => {
  const m = L.findModel("generic-switch-24");
  const more = deviceOf(m);
  more.ports.push({ id: 999, port_number: 99, kind: "rj45" });
  const fb = L.portPositions(more);
  assert.equal(fb.source, "fallback");
  assert.equal(fb.ports.length, more.ports.length);
  assertClean(fb, "mehr Ports");

  const fewer = deviceOf(m);
  fewer.ports = fewer.ports.filter((p) => p.kind !== "rj45" || p.port_number <= 10);
  const lib = L.portPositions(fewer);
  assert.equal(lib.source, "library");
  const full = L.portPositions(deviceOf(m));
  for (const p of lib.ports.filter((x) => x.kind === "rj45")) {
    const same = full.ports.find((x) => x.portNumber === p.portNumber);
    assert.deepEqual([p.x, p.y], [same.x, same.y]);
  }
  // Unbekannte Kennung im Gerät: wie ohne Modell.
  assert.equal(L.portPositions({ ...deviceOf(m), library_model: "gibt-es-nicht" }).source, "fallback");
  // Modell erzwingen/abschalten: null = Ersatzraster.
  assert.equal(L.portPositions(deviceOf(m), null).source, "fallback");
});

test("Port-Layout: Größe folgt der Bauform, Mindestbreite und Raster-Kennzahlen", () => {
  const sw = L.portPositions(deviceOf(L.findModel("generic-switch-48")));
  const rj = sw.ports.find((p) => p.kind === "rj45");
  // 15 mm Öffnung auf 482,6 mm Breite, im engen 48-Port-Raster auf 92 % des Rasterfelds begrenzt.
  assert.ok(rj.w <= 15 / L.RACK_WIDTH_MM && rj.w >= 0.025, `w ${rj.w}`);
  const wide = L.portPositions(deviceOf(L.findModel("generic-patch-24"))).ports[0];
  assert.ok(Math.abs(wide.w - 15 / L.RACK_WIDTH_MM) < 0.001, `Patchfeld w ${wide.w}`);
  assert.equal(sw.widthMm, L.RACK_WIDTH_MM);
  assert.equal(sw.heightMm, L.U_MM);
  const half = L.portPositions(deviceOf(L.findModel("generic-switch-8-half")));
  assert.equal(half.widthMm, L.HALF_WIDTH_MM);
  // 48 Port in zwei Reihen mit 24 Spalten: bei 24 px je Port rund 0,03 Rasterbreite → ~800 px.
  const front = L.portsOnRackFace(sw, "front").filter((p) => p.kind === "rj45");
  const need = L.layoutMinWidth(front, 24);
  assert.ok(need >= 700 && need <= 900, `Mindestbreite ${need}`);
  assert.equal(L.layoutMinWidth([], 24), 0);
  assert.equal(L.layoutMinWidth([{ face: "front", x: 0.5, y: 0.5 }], 24), 0, "ein Port allein braucht keine Mindestbreite");
  assert.equal(L.layoutMinWidth(front, 24, 500), 500, "Obergrenze");
});

test("Suche und Filter: Wörter, Art, Hersteller; Anbindung an Vorlage und Gerät", () => {
  const names = (q, f) => L.searchModels(q, f).map((m) => m.id);
  assert.equal(names("").length, L.OFFERED.length);
  // Die allgemeinen Switches stehen nicht mehr zur Auswahl, bleiben aber bekannt (Geräte und Vorlagen tragen sie noch).
  const retired = L.MODELS.filter((m) => m.retired);
  assert.equal(retired.length, 10);
  assert.ok(retired.every((m) => m.id.startsWith("generic-switch") && L.findModel(m.id) === m && !L.OFFERED.includes(m)));
  assert.deepEqual(names("switch", { vendor: L.VENDOR }).filter((id) => id.startsWith("generic-switch")), []);
  assert.ok(L.OFFERED.some((m) => m.category === "switch"), "Hersteller-Switches bleiben wählbar");
  const G = { vendor: L.VENDOR, models: L.MODELS };
  assert.ok(names("switch", G).every((id) => id.startsWith("generic-switch")));
  assert.ok(names("poe", { models: L.MODELS }).includes("generic-switch-24-poe"));
  assert.ok(names("poe").every((id) => L.findModel(id).poe || /poe/i.test(L.findModel(id).name)));
  assert.deepEqual(names("48 sfp", G).sort(), ["generic-switch-48", "generic-switch-48-poe"].sort());
  assert.ok(names("", { category: "usv" }).length >= 3);
  assert.ok(names("", { category: "usv" }).every((id) => L.findModel(id).category === "usv"));
  assert.deepEqual(names("", { vendor: "Gibt es nicht" }), []);
  assert.equal(names("", { vendor: L.VENDOR }).length, L.OFFERED.filter((m) => m.vendor === L.VENDOR).length);
  assert.deepEqual(names("xyz-nichts"), []);
  assert.ok(L.vendors().includes(L.VENDOR));
  for (const v of ["AVM", "Aruba", "HPE", "CyberPower", "Synology", "Securepoint", "STARFACE"]) assert.ok(L.vendors().includes(v), v);
  assert.equal(L.categoriesUsed().length, L.CATEGORIES.length);
  // Sortierung: beginnt der Name mit dem Suchwort, steht er vorn.
  assert.ok(L.searchModels("usv")[0].category === "usv");

  const t = L.toTemplateFields(L.findModel("generic-server-2u"));
  assert.deepEqual(
    { type: t.type, height_u: t.height_u, port_count: t.port_count, sfp_port_count: t.sfp_port_count, power_port_count: t.power_port_count, library_model: t.library_model },
    { type: "server", height_u: 2, port_count: 5, sfp_port_count: 2, power_port_count: 2, library_model: "generic-server-2u" }
  );
  // Die Felder einer Vorlage bestehen die Prüfung der Route.
  const extras = M.deviceExtrasFrom({ ...t, mount_side: "front" });
  assert.ok(!extras.error, extras.error);
  for (const m of L.MODELS) assert.ok(!M.deviceExtrasFrom({ ...L.toTemplateFields(m), mount_side: "front" }).error, m.id);
});

test("Modellkennung: fehlend = unverändert, leer = ohne Modell, unbekannt wird abgelehnt", () => {
  assert.deepEqual(L.modelIdFrom({}, "generic-switch-8"), { value: "generic-switch-8" });
  assert.deepEqual(L.modelIdFrom({}, undefined), { value: null });
  assert.deepEqual(L.modelIdFrom({ library_model: "" }, "generic-switch-8"), { value: null });
  assert.deepEqual(L.modelIdFrom({ library_model: null }, "generic-switch-8"), { value: null });
  assert.deepEqual(L.modelIdFrom({ library_model: " generic-switch-8 " }, null), { value: "generic-switch-8" });
  for (const bad of ["gibt-es-nicht", "Generic-Switch-8", "x'; drop table devices;--", "a".repeat(100), 12]) {
    assert.ok(L.modelIdFrom({ library_model: bad }, null).error, String(bad));
  }
});

// --- Schnell-Hinzufügen mit Bibliothek -------------------------------------------------------

const Q = require("./public/racks-quickadd");
const fs = require("node:fs");
const path = require("node:path");

const quickSources = {
  templates: [
    { id: 1, name: "Mein Core-Switch", type: "switch", height_u: 1, port_count: 24, sfp_port_count: 4, poe: true, depth_mm: 300, power_w: 90, power_port_count: 1, library_model: "generic-switch-24-poe" },
    { id: 2, name: "Eigene Vorlage ohne Modell", type: "server", height_u: 2, port_count: 2 },
  ],
  inventory: [{ id: 10, name: "fw-zentrale", geraetetyp: "Firewall", ip_adresse: "" }],
  library: L.MODELS,
};

test("Schnell-Hinzufügen: Bibliothek erscheint nur, wenn sie übergeben wird; Reihenfolge Inventar, Vorlage, Modell", () => {
  const ohne = Q.candidates({ ...quickSources, library: undefined }, "", 200);
  assert.deepEqual(ohne.map((c) => c.kind), ["inventory", "template", "template"]);
  const mit = Q.candidates(quickSources, "", 200);
  assert.deepEqual(mit.slice(0, 3).map((c) => c.kind), ["inventory", "template", "template"]);
  assert.ok(mit.slice(3).every((c) => c.kind === "library"));
  // Ein Modell, zu dem es schon eine Vorlage gibt, steht nicht doppelt da.
  assert.ok(!mit.some((c) => c.key === "lgeneric-switch-24-poe"));
  assert.equal(mit.length, 3 + L.MODELS.length - 1);
});

test("Schnell-Hinzufügen: Filter nach Art und Hersteller, Suche über Maße und Besonderheiten", () => {
  const keys = (q, filter) => Q.candidates(quickSources, q, 200, filter).map((c) => c.key);
  assert.ok(keys("", { category: "usv", vendor: L.VENDOR }).every((k) => k.startsWith("lgeneric-usv")));
  assert.deepEqual(keys("", { category: "firewall" })[0], "g10", "Inventar-Firewall (Typ geraten) kommt mit");
  assert.ok(keys("", { category: "switch" }).includes("t1"), "Vorlage mit Modell hat die Art des Modells");
  assert.ok(keys("", { category: "server" }).includes("t2"), "Vorlage ohne Modell: Art aus dem Typ");
  assert.deepEqual(keys("", { vendor: Q.OWN_VENDOR }), ["g10", "t2"], "Eigene = nicht aus der Bibliothek");
  assert.ok(!keys("", { vendor: L.VENDOR }).includes("g10"));
  assert.ok(keys("", { vendor: L.VENDOR }).includes("t1"), "Vorlage aus der Bibliothek zählt zum Hersteller des Modells");
  assert.deepEqual(keys("48 poe", { category: "switch", vendor: L.VENDOR }), ["lgeneric-switch-48-poe"]);
  assert.deepEqual(keys("halbe breite", { category: "router", vendor: L.VENDOR }), ["lgeneric-router-lte-half"]);
  assert.deepEqual(keys("gibtsnicht"), []);
});

test("Schnell-Hinzufügen: Anfragerumpf eines Modells trägt Maße, Ports, Leistung und Kennung", () => {
  const cand = Q.candidates(quickSources, "server", 200).find((c) => c.key === "lgeneric-server-2u");
  assert.equal(cand.kind, "library");
  const b = Q.requestBody(cand, { name: "HV-01", positionU: 4, side: "front" });
  assert.deepEqual(b, {
    name: "HV-01", type: "server", position_u: 4, height_u: 2, mount_side: "front",
    port_count: 5, sfp_port_count: 2, poe: false, power_port_count: 2, depth_mm: 700, power_w: 450, library_model: "generic-server-2u",
  });
  assert.ok(!("general_device_id" in b));
  // Eine Vorlage mit Modell reicht das Modell weiter, eine ohne nicht.
  const [tpl] = Q.candidates(quickSources, "Mein Core");
  assert.equal(Q.requestBody(tpl, { name: "Core", positionU: 1 }).library_model, "generic-switch-24-poe");
  const [alt] = Q.candidates(quickSources, "Eigene Vorlage");
  assert.ok(!("library_model" in Q.requestBody(alt, { name: "X", positionU: 1 })));
  // Die Vorschau am Zielplatz benutzt Tiefe und Höhe des Modells.
  const p = Q.previewAt(cand, { devices: [], rackHeight: 4, rackDepth: 600, side: "front", positionU: 1 });
  assert.equal(p.fits, false);
  assert.match(p.message, /700 mm/);
});

test("Oberfläche: Bibliothek geladen, im Schnell-Hinzufügen und auf der Vorlagenseite verdrahtet", () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, f), "utf8");
  const html = read("public/index.html");
  const order = ["racks-model.js", "racks-library.js", "racks-quickadd.js", "racks-quickadd-ui.js", "racks-library-ui.js", "app-racks.js"].map((f) => html.indexOf(`/${f}?v=__BUILD__`));
  assert.ok(order.every((i) => i > 0), "Skript fehlt in index.html");
  assert.deepEqual([...order].sort((a, b) => a - b), order, "Ladereihenfolge");
  const qa = read("public/racks-quickadd-ui.js");
  assert.match(qa, /rackLibraryFilterHtml\("qa-f"/);
  assert.match(qa, /library: window\.dokuRackLibrary\.OFFERED/);
  assert.match(read("public/app-itdoku.js"), /openRackLibraryPicker\(templates/);
  const ui = read("public/racks-library-ui.js");
  assert.doesNotMatch(ui, /onclick=|<script|alert\(|confirm\(|prompt\(/);
  assert.match(ui, /\/api\/device-templates/);
  assert.match(ui, /aria-live="polite"/);
});

test("2D: Gerät mit Modell zeigt Ports an ihren Plätzen, Kabel messen die Ports aus, belegt hat ein Zeichen", () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, f), "utf8");
  const racks = read("public/app-racks.js");
  assert.match(racks, /LIB\.portPositions\(d\)/);
  assert.match(racks, /rackLibraryPortsHtml\(device, opts\.layout, opts\.face, portButton\)/);
  assert.match(racks, /layoutMinWidth\(placedOnSide\(d\)/);
  assert.doesNotMatch(racks, /RM\.portFace/, "die Seitenzuordnung kommt aus portPositions");
  assert.match(read("public/racks-cables-ui.js"), /dokuRackLibrary\.portRackFace\(/);
  assert.match(read("public/racks-cables-ui.js"), /querySelectorAll\("\.port\[data-port-id\]"\)/, "Kabel enden an den ausgemessenen Ports");
  const css = read("public/styles.css");
  assert.match(css, /\.port\.is-placed\s*\{[^}]*left: calc\(var\(--px\) \* 100%\)/);
  assert.match(css, /\.port\.connected::after\s*\{[^}]*content: "•"/, "belegt: Zeichen zusätzlich zur Farbe");
  // Keine nackten Hexwerte in den neuen Regeln.
  const block = css.slice(css.indexOf("/* Belegt (Stufe 2)"), css.indexOf(".rack-lib-results"));
  assert.doesNotMatch(block, /#[0-9a-fA-F]{3,8}\b/);
});

test("2D: für jedes Modell erzeugt die Platzliste je Seite genau die Ports dieser Seite (kein Port doppelt, keiner fehlt)", () => {
  for (const m of L.MODELS) {
    for (const side of ["front", "rear"]) {
      const d = deviceOf(m, { mount_side: side });
      const layout = L.portPositions(d);
      const shown = [...L.portsOnRackFace(layout, "front"), ...L.portsOnRackFace(layout, "rear")].map((p) => p.portId).sort((a, b) => a - b);
      assert.deepEqual(shown, d.ports.map((p) => p.id).sort((a, b) => a - b), `${m.id} (${side})`);
    }
  }
});

test("Ladeprobe: racks-library-ui.js läuft in einer Browser-Attrappe und liefert Filter, Modellfeld und Port-Plätze", () => {
  const vm = require("node:vm");
  const win = {};
  const ctx = vm.createContext({
    window: win, module: undefined, console,
    escapeHtml: (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;"),
    meState: { canWrite: true },
  });
  win.window = win;
  Object.assign(ctx, { window: win });
  for (const f of ["public/racks-model.js", "public/racks-library.js", "public/racks-quickadd.js", "public/racks-library-ui.js"]) {
    // Die Module hängen sich an window; bei dieser Attrappe ist root = window.
    vm.runInContext(fs.readFileSync(path.join(__dirname, f), "utf8").replace("typeof window !== \"undefined\" ? window : globalThis", "window"), ctx, { filename: f });
  }
  assert.ok(win.dokuRackLibrary && win.dokuRackModel && win.dokuRackQuickAdd);
  const filter = vm.runInContext('rackLibraryFilterHtml("qa-f", { withOwn: true })', ctx);
  assert.match(filter, /id="qa-f-cat"/);
  assert.match(filter, /id="qa-f-vendor"/);
  assert.match(filter, /value="Generisch"/);
  assert.match(filter, /value="eigene"/);
  assert.equal((filter.match(/<option value="[a-z]+"/g) || []).length >= vm.runInContext("window.dokuRackLibrary.categoriesUsed().length", ctx), true);
  const field = vm.runInContext('rackLibraryModelFieldHtml("rn", { type: "switch", library_model: "generic-switch-24" })', ctx);
  assert.match(field, /name="library_model"/);
  assert.match(field, /<option value="generic-switch-24" selected>/, "das eigene, zurückgezogene Modell bleibt wählbar");
  assert.doesNotMatch(field, /value="generic-switch-48"/, "andere zurückgezogene Modelle stehen nicht zur Wahl");
  assert.match(field, /optgroup label="Passend zum Typ"/);
  const unknown = vm.runInContext('rackLibraryModelFieldHtml("rn", { type: "switch", library_model: "weg-damit" })', ctx);
  assert.match(unknown, /weg-damit \(nicht mehr in der Bibliothek\)/);

  const dev = deviceOf(L.findModel("generic-switch-24"));
  win.__dev = dev;
  win.__layout = win.dokuRackLibrary.portPositions(dev);
  const html = vm.runInContext(
    'rackLibraryPortsHtml(window.__dev, window.__layout, "front", (p, label, placed) => `<b data-id="${p.id}" data-label="${label}" style="${placed.place}"></b>`)',
    ctx
  );
  const buttons = html.match(/<b /g) || [];
  assert.equal(buttons.length, 24, "24 Datenports vorn; das Netzteil sitzt hinten");
  assert.match(html, /style="--px:[\d.]+;--py:[\d.]+;--pw:[\d.]+;--ph:[\d.]+"/);
  const rear = vm.runInContext('rackLibraryPortsHtml(window.__dev, window.__layout, "rear", (p, label) => `<b data-label="${label}"></b>`)', ctx);
  assert.equal(rear, '<b data-label="P1"></b>');
});

test("Ladeprobe: renderDevice zeichnet ein Gerät mit Modell an Port-Plätzen, ohne Modell wie in Stufe 1", () => {
  const vm = require("node:vm");
  const win = { addEventListener() {} };
  win.window = win;
  const ctx = vm.createContext({
    window: win, console, localStorage: { getItem: () => null, setItem() {} },
    document: { addEventListener() {}, getElementById: () => null },
    escapeHtml: (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;"),
    meState: { canWrite: true },
    rackUnitPx: () => 76, TYPE_LABELS: { switch: "Switch", server: "Server", other: "Sonstiges" },
    stackIcon: () => "<svg></svg>", rackPeerText: () => "", inventoryTitle: () => "",
  });
  for (const f of ["public/racks-model.js", "public/racks-vendors.js", "public/racks-library.js", "public/racks-panel.js", "public/racks-shelf.js", "public/racks-library-ui.js"]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, f), "utf8").replace('typeof window !== "undefined" ? window : globalThis', "window"), ctx, { filename: f });
  }
  vm.runInContext(fs.readFileSync(path.join(__dirname, "public/app-racks.js"), "utf8"), ctx, { filename: "app-racks.js" });

  const model = L.findModel("generic-switch-24");
  const dev = deviceOf(model, { position_u: 1, power_w: 30, depth_mm: 250 });
  win.__dev = dev;
  win.__layout = win.dokuRackLibrary.portPositions(dev);
  win.__conns = [{ id: 5, port_a_id: dev.ports[0].id, port_b_id: 9999, purpose: "" }];
  const html = vm.runInContext('renderDevice(window.__dev, window.__conns, { customer_id: 1 }, false, { ports: window.__dev.ports.filter((p) => p.kind !== "power"), layout: window.__layout, face: "front" })', ctx);
  assert.match(html, /<div class="port-area is-layout">/);
  assert.equal((html.match(/class="port[^"]*is-placed/g) || []).length, 24);
  assert.match(html, /class="port is-placed is-multirow connected" data-port-id="100" style="--px:/); // 24 Ports = zwei Reihen: eigene Klasse ohne Mindesthöhe
  assert.match(html, /title="Port 1 — verbunden/);
  assert.doesNotMatch(html, /class="port-row"/);

  // Dasselbe Gerät ohne Modell: Reihen wie bisher, keine Plätze.
  const plain = { ...dev, library_model: null };
  win.__plain = plain;
  win.__plainLayout = win.dokuRackLibrary.portPositions(plain);
  const old = vm.runInContext('renderDevice(window.__plain, [], { customer_id: 1 }, false, { ports: window.__plain.ports.filter((p) => p.kind !== "power"), layout: window.__plainLayout, face: "front" })', ctx);
  assert.match(old, /class="port-row"/);
  assert.doesNotMatch(old, /is-placed|is-layout/);
});
