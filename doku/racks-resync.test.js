// Abgleich Schrankgeräte ↔ Modellbibliothek (lib/rack-resync.js, scripts/racks-resync.js): Vergleichslogik ohne DB.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const R = require("./lib/rack-resync");
const LIB = require("./public/racks-library");
const { parseArgs, scopeOf } = require("./scripts/racks-resync");

const X = R.EXTRA_BASE;

// Modell-Soll in der Form von modelSpec (unabhängig von den Bibliotheksdaten).
function spec(o = {}) {
  return {
    id: "m", type: "router", height_u: 1, port_count: 4, sfp_port_count: 0, power_port_count: 1, depth_mm: 200, power_w: 20, poe: false,
    core: { rj45: ["LAN 1", "LAN 2", "LAN 3", "LAN 4"], sfp: [], power: ["Netzteil"] }, extras: [{ kind: "dsl", label: "DSL" }],
    ...o,
  };
}
function device(o = {}) {
  return { id: 7, name: "Router", type: "router", height_u: 1, position_u: 3, mount_side: "front", shelf_id: null,
    port_count: 4, sfp_port_count: 0, power_port_count: 1, depth_mm: 200, power_w: 20, poe: false, library_model: "m", ...o };
}
let nextId = 100;
function portsFor(dev, sp, labels = {}) {
  const out = [];
  let n = 0;
  for (const k of ["rj45", "sfp", "power"]) {
    const c = dev[R.COUNT_FIELD[k]];
    for (let i = 0; i < c; i++) {
      n++;
      out.push({ id: nextId++, port_number: n, kind: k, label: labels[n] ?? (sp.core[k][i] || "") });
    }
  }
  sp.extras.forEach((e, i) => out.push({ id: nextId++, port_number: X + i, kind: e.kind, label: labels[X + i] ?? e.label }));
  return out;
}
// Plan im Speicher ausführen (wie applyDevicePlan) – für die Idempotenz.
function simulate(dev, ports, plan) {
  const del = new Set(plan.deletes.map((p) => p.id));
  let list = ports.filter((p) => !del.has(p.id)).map((p) => ({ ...p }));
  for (const u of plan.updates) {
    const p = list.find((x) => x.id === u.id);
    if (u.number != null) p.port_number = u.number;
    if (u.kind != null) p.kind = u.kind;
    if (u.label != null) p.label = u.label;
  }
  for (const c of plan.creates) list.push({ id: nextId++, port_number: c.number, kind: c.kind, label: c.label });
  const nums = list.map((p) => p.port_number);
  assert.equal(new Set(nums).size, nums.length, "Portnummern eindeutig");
  return { dev: { ...dev, ...plan.fields }, ports: list };
}

test("Gerät wie das Modell: keine Änderung", () => {
  const sp = spec();
  const d = device();
  const plan = R.planDevice({ device: d, ports: portsFor(d, sp), target: sp, old: sp });
  assert.equal(plan.changeCount, 0);
  assert.deepEqual(plan.manual, []);
});

test("fehlende Anschlüsse: alter Modellwert → Portzahl folgt, Strom wird umnummeriert, Namen gesetzt", () => {
  const old = spec();
  const sp = spec({ port_count: 6, core: { rj45: ["LAN 1", "LAN 2", "LAN 3", "LAN 4", "LAN 5", "LAN 6"], sfp: [], power: ["Netzteil"] } });
  const d = device();
  const ports = portsFor(d, old);
  const plan = R.planDevice({ device: d, ports, referenced: new Set(), target: sp, old });
  assert.equal(plan.fields.port_count, 6);
  assert.deepEqual(plan.creates.map((c) => [c.number, c.kind, c.label]), [[5, "rj45", "LAN 5"], [6, "rj45", "LAN 6"]]);
  const power = ports.find((p) => p.kind === "power");
  assert.deepEqual(plan.updates.find((u) => u.id === power.id).number, 7);
  const after = simulate(d, ports, plan);
  assert.equal(R.planDevice({ device: after.dev, ports: after.ports, target: sp, old }).changeCount, 0, "zweiter Lauf: 0 Änderungen");
});

