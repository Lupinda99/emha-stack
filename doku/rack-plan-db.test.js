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
  // Planungsstand von Geräten und Kabeln, zum Vergleichen: [geplant, gehalten, wann, wer].
  const stateOf = async (table, id) => (({ planned, plan_hold, plan_done_at, plan_done_by }) => [planned, plan_hold, plan_done_at && +plan_done_at, plan_done_by])(await k.one(`SELECT * FROM ${table} WHERE id = $1`, [id]));
  const states = async (devices, cables) => [...(await Promise.all(devices.map((id) => stateOf("devices", id)))), ...(await Promise.all(cables.map((id) => stateOf("connections", id))))];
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

  // Zwei Dinge gleichzeitig, mehrmals: keine Antwort 500, der Zustand prüft der Aufrufer. Rückgabe: alle Antworten.
  async function race(rounds, work) {
    const out = [];
    for (let i = 0; i < rounds; i++) out.push(...(await Promise.all(await work(i))));
    const broken = out.filter((r) => r.status >= 500);
    assert.deepEqual(broken.map((r) => r.body), [], "keine 500");
    return out;
  }

  // --- Kabelnummern ---------------------------------------------------------------------------------------------------------

  test("Kabel bearbeiten ohne Feld „Nummer“ lässt stehen, was gerade jemand vergeben hat; Steuerzeichen in der Nummer sind kein 500", async () => {
    const s = await pair("N0");
    const c = (await plug(await s.at(s.pf, 1), await s.at(s.sw, 1))).conn.id;
    await k.pool.query(`UPDATE connections SET cable_no = 'N0-5' WHERE id = $1`, [c]);
    k.audits.length = 0;
    assert.equal((await ok(k.json("PATCH", `/api/connections/${c}`, { note: "neu" }))).connection.cable_no, "N0-5");
    assert.match(last().detail, /^Nr\. N0-5 · Geändert: Notiz/);
    assert.equal((await ok(k.json("PATCH", `/api/connections/${c}`, { cable_no: " N0\u0000-6 " }))).connection.cable_no, "N0 -6");
    assert.equal((await ok(k.json("PATCH", `/api/connections/${c}`, { cable_no: "" }))).connection.cable_no, "");
    // Speichern, während alle nummeriert werden: die Nummer geht nicht verloren.
    for (let i = 0; i < 8; i++) {
      await k.pool.query(`UPDATE connections SET cable_no = '' WHERE id = $1`, [c]);
      await race(1, () => [numbers({ start: "N0-100", fill: true, auto: false }), k.json("PATCH", `/api/connections/${c}`, { note: `Runde ${i}` })]);
      assert.match((await conn(c)).cable_no, /^N0-1/, `Runde ${i}`);
    }
    await k.pool.query(`DELETE FROM connections`);
  });

  test("Strg+Z nach dem Trennen: hat die Nummer inzwischen ein anderes Kabel, sagt es die Antwort; der Kennungszähler bleibt stehen", async () => {
    const s = await pair("N0b");
    const c = (await plug(await s.at(s.pf, 1), await s.at(s.sw, 1), { cable_no: "N0b-1" })).conn;
    const undo = (await cut(c.id)).undo;
    await plug(await s.at(s.pf, 2), await s.at(s.sw, 2), { cable_no: "N0b-1" });
    const seq = async () => (await k.one(`SELECT last_value FROM connections_id_seq`)).last_value;
    const before = await seq();
    const back = await ok(patch(undo));
    assert.equal(back.results[0].connection.id, c.id);
    assert.equal(back.results[0].connection.cable_no, "");
    assert.deepEqual(back.results[0].notes, ["Kabelnummer N0b-1 (hat inzwischen ein anderes Kabel)"]);
    assert.equal(await seq(), before);
    await k.pool.query(`DELETE FROM connections`);
  });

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
    // Noch einmal (der Kollege hat die Liste auch offen): nichts zu tun, aber die Antwort nennt den Stand.
    const again = await ok(tick({ cables: [c1], done: true }));
    assert.deepEqual([again.devices, again.cables, again.now.cables.map((c) => [c.id, c.planned, c.plan_done_by])], [[], [], [[c1, false, "tester"]]]);
    const undone = await ok(tick({ devices: [neu], done: false }));
    assert.deepEqual([undone.devices.map((d) => d.id), undone.cables.map((c) => c.id)], [[neu], [c1]]);
    assert.equal((await conn(c1)).planned, true);
    // Was nie geplant war, lässt sich hier nicht „zurück“ planen.
    const never = await ok(tick({ devices: [s.sw], done: false }));
    assert.deepEqual([never.devices, never.cables, never.now.devices.map((d) => d.planned)], [[], [], [false]]);
    assert.equal((await device(s.sw)).planned, false);
    assert.equal((await tick({ devices: [999999], done: true })).status, 404);
    assert.equal((await tick({ devices: [], cables: [], done: true })).status, 400);
    assert.equal((await tick({ cables: [c1] })).status, 400);
    const foreign = await k.json("POST", `/api/customers/${k.fremd}/plan/done`, { cables: [c1], done: true });
    assert.equal(foreign.status, 404);
  });

  test("Haken am Gerät versehentlich weg und wieder hin: Kabel und Geräte auf dem Boden sind wieder, was sie waren", async () => {
    const s = await pair("P2b");
    const neu = await k.addDevice(s.rack, { name: "Neu P2b", type: "switch", position_u: 4, height_u: 1, port_count: 8, planned: true });
    const [ticked, open] = [(await plug(await s.at(s.pf, 1), await s.at(neu, 1))).conn.id, (await plug(await s.at(s.pf, 2), await s.at(neu, 2))).conn.id];
    await ok(tick({ cables: [ticked], done: true }));
    const never = (await plug(await s.at(s.pf, 3), await s.at(neu, 3))).conn.id; // gleich gesteckt, nie geplant
    const state = () => states([neu], [ticked, open, never]);
    const before = await state();
    assert.deepEqual(before.map(([planned]) => planned), [false, false, true, false]);
    const off = await ok(tick({ devices: [neu], done: false }));
    assert.deepEqual(off.cables.map((c) => c.id).sort(), [ticked, never].sort());
    assert.deepEqual((await state()).map(([planned]) => planned), [true, true, true, true]);
    const on = await ok(tick({ devices: [neu], done: true }));
    assert.deepEqual(on.cables.map((c) => c.id).sort(), [ticked, never].sort());
    assert.deepEqual((await state()).slice(1), before.slice(1), "auch wer und wann, und das noch offene bleibt offen");
    // Vor Ort Kabel für Kabel: das erste setzt das Gerät voraus, sagt aber nichts über die übrigen – sie bleiben einzeln abzuhaken.
    await ok(tick({ devices: [neu], done: false }));
    const held = await state();
    const first = await ok(tick({ cables: [ticked], done: true }));
    assert.deepEqual([first.devices.map((d) => d.id), first.cables.map((c) => c.id)], [[neu], [ticked]]);
    assert.deepEqual((await state()).map(([planned, hold]) => [planned, hold]), [[false, false], [false, false], [true, false], [true, false]]);
    const second = await ok(tick({ cables: [never], done: true }));
    assert.deepEqual(second.cables.map((c) => c.id), [never]);
    // Am Gerät steckt inzwischen noch ein Kabel: der erste Haken samt Gerät lässt sich so nicht mehr zurücknehmen, der Reihe nach schon.
    assert.equal((await tick({ undo: first.undo })).status, 409);
    await ok(tick({ undo: second.undo }));
    await ok(tick({ undo: first.undo }));
    assert.deepEqual(await state(), held, "genau der Stand davor");
  });

  test("Haken zurücknehmen (Strg+Z): alles ist genau wie davor, auch wer und wann; geändert, fremd und zweimal geht nicht", async () => {
    const s = await pair("P2c");
    const neu = await k.addDevice(s.rack, { name: "Neu P2c", type: "switch", position_u: 4, height_u: 1, port_count: 8, planned: true });
    const ids = [];
    for (const i of [1, 2]) ids.push((await plug(await s.at(s.pf, i), await s.at(neu, i))).conn.id);
    await ok(k.json("POST", `/api/customers/${k.kunde}/plan/done`, { cables: [ids[0]], done: true }, { "x-user": "anna" }));
    ids.push((await plug(await s.at(s.pf, 3), await s.at(neu, 3))).conn.id); // gleich gesteckt, nie geplant
    const state = () => states([neu], ids);
    // Von einem gewöhnlichen Stand, und noch einmal, während alles nur des Geräts wegen als geplant gilt.
    for (const round of ["eingebaut", "zurückgeplant"]) {
      if (round === "zurückgeplant") await ok(tick({ devices: [neu], done: false }));
      const before = await state();
      const done = await ok(tick({ cables: [ids[1]], done: true }));
      assert.equal((await k.json("POST", `/api/customers/${k.kunde}/plan/done`, { undo: done.undo }, { "x-user": "bert" })).status, 409, "nur wer abgehakt hat");
      k.audits.length = 0;
      const back = await ok(tick({ undo: done.undo }));
      assert.deepEqual(await state(), before, round);
      assert.deepEqual([...new Set(k.audits.map((x) => x.action))], ["planned"]);
      assert.equal(k.audits.length, done.devices.length + done.cables.length, "nur was wieder geplant ist, steht im Verlauf");
      assert.ok(back.cables.some((c) => c.id === ids[1]));
      assert.equal((await tick({ undo: done.undo })).status, 409, "ein zweites Mal ist es nicht mehr der Stand nach dem Haken");
    }
    // Danach das Gerät auf „Nur planen“: das Rückgängig von eben sagt, dass es nicht mehr geht, statt still nichts zu tun.
    const done = await ok(tick({ devices: [neu], done: true }));
    await ok(k.json("PATCH", `/api/devices/${neu}`, { planned: true }));
    const late = await tick({ undo: done.undo });
    assert.equal(late.status, 409);
    assert.match(late.body.error, /inzwischen etwas geändert/);
    assert.equal((await tick({ undo: "kaputt" })).status, 409);
    assert.equal((await tick({ cables: [ids[1]], done: false })).body.undo, undefined);
  });

  test("Umstecken eines Kabels, dessen Gerät zurückgeplant ist: es bleibt geplant, bis es jemand abhakt; Strg+Z stellt genau den alten Stand her", async () => {
    const s = await pair("P2d");
    const neu = await k.addDevice(s.rack, { name: "Neu P2d", type: "switch", position_u: 4, height_u: 1, port_count: 8, planned: true });
    const c = (await plug(await s.at(s.pf, 1), await s.at(s.sw, 1), { planned: true })).conn.id;
    await ok(tick({ cables: [c], done: true }));
    const plugged = await stateOf("connections", c);
    await ok(k.json("PATCH", `/api/devices/${s.sw}`, { planned: true }));
    const held = await stateOf("connections", c);
    assert.deepEqual([held.slice(0, 2), held.slice(2)], [[true, true], plugged.slice(2)]);
    const move = async (from, to) => ok(patch([{ op: "move", id: c, from_port_id: from, to_port_id: to }]));
    // An ein anderes geplantes Gerät: dort hat es noch nie gesteckt.
    const away = await move(await s.at(s.sw, 1), await s.at(neu, 1));
    assert.deepEqual((await stateOf("connections", c)).slice(0, 2), [true, false]);
    await ok(tick({ devices: [neu], done: true }));
    assert.equal((await conn(c)).planned, true, "NEU ist eingebaut, das Kabel muss erst jemand stecken");
    await ok(patch(away.undo));
    assert.deepEqual(await stateOf("connections", c), held, "zurückgenommen: wieder nur seines Geräts wegen geplant");
    // An ein eingebautes: überall stand „geplant“, also bleibt es das, bis es jemand abhakt.
    const real = await move(await s.at(s.sw, 1), await s.at(neu, 2));
    assert.deepEqual(await stateOf("connections", c), [true, false, null, ""]);
    await ok(patch(real.undo));
    assert.deepEqual(await stateOf("connections", c), held);
    await ok(k.json("PATCH", `/api/devices/${s.sw}`, { planned: false }));
    assert.deepEqual(await stateOf("connections", c), plugged, "am alten Platz wieder wie vorher");
  });

  test("Strg+Z nach einem Haken geht nur, solange daran nichts geändert wurde: umgesteckt, umgestellt, dazugekommen, auch von anderen abgehakt", async () => {
    const as = (user, body) => k.json("POST", `/api/customers/${k.kunde}/plan/done`, body, { "x-user": user });
    // Bert hakt am selben neuen Gerät ein zweites Kabel ab: Annas Strg+Z nähme ihm seinen Haken weg.
    const s = await pair("P2e");
    const neu = await k.addDevice(s.rack, { name: "Neu P2e", type: "switch", position_u: 4, height_u: 1, port_count: 8, planned: true });
    const [a, b] = [(await plug(await s.at(s.pf, 1), await s.at(neu, 1))).conn.id, (await plug(await s.at(s.pf, 2), await s.at(neu, 2))).conn.id];
    const anna = await ok(as("anna", { cables: [a], done: true }));
    const bert = await ok(as("bert", { cables: [b], done: true }));
    assert.equal((await as("anna", { undo: anna.undo })).status, 409);
    await ok(as("bert", { undo: bert.undo }));
    // Dazugekommen, dann wieder weg.
    const more = await plug(await s.at(s.pf, 3), await s.at(neu, 3));
    assert.equal((await as("anna", { undo: anna.undo })).status, 409);
    await ok(patch(more.undo));
    // Umgesteckt: das Kabel ist nicht mehr da, wo es abgehakt wurde.
    const away = await ok(patch([{ op: "move", id: a, from_port_id: await s.at(neu, 1), to_port_id: await s.at(neu, 5) }]));
    assert.equal((await as("anna", { undo: anna.undo })).status, 409);
    await ok(patch(away.undo));
    assert.equal((await as("anna", { undo: anna.undo })).status, 200, "alles wieder, wie es nach dem Haken war");
    assert.deepEqual((await states([neu], [a, b])).map(([planned]) => planned), [true, true, true]);
    // Ein offenes Gerät desselben Bodens wird umgestellt.
    const small = (name, x, more2 = {}) => k.json("POST", `/api/racks/${s.rack}/devices`, { name, type: "router", port_count: 2, width_mm: 60, height_mm: 30, depth_mm: 60, shelf_x_mm: x, ...more2 });
    const first = await ok(small("Box1 P2e", 0, { new_shelf: { name: "Boden P2e", position_u: 7 } }));
    const [boden, box1] = [first.shelf.id, first.device.id];
    const box2 = (await ok(small("Box2 P2e", 100, { shelf_id: boden }))).device.id;
    await ok(k.json("PATCH", `/api/devices/${boden}`, { planned: true }));
    const done = await ok(tick({ devices: [box1], done: true }));
    assert.deepEqual((await states([boden, box1, box2], [])).map(([planned, hold]) => [planned, hold]), [[false, false], [false, false], [true, false]]);
    await ok(k.json("PATCH", `/api/devices/${box2}`, { shelf_id: null, position_u: 9 }));
    assert.equal((await tick({ undo: done.undo })).status, 409);
    assert.equal((await device(box2)).planned, true, "eingebaut hat sie noch niemand");
  });

  test("Aus dem Papierkorb zurück: ein Kabel, dessen Gerät nur wegen eines anderen Kabels als eingebaut gilt, muss selbst jemand abhaken", async () => {
    const s = await pair("P2f");
    const [a, b] = [(await plug(await s.at(s.pf, 1), await s.at(s.sw, 1))).conn.id, (await plug(await s.at(s.pf, 2), await s.at(s.sw, 2))).conn.id];
    await ok(k.json("PATCH", `/api/devices/${s.sw}`, { planned: true }));
    const gone = await cut(a);
    await ok(tick({ cables: [b], done: true }));
    await ok(patch(gone.undo));
    assert.deepEqual(await stateOf("connections", a), [true, false, null, ""]);
    await ok(tick({ cables: [a], done: true }));
    assert.equal((await conn(a)).planned, false);
  });

  test("Haken auf einer veralteten Liste: inzwischen umgeplant, dann gilt er nicht für den neuen Platz; Fremdes wird nicht gefunden", async () => {
    const { seatOf } = require("./public/racks-plan");
    const { buildGraph } = require("./public/racks-patch");
    const s = await pair("P2g");
    const neu = await k.addDevice(s.rack, { name: "Neu P2g", type: "switch", position_u: 4, height_u: 1, port_count: 8, planned: true });
    const c = (await plug(await s.at(s.pf, 1), await s.at(neu, 1))).conn.id;
    const out = (await ok(patch([{ op: "connect", port_a_id: await s.at(neu, 5), end: { name: "PC P2g", room: "Büro 1" } }]))).results[0].connection.id;
    // Was die Oberfläche mitschickt, stammt aus ihrem Graphen.
    const list = async () => {
      const g = buildGraph(await ok(k.json("GET", `/api/customers/${k.kunde}/patch`)));
      return { [c]: seatOf(g.conns.get(c)), [out]: seatOf(g.conns.get(out)), [`d${neu}`]: seatOf(g.devices.get(neu)) };
    };
    const old = await list();
    await ok(patch([{ op: "move", id: c, from_port_id: await s.at(neu, 1), to_port_id: await s.at(neu, 2) }]));
    await ok(k.json("PATCH", `/api/connections/${out}`, { end: { name: "Drucker P2g", room: "Büro 1" } }));
    await ok(k.json("PATCH", `/api/devices/${neu}`, { position_u: 5 }));
    for (const [body, seen] of [[{ cables: [c] }, old[c]], [{ cables: [out] }, old[out]], [{ devices: [neu] }, old[`d${neu}`]]]) {
      const r = await tick({ ...body, seen: [seen], done: true });
      assert.deepEqual([r.status, /anders geplant/.test(r.body.error)], [409, true]);
    }
    assert.deepEqual((await states([neu], [c, out])).map(([planned]) => planned), [true, true, true]);
    const now = await list();
    await ok(tick({ cables: [c, out], devices: [neu], done: true, seen: Object.values(now) }));
    assert.deepEqual((await states([neu], [c, out])).map(([planned]) => planned), [false, false, false]);
    assert.equal((await k.json("POST", `/api/customers/${k.fremd}/plan/done`, { cables: [c], done: false })).status, 404);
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
    assert.deepEqual((await ok(tick({ devices: [made.shelf.id], done: true }))).devices.map((d) => d.id).sort(), [made.shelf.id, second.device.id].sort(), "was auf dem Boden stand, steht wieder");
    assert.equal((await device(made.device.id)).planned, true, "der Router war noch nicht eingebaut");
  });

  test("Ein eingebautes Gerät auf einen geplanten Boden stellen oder dort zurückholen: es gilt so lange als geplant, seine Kabel auch", async () => {
    const s = await pair("P3b");
    const { shelf } = await ok(k.json("POST", `/api/racks/${s.rack}/devices`, {
      name: "Platz P3b", type: "other", port_count: 0, width_mm: 50, height_mm: 40, depth_mm: 50, planned: true, new_shelf: { name: "Boden P3b", position_u: 6 },
    }));
    const box = (await ok(k.json("POST", `/api/racks/${s.rack}/devices`, { name: "Box P3b", type: "router", port_count: 4, height_u: 1, position_u: 8, width_mm: 100, height_mm: 40, depth_mm: 100 }))).device.id;
    const c = (await plug(await s.at(s.pf, 1), await s.at(box, 1))).conn.id;
    const both = async () => [(await device(box)).planned, (await conn(c)).planned];
    const onShelf = await ok(k.json("PATCH", `/api/devices/${box}`, { shelf_id: shelf.id, shelf_x_mm: 100, width_mm: 100, height_mm: 40 }));
    assert.deepEqual([onShelf.device.planned, ...(await both())], [true, true, true]);
    // Der Boden steht – die Box muss trotzdem erst jemand daraufstellen.
    await ok(tick({ devices: [shelf.id], done: true }));
    assert.deepEqual(await both(), [true, true]);
    await ok(tick({ devices: [box], done: true }));
    assert.deepEqual(await both(), [false, false]);
    await ok(k.json("PATCH", `/api/devices/${box}`, { shelf_id: null, position_u: 8 }));
    await ok(tick({ devices: [shelf.id], done: false }));
    assert.deepEqual(await both(), [false, false]);
    // Gelöscht, solange der Boden stand; zurückgeholt, als er nur noch geplant war.
    await ok(tick({ devices: [shelf.id], done: true }));
    await ok(k.json("PATCH", `/api/devices/${box}`, { shelf_id: shelf.id, shelf_x_mm: 100 }));
    assert.deepEqual(await both(), [false, false]);
    await k.json("DELETE", `/api/devices/${box}`);
    await ok(tick({ devices: [shelf.id], done: false }));
    await k.restore("devices", box);
    assert.deepEqual(await both(), [true, true]);
    await ok(tick({ devices: [shelf.id], done: true }));
    assert.deepEqual(await both(), [false, false]);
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
    assert.equal((await conn(c)).planned, false, "das Kabel steckte vorher und steckt wieder");
    assert.equal((await ok(k.json("PATCH", `/api/connections/${c}`, { planned: true }))).connection.planned, true);
    const cable = await ok(k.json("PATCH", `/api/connections/${c}`, { planned: false, note: "rot" }));
    assert.deepEqual([cable.connection.planned, cable.connection.note], [false, "rot"]);
    assert.equal((await edit({ plan_note: "x".repeat(81) })).status, 400);
    assert.equal((await ok(edit({ plan_note: "a\u0000b" }))).device.plan_note, "a b", "ein Steuerzeichen wird zum Leerzeichen, kein 500");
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

  test("Gleichzeitig: dasselbe Kabel zweimal getrennt, abhaken von zwei Stellen, umstecken und Gerät zurückplanen – nie 500, nie widersprüchlich", async () => {
    const s = await pair("G1");
    const neu = await k.addDevice(s.rack, { name: "Neu G1", type: "switch", position_u: 4, height_u: 1, port_count: 24, planned: true });
    const [pf, sw, nx] = await Promise.all([s.pf, s.sw, neu].map(async (d) => Promise.all(Array.from({ length: 24 }, (_, i) => s.at(d, i + 1)))));
    // Trennen im Dialog und im Patch-Modus.
    await race(8, async (i) => {
      const c = (await plug(pf[i], sw[i])).conn.id;
      return [k.json("DELETE", `/api/connections/${c}`), patch([{ op: "disconnect", id: c }])];
    });
    // „Ist gesteckt“ im Dialog, Haken in der Planliste, Gerät dabei wieder zurückgeplant.
    const c = (await plug(pf[10], nx[10])).conn.id;
    await race(12, () => [k.json("PATCH", `/api/connections/${c}`, { planned: false }), tick({ devices: [neu], done: true }), tick({ devices: [neu], done: false }), tick({ cables: [c], done: true })]);
    // Umstecken auf ein Gerät, das gerade eingebaut und wieder geplant wird.
    const m = (await plug(pf[11], sw[11])).conn.id;
    let at = sw[11];
    await race(12, async () => {
      at = (await conn(m)).port_b_id;
      return [patch([{ op: "move", id: m, from_port_id: at, to_port_id: at === sw[11] ? nx[11] : sw[11] }]), k.json("PATCH", `/api/devices/${neu}`, { planned: true }), tick({ devices: [neu], done: true })];
    });
    await consistent();
  });

  // Nirgends ein gestecktes Kabel an einem geplanten Gerät oder ein eingebautes Gerät auf einem geplanten Boden, und plan_hold nur, wo noch
  // etwas Geplantes ist, an dem es hängt.
  async function consistent() {
    const wrong = await k.all(`
      SELECT 'Kabel ' || c.id AS what FROM connections c
       WHERE c.plan_hold AND NOT c.planned OR (NOT c.planned OR c.plan_hold) AND (NOT c.planned) = EXISTS (SELECT 1 FROM ports p JOIN devices d ON d.id = p.device_id WHERE p.id IN (c.port_a_id, c.port_b_id) AND d.planned)
      UNION ALL SELECT 'Gerät ' || d.id FROM devices d LEFT JOIN devices s ON s.id = d.shelf_id
       WHERE d.plan_hold AND NOT d.planned OR (NOT d.planned OR d.plan_hold) AND (NOT d.planned) = COALESCE(s.planned, false)`);
    assert.deepEqual(wrong, []);
  }

  test("Gleichzeitig am Fachboden und beim Umstecken: Umbenennen, Einbauen, Löschen und Haken kommen alle durch, der Stand passt", async () => {
    const s = await pair("G3");
    const two = await k.addDevice(s.rack, { name: "Zwei G3", type: "switch", position_u: 4, height_u: 1, port_count: 24, planned: true });
    const one = await k.addDevice(s.rack, { name: "Eins G3", type: "switch", position_u: 5, height_u: 1, port_count: 24, planned: true });
    const made = await ok(k.json("POST", `/api/racks/${s.rack}/devices`, {
      name: "Box G3", type: "router", port_count: 4, width_mm: 60, height_mm: 30, depth_mm: 60, shelf_x_mm: 0, planned: true, new_shelf: { name: "Boden G3", position_u: 7 },
    }));
    const [boden, box] = [made.shelf.id, made.device.id];
    const small = (name, x) => k.json("POST", `/api/racks/${s.rack}/devices`, { name, type: "router", port_count: 2, width_mm: 60, height_mm: 30, depth_mm: 60, shelf_id: boden, shelf_x_mm: x });
    const other = (await ok(small("Zweite G3", 100))).device.id;
    const all = async (work) => {
      const out = await race(8, work);
      assert.deepEqual([...new Set(out.map((r) => r.status))].filter((x) => x > 299 && x !== 404), [], JSON.stringify(out.find((r) => r.status > 299)));
      await consistent();
    };
    // Zwei haken zwei Geräte desselben Bodens ab; der Boden wird dabei zurückgeplant.
    await all(() => [tick({ devices: [box], done: true }), tick({ devices: [other], done: true }), tick({ devices: [boden], done: false })]);
    // Umbenennen und Umstellen im selben Moment: keines überschreibt das andere mit dem Stand von vorher.
    await all(async (i) => {
      const up = (await device(box)).shelf_id ? { shelf_id: null, position_u: 10 } : { shelf_id: boden, shelf_x_mm: 0 };
      const answers = await Promise.all([k.json("PATCH", `/api/devices/${box}`, up), k.json("PATCH", `/api/devices/${box}`, { name: `Box ${i}` }), tick({ devices: [boden], done: i % 2 === 0 })]);
      const now = await device(box);
      assert.deepEqual([now.name, now.shelf_id], [`Box ${i}`, up.shelf_id]);
      return answers;
    });
    // Ein Gerät kommt auf den Boden, während er zurückgeplant wird; danach Boden samt allem löschen und zurückholen.
    await all(async (i) => {
      const [neu, off] = await Promise.all([small(`Neu ${i}`, 200), tick({ devices: [boden], done: i % 2 === 0 })]);
      return [k.json("DELETE", `/api/devices/${neu.body.device.id}`), Promise.resolve(off)];
    });
    // Ein geplantes Kabel wird umgesteckt, während es jemand abhakt.
    const pf = await s.at(s.pf, 20);
    const c = (await plug(pf, await s.at(one, 1), { planned: true })).conn.id;
    await all(async () => {
      const from = (await conn(c)).port_b_id;
      const to = from === (await s.at(one, 1)) ? await s.at(two, 1) : await s.at(one, 1);
      await ok(tick({ devices: [one, two], done: false }));
      await k.pool.query(`UPDATE devices SET planned = true, plan_hold = false WHERE id = ANY($1::int[])`, [[one, two]]);
      await k.pool.query(`UPDATE connections SET planned = true, plan_hold = false WHERE id = $1`, [c]);
      return [patch([{ op: "move", id: c, from_port_id: from, to_port_id: to }]), tick({ cables: [c], done: true })];
    });
  });

  test("Gleichzeitig: Patchfeld samt Strecken zurückholen, während am Gegenstück jemand verbindet und der Kunde nummeriert", async () => {
    const s = await pair("G4");
    const far = await k.addDevice(s.rack, { name: "PF2 G4", type: "patchpanel", position_u: 3, height_u: 1, port_count: 24 });
    const [near, there, sw] = await Promise.all([s.pf, far, s.sw].map(async (d) => Promise.all(Array.from({ length: 24 }, (_, i) => s.at(d, i + 1)))));
    await ok(k.json("PUT", `/api/customers/${k.kunde}/outlets`, { items: near.map((p, i) => ({ port_id: p, peer_port_id: there[i] })) }));
    for (let i = 0; i < 16; i++) await plug(near[i], sw[i], { cable_no: `G4-${i + 1}` });
    await setCounter("G4-101");
    await race(6, async (round) => {
      await k.pool.query(`DELETE FROM connections WHERE port_a_id = ANY($1::int[]) OR port_b_id = ANY($1::int[])`, [there]);
      await k.json("DELETE", `/api/devices/${s.pf}`);
      const back = k.restore("devices", s.pf).then(() => ({ status: 200 }));
      const later = (ms) => new Promise((r) => setTimeout(r, ms)); // das Zurückholen soll schon laufen
      return [back, ...there.slice(18).map((p, i) => later(5 + 3 * round + 6 * i).then(() => k.json("POST", "/api/connections", { port_a_id: p, port_b_id: sw[18 + i] })))];
    });
    assert.equal((await k.all(`SELECT 1 FROM patch_outlets WHERE port_id = ANY($1::int[])`, [near])).length, 24);
    await setCounter(null);
  });

  test("Gleichzeitig: Gerät zurückholen, während jemand an den freien Anschlüssen steckt – nie zwei Kabel an einem Anschluss", async () => {
    const s = await pair("G2");
    await setCounter("G2-1");
    const other = await k.addDevice(s.rack, { name: "Rest G2", type: "switch", position_u: 5, height_u: 1, port_count: 24 });
    const [pf, sw, rest] = await Promise.all([s.pf, s.sw, other].map(async (d) => Promise.all(Array.from({ length: 6 }, (_, i) => s.at(d, i + 1)))));
    for (let i = 0; i < 6; i++) await plug(pf[i], sw[i]);
    await race(8, async () => {
      await k.pool.query(`DELETE FROM connections WHERE port_a_id = ANY($1::int[]) OR port_b_id = ANY($1::int[])`, [rest]);
      await k.json("DELETE", `/api/devices/${s.sw}`);
      const back = k.restore("devices", s.sw).then(() => ({ status: 200 }), (err) => ({ status: err.code === "40P01" ? 500 : 409, body: String(err.message) }));
      return [back, ...pf.slice(0, 4).map((p, i) => patch([{ op: "connect", port_a_id: p, port_b_id: rest[i] }]))];
    });
    const twice = await k.all(`SELECT p.id FROM ports p JOIN connections c ON p.id IN (c.port_a_id, c.port_b_id) GROUP BY p.id HAVING count(*) > 1`);
    assert.deepEqual(twice, []);
    await setCounter(null);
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

  test("Etiketten: den Link gibt es nur, wo die App Etiketten den Kunden auch findet, also für aktive", async () => {
    const central = require("./central-customers");
    await k.pool.query(`UPDATE customers SET central_id = 'zentral-etikett' WHERE id = $1`, [k.kunde]);
    for (const active of [false, true]) {
      await k.pool.query(`UPDATE customers SET active = $2 WHERE id = $1`, [k.kunde, active]);
      const { central_id } = await ok(k.json("GET", `/api/customers/${k.kunde}/patch`));
      assert.deepEqual([central_id, !!(await central.buildDevices(k.pool, "zentral-etikett"))], [active ? "zentral-etikett" : null, active]);
    }
  });

  test("Tausch gegen ein geplantes Gerät: danach ist es eingebaut, Zurücknehmen macht es wieder geplant; ein geplantes tauscht man nicht", async () => {
    const s = await pair("P7");
    const neu = await k.addDevice(s.rack, { name: "Neu P7", type: "switch", position_u: 4, height_u: 1, port_count: 24, planned: true });
    const c = (await plug(await s.at(s.pf, 1), await s.at(s.sw, 1))).conn.id;
    const swap = await ok(k.json("POST", `/api/devices/${s.sw}/swap`, { target: { device_id: neu }, moves: [{ port_id: await s.at(s.sw, 1), to: 1 }] }));
    assert.deepEqual([(await device(neu)).planned, (await conn(c)).planned], [false, false]);
    await ok(k.json("POST", `/api/device-swaps/${swap.swap_id}/undo`, {}));
    assert.deepEqual([(await device(neu)).planned, (await conn(c)).planned, (await conn(c)).port_b_id], [true, false, await s.at(s.sw, 1)]);
    // Neues Gerät auf einen geplanten Boden: der ist damit eingebaut, Zurücknehmen macht auch ihn wieder geplant.
    const { shelf } = await ok(k.json("POST", `/api/racks/${s.rack}/devices`, {
      name: "Platz P7", type: "other", port_count: 0, width_mm: 50, height_mm: 40, depth_mm: 50, planned: true, new_shelf: { name: "Boden P7", position_u: 9 },
    }));
    const onShelf = await ok(k.json("POST", `/api/devices/${s.sw}/swap`, { target: { name: "Klein P7", type: "switch", port_count: 8, shelf_id: shelf.id, shelf_x_mm: 100, width_mm: 100, height_mm: 40 }, moves: [{ port_id: await s.at(s.sw, 1), to: 1 }] }));
    assert.equal((await device(shelf.id)).planned, false);
    await ok(k.json("POST", `/api/device-swaps/${onShelf.swap_id}/undo`, {}));
    assert.deepEqual([(await device(shelf.id)).planned, (await conn(c)).planned], [true, false]);
    // Auf dem Boden stand schon eine Box, der Haken am Boden war versehentlich weg: nach Tausch und Zurücknehmen ist auch das wie zuvor.
    const box = (await ok(k.json("POST", `/api/racks/${s.rack}/devices`, { name: "Box P7", type: "router", port_count: 2, width_mm: 60, height_mm: 30, depth_mm: 60, shelf_id: shelf.id, shelf_x_mm: 300 }))).device.id;
    const cb = (await plug(await s.at(s.pf, 5), await s.at(box, 1))).conn.id;
    await ok(tick({ cables: [cb], done: true }));
    await ok(tick({ devices: [shelf.id], done: false }));
    const before = await states([shelf.id, box], [c, cb]);
    const again = await ok(k.json("POST", `/api/devices/${s.sw}/swap`, { target: { name: "Klein P7", type: "switch", port_count: 8, shelf_id: shelf.id, shelf_x_mm: 100, width_mm: 100, height_mm: 40 }, moves: [{ port_id: await s.at(s.sw, 1), to: 1 }] }));
    assert.deepEqual((await states([shelf.id, box], [cb])).map(([planned, hold]) => [planned, hold]), [[false, false], [true, false], [true, true]], "der Boden steht, die Box muss erst jemand abhaken");
    assert.deepEqual((await ok(k.json("POST", `/api/device-swaps/${again.swap_id}/undo`, {}))).notes, []);
    assert.deepEqual(await states([shelf.id, box], [c, cb]), before);
    // Kam inzwischen etwas auf den Boden, steht er offenbar: er bleibt eingebaut, und die Antwort sagt es.
    const third = await ok(k.json("POST", `/api/devices/${s.sw}/swap`, { target: { name: "Klein P7", type: "switch", port_count: 8, shelf_id: shelf.id, shelf_x_mm: 100, width_mm: 100, height_mm: 40 }, moves: [{ port_id: await s.at(s.sw, 1), to: 1 }] }));
    const late = (await ok(k.json("POST", `/api/racks/${s.rack}/devices`, { name: "Spät P7", type: "router", port_count: 2, width_mm: 60, height_mm: 30, depth_mm: 60, shelf_id: shelf.id, shelf_x_mm: 380 }))).device.id;
    const back = await ok(k.json("POST", `/api/device-swaps/${third.swap_id}/undo`, {}));
    assert.deepEqual(back.notes, ["„Boden P7“ bleibt als eingebaut eingetragen, weil sich daran seit dem Tausch etwas geändert hat"]);
    assert.deepEqual((await states([shelf.id, late, box], [])).map(([planned]) => planned), [false, false, true]);
    await consistent();
    const no = await k.json("POST", `/api/devices/${neu}/swap`, { target: { name: "Z", type: "switch", position_u: 8, height_u: 1 }, moves: [] });
    assert.equal(no.status, 400);
    assert.match(no.body.error, /ist nur geplant und lässt sich nicht tauschen/);
  });

  test("Tausch mit einem Kabel zu einem zurückgeplanten Gerät: am neuen Gerät hat es noch niemand gesteckt; Zurücknehmen stellt es wieder her", async () => {
    const s = await pair("P7a");
    const srv = await k.addDevice(s.rack, { name: "SRV P7a", type: "server", position_u: 8, height_u: 1, port_count: 4 });
    const c = (await plug(await s.at(s.sw, 1), await s.at(srv, 1))).conn.id;
    await ok(k.json("PATCH", `/api/devices/${srv}`, { planned: true }));
    const held = await stateOf("connections", c);
    const swap = async () => (await ok(k.json("POST", `/api/devices/${s.sw}/swap`, { target: { name: "Ersatz P7a", type: "switch", position_u: 5, height_u: 1, port_count: 24 }, moves: [{ port_id: await s.at(s.sw, 1), to: 1 }] }))).swap_id;
    const undo = (id) => ok(k.json("POST", `/api/device-swaps/${id}/undo`, {}));
    const one = await swap();
    assert.deepEqual(await stateOf("connections", c), [true, false, null, ""]);
    await undo(one);
    assert.deepEqual(await stateOf("connections", c), held);
    // Steht das andere Gerät inzwischen wieder, bleibt das Kabel offen, bis es jemand abhakt; ein Haken in der Zwischenzeit bleibt.
    const two = await swap();
    await ok(tick({ devices: [srv], done: false }));
    await ok(k.json("PATCH", `/api/devices/${srv}`, { planned: false }));
    assert.equal((await conn(c)).planned, true);
    await undo(two);
    assert.deepEqual(await stateOf("connections", c), [true, false, null, ""]);
    const three = await swap();
    await ok(tick({ cables: [c], done: true }));
    await undo(three);
    assert.equal((await conn(c)).planned, false);
    await consistent();
  });

  test("Umsteckliste: ein geplantes Kabel ist kein Schritt – außer hinten liegt eine Dose auf; Schrank und Liste zählen gleich", async () => {
    const s = await pair("P7b");
    await ok(k.json("PUT", `/api/customers/${k.kunde}/outlets`, { items: [{ port_id: await s.at(s.pf, 2), label: "7b.2" }] }));
    for (const [nr, planned] of [[1, false], [2, true], [3, true]]) await plug(await s.at(s.pf, nr), await s.at(s.sw, nr), { planned });
    const moves = await Promise.all([1, 2, 3].map(async (nr) => ({ port_id: await s.at(s.pf, nr), to: nr })));
    const { swap_id: id } = await ok(k.json("POST", `/api/devices/${s.pf}/swap`, { plan: true, target: { name: "PF neu P7b", type: "patchpanel", position_u: 6, height_u: 1, port_count: 24 }, moves }));
    const steps = (await ok(k.json("GET", `/api/device-swaps/${id}`))).swap.moves;
    assert.deepEqual(steps.map((m) => [m.to, !!m.planned, m.rear]), [[1, false, ""], [2, false, "Dose 7b.2"], [3, true, ""]]);
    const count = async () => (({ steps: n, steps_done: done }) => [done, n])((await ok(k.json("GET", `/api/racks/${s.rack}`))).swaps.find((x) => x.id === id));
    assert.deepEqual(await count(), [0, 2]);
    await ok(k.json("PATCH", `/api/device-swaps/${id}/steps`, { port_ids: moves.slice(0, 2).map((m) => m.port_id), done: true }));
    assert.deepEqual(await count(), [2, 2]);
    // Das geplante Kabel wird getrennt: am leeren Anschluss gibt es weiter nichts zu tun.
    const third = (await k.one(`SELECT id FROM connections WHERE $1 IN (port_a_id, port_b_id)`, [moves[2].port_id])).id;
    const gone = await cut(third);
    assert.deepEqual(await count(), [2, 2]);
    await ok(patch(gone.undo));
    await ok(k.json("POST", `/api/device-swaps/${id}/finish`, { confirm: true }));
    assert.deepEqual(await count(), [2, 2]);
  });
}
