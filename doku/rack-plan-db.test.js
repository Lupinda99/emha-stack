// Kabelnummern und Planung im Schrank gegen eine Wegwerf-Datenbank (2026-12-25, Migration 202612251930_schrank_kabelnummern_planung.sql):
// Zähler, Eindeutigkeit, Rückgängig, Papierkorb; Geplantes anlegen, abhaken, zurücknehmen, tauschen. Läuft nur mit TEST_DB=1.
"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled } = require("./test-db");

if (!enabled) {
  test("Kabelnummern und Planung (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  const { rackDb } = require("./test/rack-db");
  const SESSION = "sitzung-plan-1";
  let k;
  const patch = (ops, more = {}, headers) => k.json("POST", `/api/customers/${k.kunde}/patch`, { ops, session: SESSION, ...more }, headers);
  const ok = async (promise) => {
    const r = await promise;
    assert.ok(r.status < 300, `${r.status} ${JSON.stringify(r.body)}`);
    return r.body;
  };
  const plug = async (a, b, more = {}) => {
    const body = await ok(patch([{ op: "connect", port_a_id: a, port_b_id: b, ...more }]));
    return { conn: body.results[0].connection, undo: body.undo };
  };
  const cut = (id) => ok(patch([{ op: "disconnect", id }]));
  const conn = (id) => k.one(`SELECT * FROM connections WHERE id = $1`, [id]);
  const device = (id) => k.one(`SELECT * FROM devices WHERE id = $1`, [id]);
  const counter = async (customer = k.kunde) => (await k.one(`SELECT cable_no_next FROM customers WHERE id = $1`, [customer])).cable_no_next;
  const setCounter = (value) => k.pool.query(`UPDATE customers SET cable_no_next = $2 WHERE id = $1`, [k.kunde, value]);
  const numbers = (body, customer = k.kunde) => k.json("PUT", `/api/customers/${customer}/cable-numbers`, body);
  const tick = (body) => k.json("POST", `/api/customers/${k.kunde}/plan/done`, body);
  const last = () => k.audits[k.audits.length - 1];
  // Eigener Schrank je Test: Patchfeld (HE 1) und Switch (HE 2), je 24 Anschlüsse.
  async function pair(name) {
    const rack = await k.addRack(k.kunde, name);
    const pf = await k.addDevice(rack, { name: `PF ${name}`, type: "patchpanel", position_u: 1, height_u: 1, port_count: 24 });
    const sw = await k.addDevice(rack, { name: `SW ${name}`, type: "switch", position_u: 2, height_u: 1, port_count: 24 });
    return { rack, pf, sw, at: k.port };
  }

  before(async () => {
    k = await rackDb();
  });
  after(() => k && k.close());

  // --- Kabelnummern ---------------------------------------------------------------------------------------------------------

  test("ohne Zähler bleibt alles ohne Nummer; eine eingetippte gilt, eine vergebene wird mit ihrem Kabel genannt", async () => {
    const s = await pair("N1");
    assert.equal((await plug(await s.at(s.pf, 1), await s.at(s.sw, 1))).conn.cable_no, "");
    assert.equal((await plug(await s.at(s.pf, 2), await s.at(s.sw, 2), { cable_no: " k-12 " })).conn.cable_no, "k-12");
    assert.equal(last().detail, "Nr. k-12 · Schrank N1");
    const taken = await patch([{ op: "connect", port_a_id: await s.at(s.pf, 3), port_b_id: await s.at(s.sw, 3), cable_no: "K-12" }]);
    assert.deepEqual([taken.status, taken.body.error], [409, "Die Kabelnummer K-12 hat schon ein anderes Kabel: PF N1 Port 2 ↔ SW N1 Port 2."]);
    // Zweimal dieselbe in einem Rutsch, zu lang.
    const twice = await patch([
      { op: "connect", port_a_id: await s.at(s.pf, 3), port_b_id: await s.at(s.sw, 3), cable_no: "9" }, { op: "connect", port_a_id: await s.at(s.pf, 4), port_b_id: await s.at(s.sw, 4), cable_no: "9" },
    ]);
    assert.deepEqual([twice.status, twice.body.error], [409, "Die Kabelnummer 9 kommt mehrfach vor."]);
    assert.equal((await patch([{ op: "connect", port_a_id: await s.at(s.pf, 3), port_b_id: await s.at(s.sw, 3), cable_no: "9".repeat(21) }])).status, 400);
    assert.equal(await counter(), null);
  });

  test("alle nummerieren: Schrank für Schrank von oben, ohne die schon vergebenen; danach zählt der Zähler weiter", async () => {
    const s = await pair("N2");
    const third = (await plug(await s.at(s.sw, 9), await s.at(s.pf, 3))).conn.id;
    const first = (await plug(await s.at(s.pf, 1), await s.at(s.sw, 24))).conn.id;
    await plug(await s.at(s.pf, 2), await s.at(s.sw, 2), { cable_no: "501" });
    const done = await ok(numbers({ start: "500", fill: true, auto: true }));
    // In N1 steckt noch ein Kabel ohne Nummer (500), in N2 folgen Port 1 und Port 3; 501 gibt es schon.
    assert.deepEqual([done.numbered, done.first, done.last, done.next], [3, "500", "503", "504"]);
    assert.deepEqual([(await conn(first)).cable_no, (await conn(third)).cable_no], ["502", "503"]);
    assert.deepEqual([last().entityType, last().detail], ["customer", "Kabelnummern: 3 Kabel nummeriert (500 bis 503) · neue Kabel ab 504"]);
    assert.equal((await plug(await s.at(s.pf, 5), await s.at(s.sw, 5))).conn.cable_no, "504");
    assert.equal((await k.json("GET", `/api/customers/${k.kunde}/patch`)).body.cable_no_next, "505");
    // Aufhören: die vergebenen bleiben.
    assert.equal((await ok(numbers({ auto: false }))).next, null);
    assert.equal((await plug(await s.at(s.pf, 6), await s.at(s.sw, 6))).conn.cable_no, "");
    assert.equal((await conn(first)).cable_no, "502");
    assert.equal((await numbers({ start: "ohne", auto: true })).status, 400);
    assert.equal((await numbers({ start: "", fill: true })).status, 400);
    assert.equal((await numbers({ start: "1", auto: true }, 999999)).status, 404);
  });

  test("Rückgängig gibt die Nummer zurück, Trennen behält sie; der Zähler überspringt, was im Papierkorb liegt", async () => {
    const s = await pair("N3");
    await setCounter("700");
    const row = await ok(patch(await Promise.all([1, 2, 3].map(async (n) => ({ op: "connect", port_a_id: await s.at(s.pf, n), port_b_id: await s.at(s.sw, n) })))));
    assert.deepEqual(row.results.map((r) => r.connection.cable_no), ["700", "701", "702"]);
    await ok(patch(row.undo, {}, { "x-no-delete": "1" }));
    assert.equal(await counter(), "700");
    const a = await plug(await s.at(s.pf, 1), await s.at(s.sw, 1));
    const b = await plug(await s.at(s.pf, 2), await s.at(s.sw, 2));
    assert.deepEqual([a.conn.cable_no, b.conn.cable_no], ["700", "701"]);
    // Das vorletzte zurücknehmen: der Zähler bleibt, 700 gibt es (im Papierkorb) noch.
    await ok(patch(a.undo));
    assert.equal(await counter(), "702");
    // Trennen und Rückgängig: dasselbe Kabel mit seiner Nummer.
    const back = await cut(b.conn.id);
    assert.equal((await ok(patch(back.undo))).results[0].connection.cable_no, "701");
    assert.equal((await conn(b.conn.id)).cable_no, "701");
    // Ein Kabel, das mit seinem Gerät im Papierkorb liegt, behält seine Nummer.
    await k.json("DELETE", `/api/devices/${s.sw}`);
    await setCounter("701");
    const t = await pair("N3b");
    assert.equal((await plug(await t.at(t.pf, 1), await t.at(t.sw, 1))).conn.cable_no, "702");
    // Eingetippt geht sie; dann kommt das andere Kabel ohne zurück, und das wird gesagt.
    await plug(await t.at(t.pf, 2), await t.at(t.sw, 2), { cable_no: "701" });
    const restored = await k.restore("devices", s.sw);
    assert.deepEqual(restored.skipped, ["Kabelnummer 701 (hat inzwischen ein anderes Kabel)"]);
    assert.equal((await conn(b.conn.id)).cable_no, "");
    await setCounter(null);
  });

  test("zwei zugleich gesteckte Kabel bekommen zwei Nummern; jeder Kunde zählt für sich", async () => {
    const s = await pair("N4");
    await setCounter("K-098");
    const out = await Promise.all([1, 2, 3, 4, 5].map(async (n) => plug(await s.at(s.pf, n), await s.at(s.sw, n))));
    assert.deepEqual(out.map((x) => x.conn.cable_no).sort(), ["K-098", "K-099", "K-100", "K-101", "K-102"]);
    assert.equal(await counter(), "K-103");
    const rack = await k.addRack(k.fremd, "Fremd");
    const sw = await k.addDevice(rack, { name: "Fremd-SW", type: "switch", position_u: 1, height_u: 1, port_count: 4 });
    const pf = await k.addDevice(rack, { name: "Fremd-PF", type: "patchpanel", position_u: 2, height_u: 1, port_count: 4 });
    const other = await ok(k.json("POST", `/api/customers/${k.fremd}/patch`, { ops: [{ op: "connect", port_a_id: await k.port(sw, 1), port_b_id: await k.port(pf, 1), cable_no: "K-098" }] }));
    assert.equal(other.results[0].connection.cable_no, "K-098");
    await setCounter(null);
  });

  test("Nummer im Dialog ändern: frei, vergeben, leer; Verbindung anlegen kennt sie auch", async () => {
    const s = await pair("N5");
    const made = await ok(k.json("POST", "/api/connections", { port_a_id: await s.at(s.pf, 1), port_b_id: await s.at(s.sw, 1), cable_no: "A1" }));
    assert.equal(made.connection.cable_no, "A1");
    assert.equal((await k.json("POST", "/api/connections", { port_a_id: await s.at(s.pf, 2), port_b_id: await s.at(s.sw, 2), cable_no: "a1" })).status, 409);
    const id = (await plug(await s.at(s.pf, 2), await s.at(s.sw, 2))).conn.id;
    const set = (cable_no, more) => k.json("PATCH", `/api/connections/${id}`, { cable_no, ...more });
    assert.equal((await ok(set("A2"))).connection.cable_no, "A2");
    assert.equal(last().detail, "Nr. A2 · Geändert: Nummer · Schrank N5");
    assert.match((await set("A1")).body.error, /^Die Kabelnummer A1 hat schon ein anderes Kabel: PF N5 Port 1/);
    assert.equal((await ok(set("a2"))).connection.cable_no, "a2");
    assert.equal((await ok(set(undefined, { note: "x" }))).connection.cable_no, "a2");
    assert.equal((await ok(set(""))).connection.cable_no, "");
    const list = (await k.json("GET", `/api/devices/${s.sw}/patchlist`)).body.ports;
    assert.deepEqual([list[0].cable_no, list[0].planned, list[1].cable_no], ["A1", false, ""]);
  });

  // --- Planung --------------------------------------------------------------------------------------------------------------

  test("geplantes Gerät: belegt seinen Platz, zählt nicht; Kabel daran sind selbst geplant", async () => {
    const s = await pair("P1");
    const neu = await k.addDevice(s.rack, { name: "Neu P1", type: "switch", position_u: 4, height_u: 2, port_count: 8, planned: true, plan_note: "Januar" });
    assert.deepEqual([last().entityName, last().action, last().detail], ["Neu P1", "planned", "vorn, HE 4 · Januar · Schrank P1"]);
    const c = await plug(await s.at(s.pf, 1), await s.at(neu, 1));
    assert.equal(c.conn.planned, true);
    assert.equal(last().action, "planned");
    const dialog = await ok(k.json("POST", "/api/connections", { port_a_id: await s.at(s.pf, 2), port_b_id: await s.at(neu, 2) }));
    assert.equal(dialog.connection.planned, true);
    assert.equal((await plug(await s.at(s.pf, 3), await s.at(s.sw, 3), { planned: true })).conn.planned, true);
    // Der Anschluss ist vergeben, der Platz auch.
    assert.match((await patch([{ op: "connect", port_a_id: await s.at(s.pf, 1), port_b_id: await s.at(s.sw, 1) }])).body.error, /„PF P1“, Port 1 ist schon verplant\./);
    assert.equal((await k.json("POST", `/api/racks/${s.rack}/devices`, { name: "X", type: "switch", position_u: 5, height_u: 1 })).status, 409);
    const full = (await k.json("GET", `/api/racks/${s.rack}`)).body;
    assert.deepEqual((({ planned, plan_note }) => [planned, plan_note])(full.devices.find((d) => d.id === neu)), [true, "Januar"]);
    assert.equal(full.connections.find((x) => x.id === c.conn.id).planned, true);
    // Vor Ort geprüft wird, was dasteht.
    const check = (await k.json("POST", `/api/racks/${s.rack}/check`)).body.check;
    assert.equal((await k.json("PATCH", `/api/rack-checks/${check.id}`, { results: [{ port_id: await s.at(neu, 1), r: "ok" }] })).status, 404);
    await k.json("DELETE", `/api/rack-checks/${check.id}`);
    assert.equal((await k.json("POST", `/api/racks/${s.rack}/devices`, { name: "Y", type: "switch", position_u: 9, height_u: 1, planned: true, plan_note: "x".repeat(81) })).status, 400);
  });

  test("abhaken: mit dem Kabel ist auch das Gerät eingebaut; Haken weg nimmt die Kabel wieder mit; Verlauf", async () => {
    const s = await pair("P2");
    const neu = await k.addDevice(s.rack, { name: "Neu P2", type: "switch", position_u: 4, height_u: 1, port_count: 8, planned: true });
    const [c1, c2] = [(await plug(await s.at(s.pf, 1), await s.at(neu, 1), { cable_no: "P2-1" })).conn.id, (await plug(await s.at(s.pf, 2), await s.at(neu, 2))).conn.id];
    k.audits.length = 0;
    const done = await ok(tick({ cables: [c1], done: true }));
    assert.deepEqual([done.devices.map((d) => [d.id, d.planned, d.plan_done_by]), done.cables.map((c) => [c.id, c.planned, c.plan_done_by])], [[[neu, false, "tester"]], [[c1, false, "tester"]]]);
    assert.deepEqual(k.audits.map((a) => [a.entityType, a.entityName, a.action, a.detail]), [
      ["device", "Neu P2", "plan-done", "war geplant · Schrank P2"], ["connection", "PF P2 Port 1 ↔ Neu P2 Port 1", "plan-done", "Nr. P2-1 · war geplant · Schrank P2"],
    ]);
    assert.equal((await conn(c2)).planned, true);
    // Noch einmal: nichts zu tun.
    assert.deepEqual(await ok(tick({ cables: [c1], done: true })), { devices: [], cables: [] });
    const undone = await ok(tick({ devices: [neu], done: false }));
    assert.deepEqual([undone.devices.map((d) => d.id), undone.cables.map((c) => c.id)], [[neu], [c1]]);
    assert.deepEqual((({ planned, plan_done_at }) => [planned, plan_done_at])(await conn(c1)), [true, null]);
    // Was nie geplant war, lässt sich hier nicht „zurück“ planen.
    assert.deepEqual(await ok(tick({ devices: [s.sw], done: false })), { devices: [], cables: [] });
    assert.equal((await device(s.sw)).planned, false);
    assert.equal((await tick({ devices: [999999], done: true })).status, 404);
    assert.equal((await tick({ devices: [], cables: [], done: true })).status, 400);
    assert.equal((await tick({ cables: [c1] })).status, 400);
    const foreign = await k.json("POST", `/api/customers/${k.fremd}/plan/done`, { cables: [c1], done: true });
    assert.equal(foreign.status, 404);
  });

  test("Fachboden: Gerät auf einem geplanten Boden ist geplant, eingebaut wird der Boden mit; Haken weg nimmt beide", async () => {
    const s = await pair("P3");
    const made = await ok(k.json("POST", `/api/racks/${s.rack}/devices`, {
      name: "Router P3", type: "router", port_count: 4, width_mm: 200, height_mm: 40, depth_mm: 150, planned: true, plan_note: "Umbau", new_shelf: { name: "Boden P3", position_u: 6 },
    }));
    assert.deepEqual([made.device.planned, made.shelf.planned, made.shelf.plan_note], [true, true, "Umbau"]);
    const second = await ok(k.json("POST", `/api/racks/${s.rack}/devices`, { name: "Box P3", type: "other", port_count: 1, width_mm: 100, height_mm: 40, depth_mm: 100, shelf_id: made.shelf.id }));
    assert.equal(second.device.planned, true);
    assert.deepEqual((await ok(tick({ devices: [second.device.id], done: true }))).devices.map((d) => d.id).sort(), [second.device.id, made.shelf.id].sort());
    assert.equal((await device(made.device.id)).planned, true);
    const back = await ok(tick({ devices: [made.shelf.id], done: false }));
    assert.deepEqual(back.devices.map((d) => d.id).sort(), [made.shelf.id, second.device.id].sort());
  });

  test("Bearbeiten: eingebaut und wieder geplant am Gerät und am Kabel, Text „geplant für“", async () => {
    const s = await pair("P4");
    const c = (await plug(await s.at(s.pf, 1), await s.at(s.sw, 1))).conn.id;
    const edit = (body) => k.json("PATCH", `/api/devices/${s.sw}`, body);
    const planned = await ok(edit({ planned: true, plan_note: "Februar" }));
    assert.deepEqual([planned.device.planned, planned.device.plan_note], [true, "Februar"]);
    assert.equal((await conn(c)).planned, true);
    assert.equal((await ok(edit({ name: "SW P4 neu" }))).device.planned, true);
    const built = await ok(edit({ planned: false }));
    assert.deepEqual([built.device.planned, built.device.plan_done_by], [false, "tester"]);
    assert.equal((await conn(c)).planned, true);
    const cable = await ok(k.json("PATCH", `/api/connections/${c}`, { planned: false, note: "rot" }));
    assert.deepEqual([cable.connection.planned, cable.connection.note], [false, "rot"]);
    assert.equal((await ok(k.json("PATCH", `/api/connections/${c}`, { planned: true }))).connection.planned, true);
    assert.equal((await edit({ plan_note: "x".repeat(81) })).status, 400);
  });

  test("Umstecken an ein geplantes Gerät geht nur mit einem geplanten Kabel; ein abgehaktes nimmt kein Rückgängig mehr weg", async () => {
    const s = await pair("P5");
    const neu = await k.addDevice(s.rack, { name: "Neu P5", type: "switch", position_u: 4, height_u: 1, port_count: 8, planned: true });
    const real = await plug(await s.at(s.pf, 1), await s.at(s.sw, 1));
    const move = async (id, from, to) => patch([{ op: "move", id, from_port_id: from, to_port_id: to }]);
    const no = await move(real.conn.id, await s.at(s.sw, 1), await s.at(neu, 1));
    assert.equal(no.status, 409);
    assert.match(no.body.error, /„Neu P5“ ist nur geplant/);
    const plan = await plug(await s.at(s.pf, 2), await s.at(s.sw, 2), { planned: true });
    await ok(move(plan.conn.id, await s.at(s.sw, 2), await s.at(neu, 2)));
    const later = await plug(await s.at(s.pf, 3), await s.at(s.sw, 3), { planned: true });
    await ok(tick({ cables: [later.conn.id], done: true }));
    const undo = await patch(later.undo);
    assert.equal(undo.status, 409);
    assert.match(undo.body.error, /inzwischen geändert/);
  });

  test("Papierkorb: ein Kabel zu einem inzwischen geplanten Gerät kommt geplant zurück; Geplantes bleibt geplant", async () => {
    const s = await pair("P6");
    const real = (await plug(await s.at(s.pf, 1), await s.at(s.sw, 1))).conn.id;
    await cut(real);
    await ok(k.json("PATCH", `/api/devices/${s.sw}`, { planned: true }));
    await k.restore("connections", real);
    assert.equal((await conn(real)).planned, true);
    await k.json("DELETE", `/api/devices/${s.sw}`);
    await k.restore("devices", s.sw);
    assert.deepEqual([(await device(s.sw)).planned, (await conn(real)).planned], [true, true]);
  });

  test("Listen und Zähler: ein geplantes Gerät fehlt, bis es eingebaut ist; der Netzwerkplan zeigt nur, was steht und steckt", async () => {
    const { computeTabCounts } = require("./customer-tab-counts");
    const central = require("./central-customers");
    const { loadTopologyData } = require("./network-plan-routes");
    const s = await pair("P8");
    await k.pool.query(`UPDATE customers SET central_id = 'zentral-plan' WHERE id = $1`, [k.kunde]);
    const names = async () => ({
      tab: (await computeTabCounts(k.pool, k.kunde)).geraete, billing: (await central.buildBillingCounts(k.pool, "zentral-plan")), devices: (await central.buildDevices(k.pool, "zentral-plan")).devices.map((d) => d.name),
      plan: (await loadTopologyData(k.pool, k.kunde)),
    });
    const before = await names();
    const neu = await k.addDevice(s.rack, { name: "Neu P8", type: "switch", position_u: 4, height_u: 1, port_count: 8, planned: true });
    const c = (await plug(await s.at(s.pf, 1), await s.at(neu, 1))).conn.id;
    const during = await names();
    assert.deepEqual([during.tab, during.devices.length, JSON.stringify(during.billing), during.plan.devices.length, during.plan.connections.length, during.plan.ports.length],
      [before.tab, before.devices.length, JSON.stringify(before.billing), before.plan.devices.length, before.plan.connections.length, before.plan.ports.length]);
    await ok(tick({ cables: [c], done: true }));
    const later = await names();
    assert.deepEqual([later.tab, later.devices.length, later.plan.devices.length, later.plan.connections.length], [before.tab + 1, before.devices.length + 1, before.plan.devices.length + 1, before.plan.connections.length + 1]);
  });

  test("Tausch gegen ein geplantes Gerät: danach ist es eingebaut, Zurücknehmen macht es wieder geplant; ein geplantes tauscht man nicht", async () => {
    const s = await pair("P7");
    const neu = await k.addDevice(s.rack, { name: "Neu P7", type: "switch", position_u: 4, height_u: 1, port_count: 24, planned: true });
    const c = (await plug(await s.at(s.pf, 1), await s.at(s.sw, 1))).conn.id;
    const swap = await ok(k.json("POST", `/api/devices/${s.sw}/swap`, { target: { device_id: neu }, moves: [{ port_id: await s.at(s.sw, 1), to: 1 }] }));
    assert.deepEqual([(await device(neu)).planned, (await conn(c)).planned], [false, false]);
    await ok(k.json("POST", `/api/device-swaps/${swap.swap_id}/undo`, {}));
    assert.deepEqual([(await device(neu)).planned, (await conn(c)).planned, (await conn(c)).port_b_id], [true, false, await s.at(s.sw, 1)]);
    const no = await k.json("POST", `/api/devices/${neu}/swap`, { target: { name: "Z", type: "switch", position_u: 8, height_u: 1 }, moves: [] });
    assert.equal(no.status, 400);
    assert.match(no.body.error, /ist nur geplant und lässt sich nicht tauschen/);
  });
}