test("überzählige Anschlüsse: frei → entfernt, mit Kabel/Dose → bleibt als Handarbeit", () => {
  const old = spec({ port_count: 6, core: { rj45: ["LAN 1", "LAN 2", "LAN 3", "LAN 4", "LAN 5", "LAN 6"], sfp: [], power: ["Netzteil"] } });
  const sp = spec();
  const d = device({ port_count: 6 });
  const ports = portsFor(d, old);
  const p5 = ports.find((p) => p.port_number === 5);
  const p6 = ports.find((p) => p.port_number === 6);
  const plan = R.planDevice({ device: d, ports, referenced: new Set([p6.id]), target: sp, old });
  assert.deepEqual(plan.deletes.map((p) => p.id), [p5.id]);
  assert.equal(plan.fields.port_count, 5, "der belegte Port zählt weiter");
  assert.equal(plan.manual.length, 1);
  assert.match(plan.manual[0], /Kabel oder Dose/);
  const after = simulate(d, ports, plan);
  const again = R.planDevice({ device: after.dev, ports: after.ports, referenced: new Set([p6.id]), target: sp, old });
  assert.equal(again.changeCount, 0, "idempotent, auch mit stehengebliebenem Port");
  assert.equal(again.manual.length, 1, "Handarbeit wird weiter gemeldet");
});

test("Beschriftung: eigene bleibt, leere und alte Vorlage werden ersetzt", () => {
  const old = spec({ core: { rj45: ["LAN 1", "LAN 2", "LAN 3", "WAN"], sfp: [], power: ["Netzteil"] } });
  const sp = spec({ core: { rj45: ["LAN 1", "LAN 2", "LAN 3", "LAN 4/WAN"], sfp: [], power: ["Strom"] } });
  const d = device();
  const ports = portsFor(d, old, { 1: "NAS Büro", 2: "" });
  const plan = R.planDevice({ device: d, ports, target: sp, old });
  const byNr = Object.fromEntries(plan.updates.map((u) => [u.from.port_number, u.label]));
  assert.equal(byNr[1], undefined, "Nutzertext bleibt");
  assert.equal(byNr[2], "LAN 2", "leer wird gefüllt");
  assert.equal(byNr[4], "LAN 4/WAN", "alter Vorlagenname wird ersetzt");
  assert.equal(byNr[5], "Strom");
});

test("eigene Portzahl (weder alt noch neu) bleibt und wird genannt", () => {
  const old = spec();
  const sp = spec({ port_count: 5, core: { rj45: ["1", "2", "3", "4", "5"].map((n) => `LAN ${n}`), sfp: [], power: ["Netzteil"] } });
  const d = device({ port_count: 3 });
  const plan = R.planDevice({ device: d, ports: portsFor(d, old), target: sp, old });
  assert.equal(plan.fields.port_count, undefined);
  assert.equal(plan.creates.filter((c) => c.kind === "rj45").length, 0);
  assert.ok(plan.notes.some((n) => /eigener Wert bleibt/.test(n)));
});

test("Sonderanschlüsse: Art berichtigt (frei), fehlende angelegt, belegte falsche Art bleibt", () => {
  const old = spec({ extras: [{ kind: "usb", label: "USB" }, { kind: "tae", label: "TAE" }] });
  const sp = spec({ extras: [{ kind: "dsl", label: "DSL" }, { kind: "tae", label: "TAE" }, { kind: "usb", label: "USB" }] });
  const d = device();
  const ports = portsFor(d, old);
  const plan = R.planDevice({ device: d, ports, target: sp, old });
  // USB und TAE werden per Art wiedergefunden, DSL kommt neu dazu, alles nach Modell-Reihenfolge nummeriert.
  assert.deepEqual(plan.creates.map((c) => [c.number, c.kind]), [[X, "dsl"]]);
  assert.equal(plan.deletes.length, 0);
  const after = simulate(d, ports, plan);
  assert.deepEqual(after.ports.filter((p) => p.port_number >= X).sort((a, b) => a.port_number - b.port_number).map((p) => p.kind), ["dsl", "tae", "usb"]);
  assert.equal(R.planDevice({ device: after.dev, ports: after.ports, target: sp, old }).changeCount, 0);

  // Falsche Art ohne Kabel → wird berichtigt; mit Kabel → bleibt, Handarbeit, Platz wird neu angelegt.
  const old2 = spec({ extras: [{ kind: "isdn", label: "ISDN" }] });
  const sp2 = spec({ extras: [{ kind: "dsl", label: "DSL" }] });
  const ports2 = portsFor(d, old2);
  const isdn = ports2.find((p) => p.kind === "isdn");
  const free = R.planDevice({ device: d, ports: ports2, target: sp2, old: old2 });
  assert.deepEqual(free.updates.filter((u) => u.kind).map((u) => [u.id, u.kind, u.label]), [[isdn.id, "dsl", "DSL"]]);
  const busy = R.planDevice({ device: d, ports: ports2, referenced: new Set([isdn.id]), target: sp2, old: old2 });
  assert.equal(busy.updates.filter((u) => u.kind).length, 0);
  assert.equal(busy.creates.length, 1);
  assert.match(busy.manual.join(" "), /gehört aber nicht mehr zum Modell/);
});

