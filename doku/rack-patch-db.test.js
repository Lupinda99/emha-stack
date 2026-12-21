// Patchen und Gebäudeverkabelung gegen eine Wegwerf-Datenbank (2026-12-21): Migration 202612211000_schrank_dosen.sql,
// Patch-Schritte unter Sperre (stecken, Hinweis mit „trotzdem“, belegt, gleiches Gerät, fremder Kunde, Reihe als ein
// Schritt, Rückgängig, Umstecken), Dosen und Strecken am Patchfeld, Papierkorb samt Dosen, Dosenliste als CSV.
// Aufbau wie rack-raum-db.test.js; läuft nur mit TEST_DB=1.
"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("./test-db");

if (!enabled) {
  test("Patchen (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  const express = require("express");
  const registerRackRoutes = require("./rack-routes");
  const trash = require("./trash");

  let db, server, base;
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
    registerRackRoutes(app, {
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
      resolveLocationId: async (customerId) => {
        const { rows } = await db.pool.query(`SELECT id FROM locations WHERE customer_id = $1 ORDER BY id LIMIT 1`, [customerId]);
        return rows[0] ? rows[0].id : null;
      },
    });
    await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
    base = `http://127.0.0.1:${server.address().port}`;
    f.kunde = (await db.pool.query(`INSERT INTO customers (name) VALUES ('Patch-Kunde') RETURNING id`)).rows[0].id;
    f.fremd = (await db.pool.query(`INSERT INTO customers (name) VALUES ('Fremd-Kunde') RETURNING id`)).rows[0].id;
    f.loc = (await db.pool.query(`INSERT INTO locations (customer_id, name) VALUES ($1, 'Zentrale') RETURNING id`, [f.kunde])).rows[0].id;
    f.rack = (await json("POST", `/api/customers/${f.kunde}/racks`, { name: "Verteiler", height_u: 12 })).body.rack.id;
    f.rack2 = (await json("POST", `/api/customers/${f.kunde}/racks`, { name: "Etage", height_u: 12 })).body.rack.id;
    f.fremdRack = (await json("POST", `/api/customers/${f.fremd}/racks`, { name: "Fremd", height_u: 6 })).body.rack.id;
    const add = async (rack, body) => {
      const r = await json("POST", `/api/racks/${rack}/devices`, body);
      assert.equal(r.status, 201, JSON.stringify(r.body));
      return r.body.device.id;
    };
    f.pf = await add(f.rack, { name: "PF1", type: "patchpanel", position_u: 1, height_u: 1, port_count: 24 });
    f.sw = await add(f.rack, { name: "SW1", type: "switch", position_u: 2, height_u: 1, port_count: 24, sfp_port_count: 2, power_port_count: 1 });
    f.pf2 = await add(f.rack2, { name: "PF2", type: "patchpanel", position_u: 1, height_u: 1, port_count: 12 });
    f.sw2 = await add(f.rack2, { name: "SW2", type: "switch", position_u: 2, height_u: 1, port_count: 8 });
    f.fsw = await add(f.fremdRack, { name: "FSW", type: "switch", position_u: 1, height_u: 1, port_count: 8 });
  });

  after(async () => {
    await new Promise((r) => server.close(r));
    await db.drop();
  });

  async function json(method, path, body) {
    const res = await fetch(base + path, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    let parsed = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
    return { status: res.status, body: parsed, headers: res.headers };
  }
  const port = async (deviceId, n) => (await db.pool.query(`SELECT id FROM ports WHERE device_id = $1 AND port_number = $2`, [deviceId, n])).rows[0].id;
  const connCount = async () => Number((await db.pool.query(`SELECT COUNT(*) FROM connections`)).rows[0].count);
  const patch = (ops, extra = {}) => json("POST", `/api/customers/${f.kunde}/patch`, { ops, ...extra });

  test("Migration: Kabelfarbe mit Werteliste, Dose oder Strecke, je Port höchstens eine Rückseite", async () => {
    const a = await port(f.pf, 23);
    const b = await port(f.sw, 23);
    const c = (await db.pool.query(`INSERT INTO connections (port_a_id, port_b_id) VALUES ($1, $2) RETURNING *`, [a, b])).rows[0];
    assert.equal(c.cable_color, "", "Bestand ohne Farbe");
    await assert.rejects(db.pool.query(`UPDATE connections SET cable_color = 'lila' WHERE id = $1`, [c.id]));
    await db.pool.query(`DELETE FROM connections WHERE id = $1`, [c.id]);
    await assert.rejects(db.pool.query(`INSERT INTO patch_outlets (customer_id, port_id) VALUES ($1, $2)`, [f.kunde, a]), "Dose ohne Bezeichnung");
    await assert.rejects(db.pool.query(`INSERT INTO patch_outlets (customer_id, port_id, label, peer_port_id) VALUES ($1, $2, 'x', $3)`, [f.kunde, a, b]), "beides");
    await assert.rejects(db.pool.query(`INSERT INTO patch_outlets (customer_id, port_id, peer_port_id) VALUES ($1, $2, $2)`, [f.kunde, a]), "auf sich selbst");
    await db.pool.query(`INSERT INTO patch_outlets (customer_id, port_id, label) VALUES ($1, $2, '9.99')`, [f.kunde, a]);
    await assert.rejects(db.pool.query(`INSERT INTO patch_outlets (customer_id, port_id, label) VALUES ($1, $2, '9.98')`, [f.kunde, a]), "zweite Rückseite");
    await db.pool.query(`DELETE FROM patch_outlets WHERE port_id = $1`, [a]);
  });

  test("Stecken: Vorgaben werden gespeichert, Rückgängig löscht das eigene frische Kabel wirklich", async () => {
    const a = await port(f.pf, 1);
    const b = await port(f.sw, 1);
    const r = await patch([{ op: "connect", port_a_id: a, port_b_id: b, purpose: "", cable_color: "blau", cable_type: "Cat6a", length_cm: 50 }], { label: "x" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const c = r.body.results[0].connection;
    assert.deepEqual([c.cable_color, c.cable_type, c.length_cm, c.created_by], ["blau", "Cat6a", 50, "tester"]);
    assert.deepEqual(r.body.undo, [{ op: "disconnect", id: c.id, undo: true }]);
    const u = await patch(r.body.undo);
    assert.equal(u.status, 200);
    assert.equal((await db.pool.query(`SELECT COUNT(*) FROM record_trash WHERE table_name = 'connections' AND record_id = $1`, [c.id])).rows[0].count, "0", "kein Papierkorb-Eintrag für einen Fehlklick");
    assert.equal(await connCount(), 0);
    // Rückgängig des Rückgängig steckt wieder
    const again = await patch(u.body.undo);
    assert.equal(again.status, 200);
    assert.equal(await connCount(), 1);
    await patch(again.body.undo);
  });

  test("Ablehnen vor dem Schreiben: belegt, gleiches Gerät, Strom ↔ Daten, fremder Kunde, unbekannte Farbe", async () => {
    const a = await port(f.pf, 2);
    const b = await port(f.sw, 2);
    assert.equal((await patch([{ op: "connect", port_a_id: a, port_b_id: b }])).status, 200);
    const busy = await patch([{ op: "connect", port_a_id: a, port_b_id: await port(f.sw, 3) }]);
    assert.equal(busy.status, 409);
    assert.match(busy.body.error, /belegt/);
    const same = await patch([{ op: "connect", port_a_id: await port(f.sw, 4), port_b_id: await port(f.sw, 5) }]);
    assert.equal(same.status, 409);
    assert.match(same.body.error, /dasselbe Gerät|gleiche Gerät|selben Gerät/);
    const power = await patch([{ op: "connect", port_a_id: await port(f.sw, 27), port_b_id: await port(f.sw2, 1) }]);
    assert.equal(power.status, 409);
    const fremd = await patch([{ op: "connect", port_a_id: await port(f.sw, 6), port_b_id: await port(f.fsw, 1) }]);
    assert.equal(fremd.status, 404, "fremder Port wie nicht vorhanden");
    const color = await patch([{ op: "connect", port_a_id: await port(f.sw, 6), port_b_id: await port(f.sw2, 6), cable_color: "lila" }]);
    assert.equal(color.status, 400);
    assert.equal(await connCount(), 1, "nichts halb geschrieben");
  });

  test("Hinweis statt Verbot: RJ45 ↔ SFP braucht „trotzdem“", async () => {
    const op = { op: "connect", port_a_id: await port(f.sw2, 7), port_b_id: await port(f.sw, 25) };
    const first = await patch([op]);
    assert.equal(first.status, 409);
    assert.equal(first.body.needs_confirm, true);
    assert.ok(first.body.warnings.length >= 1);
    const ok = await patch([op], { confirm: true });
    assert.equal(ok.status, 200);
    await patch(ok.body.undo);
  });

  test("Reihe patchen: alles oder nichts in einer Transaktion", async () => {
    const before = await connCount();
    const ops = [];
    for (let n = 3; n <= 8; n++) ops.push({ op: "connect", port_a_id: await port(f.pf, n), port_b_id: await port(f.sw, n) });
    // Port 2 des Switches ist schon belegt → ganze Reihe abgelehnt
    const bad = await patch([...ops, { op: "connect", port_a_id: await port(f.pf, 9), port_b_id: await port(f.sw, 2) }]);
    assert.equal(bad.status, 409);
    assert.ok(Array.isArray(bad.body.problems) && bad.body.problems.length === 1);
    assert.equal(await connCount(), before);
    // Derselbe Port zweimal in einer Reihe → abgelehnt
    const twice = await patch([ops[0], { op: "connect", port_a_id: await port(f.pf, 3), port_b_id: await port(f.sw, 9) }]);
    assert.equal(twice.status, 409);
    const good = await patch(ops, { label: "Reihe" });
    assert.equal(good.status, 200);
    assert.equal(await connCount(), before + 6);
    assert.equal(good.body.undo.length, 6);
    f.rowUndo = good.body.undo;
  });

  test("Umstecken und Trennen: Umstecken behält die Verbindung, Trennen legt sie in den Papierkorb", async () => {
    const c = (await db.pool.query(`SELECT * FROM connections WHERE port_a_id = $1 OR port_b_id = $1`, [await port(f.sw, 8)])).rows[0];
    const from = await port(f.sw, 8);
    const to = await port(f.sw, 20);
    const mv = await patch([{ op: "move", id: c.id, from_port_id: from, to_port_id: to }]);
    assert.equal(mv.status, 200, JSON.stringify(mv.body));
    const moved = (await db.pool.query(`SELECT * FROM connections WHERE id = $1`, [c.id])).rows[0];
    assert.ok(moved.port_a_id === to || moved.port_b_id === to);
    assert.deepEqual(mv.body.undo, [{ op: "move", id: c.id, from_port_id: to, to_port_id: from }]);
    assert.equal((await patch(mv.body.undo)).status, 200);
    const cut = await patch([{ op: "disconnect", id: c.id }]);
    assert.equal(cut.status, 200);
    assert.equal((await db.pool.query(`SELECT COUNT(*) FROM record_trash WHERE table_name = 'connections' AND record_id = $1`, [c.id])).rows[0].count, "1");
    // Rückgängig steckt neu (mit denselben Angaben)
    const back = await patch(cut.body.undo);
    assert.equal(back.status, 200);
    const again = await patch([{ op: "disconnect", id: c.id }]);
    assert.equal(again.status, 409, "die getrennte Verbindung gibt es nicht mehr");
  });

  test("Dosen: Massenpflege, Strecke zwischen zwei Patchfeldern (zwei Zeilen), nur an Patchfeldern, Löschen", async () => {
    const items = [];
    for (let n = 1; n <= 4; n++) items.push({ port_id: await port(f.pf, n), label: `2.0${n}`, room: "Büro 2", location_id: f.loc, note: "" });
    const r = await json("PUT", `/api/customers/${f.kunde}/outlets`, { items });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const rows = (await db.pool.query(`SELECT * FROM patch_outlets WHERE customer_id = $1 ORDER BY label`, [f.kunde])).rows;
    assert.deepEqual(rows.map((x) => x.label), ["2.01", "2.02", "2.03", "2.04"]);
    assert.equal(rows[0].location_id, f.loc);
    // Strecke PF1/10 ↔ PF2/1
    const t = await json("PUT", `/api/customers/${f.kunde}/outlets`, { items: [{ port_id: await port(f.pf, 10), peer_port_id: await port(f.pf2, 1) }] });
    assert.equal(t.status, 200, JSON.stringify(t.body));
    const link = (await db.pool.query(`SELECT port_id, peer_port_id FROM patch_outlets WHERE peer_port_id IS NOT NULL ORDER BY port_id`)).rows;
    assert.equal(link.length, 2, "je Ende eine Zeile");
    // Switch-Port ist kein Patchfeld → abgelehnt; fremder Standort → abgelehnt; zu lange Bezeichnung → abgelehnt
    assert.equal((await json("PUT", `/api/customers/${f.kunde}/outlets`, { items: [{ port_id: await port(f.sw, 12), label: "x" }] })).status, 400);
    const fremdLoc = (await db.pool.query(`INSERT INTO locations (customer_id, name) VALUES ($1, 'F') RETURNING id`, [f.fremd])).rows[0].id;
    assert.notEqual((await json("PUT", `/api/customers/${f.kunde}/outlets`, { items: [{ port_id: await port(f.pf, 5), label: "x", location_id: fremdLoc }] })).status, 200);
    assert.equal((await json("PUT", `/api/customers/${f.kunde}/outlets`, { items: [{ port_id: await port(f.pf, 5), label: "x".repeat(41) }] })).status, 400);
    // Strecke neu belegen: altes Gegenende wird mit entfernt
    const t2 = await json("PUT", `/api/customers/${f.kunde}/outlets`, { items: [{ port_id: await port(f.pf, 10), peer_port_id: await port(f.pf2, 2) }] });
    assert.equal(t2.status, 200);
    const link2 = (await db.pool.query(`SELECT port_id FROM patch_outlets WHERE peer_port_id IS NOT NULL ORDER BY port_id`)).rows.map((x) => x.port_id);
    assert.deepEqual(link2.sort((x, y) => x - y), [await port(f.pf, 10), await port(f.pf2, 2)].sort((x, y) => x - y));
    // Leeren
    const clr = await json("PUT", `/api/customers/${f.kunde}/outlets`, { items: [], clear: [await port(f.pf, 4)] });
    assert.equal(clr.status, 200);
    assert.equal((await db.pool.query(`SELECT COUNT(*) FROM patch_outlets WHERE port_id = $1`, [await port(f.pf, 4)])).rows[0].count, "0");
  });

  test("Lesen: Patch-Daten mit Dosen und Farbe; CSV mit Weg, ohne Formelstart", async () => {
    await db.pool.query(`UPDATE patch_outlets SET note = '=SUMME(A1)' WHERE port_id = $1`, [await port(f.pf, 1)]);
    const d = await json("GET", `/api/customers/${f.kunde}/patch`);
    assert.equal(d.status, 200);
    assert.ok(d.body.outlets.some((o) => o.label === "2.01" && o.location_name === "Zentrale"));
    assert.ok(d.body.connections.every((c) => "cable_color" in c));
    assert.equal((await json("GET", `/api/customers/999999/patch`)).status, 404);
    const csv = await fetch(`${base}/api/customers/${f.kunde}/outlets.csv`);
    assert.equal(csv.status, 200);
    const text = await csv.text();
    assert.match(text, /2\.01/);
    assert.match(text, /PF1/);
    assert.match(text, /'=SUMME/, "Formel entschärft");
  });

  test("Papierkorb: Gerät mit Dosen und Strecke geht samt Rückseite und kommt mit ihr zurück", async () => {
    const before = (await db.pool.query(`SELECT port_id, label, peer_port_id FROM patch_outlets ORDER BY port_id`)).rows;
    const del = await json("DELETE", `/api/devices/${f.pf}`);
    assert.ok(del.status === 200 || del.status === 204, JSON.stringify(del.body));
    assert.equal((await db.pool.query(`SELECT COUNT(*) FROM patch_outlets WHERE port_id IN (SELECT id FROM ports WHERE device_id = $1)`, [f.pf])).rows[0].count, "0");
    const t = (await db.pool.query(`SELECT id FROM record_trash WHERE table_name = 'devices' AND record_id = $1`, [f.pf])).rows[0];
    const client = await db.pool.connect();
    try {
      await client.query("BEGIN");
      await trash.restoreFromTrash(client, t.id);
      await client.query("COMMIT");
    } finally {
      client.release();
    }
    const after = (await db.pool.query(`SELECT port_id, label, peer_port_id FROM patch_outlets ORDER BY port_id`)).rows;
    assert.deepEqual(after, before);
  });
}
