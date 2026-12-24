// Kabel direkt zu einem Gerät außerhalb des Schranks gegen eine Wegwerf-Datenbank (2026-12-24, Migration
// 202612241500_kabel_geraet_ausserhalb.sql): stecken, ändern, umstecken, trennen, Rückgängig, Papierkorb, Zusammenführen.
// Läuft nur mit TEST_DB=1.
"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled } = require("./test-db");

if (!enabled) {
  test("Gerät außerhalb (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  const { rackDb } = require("./test/rack-db");
  const trash = require("./trash");
  const deviceMerge = require("./device-merge");
  const SESSION = "sitzung-aussen-1";
  let k;
  const f = {};
  const patch = (ops, more = {}, headers) => k.json("POST", `/api/customers/${k.kunde}/patch`, { ops, session: SESSION, ...more }, headers);
  const plug = async (nr, end, more = {}) => {
    const r = await patch([{ op: "connect", port_a_id: await k.port(f.sw, nr), end, ...more }]);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body;
  };
  const conn = (id) => k.one(`SELECT * FROM connections WHERE id = $1`, [id]);
  const last = () => k.audits[k.audits.length - 1];
  const device = async (customer, name) => (await k.one(`INSERT INTO general_devices (customer_id, name) VALUES ($1, $2) RETURNING id`, [customer, name])).id;

  before(async () => {
    k = await rackDb();
    f.rack = await k.addRack(k.kunde, "Verteiler");
    f.pf = await k.addDevice(f.rack, { name: "PF1", type: "patchpanel", position_u: 1, height_u: 1, port_count: 24 });
    f.sw = await k.addDevice(f.rack, { name: "SW1", type: "switch", position_u: 2, height_u: 1, port_count: 24, sfp_port_count: 2 });
    f.pc = await device(k.kunde, "PC Empfang");
    f.fremd = await device(k.fremd, "Fremder PC");
  });
  after(() => k && k.close());

  test("stecken: aus dem Inventar oder mit Namen, alle Angaben, Verlauf; der Anschluss ist danach belegt", async () => {
    const { results, undo } = await plug(7, { device_id: f.pc, room: "Büro 2" }, { vlan: 10, cable_color: "blau", cable_type: "Cat6a", length_cm: 1500, note: "Tisch links" });
    const c = await conn(results[0].connection.id);
    assert.deepEqual([c.port_b_id, c.end_device_id, c.end_name, c.end_room, c.vlan, c.cable_color, c.length_cm], [null, f.pc, "PC Empfang", "Büro 2", 10, "blau", 1500]);
    assert.deepEqual([last().entityName, last().detail, last().action], ["SW1 Port 7 ↔ PC Empfang (Büro 2)", "Schrank Verteiler", "created"]);
    const again = await patch([{ op: "connect", port_a_id: await k.port(f.sw, 7), port_b_id: await k.port(f.pf, 7) }]);
    assert.equal(again.status, 409);
    assert.match(again.body.error, /schon belegt \(→ PC Empfang \(Büro 2\)\)/);
    // Rückgängig nimmt es wieder weg, auch ohne Löschrecht.
    const back = await patch(undo, {}, { "x-no-delete": "1" });
    assert.equal(back.status, 200, JSON.stringify(back.body));
    assert.equal(await conn(c.id), undefined);
    await plug(8, { name: "Drucker Flur" });
  });

  test("ablehnen: weder Gerät noch Name, fremdes oder unbekanntes Gerät, belegter und defekter Anschluss", async () => {
    const at = await k.port(f.sw, 9);
    assert.equal((await patch([{ op: "connect", port_a_id: at, end: { name: " " } }])).status, 400);
    assert.equal((await patch([{ op: "connect", port_a_id: at, end: { device_id: f.fremd } }])).status, 404);
    assert.equal((await patch([{ op: "connect", port_a_id: at, end: { device_id: 999999 } }])).status, 404);
    assert.equal((await patch([{ op: "connect", port_a_id: await k.port(f.sw, 8), end: { name: "X" } }])).status, 409);
    await k.json("PUT", `/api/devices/${f.sw}/port-marks`, { port_ids: [at], mark: "defekt" });
    assert.equal((await patch([{ op: "connect", port_a_id: at, end: { name: "X" } }])).status, 409);
    await k.json("PUT", `/api/devices/${f.sw}/port-marks`, { port_ids: [at], mark: "reserviert", note: "Kamera" });
    assert.equal((await patch([{ op: "connect", port_a_id: at, end: { name: "X" } }])).body.needs_confirm, true);
    const ok = await patch([{ op: "connect", port_a_id: at, end: { name: "Kamera" }, reserved: [at] }]);
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal((await k.one(`SELECT mark FROM ports WHERE id = $1`, [at])).mark, "");
  });

  test("überall sichtbar: Schrank, Patchdaten, Kabelliste des Kunden, Patchliste – mit dem heutigen Namen aus dem Inventar", async () => {
    const id = (await plug(10, { device_id: f.pc, room: "Büro 2" })).results[0].connection.id;
    await k.db.pool.query(`UPDATE general_devices SET name = 'PC Empfang neu' WHERE id = $1`, [f.pc]);
    const lists = [
      (await k.json("GET", `/api/racks/${f.rack}`)).body.connections, (await k.json("GET", `/api/customers/${k.kunde}/patch`)).body.connections,
      (await k.json("GET", `/api/customers/${k.kunde}/connections`)).body.connections,
    ];
    for (const list of lists) {
      const c = list.find((x) => x.id === id);
      assert.deepEqual([c.end_name, c.end_room, c.end_device_id, c.port_b_id], ["PC Empfang neu", "Büro 2", f.pc, null]);
    }
    const row = (await k.json("GET", `/api/devices/${f.sw}/patchlist`)).body.ports.find((p) => p.nr === 10);
    assert.deepEqual([row.peer, row.purpose], [{ outside: true, device: "PC Empfang neu", room: "Büro 2" }, "daten"]);
    await k.db.pool.query(`UPDATE general_devices SET name = 'PC Empfang' WHERE id = $1`, [f.pc]);
  });

  test("ändern und umstecken: Ziel, Raum und VLAN im Dialog, das Schrankende auf einen anderen Anschluss; Kabel zwischen Anschlüssen bleiben unberührt", async () => {
    const { results } = await plug(11, { name: "PC 11" });
    const { id } = results[0].connection;
    const r = await k.json("PATCH", `/api/connections/${id}`, { vlan: 20, end: { device_id: f.pc, room: "Lager" } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual([r.body.connection.end_device_id, r.body.connection.end_name, r.body.connection.end_room, r.body.connection.vlan], [f.pc, "PC Empfang", "Lager", 20]);
    assert.match(last().detail, /^Geändert: VLAN, Gerät, Raum\/Ort/);
    assert.equal((await k.json("PATCH", `/api/connections/${id}`, { end: { device_id: f.fremd } })).status, 404);
    assert.equal((await k.json("PATCH", `/api/connections/${id}`, { end: { name: "" } })).status, 400);
    assert.equal((await k.json("PATCH", `/api/connections/${id}`, { note: "nur Notiz" })).body.connection.end_name, "PC Empfang");
    const [from, to] = [await k.port(f.sw, 11), await k.port(f.sw, 12)];
    const moved = await patch([{ op: "move", id, from_port_id: from, to_port_id: to }]);
    assert.equal(moved.status, 200, JSON.stringify(moved.body));
    assert.equal((await conn(id)).port_a_id, to);
    assert.match(last().detail, /^Umgesteckt: SW1 Port 11 → SW1 Port 12/);
    assert.equal(last().entityName, "SW1 Port 12 ↔ PC Empfang (Lager)");
    assert.equal((await patch(moved.body.undo)).status, 200);
    assert.equal((await conn(id)).port_a_id, from);
    const plain = await k.connect(await k.port(f.pf, 1), await k.port(f.sw, 1));
    assert.equal((await k.json("PATCH", `/api/connections/${plain}`, { end: { name: "X" }, vlan: 5 })).status, 200);
    const kept = await conn(plain);
    assert.deepEqual([kept.end_name, kept.port_b_id === null, kept.vlan], ["", false, 5]);
  });

  test("trennen, Rückgängig und Papierkorb bringen alles zurück; mit dem Switch gelöscht kommt das Kabel mit ihm wieder", async () => {
    const { results } = await plug(13, { device_id: f.pc, room: "Büro 2" }, { vlan: 30 });
    const { id } = results[0].connection;
    const cut = await patch([{ op: "disconnect", id }]);
    assert.equal(cut.status, 200, JSON.stringify(cut.body));
    assert.equal(last().entityName, "SW1 Port 13 ↔ PC Empfang (Büro 2)");
    const again = await patch(cut.body.undo);
    assert.equal(again.status, 200, JSON.stringify(again.body));
    const c = again.body.results[0].connection;
    assert.deepEqual([c.end_device_id, c.end_room, c.vlan], [f.pc, "Büro 2", 30]);
    assert.equal((await k.json("DELETE", `/api/connections/${c.id}`)).status, 204);
    await k.restore("connections", c.id);
    assert.equal((await conn(c.id)).end_device_id, f.pc);

    const before = await k.all(`SELECT id, port_a_id, port_b_id, end_device_id, end_name, end_room, vlan FROM connections ORDER BY id`);
    assert.equal((await k.json("DELETE", `/api/devices/${f.sw}`)).status, 204);
    assert.equal((await k.all(`SELECT id FROM connections WHERE port_b_id IS NULL`)).length, 0);
    await k.restore("devices", f.sw);
    assert.deepEqual(await k.all(`SELECT id, port_a_id, port_b_id, end_device_id, end_name, end_room, vlan FROM connections ORDER BY id`), before);
  });

  test("Inventargerät gelöscht: das Kabel behält den Namen und findet das Gerät nach dem Wiederherstellen; zusammengeführt zieht es um", async () => {
    const [alt, neu] = [await device(k.kunde, "PC doppelt"), await device(k.kunde, "PC richtig")];
    const { id } = (await plug(14, { device_id: alt })).results[0].connection;
    await trash.moveToTrashTx(k.db.pool, { table: "general_devices", id: alt, customerId: k.kunde, actor: "tester" });
    assert.deepEqual([(await conn(id)).end_device_id, (await conn(id)).end_name], [null, "PC doppelt"]);
    await k.restore("general_devices", alt);
    assert.equal((await conn(id)).end_device_id, alt);
    await deviceMerge.mergeDevicesTx(k.db.pool, { customerId: k.kunde, keepId: neu, dropIds: [alt], actor: "tester" });
    assert.equal((await conn(id)).end_device_id, neu);
  });

  test("Tauschen: das Kabel zum PC steckt danach am neuen Switch und kommt beim Zurücknehmen wieder", async () => {
    const s = await k.site("Tausch");
    const pc = await k.port(s.sw, 5);
    const { id } = (await patch([{ op: "connect", port_a_id: pc, end: { name: "PC 5", room: "EG" } }])).body.results[0].connection;
    const swapped = await k.json("POST", `/api/devices/${s.sw}/swap`, { target: s.target, moves: await s.all({ 5: 5 }) });
    assert.equal(swapped.status, 201, JSON.stringify(swapped.body));
    assert.equal((await conn(id)).port_a_id, await k.port(swapped.body.device_id, 5));
    const undone = await k.json("POST", `/api/device-swaps/${swapped.body.swap_id}/undo`, {});
    assert.equal(undone.status, 200, JSON.stringify(undone.body));
    assert.deepEqual([(await conn(id)).port_a_id, (await conn(id)).end_name], [pc, "PC 5"]);
  });

  test("weniger Anschlüsse am Gerät: die Ablehnung nennt das Gerät außerhalb", async () => {
    const small = await k.addDevice(f.rack, { name: "SW klein", type: "switch", position_u: 8, height_u: 1, port_count: 8 });
    await patch([{ op: "connect", port_a_id: await k.port(small, 8), end: { name: "PC 8", room: "Büro" } }]);
    const r = await k.json("PATCH", `/api/devices/${small}`, { port_count: 4 });
    assert.equal(r.status, 409);
    assert.match(r.body.error, /Port 8 hängt noch ein Kabel zu „PC 8 \(Büro\)“/);
  });
}