test("Höhe wird nie geändert, nur gemeldet; Name/Position/Seite nie im Plan", () => {
  const sp = spec({ height_u: 2 });
  const d = device();
  const plan = R.planDevice({ device: d, ports: portsFor(d, spec()), target: sp, old: spec() });
  assert.equal(plan.fields.height_u, undefined);
  assert.match(plan.manual.join(" "), /Höhe: 1 HE eingetragen, Modell hat 2 HE/);
  for (const f of ["name", "position_u", "mount_side", "shelf_id", "shelf_x_mm"]) assert.equal(plan.fields[f], undefined);
});

test("Fachboden: die eingetragene Höhe ist der reservierte Platz, keine Handarbeit „Höhe weicht ab“", () => {
  const sp = spec({ category: "fachboden", type: "other", height_u: 1, port_count: 0, power_port_count: 0, core: { rj45: [], sfp: [], power: [] }, extras: [] });
  const d = device({ type: "other", height_u: 2, port_count: 0, power_port_count: 0 });
  const plan = R.planDevice({ device: d, ports: [], target: sp, old: sp });
  assert.doesNotMatch(plan.manual.join(" "), /Höhe/);
  // ein gewöhnliches Gerät meldet die abweichende Höhe weiterhin
  const normal = R.planDevice({ device: device({ height_u: 2 }), ports: portsFor(device({ height_u: 2 }), spec()), target: spec(), old: spec() });
  assert.match(normal.manual.join(" "), /Höhe: 2 HE eingetragen, Modell hat 1 HE/);
});

test("Tiefe/Leistung: folgen bei altem Wert oder leer, Nutzerwert bleibt, Kollision wird Handarbeit", () => {
  const old = spec();
  const sp = spec({ depth_mm: 300, power_w: 25 });
  const d = device();
  const ports = portsFor(d, old);
  let plan = R.planDevice({ device: d, ports, target: sp, old, rack: { depth_mm: 800 }, rackDevices: [d] });
  assert.equal(plan.fields.depth_mm, 300);
  assert.equal(plan.fields.power_w, 25);
  plan = R.planDevice({ device: device({ depth_mm: 210, power_w: null }), ports, target: sp, old, rack: { depth_mm: 800 }, rackDevices: [] });
  assert.equal(plan.fields.depth_mm, undefined, "eigene Tiefe bleibt");
  assert.equal(plan.fields.power_w, 25, "leere Leistung wird gefüllt");
  // Hinten auf derselben HE sitzt ein 550-mm-Gerät: 300 + 550 > 800 → nicht übernehmen.
  const rear = { id: 9, name: "USV", position_u: 3, height_u: 1, mount_side: "rear", depth_mm: 550, shelf_id: null };
  plan = R.planDevice({ device: d, ports, target: sp, old, rack: { depth_mm: 800 }, rackDevices: [d, rear] });
  assert.equal(plan.fields.depth_mm, undefined);
  assert.match(plan.manual.join(" "), /Tiefe 300 mm laut Modell nicht übernommen/);
});

