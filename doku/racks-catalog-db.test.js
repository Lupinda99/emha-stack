// Modellkatalog gegen eine Wegwerf-Datenbank (2026-12-25): Gerät mit Katalogmodell einbauen, Modell zuordnen und lösen, tauschen, Vorlage
// anlegen; jede Antwort der Schrankwelt liefert das benutzte Modell mit. Läuft nur mit TEST_DB=1.
"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled } = require("./test-db");
const L = require("./public/racks-library");
const M = require("./public/racks-model");
const catalog = require("./lib/rack-catalog");

if (!enabled) {
  test("Modellkatalog (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  const { rackDb } = require("./test/rack-db");
  const FIREWALL = "nb-fortinet-fg-60f";
  const SWITCH = "nb-cisco-c9200l-24p-4g";
  let k;
  let rack;
  let fw;
  let sw;
  const install = (id, over) => k.json("POST", `/api/racks/${rack}/devices`, { ...L.toTemplateFields(catalog.find(id)), ...over });
  const device = async (id) => (await k.json("GET", `/api/racks/${rack}`)).body.devices.find((d) => d.id === id);
  const names = (d) => [...d.ports].sort((a, b) => a.port_number - b.port_number).map((p) => M.portDisplay(p, d));
  const ids = (body) => (body.rack_models || []).map((m) => m.id).sort();

  before(async () => {
    k = await rackDb();
    rack = await k.addRack(k.kunde, "Katalog");
  });
  after(() => k && k.close());

  test("Einbauen: Anschlüsse in richtiger Zahl und mit den Namen vom Gerät", async () => {
    const a = await install(FIREWALL, { name: "Firewall", position_u: 1 });
    assert.equal(a.status, 201, JSON.stringify(a.body));
    fw = a.body.device.id;
    assert.deepEqual([a.body.device.library_model, a.body.device.type, a.body.device.port_count, ids(a.body)], [FIREWALL, "firewall", 10, [FIREWALL]]);
    assert.deepEqual(names(await device(fw)), ["Port 1", "Port 2", "Port 3", "Port 4", "Port 5", "A", "B", "DMZ", "WAN 1", "WAN 2", "DC-Eingang", "Konsole", "USB"]);
    const b = await install(SWITCH, { name: "Switch", position_u: 2 });
    sw = b.body.device.id;
    const shown = names(await device(sw));
    assert.deepEqual([b.body.device.poe, shown[23], shown[24], shown[25], shown[29]], [true, "Port 24", "MGMT", "SFP 1", "Netzteil 1"]);
  });

  test("Kabel: der Verlauf nennt die Anschlüsse, wie sie am Gerät heißen", async () => {
    k.audits.length = 0;
    await k.connect(await k.port(sw, 24), await k.port(fw, 9));
    assert.match(k.audits.map((x) => `${x.entityName} ${x.detail}`).join("\n"), /Switch Port 24.*Firewall WAN 1/);
  });

  test("Jede Antwort mit Geräten liefert die benutzten Modelle mit", async () => {
    await k.addDevice(rack, { name: "Von Hand", type: "switch", position_u: 9, height_u: 1, port_count: 8 });
    for (const url of [
      `/api/racks/${rack}`, `/api/customers/${k.kunde}/patch`, `/api/customers/${k.kunde}/connections`, `/api/customers/${k.kunde}/racks-ports`,
      `/api/devices/${fw}/patchlist`,
    ]) {
      const { status, body } = await k.json("GET", url);
      assert.equal(status, 200, url);
      const got = ids(Array.isArray(body) ? body[0] : body);
      assert.deepEqual(got, url.endsWith("patchlist") ? [SWITCH] : [SWITCH, FIREWALL], url);
      if (url.endsWith("racks-ports")) assert.ok(Array.isArray(body), "Liste bleibt Liste");
    }
    assert.deepEqual(ids((await k.json("GET", `/api/devices/${fw}/detail`)).body), [FIREWALL]);
    // Ohne Katalogmodell bleibt die Antwort, wie sie war.
    const other = await k.addRack(k.fremd, "Fremd");
    assert.equal((await k.json("GET", `/api/racks/${other}`)).body.rack_models, undefined);
  });

  test("Raumansicht liefert die Modelle mit", async () => {
    const room = await k.json("POST", `/api/customers/${k.kunde}/rack-rooms`, { name: "Technik" });
    assert.equal(room.status, 201, JSON.stringify(room.body));
    const put = await k.json("POST", `/api/racks/${rack}/room`, { room_id: room.body.room.id });
    assert.ok(put.status < 300, JSON.stringify(put.body));
    assert.deepEqual(ids((await k.json("GET", `/api/rack-rooms/${room.body.room.id}`)).body), [SWITCH, FIREWALL]);
  });

  test("Vorlage aus dem Katalog: füllt sich selbst, steht im Schnell-Hinzufügen und lässt sich einbauen", async () => {
    const t = await k.json("POST", "/api/device-templates", { library_model: SWITCH });
    assert.equal(t.status, 201, JSON.stringify(t.body));
    assert.deepEqual([t.body.template.name, t.body.template.type, t.body.template.port_count, t.body.template.sfp_port_count, t.body.template.poe], ["Cisco Catalyst 9200L-24P-4G", "switch", 25, 4, true]);
    for (const url of ["/api/device-templates", `/api/racks/${rack}/quick-add`]) {
      const { body } = await k.json("GET", url);
      assert.ok(body.templates.some((x) => x.library_model === SWITCH), url);
      assert.deepEqual(ids(body), [SWITCH], url);
    }
  });

  test("Unbekannte Kennung wird abgelehnt, bevor etwas gespeichert wird", async () => {
    const before = await k.one(`SELECT count(*)::int AS n FROM devices`);
    for (const bad of ["nb-gibt-es-nicht", "nb-", "NB-Cisco", "nb-x'; DROP TABLE devices;--"]) {
      assert.equal((await k.json("POST", `/api/racks/${rack}/devices`, { name: "X", type: "switch", position_u: 12, library_model: bad })).status, 400, bad);
      assert.equal((await k.json("POST", "/api/device-templates", { library_model: bad })).status, 400, bad);
      assert.equal((await k.json("PATCH", `/api/devices/${fw}`, { library_model: bad })).status, 400, bad);
    }
    assert.deepEqual(await k.one(`SELECT count(*)::int AS n FROM devices`), before);
    assert.equal((await device(fw)).library_model, FIREWALL);
  });

  test("Modell am Gerät zuordnen, wechseln und lösen", async () => {
    const id = await k.addDevice(rack, { name: "Alt", type: "firewall", position_u: 4, height_u: 1, port_count: 10, power_port_count: 1 });
    assert.deepEqual(names(await device(id)).slice(5, 11), ["Port 6", "Port 7", "Port 8", "Port 9", "Port 10", "Strom 1"]);
    const on = await k.json("PATCH", `/api/devices/${id}`, { library_model: FIREWALL });
    assert.equal(on.status, 200, JSON.stringify(on.body));
    assert.deepEqual(names(await device(id)).slice(5), ["A", "B", "DMZ", "WAN 1", "WAN 2", "DC-Eingang", "Konsole", "USB"]);
    // Auf ein eingebautes Modell und zurück auf keins: die Sonderanschlüsse des Katalogmodells verschwinden, Namen fallen zurück.
    const off = await k.json("PATCH", `/api/devices/${id}`, { library_model: "" });
    assert.equal(off.status, 200, JSON.stringify(off.body));
    const plain = await device(id);
    assert.equal(plain.library_model, null);
    assert.deepEqual(plain.ports.map((p) => p.kind).filter((x) => !["rj45", "sfp", "power"].includes(x)), []);
    assert.equal(names(plain)[8], "Port 9");
  });

  test("Tauschen gegen ein Katalogmodell: Kabel sitzen auf den richtigen Anschlüssen, die Umsteckliste nennt sie beim Namen; Zurücknehmen geht", async () => {
    const f = await k.site("Tausch");
    const target = { ...L.toTemplateFields(catalog.find(SWITCH)), name: "SW neu", position_u: 2 };
    // Port 25 ist beim neuen Switch die Verwaltung, der Uplink gehört auf SFP 1 (Nummer 26).
    const r = await k.json("POST", `/api/devices/${f.sw}/swap`, { target, moves: await f.all({ 25: 26 }) });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.moved, 3);
    const full = (await k.json("GET", `/api/racks/${f.rack}`)).body;
    assert.deepEqual(ids(full), [SWITCH]);
    const neu = full.devices.find((d) => d.id === r.body.device_id);
    assert.equal(neu.library_model, SWITCH);
    const at = new Map(neu.ports.map((p) => [p.id, M.portDisplay(p, neu)]));
    assert.deepEqual(full.connections.map((c) => at.get(c.port_a_id) || at.get(c.port_b_id)).sort(), ["Port 1", "Port 7", "SFP 1"]);
    const swap = (await k.json("GET", `/api/device-swaps/${r.body.swap_id}`)).body.swap;
    assert.deepEqual(swap.moves.map((m) => m.dest).sort(), ["Port 1", "Port 7", "SFP 1"]);
    const back = await k.json("POST", `/api/device-swaps/${r.body.swap_id}/undo`);
    assert.equal(back.status, 200, JSON.stringify(back.body));
    const again = (await k.json("GET", `/api/racks/${f.rack}`)).body;
    assert.deepEqual([again.devices.some((d) => d.id === f.sw), again.rack_models], [true, undefined]);
  });

  test("Vorbereiteter Tausch: das Ziel aus dem Katalog kommt mit seinem Modell zurück", async () => {
    const f = await k.site("Plan");
    const target = { ...L.toTemplateFields(catalog.find(SWITCH)), name: "SW neu", position_u: 2 };
    const r = await k.json("POST", `/api/devices/${f.sw}/swap`, { target, moves: await f.all({ 25: 26 }), plan: true });
    assert.ok(r.status < 300, JSON.stringify(r.body));
    const { body } = await k.json("GET", `/api/device-swaps/${r.body.swap_id}`);
    assert.equal(body.swap.target.library_model, SWITCH);
    assert.deepEqual(ids(body), [SWITCH]);
  });

  test("Papierkorb: Gerät mit Katalogmodell kommt mit Modell und Anschlüssen wieder", async () => {
    const r = await install(FIREWALL, { name: "Wegwerf", position_u: 11 });
    const id = r.body.device.id;
    const before = names(await device(id));
    assert.equal((await k.json("DELETE", `/api/devices/${id}`)).status, 204);
    await k.restore("devices", id);
    const again = await device(id);
    assert.deepEqual([again.library_model, names(again)], [FIREWALL, before]);
  });
}
