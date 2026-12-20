// Fachböden, Tischgeräte und Herstellermodelle gegen eine Wegwerf-Datenbank (2026-12-20): Migration
// 202612201000_schrank_boden.sql, Platzprüfung unter der Schranksperre, Boden zieht Geräte mit, Ausbau nur mit
// Rückfrage, Papierkorb (Boden vor Gerät), Sonderanschlüsse eines Herstellermodells. Aufbau wie
// rack-bibliothek-db.test.js; läuft nur mit TEST_DB=1.
"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("./test-db");

if (!enabled) {
  test("Fachböden (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  const express = require("express");
  const registerRackRoutes = require("./rack-routes");
  const trash = require("./trash");

  let db, server, base, helpers;
  const f = {};

  before(async () => {
    db = await freshDb();
    const app = express();
    ["get", "post", "put", "patch", "delete"].forEach((method) => {
      const original = app[method].bind(app);
      app[method] = (routePath, ...handlers) =>
        original(routePath, ...handlers.map((h) => (typeof h === "function" && h.length < 4 ? (q, s, n) => Promise.resolve(h(q, s, n)).catch(n) : h)));
    });
    app.use(express.json({ limit: "1mb" }));
    helpers = registerRackRoutes(app, {
      pool: db.pool,
      logAudit: async () => {},
      currentUser: () => "tester",
      isAdminReq: () => true,
      viaAssistant: (_req, detail) => detail,
      safeUrl: (v) => (/^https?:\/\//i.test(String(v || "").trim()) ? String(v).trim() : ""),
      parseVlanList: (v) => String(v || ""),
      publicBaseUrl: () => "https://doku.test",
      deleteAttachmentsFor: async () => {},
      DEVICE_TYPES: ["switch", "patchpanel", "firewall", "router", "server", "ups", "other"],
      resolveLocationId: async (customerId) => {
        const { rows } = await db.pool.query(`SELECT id FROM locations WHERE customer_id = $1 ORDER BY id LIMIT 1`, [customerId]);
        if (rows[0]) return rows[0].id;
        return (await db.pool.query(`INSERT INTO locations (customer_id, name) VALUES ($1, 'Hauptstandort') RETURNING id`, [customerId])).rows[0].id;
      },
    });
    await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
    base = `http://127.0.0.1:${server.address().port}`;
    f.kunde = (await db.pool.query(`INSERT INTO customers (name) VALUES ('Boden-Kunde') RETURNING id`)).rows[0].id;
  });

  after(async () => {
    await new Promise((r) => server.close(r));
    await db.drop();
  });

  const json = async (method, path, body) => {
    const res = await fetch(base + path, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: res.status === 204 ? null : await res.json() };
  };
  const dev = async (id) => (await db.pool.query(`SELECT * FROM devices WHERE id = $1`, [id])).rows[0];
  const ports = async (id) => (await db.pool.query(`SELECT port_number, kind, label FROM ports WHERE device_id = $1 ORDER BY port_number`, [id])).rows;
  const fritzBody = (over = {}) => ({ name: "FRITZ!Box", type: "router", port_count: 4, sfp_port_count: 0, power_port_count: 1, library_model: "fritzbox-7690", position_u: 1, ...over });

  test("Migration: Spalten nullable mit Grenzen, Bestand bleibt unverändert", async () => {
    const cols = (await db.pool.query(
      `SELECT column_name, is_nullable FROM information_schema.columns WHERE table_name = 'devices' AND column_name IN ('shelf_id','shelf_x_mm','width_mm','height_mm') ORDER BY column_name`
    )).rows;
    assert.deepEqual(cols.map((c) => [c.column_name, c.is_nullable]), [["height_mm", "YES"], ["shelf_id", "YES"], ["shelf_x_mm", "YES"], ["width_mm", "YES"]]);
    const rack = (await db.pool.query(`INSERT INTO racks (customer_id, name, height_u) VALUES ($1, 'Alt', 4) RETURNING id`, [f.kunde])).rows[0].id;
    const old = (await db.pool.query(`INSERT INTO devices (rack_id, name, type, position_u) VALUES ($1, 'Alt-Gerät', 'other', 1) RETURNING *`, [rack])).rows[0];
    assert.equal(old.shelf_id, null);
    await assert.rejects(db.pool.query(`UPDATE devices SET shelf_x_mm = 5000 WHERE id = $1`, [old.id]));
    await assert.rejects(db.pool.query(`UPDATE devices SET shelf_id = id WHERE id = $1`, [old.id]), "nicht auf sich selbst");
  });

  test("Boden und Tischgeräte: Platz, Sonderanschlüsse, keine HE, Ablehnungen mit Grund", async () => {
    const rack = await json("POST", `/api/customers/${f.kunde}/racks`, { name: "Technik", height_u: 12, depth_mm: 800 });
    assert.equal(rack.status, 201);
    f.rack = rack.body.rack.id;
    const shelf = await json("POST", `/api/racks/${f.rack}/devices`, { name: "Boden", type: "other", position_u: 5, height_u: 2, library_model: "generic-fachboden-1u-600" });
    assert.equal(shelf.status, 201, JSON.stringify(shelf.body));
    f.shelf = shelf.body.device.id;

    // Ohne Lage: erster freier Platz; Ports mit Namen und Sonderanschlüssen ab 1001.
    const a = await json("POST", `/api/racks/${f.rack}/devices`, fritzBody({ shelf_id: f.shelf }));
    assert.equal(a.status, 201, JSON.stringify(a.body));
    f.fritz = a.body.device.id;
    const d = await dev(f.fritz);
    assert.deepEqual([d.shelf_id, d.shelf_x_mm, d.position_u, d.height_u, d.mount_side], [f.shelf, 0, 5, 1, "front"]);
    const p = await ports(f.fritz);
    assert.deepEqual(p.slice(0, 5).map((x) => x.label), ["WAN/LAN", "LAN 1", "LAN 2", "LAN 3", "Power"]);
    assert.deepEqual(p.filter((x) => x.port_number >= 1001).map((x) => `${x.kind}:${x.label}`), ["dsl:DSL", "tae:FON 1", "tae:FON 2", "tae:FON 1 (seitlich)", "usb:USB (seitlich)"]);

    // Zweite FRITZ!Box: kein Platz mehr (254 + 254 > 450)
    const b = await json("POST", `/api/racks/${f.rack}/devices`, fritzBody({ name: "Zweite", shelf_id: f.shelf }));
    assert.equal(b.status, 409);
    assert.match(b.body.error, /kein Platz mehr/);
    const c = await json("POST", `/api/racks/${f.rack}/devices`, fritzBody({ name: "Zweite", shelf_id: f.shelf, shelf_x_mm: 100 }));
    assert.equal(c.status, 409);
    assert.match(c.body.error, /überschneidet sich mit „FRITZ!Box“/);
    // Kleines Gerät ohne Modell mit eigenen Maßen passt daneben.
    const e = await json("POST", `/api/racks/${f.rack}/devices`, { name: "Modem", type: "router", position_u: 1, shelf_id: f.shelf, width_mm: 150, height_mm: 30, port_count: 2 });
    assert.equal(e.status, 201, JSON.stringify(e.body));
    f.modem = e.body.device.id;
    assert.equal((await dev(f.modem)).shelf_x_mm, 254);
    // Ohne Maße und ohne Modell: abgelehnt.
    const g = await json("POST", `/api/racks/${f.rack}/devices`, { name: "Unbekannt", type: "other", position_u: 1, shelf_id: f.shelf, port_count: 0 });
    assert.equal(g.status, 409);
    assert.match(g.body.error, /Breite und Höhe/);

    // 19-Zoll-Modell auf dem Boden, Tischgerät im Schrank: beides abgelehnt.
    const h = await json("POST", `/api/racks/${f.rack}/devices`, { name: "Switch", type: "switch", position_u: 1, port_count: 24, sfp_port_count: 4, power_port_count: 1, library_model: "aruba-1930-24g-jl682a", shelf_id: f.shelf });
    assert.equal(h.status, 400);
    assert.match(h.body.error, /19-Zoll-Gerät/);
    const i = await json("POST", `/api/racks/${f.rack}/devices`, fritzBody({ name: "Im Schrank", position_u: 9 }));
    assert.equal(i.status, 400);
    assert.match(i.body.error, /Tischgerät/);

    // Tischgeräte belegen keine HE: HE 7 frei, HE 5 (Boden) belegt.
    assert.equal((await json("POST", `/api/racks/${f.rack}/devices`, { name: "Unter dem Boden", type: "other", position_u: 7, height_u: 1 })).status, 201);
    assert.equal((await json("POST", `/api/racks/${f.rack}/devices`, { name: "Im Boden", type: "other", position_u: 6, height_u: 1 })).status, 409);
    const list = await helpers.racksForCustomer(f.kunde);
    assert.equal(list.find((r) => r.id === f.rack).used_u, 3, "Boden 2 HE + Gerät 1 HE, Tischgeräte zählen nicht");
  });

  test("Umstellen: Lage ändern, Boden verschieben zieht mit, Boden niedriger nur mit Platz", async () => {
    const moved = await json("PATCH", `/api/devices/${f.modem}`, { name: "Modem", shelf_x_mm: 260 });
    assert.equal(moved.status, 200, JSON.stringify(moved.body));
    assert.equal((await dev(f.modem)).shelf_x_mm, 260);
    const clash = await json("PATCH", `/api/devices/${f.modem}`, { name: "Modem", shelf_x_mm: 200 });
    assert.equal(clash.status, 409);
    assert.match(clash.body.error, /überschneidet/);

    const up = await json("PATCH", `/api/devices/${f.shelf}`, { name: "Boden", position_u: 9 });
    assert.equal(up.status, 200, JSON.stringify(up.body));
    for (const id of [f.fritz, f.modem]) assert.equal((await dev(id)).position_u, 9);
    const rear = await json("PATCH", `/api/devices/${f.shelf}`, { name: "Boden", mount_side: "rear" });
    assert.equal(rear.status, 200, JSON.stringify(rear.body));
    assert.equal((await dev(f.fritz)).mount_side, "rear");
    const low = await json("PATCH", `/api/devices/${f.shelf}`, { name: "Boden", height_u: 1 });
    assert.equal(low.status, 409);
    assert.match(low.body.error, /zu wenig für „FRITZ!Box“/);
    const notShelf = await json("PATCH", `/api/devices/${f.shelf}`, { name: "Boden", library_model: "" });
    assert.equal(notShelf.status, 409);
    assert.match(notShelf.body.error, /stehen 2 Geräte/);
  });

  test("Modellwechsel: verkabelter Sonderanschluss wird nie still entfernt", async () => {
    const dsl = (await db.pool.query(`SELECT id FROM ports WHERE device_id = $1 AND port_number = 1001`, [f.fritz])).rows[0].id;
    const peer = (await db.pool.query(`SELECT id FROM ports WHERE device_id = $1 ORDER BY port_number LIMIT 1`, [f.modem])).rows[0].id;
    await db.pool.query(`INSERT INTO connections (port_a_id, port_b_id) VALUES ($1, $2)`, [dsl, peer]);
    const r = await json("PATCH", `/api/devices/${f.fritz}`, { name: "FRITZ!Box", library_model: "fritzbox-7590" });
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.match(r.body.error, /DSL/);
    await db.pool.query(`DELETE FROM connections WHERE port_a_id = $1`, [dsl]);
    const ok = await json("PATCH", `/api/devices/${f.fritz}`, { name: "FRITZ!Box", library_model: "fritzbox-7590", port_count: 5 });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    const p = await ports(f.fritz);
    assert.deepEqual(p.slice(0, 5).map((x) => x.label), ["WAN", "LAN 1", "LAN 2", "LAN 3", "LAN 4"]);
    assert.ok(p.some((x) => x.kind === "isdn" && x.label === "FON S0"));
  });

  test("Ausbau: Boden mit Geräten nur mit Rückfrage, dann alles im Papierkorb; Wiederherstellen Boden vor Gerät", async () => {
    const no = await json("DELETE", `/api/devices/${f.shelf}`);
    assert.equal(no.status, 409);
    assert.match(no.body.error, /stehen 2 Geräte \(FRITZ!Box, Modem\)/);
    const yes = await json("DELETE", `/api/devices/${f.shelf}?samt_geraeten=1`);
    assert.equal(yes.status, 204);
    for (const id of [f.shelf, f.fritz, f.modem]) assert.equal(await dev(id), undefined);
    const items = (await db.pool.query(`SELECT id, record_id FROM record_trash WHERE table_name = 'devices' AND record_id = ANY($1::int[])`, [[f.shelf, f.fritz, f.modem]])).rows;
    assert.equal(items.length, 3);
    const byRecord = new Map(items.map((x) => [x.record_id, x.id]));
    // Gerät vor dem Boden: abgelehnt mit Grund.
    const client = await db.pool.connect();
    try {
      await client.query("BEGIN");
      await assert.rejects(trash.restoreFromTrash(client, byRecord.get(f.fritz)), /Fachboden/);
      await client.query("ROLLBACK");
      await client.query("BEGIN");
      await trash.restoreFromTrash(client, byRecord.get(f.shelf));
      await trash.restoreFromTrash(client, byRecord.get(f.fritz));
      await client.query("COMMIT");
    } finally {
      client.release();
    }
    assert.equal((await dev(f.fritz)).shelf_id, f.shelf);
  });

  test("Schrank im Papierkorb: Böden und Tischgeräte gehen zusammen und kommen zusammen zurück", async () => {
    const del = await json("DELETE", `/api/racks/${f.rack}`);
    assert.equal(del.status, 204);
    const item = (await db.pool.query(`SELECT id FROM record_trash WHERE table_name = 'racks' AND record_id = $1`, [f.rack])).rows[0];
    const client = await db.pool.connect();
    try {
      await client.query("BEGIN");
      await trash.restoreFromTrash(client, item.id);
      await client.query("COMMIT");
    } finally {
      client.release();
    }
    const back = (await db.pool.query(`SELECT name, shelf_id FROM devices WHERE rack_id = $1 ORDER BY name`, [f.rack])).rows;
    const shelfRow = (await db.pool.query(`SELECT id FROM devices WHERE rack_id = $1 AND name = 'Boden'`, [f.rack])).rows[0];
    assert.equal(back.find((x) => x.name === "FRITZ!Box").shelf_id, shelfRow.id);
  });
  test("Korrekturen: Boden-Änderung prüft Tiefe, Modellwechsel erhält eigene Labels, Wiederherstellen folgt dem Boden, Ausbau in einer Transaktion", async () => {
    const rack = (await json("POST", `/api/customers/${f.kunde}/racks`, { name: "Korrektur", height_u: 12, depth_mm: 800 })).body.rack.id;
    const shelf = (await json("POST", `/api/racks/${rack}/devices`, { name: "Boden K", type: "other", position_u: 3, height_u: 2, library_model: "generic-fachboden-1u-600" })).body.device.id;
    const fritz = await json("POST", `/api/racks/${rack}/devices`, fritzBody({ name: "FB K", shelf_id: shelf, library_model: "fritzbox-7590", port_count: 5 }));
    assert.equal(fritz.status, 201, JSON.stringify(fritz.body));
    const fid = fritz.body.device.id;

    // W2: Tiefe des Bodens kleiner als das Gerät (191 mm) → 409 mit Grund, Gerät bleibt bearbeitbar.
    const shallow = await json("PATCH", `/api/devices/${shelf}`, { name: "Boden K", depth_mm: 100 });
    assert.equal(shallow.status, 409, JSON.stringify(shallow.body));
    assert.match(shallow.body.error, /zu tief für den Fachboden/);
    assert.equal((await json("PATCH", `/api/devices/${fid}`, { name: "FB K umbenannt" })).status, 200);

    // K4: gleiche Arten, anderer Vorlagenname → Name wird umgeschrieben, Port bleibt (gleiche Kennung).
    const side = (await db.pool.query(`SELECT id FROM ports WHERE device_id = $1 AND label = 'FON 1 (seitlich)'`, [fid])).rows[0];
    assert.ok(side, "7590 hat FON 1 (seitlich)");
    const to7490 = await json("PATCH", `/api/devices/${fid}`, { name: "FB K umbenannt", library_model: "fritzbox-7490", port_count: 4 });
    assert.equal(to7490.status, 200, JSON.stringify(to7490.body));
    const row1 = (await db.pool.query(`SELECT label FROM ports WHERE id = $1`, [side.id])).rows[0];
    assert.equal(row1 && row1.label, "FON 1/FON 2 (seitlich)", "Vorlagenname des neuen Modells, gleiche Port-Kennung");
    // Eigene Beschriftung überlebt den nächsten Wechsel.
    await db.pool.query(`UPDATE ports SET label = 'Büro-Telefon' WHERE id = $1`, [side.id]);
    const back7590 = await json("PATCH", `/api/devices/${fid}`, { name: "FB K umbenannt", library_model: "fritzbox-7590", port_count: 5 });
    assert.equal(back7590.status, 200, JSON.stringify(back7590.body));
    const row2 = (await db.pool.query(`SELECT label FROM ports WHERE id = $1`, [side.id])).rows[0];
    assert.equal(row2 && row2.label, "Büro-Telefon", "eigene Beschriftung bleibt");

    // W1: Tischgerät allein in den Papierkorb, Boden verschieben, Gerät zurückholen → HE und Seite des Bodens.
    assert.equal((await json("DELETE", `/api/devices/${fid}`)).status, 204);
    assert.equal((await json("PATCH", `/api/devices/${shelf}`, { name: "Boden K", position_u: 8, mount_side: "rear" })).status, 200);
    const item = (await db.pool.query(`SELECT id FROM record_trash WHERE table_name = 'devices' AND record_id = $1`, [fid])).rows[0];
    const client = await db.pool.connect();
    try {
      await client.query("BEGIN");
      await trash.restoreFromTrash(client, item.id);
      await client.query("COMMIT");
    } finally {
      client.release();
    }
    const back = await dev(fid);
    assert.deepEqual([back.position_u, back.mount_side, back.shelf_id], [8, "rear", shelf]);

    // K2: Boden samt Geräten in einer Transaktion; ohne Rückfrage 409.
    assert.equal((await json("DELETE", `/api/devices/${shelf}`)).status, 409);
    assert.equal((await json("DELETE", `/api/devices/${shelf}?samt_geraeten=1`)).status, 204);
    assert.equal(await dev(shelf), undefined);
    assert.equal(await dev(fid), undefined);
  });
  test("Neuer Boden + Gerät: eine Transaktion — passt das Gerät nicht, bleibt kein leerer Boden zurück; sonst entstehen beide", async () => {
    const rack = (await json("POST", `/api/customers/${f.kunde}/racks`, { name: "Neuer Boden", height_u: 10, depth_mm: 800 })).body.rack.id;
    const count = async () => (await db.pool.query(`SELECT count(*)::int AS n FROM devices WHERE rack_id = $1`, [rack])).rows[0].n;
    // Gerät zu breit (500 mm > 450 mm Nutzbreite): 409, nichts angelegt
    const bad = await json("POST", `/api/racks/${rack}/devices`, { name: "Zu breit", type: "other", position_u: 3, port_count: 0, width_mm: 500, height_mm: 40, new_shelf: { name: "Fachboden", position_u: 3, height_u: 1, mount_side: "front", library_model: "generic-fachboden-1u-600" } });
    assert.equal(bad.status, 409, JSON.stringify(bad.body));
    assert.match(bad.body.error, /breiter als der Fachboden/);
    assert.equal(await count(), 0, "kein leerer Boden");
    // Boden belegt die HE schon: 409 ohne Rest
    await json("POST", `/api/racks/${rack}/devices`, { name: "Switch", type: "switch", position_u: 3, height_u: 1, port_count: 8 });
    const clash = await json("POST", `/api/racks/${rack}/devices`, fritzBody({ name: "FB", new_shelf: { name: "Fachboden", position_u: 3, height_u: 2, mount_side: "front", library_model: "generic-fachboden-1u-600" } }));
    assert.equal(clash.status, 409, JSON.stringify(clash.body));
    assert.equal(await count(), 1);
    // Ungültiges Boden-Modell: 400
    const wrong = await json("POST", `/api/racks/${rack}/devices`, fritzBody({ new_shelf: { position_u: 6, height_u: 2, library_model: "generic-switch-24" } }));
    assert.equal(wrong.status, 400);
    assert.equal(await count(), 1);
    // Gutfall: Boden und Gerät, Gerät steht darauf mit HE und Seite des Bodens
    const ok = await json("POST", `/api/racks/${rack}/devices`, fritzBody({ name: "FB neu", position_u: 6, new_shelf: { name: "Fachboden", position_u: 6, height_u: 2, mount_side: "rear", library_model: "generic-fachboden-1u-600" } }));
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    assert.equal(ok.body.shelf.position_u, 6);
    const d = await dev(ok.body.device.id);
    assert.deepEqual([d.shelf_id, d.position_u, d.mount_side, d.shelf_x_mm], [ok.body.shelf.id, 6, "rear", 0]);
    assert.equal(await count(), 3);
  });
}