test("Zuordnung (assign): Portzahlen folgen, Modell wird gesetzt, eigene Tiefe bleibt", () => {
  const sp = spec();
  const d = device({ library_model: null, port_count: 4, power_port_count: 0, depth_mm: 150, power_w: null });
  const ports = portsFor(d, spec({ core: { rj45: [], sfp: [], power: [] }, extras: [] }));
  const plan = R.planDevice({ device: d, ports, target: sp, old: null, assign: true, rackDevices: [] });
  assert.equal(plan.fields.library_model, "m");
  assert.equal(plan.fields.power_port_count, 1);
  assert.equal(plan.fields.depth_mm, undefined);
  assert.equal(plan.fields.power_w, 20);
  assert.equal(plan.updates.filter((u) => u.label).length, 4, "leere Beschriftungen bekommen die Namen");
  assert.deepEqual(plan.creates.map((c) => c.kind), ["power", "dsl"]);
});

test("automatisch nur Patchfelder/Fachböden; Switch, Firewall … nur als Vorschlag (Review 4, W2)", () => {
  const pp = R.matchGeneric({ type: "patchpanel", height_u: 1, port_count: 24, sfp_port_count: 0, power_port_count: 0, poe: false });
  assert.equal(pp.model && pp.model.id, "generic-patch-24");
  // Allgemeine Switches stehen seit 2026-12-23 nicht mehr zur Auswahl: von selbst kein Vorschlag mehr …
  const swNow = R.matchGeneric({ type: "switch", height_u: 1, port_count: 24, sfp_port_count: 2, power_port_count: 0, poe: false });
  assert.equal(swNow.model, undefined);
  assert.deepEqual(swNow.candidates, []);
  // … die Regel selbst (nie automatisch, PoE entscheidet) gilt weiter, hier gegen die ganze Bibliothek geprüft.
  const all = { models: require("./public/racks-library.js").MODELS.filter((m) => m.vendor === "Generisch") };
  const sw = R.matchGeneric({ type: "switch", height_u: 1, port_count: 24, sfp_port_count: 2, power_port_count: 0, poe: false }, all);
  assert.equal(sw.model, undefined, "Switch nie automatisch");
  assert.deepEqual(sw.candidates.map((m) => m.id), ["generic-switch-24-2sfp"], "aber als Vorschlag");
  const sw48 = R.matchGeneric({ type: "switch", height_u: 1, port_count: 48, sfp_port_count: 4, power_port_count: 0, poe: true }, all);
  assert.deepEqual(sw48.candidates.map((m) => m.id), ["generic-switch-48-poe"], "PoE entscheidet zwischen zwei Vorschlägen");
  // Die Prod-Firewall ohne Modell (Securepoint, 6 Ports) wird nicht generisch festgeschrieben.
  const fw = R.matchGeneric({ type: "firewall", height_u: 1, port_count: 6, sfp_port_count: 0, power_port_count: 0 });
  assert.equal(fw.model, undefined);
  for (const t of ["router", "server", "ups"]) {
    assert.ok(LIB.MODELS.filter((m) => m.vendor === LIB.VENDOR && m.type === t).every((m) => !R.matchGeneric({ type: t, height_u: m.height_u, ...LIB.modelCounts(m), poe: m.poe }).model), t);
  }
  const shelf = R.matchGeneric({ type: "other", height_u: 2, port_count: 0, sfp_port_count: 0, power_port_count: 0 }, { isShelfWithDevices: true });
  assert.equal(shelf.model && shelf.model.id, "generic-fachboden-2u-750", "Boden mit Geräten darauf: eindeutig");
  const other = R.matchGeneric({ type: "other", height_u: 1, port_count: 0, sfp_port_count: 0, power_port_count: 0 });
  assert.equal(other.model, undefined);
  assert.ok(other.candidates.length > 1, "Blende/Boden/Kabelführung: mehrdeutig");
  const none = R.matchGeneric({ type: "switch", height_u: 1, port_count: 10, sfp_port_count: 0 });
  assert.deepEqual(none.candidates, []);
  // Tischgerät auf einem Boden: kein 19-Zoll-Modell
  assert.equal(R.matchGeneric({ type: "patchpanel", height_u: 1, port_count: 24, sfp_port_count: 0 }, { onShelf: true }).model, undefined);
  // Herstellermodelle werden nie zugeordnet
  assert.ok(LIB.MODELS.filter((m) => m.vendor !== LIB.VENDOR).every((m) => {
    const n = LIB.modelCounts(m);
    const hit = R.matchGeneric({ type: m.type, height_u: m.height_u, ...n, poe: m.poe });
    return !hit.model || hit.model.vendor === LIB.VENDOR;
  }));
});

