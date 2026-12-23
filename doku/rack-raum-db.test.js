// Räume mit mehreren Schränken gegen eine Wegwerf-Datenbank (2026-12-20): Migration 202612201500_schrank_raum.sql,
// Anlegen mit Schränken, Plätze lückenlos unter der Raumsperre (auch bei gleichzeitigen Verschiebungen), Standort
// folgt dem Raum, Papierkorb samt Rückstellung, Suche/Kundenliste lesen die echten Spalten. Aufbau wie
// rack-boden-db.test.js; läuft nur mit TEST_DB=1.
"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("./test-db");

if (!enabled) {
  test("Räume (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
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
      safeUrl: (v) => String(v || ""),
      parseVlanList: (v) => String(v || ""),
      publicBaseUrl: () => "https://doku.test",
      deleteAttachmentsFor: async () => {},
      DEVICE_TYPES: ["switch", "patchpanel", "firewall", "router", "server", "ups", "other"],
      resolveLocationId: async (customerId, wanted) => {
        if (wanted) {
          const { rows } = await db.pool.query(`SELECT id FROM locations WHERE id = $1 AND customer_id = $2`, [wanted, customerId]);
          return rows[0] ? rows[0].id : null;
        }
        const { rows } = await db.pool.query(`SELECT id FROM locations WHERE customer_id = $1 ORDER BY id LIMIT 1`, [customerId]);
        return rows[0] ? rows[0].id : null;
      },
    });
    await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
    base = `http://127.0.0.1:${server.address().port}`;
    f.kunde = (await db.pool.query(`INSERT INTO customers (name) VALUES ('Raum-Kunde') RETURNING id`)).rows[0].id;
    f.fremd = (await db.pool.query(`INSERT INTO customers (name) VALUES ('Fremd-Kunde') RETURNING id`)).rows[0].id;
    f.locA = (await db.pool.query(`INSERT INTO locations (customer_id, name) VALUES ($1, 'Zentrale') RETURNING id`, [f.kunde])).rows[0].id;
    f.locB = (await db.pool.query(`INSERT INTO locations (customer_id, name) VALUES ($1, 'Lager') RETURNING id`, [f.kunde])).rows[0].id;
  });

  after(async () => {
    await new Promise((r) => server.close(r));
    await db.drop();
  });

  const json = async (method, path, body) => {
    const res = await fetch(base + path, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: res.status === 204 ? null : await res.json() };
  };
  const place = async (roomId) =>
    (await db.pool.query(`SELECT id, room_row, room_pos FROM racks WHERE room_id = $1 ORDER BY room_row, room_pos`, [roomId])).rows.map((r) => [r.id, r.room_row, r.room_pos]);
  const newRack = async (name, loc = f.locA) => (await json("POST", `/api/customers/${f.kunde}/racks`, { name, height_u: 12, location_id: loc })).body.rack.id;

  test("Migration: Bestand bleibt ohne Raum, Grenzen und vollständige Lage", async () => {
    const old = (await db.pool.query(`INSERT INTO racks (customer_id, name, height_u) VALUES ($1, 'Alt', 4) RETURNING *`, [f.kunde])).rows[0];
    assert.equal(old.room_id, null);
    assert.equal(old.room_row, null);
    const room = (await db.pool.query(`INSERT INTO rack_rooms (customer_id, name) VALUES ($1, 'Roh') RETURNING *`, [f.kunde])).rows[0];
    assert.deepEqual(room.row_names, ["Reihe 1"]);
    await assert.rejects(db.pool.query(`UPDATE racks SET room_id = $1 WHERE id = $2`, [room.id, old.id]), "Raum ohne Reihe/Platz");
    await assert.rejects(db.pool.query(`UPDATE racks SET room_id = $1, room_row = 13, room_pos = 1 WHERE id = $2`, [room.id, old.id]));
    await assert.rejects(db.pool.query(`INSERT INTO rack_rooms (customer_id, name, row_names) VALUES ($1, 'x', '{}')`, [f.kunde]));
    await db.pool.query(`DELETE FROM racks WHERE id = $1`, [old.id]);
    await db.pool.query(`DELETE FROM rack_rooms WHERE id = $1`, [room.id]);
  });

  test("Raum mit Schränken anlegen: Reihenfolge der Auswahl, Standort folgt dem Raum, Ablehnungen", async () => {
    f.r1 = await newRack("S1");
    f.r2 = await newRack("S2");
    f.r3 = await newRack("S3", f.locB);
    assert.equal((await json("POST", `/api/customers/${f.kunde}/rack-rooms`, { name: "" })).status, 400);
    const fremd = (await db.pool.query(`INSERT INTO racks (customer_id, name, height_u) VALUES ($1, 'Fremd', 4) RETURNING id`, [f.fremd])).rows[0].id;
    assert.equal((await json("POST", `/api/customers/${f.kunde}/rack-rooms`, { name: "R", rack_ids: [f.r1, fremd] })).status, 404, "fremder Schrank");
    const r = await json("POST", `/api/customers/${f.kunde}/rack-rooms`, { name: "Serverraum", location_id: f.locA, row_names: ["Reihe A", "Reihe B"], rack_ids: [f.r2, f.r1, f.r3] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    f.room = r.body.room.id;
    assert.deepEqual(await place(f.room), [[f.r2, 1, 1], [f.r1, 1, 2], [f.r3, 1, 3]]);
    const loc3 = (await db.pool.query(`SELECT location_id FROM racks WHERE id = $1`, [f.r3])).rows[0].location_id;
    assert.equal(loc3, f.locA, "Schrank übernimmt den Standort des Raums");
    assert.equal((await json("POST", `/api/customers/${f.kunde}/rack-rooms`, { name: "Zweiter", rack_ids: [f.r1] })).status, 409, "steht schon in einem Raum");
    // Standort eines Schranks im Raum lässt sich nicht einzeln ändern
    const patch = await json("PATCH", `/api/racks/${f.r1}`, { name: "S1", height_u: 12, location_id: f.locB });
    assert.equal(patch.status, 409);
    assert.match(patch.body.error, /Serverraum/);
  });

  test("Verschieben: Platz, andere Reihe, heraus — Plätze bleiben lückenlos", async () => {
    assert.equal((await json("POST", `/api/racks/${f.r3}/room`, { room_id: f.room, row: 1, pos: 1 })).status, 200);
    assert.deepEqual(await place(f.room), [[f.r3, 1, 1], [f.r2, 1, 2], [f.r1, 1, 3]]);
    assert.equal((await json("POST", `/api/racks/${f.r2}/room`, { room_id: f.room, row: 2 })).status, 200);
    assert.deepEqual(await place(f.room), [[f.r3, 1, 1], [f.r1, 1, 2], [f.r2, 2, 1]]);
    assert.equal((await json("POST", `/api/racks/${f.r2}/room`, { room_id: f.room, row: 3 })).status, 400, "Reihe gibt es nicht");
    const out = await json("POST", `/api/racks/${f.r3}/room`, { room_id: null });
    assert.equal(out.status, 200);
    assert.deepEqual(await place(f.room), [[f.r1, 1, 1], [f.r2, 2, 1]]);
    const fremdRoom = (await db.pool.query(`INSERT INTO rack_rooms (customer_id, name) VALUES ($1, 'Fremd') RETURNING id`, [f.fremd])).rows[0].id;
    assert.equal((await json("POST", `/api/racks/${f.r3}/room`, { room_id: fremdRoom })).status, 404, "Raum eines anderen Kunden");
    // Reihen entfernen nur, wenn sie leer sind
    const less = await json("PATCH", `/api/rack-rooms/${f.room}`, { row_names: ["Reihe A"] });
    assert.equal(less.status, 409);
    assert.match(less.body.error, /Reihe B/);
  });

  test("Gleichzeitig verschieben: keine doppelten Plätze", async () => {
    const a = await newRack("P1");
    const b = await newRack("P2");
    const c = await newRack("P3");
    const results = await Promise.all([a, b, c].map((id) => json("POST", `/api/racks/${id}/room`, { room_id: f.room, row: 1, pos: 1 })));
    assert.ok(results.every((r) => r.status === 200 || r.status === 409), JSON.stringify(results.map((r) => r.status)));
    const row1 = (await place(f.room)).filter((p) => p[1] === 1).map((p) => p[2]);
    assert.deepEqual(row1, Array.from({ length: row1.length }, (_, i) => i + 1), "lückenlos 1 … n, kein Platz doppelt");
    f.p = [a, b, c];
  });

  test("Neuer Schrank direkt im Raum; Kundenliste und Schrankansicht kennen den Raum", async () => {
    const r = await json("POST", `/api/customers/${f.kunde}/racks`, { name: "Neu im Raum", height_u: 42, room_id: f.room, room_row: 2, location_id: f.locB });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.rack.room_row, 2);
    assert.equal(r.body.rack.room_pos, 2);
    assert.equal(r.body.rack.location_id, f.locA, "Standort des Raums gewinnt");
    const list = await helpers.racksForCustomer(f.kunde);
    // slots: Lage, Höhe, Typ und Seite je Einbau für das kleine Bild des Schranks in der Liste (2026-12-23).
    for (const r of list) {
      assert.ok(Array.isArray(r.slots), "slots");
      for (const s of r.slots) assert.deepEqual(Object.keys(s), ["u", "h", "type", "side"]);
    }
    assert.ok(list.find((x) => x.id === r.body.rack.id).room_id === f.room);
    const rooms = await helpers.roomsForCustomer(f.kunde);
    assert.ok(rooms.find((x) => x.id === f.room).rack_count >= 3);
    const view = await json("GET", `/api/racks/${f.r2}`);
    assert.equal(view.body.room.id, f.room);
    assert.equal(view.body.room.right.id, r.body.rack.id);
    const full = await json("GET", `/api/rack-rooms/${f.room}`);
    assert.equal(full.status, 200);
    assert.ok(full.body.racks.length >= 4);
    assert.ok(Array.isArray(full.body.connections));
  });

  test("Schrank in den Papierkorb: Nachbarn rücken auf; zurück ans Ende der Reihe", async () => {
    const before = (await place(f.room)).filter((p) => p[1] === 1);
    const victim = before[0][0];
    await json("DELETE", `/api/racks/${victim}`);
    const after1 = (await place(f.room)).filter((p) => p[1] === 1);
    assert.deepEqual(after1.map((p) => p[2]), Array.from({ length: before.length - 1 }, (_, i) => i + 1));
    const t = (await db.pool.query(`SELECT id FROM record_trash WHERE table_name = 'racks' AND record_id = $1`, [victim])).rows[0];
    const client = await db.pool.connect();
    try {
      await client.query("BEGIN");
      await trash.restoreFromTrash(client, t.id);
      await client.query("COMMIT");
    } finally {
      client.release();
    }
    const back = (await place(f.room)).filter((p) => p[1] === 1);
    assert.deepEqual(back[back.length - 1], [victim, 1, before.length]);
  });

  test("Raum in den Papierkorb: Schränke bleiben ohne Raum; Wiederherstellen stellt sie zurück", async () => {
    const before = await place(f.room);
    assert.equal((await json("DELETE", `/api/rack-rooms/${f.room}`)).status, 204);
    const orphan = (await db.pool.query(`SELECT count(*)::int AS n FROM racks WHERE id = ANY($1::int[]) AND room_id IS NULL AND room_row IS NULL AND room_pos IS NULL`, [before.map((p) => p[0])])).rows[0].n;
    assert.equal(orphan, before.length);
    // Einer kommt inzwischen in einen anderen Raum: er bleibt dort
    const other = await json("POST", `/api/customers/${f.kunde}/rack-rooms`, { name: "Anderer", rack_ids: [before[0][0]] });
    assert.equal(other.status, 201);
    const t = (await db.pool.query(`SELECT id FROM record_trash WHERE table_name = 'rack_rooms' AND record_id = $1`, [f.room])).rows[0];
    const client = await db.pool.connect();
    try {
      await client.query("BEGIN");
      const res = await trash.restoreFromTrash(client, t.id);
      await client.query("COMMIT");
      assert.ok(JSON.stringify(res).includes("anderen Raum"), JSON.stringify(res));
    } finally {
      client.release();
    }
    const after = await place(f.room);
    assert.equal(after.length, before.length - 1);
    for (const row of [1, 2]) {
      const pos = after.filter((p) => p[1] === row).map((p) => p[2]);
      assert.deepEqual(pos, Array.from({ length: pos.length }, (_, i) => i + 1), `Reihe ${row} lückenlos`);
    }
  });

  test("Standort: PATCH lehnt leer/ungültig ab; Wiederherstellen stellt keinen Schrank an einen anderen Standort in den Raum", async () => {
    const restoreOf = async (table, recordId) => {
      const t = (await db.pool.query(`SELECT id FROM record_trash WHERE table_name = $1 AND record_id = $2`, [table, recordId])).rows[0];
      const client = await db.pool.connect();
      try {
        await client.query("BEGIN");
        const res = await trash.restoreFromTrash(client, t.id);
        await client.query("COMMIT");
        return res;
      } finally {
        client.release();
      }
    };
    const a = await newRack("W1");
    const b = await newRack("W2");
    const mk = await json("POST", `/api/customers/${f.kunde}/rack-rooms`, { name: "Standortraum", location_id: f.locA, rack_ids: [a, b] });
    assert.equal(mk.status, 201, JSON.stringify(mk.body));
    const roomId = mk.body.room.id;
    for (const bad of ["", "abc", null, 999999]) {
      assert.equal((await json("PATCH", `/api/rack-rooms/${roomId}`, { location_id: bad })).status, 400, `Standort ${JSON.stringify(bad)}`);
    }
    assert.equal((await db.pool.query(`SELECT location_id FROM rack_rooms WHERE id = $1`, [roomId])).rows[0].location_id, f.locA, "Standort unverändert");
    // Raum im Papierkorb, Standort von b ändert sich, Raum zurück: b bleibt ohne Raum
    await json("DELETE", `/api/rack-rooms/${roomId}`);
    await db.pool.query(`UPDATE racks SET location_id = $1 WHERE id = $2`, [f.locB, b]);
    const res = await restoreOf("rack_rooms", roomId);
    assert.match(JSON.stringify(res.skipped), /anderen Standort/);
    assert.deepEqual(await place(roomId), [[a, 1, 1]]);
    // Schrank im Papierkorb, Raum zieht um, Schrank zurück: ohne Raum, eigener Standort bleibt
    await json("DELETE", `/api/racks/${a}`);
    assert.equal((await json("PATCH", `/api/rack-rooms/${roomId}`, { location_id: f.locB })).status, 200);
    const res2 = await restoreOf("racks", a);
    assert.match(JSON.stringify(res2.skipped), /anderen Standort/);
    const back = (await db.pool.query(`SELECT room_id, room_row, room_pos, location_id FROM racks WHERE id = $1`, [a])).rows[0];
    assert.deepEqual([back.room_id, back.room_row, back.room_pos, back.location_id], [null, null, null, f.locA]);
  });

  test("Modell eines anderen Gerätetyps nur mit Bestätigung; Ablehnung nennt Beschriftung", async () => {
    const dev = await json("POST", `/api/racks/${f.r1}/devices`, { name: "Switch", type: "switch", position_u: 1, port_count: 8 });
    assert.equal(dev.status, 201, JSON.stringify(dev.body));
    const no = await json("PATCH", `/api/devices/${dev.body.device.id}`, { library_model: "generic-patch-24" });
    assert.equal(no.status, 409);
    assert.equal(no.body.code, "type_mismatch");
    const yes = await json("PATCH", `/api/devices/${dev.body.device.id}`, { library_model: "generic-patch-24", confirm_type_mismatch: true });
    assert.equal(yes.status, 200, JSON.stringify(yes.body));
    // Kabel an Port 2 mit Beschriftung → Meldung nennt sie
    const p2 = (await db.pool.query(`SELECT id FROM ports WHERE device_id = $1 AND port_number = 2`, [dev.body.device.id])).rows[0].id;
    await db.pool.query(`UPDATE ports SET label = 'NAS' WHERE id = $1`, [p2]);
    const peer = await json("POST", `/api/racks/${f.r1}/devices`, { name: "NAS", type: "server", position_u: 3, port_count: 1 });
    const pp = (await db.pool.query(`SELECT id FROM ports WHERE device_id = $1 LIMIT 1`, [peer.body.device.id])).rows[0].id;
    await db.pool.query(`INSERT INTO connections (port_a_id, port_b_id) VALUES ($1, $2)`, [p2, pp]);
    const less = await json("PATCH", `/api/devices/${dev.body.device.id}`, { port_count: 1 });
    assert.equal(less.status, 409);
    assert.match(less.body.error, /„NAS“/);
  });
}
