// Gerät tauschen gegen eine Wegwerf-Datenbank (2026-12-24, rack-swap-routes.js): sofort tauschen, vorbereiten und abschließen,
// Umsteckliste abhaken, zurücknehmen; was mitwandert (Kabel, Dosen, Beschriftung, Reservierung, Inventar, Verknüpfungen,
// Dokumente) und was ablehnt. Läuft nur mit TEST_DB=1.
"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled } = require("./test-db");

if (!enabled) {
  test("Gerät tauschen (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  const { rackDb } = require("./test/rack-db");
  let k;
  const NEW = { name: "SW-NEU", type: "switch", height_u: 1, port_count: 24, sfp_port_count: 4, power_port_count: 1, poe: true };
  const swap = (id, body, headers) => k.json("POST", `/api/devices/${id}/swap`, body, headers);
  const conn = (id) => k.one(`SELECT * FROM connections WHERE id = $1`, [id]);
  const portRow = (id) => k.one(`SELECT * FROM ports WHERE id = $1`, [id]);
  const get = async (id) => (await k.json("GET", `/api/device-swaps/${id}`)).body?.swap;
  // Ein Schrank für sich: Patchfeld, alter Switch, zweiter Switch. Zurück: Kennungen und Hilfen.
  async function setup(name) {
    const rack = await k.addRack(k.kunde, name);
    const pf = await k.addDevice(rack, { name: `PF ${name}`, type: "patchpanel", position_u: 1, height_u: 1, port_count: 24 });
    const sw = await k.addDevice(rack, { name: `SW ${name}`, type: "switch", position_u: 2, height_u: 1, port_count: 24, sfp_port_count: 2, power_port_count: 1, power_source: "USV 1", know_url: "https://know.test/sw" });
    const core = await k.addDevice(rack, { name: `Core ${name}`, type: "switch", position_u: 5, height_u: 1, port_count: 8, sfp_port_count: 2 });
    const c1 = await k.connect(await k.port(pf, 1), await k.port(sw, 1), { vlan: 10, cable_color: "blau", length_cm: 100, note: "Büro" });
    const c7 = await k.connect(await k.port(sw, 7), await k.port(pf, 7));
    const up = await k.connect(await k.port(sw, 25), await k.port(core, 9), { purpose: "uplink" });
    const all = async (over = {}) => {
      const out = [];
      for (const [nr, to] of Object.entries({ 1: 1, 7: 7, 25: 25, ...over })) if (to !== undefined) out.push({ port_id: await k.port(sw, Number(nr)), to });
      return out;
    };
    return { rack, pf, sw, core, c1, c7, up, all, target: { ...NEW, name: `Neu ${name}`, position_u: 2 } };
  }

  before(async () => {
    k = await rackDb();
  });
  after(() => k && k.close());

  test("Sofort tauschen: Kabel samt Angaben, Beschriftung, Reservierung, Stromquelle und Anleitung wandern mit; altes Gerät im Papierkorb", async () => {
    const f = await setup("A");
    const [p1, p7, p9, p10] = await Promise.all([1, 7, 9, 10].map((n) => k.port(f.sw, n)));
    await k.json("PATCH", `/api/ports/${p7}`, { label: "Drucker" });
    await k.json("PUT", `/api/devices/${f.sw}/port-marks`, { port_ids: [p9], mark: "reserviert", note: "Kamera" });
    await k.json("PUT", `/api/devices/${f.sw}/port-marks`, { port_ids: [p10], mark: "defekt", note: "tot" });
    k.audits.length = 0;
    const r = await swap(f.sw, { target: f.target, moves: [...(await f.all({ 7: 8 })), { port_id: p9, to: 9 }] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.deepEqual([r.body.moved, r.body.texts, r.body.dropped], [3, 1, 0]);
    const neu = await k.one(`SELECT * FROM devices WHERE id = $1`, [r.body.device_id]);
    assert.deepEqual([neu.name, neu.position_u, neu.power_source, neu.know_url, neu.poe], ["Neu A", 2, "USV 1", "https://know.test/sw", true]);
    assert.equal(await k.one(`SELECT id FROM devices WHERE id = $1`, [f.sw]), undefined);
    const c = await conn(f.c1);
    assert.deepEqual([c.port_b_id, c.vlan, c.cable_color, c.length_cm, c.note], [await k.port(neu.id, 1), 10, "blau", 100, "Büro"]);
    assert.equal((await conn(f.c7)).port_a_id, await k.port(neu.id, 8), "Port 7 → 8 wie zugeordnet");
    assert.equal((await conn(f.up)).port_a_id, await k.port(neu.id, 25));
    assert.equal((await portRow(await k.port(neu.id, 8))).label, "Drucker");
    assert.deepEqual([(await portRow(await k.port(neu.id, 9))).mark, (await portRow(await k.port(neu.id, 9))).mark_note], ["reserviert", "Kamera"]);
    assert.equal((await portRow(await k.port(neu.id, 10))).mark, "", "ein defekter Anschluss bleibt am alten Gerät");
    const bin = await k.one(`SELECT payload ->> 'displayName' AS name, payload -> 'children' -> 'connections' AS conns FROM record_trash WHERE table_name = 'devices' AND record_id = $1`, [f.sw]);
    assert.equal(bin.name, "SW A (A, getauscht gegen Neu A)");
    assert.deepEqual(bin.conns, [], "kein Kabel ging mit in den Papierkorb");
    assert.deepEqual(k.audits.map((a) => [a.entityName, a.action, a.detail]), [
      ["SW A", "swapped", "gegen „Neu A“ · 3 Anschlüsse übernommen · Schrank A"],
      ["Neu A", "created", "Im Tausch gegen „SW A“ · Schrank A"],
    ]);
    // In der Schrankantwort steht der Tausch, er lässt sich zurücknehmen; die Umsteckliste nennt alten und neuen Anschluss.
    const swaps = (await k.json("GET", `/api/racks/${f.rack}`)).body.swaps;
    assert.deepEqual(swaps.map((s) => [s.id, s.status, s.device_id, s.steps, s.steps_done, s.can_undo]), [[r.body.swap_id, "fertig", neu.id, 3, 0, true]]);
    const list = await get(r.body.swap_id);
    assert.deepEqual(list.moves.map((m) => [m.from, m.dest, m.peer, m.facts]), [
      ["Port 1", "Port 1", "PF A, Port 1", "Blau · VLAN 10 · 1 m · Büro"], ["Port 7", "Port 8", "PF A, Port 7", ""], ["SFP 1", "SFP 1", "Core A, SFP 1", "Uplink"],
    ]);
    assert.deepEqual([list.old_name, list.new_name, list.rack_name, list.moves[0].port_id], ["SW A", "Neu A", "A", p1]);
  });

  test("Zurücknehmen: altes Gerät mit allen Kabeln und Angaben wieder da, das neue im Papierkorb; danach geht es nicht noch einmal", async () => {
    const f = await setup("B");
    const p7 = await k.port(f.sw, 7);
    await k.json("PATCH", `/api/ports/${p7}`, { label: "Drucker" });
    // Ein Kabel wird nicht übernommen und geht mit in den Papierkorb.
    const r = await swap(f.sw, { target: f.target, moves: await f.all({ 25: null }) });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.dropped, 1);
    assert.equal(await conn(f.up), undefined);
    const back = await k.json("POST", `/api/device-swaps/${r.body.swap_id}/undo`);
    assert.equal(back.status, 200, JSON.stringify(back.body));
    assert.deepEqual(back.body, { device_id: f.sw, notes: [] });
    assert.equal((await conn(f.c1)).port_b_id, await k.port(f.sw, 1));
    assert.equal((await conn(f.c7)).port_a_id, p7);
    assert.equal((await conn(f.up)).port_a_id, await k.port(f.sw, 25), "auch das nicht übernommene Kabel steckt wieder");
    assert.equal((await portRow(p7)).label, "Drucker");
    assert.equal(await k.one(`SELECT id FROM devices WHERE id = $1`, [r.body.device_id]), undefined);
    assert.ok(await k.one(`SELECT id FROM record_trash WHERE table_name = 'devices' AND record_id = $1`, [r.body.device_id]));
    assert.equal(await k.one(`SELECT id FROM record_trash WHERE table_name = 'devices' AND record_id = $1`, [f.sw]), undefined);
    assert.deepEqual([k.audits.at(-1).entityName, k.audits.at(-1).action, k.audits.at(-1).detail], ["SW B", "restored", "Tausch gegen „Neu B“ zurückgenommen · Schrank B"]);
    assert.equal((await k.json("POST", `/api/device-swaps/${r.body.swap_id}/undo`)).status, 404);
    assert.deepEqual((await k.json("GET", `/api/racks/${f.rack}`)).body.swaps, []);
  });

  test("Zurücknehmen lehnt ab, wenn am neuen Gerät etwas dazukam; ein inzwischen getrenntes Kabel bleibt weg und wird genannt", async () => {
    const f = await setup("C");
    const r = await swap(f.sw, { target: f.target, moves: await f.all() });
    const extra = await k.connect(await k.port(r.body.device_id, 12), await k.port(f.pf, 12));
    const no = await k.json("POST", `/api/device-swaps/${r.body.swap_id}/undo`);
    assert.equal(no.status, 409);
    assert.match(no.body.error, /dazugekommen: Port 12\./);
    await k.json("DELETE", `/api/connections/${extra}`);
    await k.json("DELETE", `/api/connections/${f.c7}`);
    const ok = await k.json("POST", `/api/device-swaps/${r.body.swap_id}/undo`);
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.notes.length, 1);
    assert.equal((await conn(f.c1)).port_b_id, await k.port(f.sw, 1));
  });

  test("Prüfungen: fehlendes Kabel in der Zuordnung, doppelte und falsche Ziele, Strom an Daten, fremdes Gerät – nichts wird geschrieben", async () => {
    const f = await setup("D");
    const moves = await f.all();
    const count = async () => (await k.one(`SELECT (SELECT count(*) FROM devices)::int AS d, (SELECT count(*) FROM record_trash)::int AS t, (SELECT count(*) FROM device_swaps)::int AS s`));
    const before0 = await count();
    const missing = await swap(f.sw, { target: f.target, moves: moves.slice(0, 2) });
    assert.equal(missing.status, 409);
    assert.equal(missing.body.outdated, true);
    assert.match(missing.body.error, /SFP 1 hat noch keinen Platz/);
    const twice = moves.map((m) => ({ ...m, to: m.to === 7 ? 1 : m.to }));
    assert.match((await swap(f.sw, { target: f.target, moves: twice })).body.error, /Doppelt vergeben/);
    const nowhere = moves.map((m) => ({ ...m, to: m.to === 7 ? 500 : m.to }));
    assert.equal((await swap(f.sw, { target: f.target, moves: nowhere })).status, 409);
    const power = moves.map((m) => ({ ...m, to: m.to === 7 ? 29 : m.to }));
    assert.match((await swap(f.sw, { target: f.target, moves: power })).body.error, /Strom lässt sich nur mit Strom/);
    assert.equal((await swap(f.sw, { target: f.target })).status, 400);
    assert.equal((await swap(f.sw, { target: { ...f.target, name: "" }, moves })).status, 400);
    assert.equal((await swap(f.sw, { target: { ...f.target, position_u: 5 }, moves })).status, 409, "HE 5 gehört dem Core");
    assert.equal((await swap(999999, { target: f.target, moves })).status, 404);
    const [dev0] = await k.all(`SELECT id FROM devices WHERE rack_id <> $1 ORDER BY id LIMIT 1`, [f.rack]);
    assert.equal((await swap(f.sw, { target: { device_id: dev0.id }, moves })).status, 400, "das neue Gerät steckt in einem anderen Schrank");
    assert.deepEqual(await count(), before0);
  });

  test("Vorbereiten: die Doku bleibt, die Liste lässt sich abhaken, neu zuordnen (Haken bleiben) und abschließen", async () => {
    const f = await setup("E");
    const plan = await swap(f.sw, { target: f.target, moves: await f.all(), plan: true });
    assert.equal(plan.status, 201, JSON.stringify(plan.body));
    const id = plan.body.swap_id;
    assert.equal(k.audits.at(-1).detail, "Tausch gegen „Neu E“ vorbereitet (3 Schritte) · Schrank E");
    assert.ok(await k.one(`SELECT id FROM devices WHERE id = $1`, [f.sw]), "das alte Gerät steht noch");
    assert.deepEqual((await k.json("GET", `/api/racks/${f.rack}`)).body.swaps.map((s) => [s.status, s.device_id, s.steps_done, s.can_undo]), [["geplant", f.sw, 0, false]]);
    const [p1, p7] = [await k.port(f.sw, 1), await k.port(f.sw, 7)];
    const tick = await k.json("PATCH", `/api/device-swaps/${id}/steps`, { port_ids: [p1, p7], done: true }, { "x-user": "anna" });
    assert.deepEqual(tick.body.moves.map((m) => m.done_by || ""), ["anna", "anna", ""]);
    const off = await k.json("PATCH", `/api/device-swaps/${id}/steps`, { port_ids: [p7], done: false });
    assert.deepEqual(off.body.moves.map((m) => !!m.done_at), [true, false, false]);
    assert.equal((await k.json("PATCH", `/api/device-swaps/${id}/steps`, { port_ids: [], done: true })).status, 400);
    // Neu zuordnen: derselbe Eintrag, der Haken an Port 1 bleibt, weil sein Ziel gleich ist.
    const again = await swap(f.sw, { target: f.target, moves: await f.all({ 7: 9 }), plan: true });
    assert.deepEqual([again.status, again.body.swap_id], [200, id]);
    assert.deepEqual((await get(id)).moves.map((m) => [m.to, m.done_by || ""]), [[1, "anna"], [9, ""], [25, ""]]);
    const fin = await k.json("POST", `/api/device-swaps/${id}/finish`);
    assert.equal(fin.status, 200, JSON.stringify(fin.body));
    assert.equal(fin.body.swap_id, id);
    assert.equal((await conn(f.c7)).port_a_id, await k.port(fin.body.device_id, 9));
    const after1 = await get(id);
    assert.deepEqual([after1.status, after1.device_id, after1.moves[0].done_by, after1.can_undo], ["fertig", fin.body.device_id, "anna", true]);
    assert.equal((await k.json("POST", `/api/device-swaps/${id}/finish`)).status, 404);
    assert.equal((await k.json("POST", `/api/device-swaps/${id}/undo`)).status, 200);
  });

  test("Vorbereitet und dann kommt ein Kabel dazu: der Abschluss nennt es, statt es zu verlieren; verwerfen räumt die Vorbereitung weg", async () => {
    const f = await setup("F");
    const id = (await swap(f.sw, { target: f.target, moves: await f.all(), plan: true })).body.swap_id;
    await k.connect(await k.port(f.sw, 3), await k.port(f.pf, 3));
    const no = await k.json("POST", `/api/device-swaps/${id}/finish`);
    assert.equal(no.status, 409);
    assert.match(no.body.error, /Port 3 hat noch keinen Platz/);
    assert.equal((await get(id)).status, "geplant");
    assert.equal((await k.json("DELETE", `/api/device-swaps/${id}`)).status, 204);
    assert.equal((await k.json("GET", `/api/device-swaps/${id}`)).status, 404);
    assert.equal(k.audits.at(-1).detail, "Vorbereiteter Tausch gegen „Neu F“ verworfen · Schrank F");
    // Wird das alte Gerät gelöscht, verschwindet die Vorbereitung mit.
    const id2 = (await swap(f.sw, { target: f.target, moves: [...(await f.all()), { port_id: await k.port(f.sw, 3), to: 3 }], plan: true })).body.swap_id;
    await k.json("DELETE", `/api/devices/${f.sw}`);
    assert.equal((await k.json("GET", `/api/device-swaps/${id2}`)).status, 404);
  });

  test("Neues Gerät steckt schon im Schrank: Kabel wandern auf freie Anschlüsse, seine eigenen bleiben, das Kabel dazwischen entfällt; zurück stellt beides her", async () => {
    const f = await setup("G");
    const neu = await k.addDevice(f.rack, { name: "Parallel", type: "switch", position_u: 8, height_u: 1, port_count: 24, sfp_port_count: 2 });
    const own = await k.connect(await k.port(neu, 5), await k.port(f.pf, 5));
    const between = await k.connect(await k.port(f.sw, 24), await k.port(neu, 24));
    await k.json("PATCH", `/api/ports/${await k.port(f.sw, 7)}`, { label: "Drucker" });
    const moves = await f.all({ 1: 2, 7: 3, 24: null });
    assert.match((await swap(f.sw, { target: { device_id: neu }, moves: await f.all({ 1: 5, 7: 3, 24: null }) })).body.error, /schon belegt/);
    const r = await swap(f.sw, { target: { device_id: neu }, moves });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.device_id, neu);
    assert.equal((await conn(f.c1)).port_b_id, await k.port(neu, 2));
    assert.equal((await conn(own)).port_a_id, await k.port(neu, 5));
    assert.equal(await conn(between), undefined);
    assert.equal((await portRow(await k.port(neu, 3))).label, "Drucker");
    const back = await k.json("POST", `/api/device-swaps/${r.body.swap_id}/undo`);
    assert.equal(back.status, 200, JSON.stringify(back.body));
    assert.ok(await k.one(`SELECT id FROM devices WHERE id = $1`, [neu]), "das neue Gerät gab es schon vorher, es bleibt");
    assert.equal((await portRow(await k.port(neu, 3))).label, "");
    assert.equal((await conn(f.c1)).port_b_id, await k.port(f.sw, 1));
    assert.ok(await conn(between), "auch das Kabel zwischen beiden ist wieder da");
  });

  test("Patchfeld: Dosen und beide Enden einer Strecke wandern mit und kommen zurück", async () => {
    const f = await setup("H");
    const pf2 = await k.addDevice(f.rack, { name: "PF2 H", type: "patchpanel", position_u: 9, height_u: 1, port_count: 12 });
    const [a1, a2, b1] = [await k.port(f.pf, 1), await k.port(f.pf, 2), await k.port(pf2, 1)];
    assert.equal((await k.json("PUT", `/api/customers/${k.kunde}/outlets`, { items: [{ port_id: a1, label: "2.01", room: "Büro" }, { port_id: a2, peer_port_id: b1 }] })).status, 200);
    const target = { name: "PF neu", type: "patchpanel", position_u: 1, height_u: 1, port_count: 48 };
    const moves = [{ port_id: a1, to: 11 }, { port_id: a2, to: 12 }, { port_id: await k.port(f.pf, 7), to: 7 }];
    // Ein Switch nimmt keine Dose auf.
    assert.match((await swap(f.pf, { target: { ...target, type: "switch" }, moves })).body.error, /braucht wieder ein Patchfeld/);
    const r = await swap(f.pf, { target, moves });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const [n11, n12] = [await k.port(r.body.device_id, 11), await k.port(r.body.device_id, 12)];
    const rear = () => k.all(`SELECT port_id, label, peer_port_id FROM patch_outlets WHERE port_id = ANY($1::int[]) OR peer_port_id = ANY($1::int[]) ORDER BY label DESC, id`, [[a1, a2, b1, n11, n12]]);
    assert.deepEqual(await rear(), [{ port_id: n11, label: "2.01", peer_port_id: null }, { port_id: n12, label: "", peer_port_id: b1 }, { port_id: b1, label: "", peer_port_id: n12 }]);
    assert.equal((await k.json("POST", `/api/device-swaps/${r.body.swap_id}/undo`)).status, 200);
    assert.deepEqual(await rear(), [{ port_id: a1, label: "2.01", peer_port_id: null }, { port_id: a2, label: "", peer_port_id: b1 }, { port_id: b1, label: "", peer_port_id: a2 }]);
  });

  test("Inventareintrag, Verknüpfungen und Dokumente: gehören danach zum neuen Gerät und kommen beim Zurücknehmen wieder", async () => {
    const f = await setup("I");
    const inv = (await k.one(`INSERT INTO general_devices (customer_id, name, linked_device_id) VALUES ($1, 'SW I (Inventar)', $2) RETURNING id`, [k.kunde, String(f.sw)])).id;
    const doc = (await k.one(`INSERT INTO documents (customer_id, title) VALUES ($1, 'Konfiguration') RETURNING id`, [k.kunde])).id;
    await k.pool.query(`INSERT INTO document_links (document_id, entity_type, entity_id) VALUES ($1, 'device', $2)`, [doc, f.sw]);
    await k.pool.query(`INSERT INTO relations (customer_id, a_type, a_id, b_type, b_id, label) VALUES ($1, 'device', $2, 'general_device', $3, 'gehört zu')`, [k.kunde, f.sw, inv]);
    const linked = async () => [
      (await k.one(`SELECT linked_device_id FROM general_devices WHERE id = $1`, [inv])).linked_device_id,
      (await k.one(`SELECT entity_id FROM document_links WHERE document_id = $1`, [doc])).entity_id,
      (await k.one(`SELECT a_id FROM relations WHERE b_type = 'general_device' AND b_id = $1`, [inv])).a_id,
    ];
    const r = await swap(f.sw, { target: f.target, moves: await f.all(), keep_inventory: true });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.deepEqual(await linked(), [String(r.body.device_id), r.body.device_id, r.body.device_id]);
    assert.equal((await k.json("POST", `/api/device-swaps/${r.body.swap_id}/undo`)).status, 200);
    assert.deepEqual(await linked(), [String(f.sw), f.sw, f.sw]);
  });

  test("Neues Gerät aus dem Inventar: es bekommt die Verknüpfung, der alte Eintrag bleibt beim alten Gerät", async () => {
    const f = await setup("J");
    const oldInv = (await k.one(`INSERT INTO general_devices (customer_id, name, linked_device_id) VALUES ($1, 'alt', $2) RETURNING id`, [k.kunde, String(f.sw)])).id;
    const newInv = (await k.one(`INSERT INTO general_devices (customer_id, name) VALUES ($1, 'neu') RETURNING id`, [k.kunde])).id;
    const r = await swap(f.sw, { target: { ...f.target, general_device_id: newInv }, moves: await f.all(), keep_inventory: true });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const link = async (id) => (await k.one(`SELECT linked_device_id FROM general_devices WHERE id = $1`, [id])).linked_device_id;
    assert.deepEqual([await link(newInv), await link(oldInv)], [String(r.body.device_id), String(f.sw)]);
  });

  test("Inventar erst nach der Vorbereitung verknüpft: es kommt trotzdem mit; ausdrücklich abgewählt bleibt es beim alten Gerät", async () => {
    for (const [name, keep, moves] of [["P", undefined, true], ["Q", false, false]]) {
      const f = await setup(name);
      const plan = await swap(f.sw, { target: f.target, moves: await f.all(), plan: true, keep_inventory: keep });
      assert.equal(plan.status, 201, JSON.stringify(plan.body));
      const inv = (await k.one(`INSERT INTO general_devices (customer_id, name, linked_device_id) VALUES ($1, $2, $3) RETURNING id`, [k.kunde, `Inventar ${name}`, String(f.sw)])).id;
      const r = await k.json("POST", `/api/device-swaps/${plan.body.swap_id}/finish`);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal((await k.one(`SELECT linked_device_id FROM general_devices WHERE id = $1`, [inv])).linked_device_id, String(moves ? r.body.device_id : f.sw), name);
    }
  });

  test("Größeres Gerät, Tischgerät auf Fachboden: Platz des alten zählt als frei, fremder nicht", async () => {
    const f = await setup("K");
    const big = await swap(f.sw, { target: { ...f.target, height_u: 2 }, moves: await f.all() });
    assert.equal(big.status, 201, JSON.stringify(big.body));
    const tooBig = await swap(big.body.device_id, { target: { ...f.target, name: "Riese", height_u: 5 }, moves: [] });
    assert.equal(tooBig.status, 409);
    assert.match(tooBig.body.error, /überschneidet sich mit „Core K“/);
    // Fachboden selbst lässt sich nicht tauschen.
    const shelf = await k.addDevice(f.rack, { name: "Boden", type: "other", position_u: 10, height_u: 1, library_model: "generic-fachboden-1u-400" });
    assert.equal((await swap(shelf, { target: f.target, moves: [] })).status, 400);
    const box = await k.addDevice(f.rack, { name: "Box alt", type: "router", shelf_id: shelf, width_mm: 250, height_mm: 40, port_count: 5 });
    const r = await swap(box, { target: { name: "Box neu", type: "router", shelf_id: shelf, shelf_x_mm: 0, width_mm: 260, height_mm: 40, port_count: 5 }, moves: [] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal((await k.json("POST", `/api/device-swaps/${r.body.swap_id}/undo`)).status, 200);
    assert.equal((await k.one(`SELECT shelf_id FROM devices WHERE id = $1`, [box])).shelf_id, shelf);
  });

  test("Zieht das alte Gerät bis zum Abschluss um, kommt das neue an seinen jetzigen Platz; ein eigens gewählter Platz bleibt", async () => {
    const f = await setup("O");
    const id = (await swap(f.sw, { target: f.target, moves: await f.all(), plan: true })).body.swap_id;
    assert.equal((await k.json("PATCH", `/api/devices/${f.sw}`, { name: "SW O", position_u: 11 })).status, 200);
    const fin = await k.json("POST", `/api/device-swaps/${id}/finish`);
    assert.equal(fin.status, 200, JSON.stringify(fin.body));
    assert.equal((await k.one(`SELECT position_u FROM devices WHERE id = $1`, [fin.body.device_id])).position_u, 11);
    const g = await setup("P");
    const id2 = (await swap(g.sw, { target: { ...g.target, position_u: 9 }, moves: await g.all(), plan: true })).body.swap_id;
    await k.json("PATCH", `/api/devices/${g.sw}`, { name: "SW P", position_u: 11 });
    const fin2 = await k.json("POST", `/api/device-swaps/${id2}/finish`);
    assert.equal((await k.one(`SELECT position_u FROM devices WHERE id = $1`, [fin2.body.device_id])).position_u, 9);
  });

  test("Papierkorb: das alte Gerät allein wiederherstellen geht nicht, die Meldung zeigt den Weg über den Tausch", async () => {
    const f = await setup("Q");
    await swap(f.sw, { target: f.target, moves: await f.all() });
    const { id } = await k.one(`SELECT id FROM record_trash WHERE table_name = 'devices' AND record_id = $1`, [f.sw]);
    const client = await k.pool.connect();
    try {
      await client.query("BEGIN");
      await assert.rejects(k.trash.restoreFromTrash(client, id), /wurde gegen „Neu Q“ getauscht\..*„Tausch zurücknehmen“/);
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });

  test("Ohne Löschrecht: vorbereiten und abhaken geht, tauschen, abschließen und zurücknehmen nicht", async () => {
    const f = await setup("M");
    const no = { "x-no-delete": "1" };
    const body = { target: f.target, moves: await f.all() };
    assert.equal((await swap(f.sw, body, no)).status, 403);
    const plan = await swap(f.sw, { ...body, plan: true }, no);
    assert.equal(plan.status, 201);
    const id = plan.body.swap_id;
    assert.equal((await k.json("PATCH", `/api/device-swaps/${id}/steps`, { port_ids: [body.moves[0].port_id], done: true }, no)).status, 200);
    assert.equal((await k.json("POST", `/api/device-swaps/${id}/finish`, {}, no)).status, 403);
    assert.equal((await k.json("POST", `/api/device-swaps/${id}/finish`, {})).status, 200);
    assert.equal((await k.json("POST", `/api/device-swaps/${id}/undo`, {}, no)).status, 403);
  });

  test("Behält das neue Gerät den Namen, nennen Verlauf und Umsteckliste sein Modell", async () => {
    const f = await setup("N");
    const r = await swap(f.sw, { target: { ...f.target, name: "SW N", library_model: "generic-switch-24" }, moves: await f.all({ 25: null }) });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const list = await get(r.body.swap_id);
    assert.equal(list.old_name, "SW N");
    assert.notEqual(list.new_name, "SW N");
    assert.ok(k.audits.at(-1).detail.startsWith(`gegen „${list.new_name}“ · 2 Anschlüsse übernommen · 1 Kabel oder Dose im Papierkorb`), k.audits.at(-1).detail);
    assert.equal(k.audits.filter((a) => a.action === "created" && a.entityName === "SW N" && /Im Tausch/.test(a.detail)).length, 0, "gleicher Name: ein Eintrag genügt");
  });

  test("Zwei Leute tauschen zugleich: einer gewinnt, der andere bekommt eine Meldung, nichts ist doppelt", async () => {
    const f = await setup("L");
    const body = { target: f.target, moves: await f.all() };
    const both = await Promise.all([swap(f.sw, body), swap(f.sw, body)]);
    assert.deepEqual(both.map((r) => r.status).sort(), [201, 409], JSON.stringify(both.map((r) => r.body)));
    assert.equal((await k.all(`SELECT id FROM devices WHERE rack_id = $1 AND name = 'Neu L'`, [f.rack])).length, 1);
  });
}