test("Namens-Vorschläge nur für Herstellermodelle, nie generisch", () => {
  const fw = R.suggestModels("Securepoint 100", { type: "firewall" });
  assert.ok(fw.length >= 1);
  assert.ok(fw.every((m) => /securepoint/i.test(m.vendor)));
  const fb = R.suggestModels("Fritz!Box Büro");
  assert.ok(fb.every((m) => m.vendor !== LIB.VENDOR));
  assert.deepEqual(R.suggestModels(""), []);
});

test("Vorlagen: Felder folgen bei altem Wert, eigene bleiben", () => {
  const old = spec();
  const sp = spec({ port_count: 6, height_u: 2, depth_mm: 250 });
  const tpl = { id: 1, name: "R", type: "router", height_u: 1, port_count: 4, sfp_port_count: 0, power_port_count: 0, depth_mm: 180, power_w: 20, poe: false, library_model: "m" };
  const plan = R.planTemplate({ tpl, target: sp, old });
  assert.deepEqual(plan.fields, { port_count: 6, power_port_count: 1, height_u: 2 });
  assert.ok(plan.notes.some((n) => /Tiefe|depth|eigener Wert/.test(n)));
  const after = { ...tpl, ...plan.fields };
  assert.equal(R.planTemplate({ tpl: after, target: sp, old }).changeCount, 0);
  // Zuordnung (Review 4, K1): Portzahlen/Höhe folgen, eigene Tiefe/Leistung bleiben, leere werden gefüllt.
  const own = { ...tpl, library_model: null, depth_mm: 180, power_w: null };
  const a = R.planTemplate({ tpl: own, target: sp, old: null, assign: true });
  assert.equal(a.fields.depth_mm, undefined);
  assert.equal(a.fields.power_w, 20);
  assert.equal(a.fields.port_count, 6);
  assert.equal(a.fields.library_model, "m");
});

test("isTemplateLabel", () => {
  assert.equal(R.isTemplateLabel("", "LAN 1"), true);
  assert.equal(R.isTemplateLabel(null, "LAN 1"), true);
  assert.equal(R.isTemplateLabel("LAN 1", "LAN 1"), true);
  assert.equal(R.isTemplateLabel("Drucker", "LAN 1"), false);
  assert.equal(R.isTemplateLabel("TAE", new Set(["TAE", "DSL"])), true);
});

test("Aufruf: Probelauf ist Vorgabe, --assign wird geprüft", () => {
  assert.equal(parseArgs([]).apply, false);
  assert.throws(() => parseArgs(["--apply"]), /--customer <id> oder --all/, "alle Kunden nur ausdrücklich (K2)");
  assert.equal(parseArgs(["--apply", "--all"]).apply, true);
  assert.deepEqual(scopeOf(parseArgs([])), { devices: true, templates: false }, "Probelauf: alle Kunden, ohne Vorlagen");
  assert.deepEqual(scopeOf(parseArgs(["--apply", "--templates"])), { devices: false, templates: true });
  assert.deepEqual(scopeOf(parseArgs(["--apply", "--customer", "3", "--templates"])), { devices: true, templates: true });
  assert.throws(() => parseArgs(["--customer", "3", "--all"]), /schließen sich aus/);
  assert.throws(() => parseArgs(["--apply", "--templates", "--assign", "5=generic-patch-24"]), /--assign braucht/);
  const o = parseArgs(["--customer", "3", "--assign", "12=generic-patch-24", "--assign-template", "4=generic-switch-8"]);
  assert.equal(o.customer, 3);
  assert.equal(o.assign.get(12), "generic-patch-24");
  assert.equal(o.assignTemplate.get(4), "generic-switch-8");
  assert.throws(() => parseArgs(["--assign", "abc"]), /<id>=<modell>/);
  assert.throws(() => parseArgs(["--apply", "--dry-run"]), /schließen sich aus/);
  assert.throws(() => parseArgs(["--frei"]), /Unbekannte Option/);
});

test("Grundstand: jeder Modell-Schlüssel des Grundstands gibt es weiterhin (nie umbenennen oder löschen)", () => {
  const base = JSON.parse(fs.readFileSync(path.join(__dirname, "scripts", "racks-resync-baseline.json"), "utf8"));
  const missing = Object.keys(base.models).filter((id) => !LIB.findModel(id));
  assert.deepEqual(missing, []);
  const m = LIB.MODELS[0];
  assert.deepEqual(Object.keys(R.modelSpec(m)).sort(), Object.keys(base.models[m.id]).sort());
});

