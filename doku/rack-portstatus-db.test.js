// Abgleich mit dem Switch gegen eine Wegwerf-Datenbank (2026-12-24): mit den Kabeln eines Kunden kommt der letzte SNMP-Stand seiner
// Switches – nur mit dem Recht, RMM zu sehen, nur für verknüpfte, überwachte Switches. Läuft nur mit TEST_DB=1.
"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled } = require("./test-db");

if (!enabled) {
  test("Abgleich mit dem Switch (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  const { rackDb } = require("./test/rack-db");
  let k;
  const f = {};
  const interfaces = [{ name: "Port 1", adminUp: true, operUp: true }];
  // Inventargerät mit SNMP-Ziel, verknüpft mit einem Schrankgerät.
  const watch = async (name, deviceId, { customer = k.kunde, profile = "switch", enabled: on = true, status = { ok: true, data: { interfaces } } } = {}) => {
    const inv = (await k.one(`INSERT INTO general_devices (customer_id, name, linked_device_id) VALUES ($1, $2, $3) RETURNING id`, [customer, name, String(deviceId)])).id;
    const t = (await k.one(`INSERT INTO rmm_snmp_targets (customer_id, general_device_id, host, community_enc, profile, enabled) VALUES ($1, $2, '10.0.0.1', 'x', $3, $4) RETURNING id`, [customer, inv, profile, on])).id;
    if (status) await k.pool.query(`INSERT INTO rmm_snmp_status (target_id, ok, data) VALUES ($1, $2, $3)`, [t, status.ok, JSON.stringify(status.data || {})]);
  };
  const get = async (headers) => (await k.json("GET", `/api/customers/${k.kunde}/patch`, undefined, headers)).body.port_status;

  before(async () => {
    k = await rackDb();
    f.rack = await k.addRack(k.kunde, "Verteiler");
    f.other = await k.addRack(k.kunde, "Etage");
    const add = (rack, name, u, type = "switch") => k.addDevice(rack, { name, type, position_u: u, height_u: 1, port_count: 8 });
    f.a = await add(f.rack, "SW-A", 1);
    f.b = await add(f.rack, "SW-B", 2);
    f.c = await add(f.rack, "SW-C", 3);
    f.d = await add(f.rack, "Drucker", 4, "other");
    f.x = await add(f.other, "SW-X", 1);
    await watch("A", f.a);
    await watch("B", f.b, { status: { ok: false } });
    await watch("C aus", f.c, { enabled: false });
    await watch("D", f.d, { profile: "printer" });
    await watch("X", f.x);
  });
  after(() => k && k.close());

  test("Stand aller überwachten Switches des Kunden, auch der, der nicht antwortet; Drucker und abgeschaltete nicht", async () => {
    const list = await get();
    assert.deepEqual(list.map((s) => [s.device_id, s.ok]), [[f.a, true], [f.b, false], [f.x, true]], "auch der Switch auf der Etage: „Dose anschließen“ schlägt ihn vor");
    assert.deepEqual(list[0].interfaces, interfaces);
    assert.ok(list[0].collected_at);
    assert.equal(JSON.stringify(list).includes("community"), false);
  });

  test("Ohne das Recht, RMM zu sehen, fehlt das Feld ganz", async () => {
    assert.equal(await get({ "x-no-rmm": "1" }), undefined);
  });

  test("Eine Verknüpfung aus einem anderen Kunden zählt nicht", async () => {
    await watch("Fremd", f.c, { customer: k.fremd });
    assert.deepEqual((await get()).map((s) => s.device_id), [f.a, f.b, f.x]);
  });
}