test("Verlauf ohne device_id (Review 4, W1): audit_log.device_id meint Inventargeräte", () => {
  const src = fs.readFileSync(path.join(__dirname, "scripts", "racks-resync.js"), "utf8");
  for (const call of src.split("logAudit(").slice(1)) {
    const args = call.slice(0, call.indexOf("{ emit: false }"));
    assert.doesNotMatch(args, /deviceId/, args);
  }
});

test("Dosen/Strecken: Text und Schutz beim Verringern in rack-routes.js (Befund 2026-12-21)", () => {
  assert.equal(R.outletText({ label: "2.05", room: "Büro" }), "die Dose „2.05“ (Büro)");
  assert.equal(R.outletText({ label: "2.05", room: "" }), "die Dose „2.05“");
  assert.equal(R.outletText({ label: "", peer_device: "PF2", peer_number: 3 }), "die Strecke zu „PF2“ (Port 3)");
  const src = fs.readFileSync(path.join(__dirname, "rack-routes.js"), "utf8");
  const del = src.slice(src.indexOf("DELETE FROM ports WHERE id = ANY($1)"), src.indexOf("del.rowCount !== dropped.length"));
  assert.match(del, /NOT EXISTS \(SELECT 1 FROM patch_outlets o WHERE o\.port_id = ports\.id OR o\.peer_port_id = ports\.id\)/);
  assert.match(src, /rackResync\.referencedPortIds\(pool, dropped\.map/);
});

test("Fehler beim Anwenden: ROLLBACK scheitert → Verbindung verworfen, Lauf geht weiter, Fehler gezählt (Review 4, K3)", async () => {
  const { run } = require("./scripts/racks-resync");
  const devices = [1, 2].map((id) => ({ id, rack_id: 5, name: `PF${id}`, type: "patchpanel", position_u: id, height_u: 1, port_count: 24, sfp_port_count: 0,
    power_port_count: 0, depth_mm: null, power_w: null, poe: false, library_model: null, shelf_id: null, mount_side: "front" }));
  const portRows = (id) => Array.from({ length: 24 }, (_, i) => ({ id: id * 100 + i, port_number: i + 1, kind: "rj45", label: "" }));
  const read = async (sql, a) => {
    if (/FROM racks r JOIN customers/.test(sql)) return { rows: [{ id: 5, name: "S", customer_id: 9, customer_name: "K" }] };
    if (/SELECT id FROM devices WHERE rack_id/.test(sql)) return { rows: devices.map((d) => ({ id: d.id })) };
    if (/SELECT rack_id FROM devices/.test(sql)) return { rows: [{ rack_id: 5 }] };
    if (/FROM racks WHERE id/.test(sql)) return { rows: [{ id: 5, depth_mm: 800 }] };
    if (/SELECT \* FROM devices WHERE id/.test(sql)) return { rows: devices.filter((d) => d.id === a[0]) };
    if (/FROM ports WHERE device_id/.test(sql)) return { rows: portRows(a[0]) };
    if (/FROM devices WHERE rack_id/.test(sql)) return { rows: devices };
    if (/FROM ports p/.test(sql)) return { rows: [] };
    throw new Error("unerwartet: " + sql);
  };
  const released = [];
  const db = {
    query: read,
    connect: async () => ({
      query: async (sql, a) => {
        if (sql === "BEGIN") return {};
        if (sql === "ROLLBACK") throw new Error("Verbindung weg");
        if (/^UPDATE devices/.test(sql.trim())) throw new Error("Schreibfehler");
        return read(sql, a);
      },
      release: (err) => released.push(err ? err.message : null),
    }),
  };
  const lines = [];
  const t = await run(db, async () => {}, { apply: true, all: true }, { source: "", models: {} }, (l) => lines.push(l));
  assert.equal(t.devices, 2, "zweites Gerät wird trotzdem bearbeitet");
  assert.equal(t.errors, 2);
  assert.deepEqual(released, ["Verbindung weg", "Verbindung weg"]);
  assert.match(lines.join("\n"), /Fehler: Schreibfehler – Gerät unverändert/);
});
