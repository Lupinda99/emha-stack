// Patchen und Gebäudeverkabelung gegen eine Wegwerf-Datenbank (2026-12-21): Migration 202612211000_schrank_dosen.sql,
// Patch-Schritte unter Sperre (stecken, Hinweis mit „trotzdem“, belegt, gleiches Gerät, fremder Kunde, Reihe als ein
// Schritt, Rückgängig, Umstecken), Dosen und Strecken am Patchfeld, Papierkorb samt Dosen, Dosenliste als CSV.
// Review 3 (2026-12-21): Rechte (B1/W1, Kopfzeile x-no-delete = ohne doku.delete), Rückgängig nur mit gültigem
// Nachweis und unverändertem Stand (W3, Kopfzeile x-user = anderer Benutzer), Strecken nur als Ganzes zurück (W4).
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

  const audits = [];   // Verlaufseinträge, die die Routen schreiben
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
      logAudit: async (_db, entry) => { audits.push(entry); },
      currentUser: (req) => req.headers["x-user"] || "tester",
      hasPermission: (req, perm) => !(perm === "doku.delete" && req.headers["x-no-delete"]),
      requirePermission: (req, res, perm) => {
        if (!(perm === "doku.delete" && req.headers["x-no-delete"])) return true;
        res.status(403).json({ error: "Dafür fehlt das Recht.", permission: perm });
        return false;
      },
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
    await db.pool.query(`INSERT INTO locations (customer_id, name) VALUES ($1, 'Fremd-Standort')`, [f.fremd]);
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
    f.pf3 = await add(f.rack2, { name: "PF3", type: "patchpanel", position_u: 4, height_u: 1, port_count: 4, power_port_count: 1 });
  });

  after(async () => {
    await new Promise((r) => server.close(r));
    await db.drop();
  });

  async function json(method, path, body, headers = {}) {
    const res = await fetch(base + path, { method, headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    let parsed = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
    return { status: res.status, body: parsed, headers: res.headers };
  }
  const port = async (deviceId, n) => (await db.pool.query(`SELECT id FROM ports WHERE device_id = $1 AND port_number = $2`, [deviceId, n])).rows[0].id;
  const connCount = async () => Number((await db.pool.query(`SELECT COUNT(*) FROM connections`)).rows[0].count);
  const SESSION = "sitzung-tester-1";
  const patch = (ops, extra = {}, headers = {}) => json("POST", `/api/customers/${f.kunde}/patch`, { session: SESSION, ops, ...extra }, headers);
  const NO_DELETE = { "x-no-delete": "1" };
  const trashCount = async (table, id) => Number((await db.pool.query(`SELECT COUNT(*) FROM record_trash WHERE table_name = $1 AND record_id = $2`, [table, id])).rows[0].count);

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

  test("Stecken: Vorgaben werden gespeichert; Rückgängig mit Nachweis auch ohne Löschrecht, aber in den Papierkorb (B1)", async () => {
    const a = await port(f.pf, 1);
    const b = await port(f.sw, 1);
    const r = await patch([{ op: "connect", port_a_id: a, port_b_id: b, purpose: "", cable_color: "blau", cable_type: "Cat6a", length_cm: 50 }], { label: "x" }, NO_DELETE);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const c = r.body.results[0].connection;
    assert.deepEqual([c.cable_color, c.cable_type, c.length_cm, c.created_by], ["blau", "Cat6a", 50, "tester"]);
    assert.equal(r.body.undo.length, 1);
    assert.deepEqual([r.body.undo[0].op, r.body.undo[0].id, typeof r.body.undo[0].undo_token], ["disconnect", c.id, "string"]);
    const u = await patch(r.body.undo, {}, NO_DELETE);
    assert.equal(u.status, 200, JSON.stringify(u.body));
    assert.equal(await trashCount("connections", c.id), 1, "auch Rückgängig geht in den Papierkorb, nie endgültig");
    assert.equal(await connCount(), 0);
    // Rückgängig des Rückgängig steckt wieder
    const again = await patch(u.body.undo);
    assert.equal(again.status, 200);
    assert.equal(await connCount(), 1);
    await patch(again.body.undo);
  });

  // Der Verlauf muss hinterher sagen, was wo gesteckt war (2026-12-23): Anschluss an beiden Enden, der Schrank im Detail.
  test("Verlauf: gesteckt, umgesteckt, getrennt – mit Anschluss und Schrank, im Patch-Modus wie über die Einzelrouten", async () => {
    const mine = () => audits.filter((x) => x.entityType === "connection").pop();
    const c = (await patch([{ op: "connect", port_a_id: await port(f.pf, 2), port_b_id: await port(f.sw, 2) }], { label: "Liste.csv" })).body.results[0].connection;
    assert.deepEqual([mine().entityName, mine().action, mine().detail], ["PF1 Port 2 ↔ SW1 Port 2", "created", "Liste.csv · Schrank Verteiler"]);
    await patch([{ op: "move", id: c.id, from_port_id: await port(f.sw, 2), to_port_id: await port(f.sw2, 3) }]);
    assert.deepEqual([mine().entityName, mine().action, mine().detail], ["PF1 Port 2 ↔ SW2 Port 3", "updated", "Umgesteckt: SW1 Port 2 → SW2 Port 3 · Schränke Verteiler und Etage"]);
    await json("PATCH", `/api/connections/${c.id}`, { note: "neu" });
    assert.deepEqual([mine().entityName, mine().detail], ["PF1 Port 2 ↔ SW2 Port 3", "Geändert: Notiz · Schränke Verteiler und Etage"]);
    assert.equal((await json("DELETE", `/api/connections/${c.id}`)).status, 204);
    assert.deepEqual([mine().entityName, mine().action, mine().detail], ["PF1 Port 2 ↔ SW2 Port 3", "deleted", "Schränke Verteiler und Etage"]);
    const name = (await db.pool.query(`SELECT payload->>'displayName' AS name FROM record_trash WHERE table_name = 'connections' AND record_id = $1`, [c.id])).rows[0].name;
    assert.equal(name, "PF1 Port 2 ↔ SW2 Port 3", "auch der Papierkorb nennt die Anschlüsse");
    // Über die Einzelroute (Klick in der Schrankansicht) steht dasselbe da; SFP zählt ab 1.
    const single = await json("POST", "/api/connections", { port_a_id: await port(f.pf, 3), port_b_id: await port(f.sw, 25) });
    assert.equal(single.status, 201, JSON.stringify(single.body));
    assert.deepEqual([mine().entityName, mine().action, mine().detail], ["PF1 Port 3 ↔ SW1 SFP 1", "created", "Schrank Verteiler"]);
    await patch([{ op: "disconnect", id: single.body.connection.id }]);
    assert.deepEqual([mine().action, mine().detail], ["deleted", "Schrank Verteiler"]);
    // Schrankliste: Lage und Typ je Einbau für das kleine Bild des Schranks.
    const audit = audits.filter((x) => x.entityType === "device" && x.action === "created").map((x) => x.detail);
    assert.ok(audit.some((d) => / · Schrank Verteiler$/.test(d)), "auch Geräte nennen ihren Schrank");
  });

  // Raum auf einen Blick / Schränke nebeneinander (2026-12-21): direkt zwischen zwei Schränken patchen braucht keine neue
  // Schreiblogik — die Route grenzt nur nach Kunde ab, nicht nach Schrank, Raum oder Standort.
  test("Stecken zwischen zwei Schränken an verschiedenen Standorten, ohne Raum; Rückgängig wie gewohnt", async () => {
    const loc2 = (await db.pool.query(`INSERT INTO locations (customer_id, name) VALUES ($1, 'Außenstelle') RETURNING id`, [f.kunde])).rows[0].id;
    const prev = (await db.pool.query(`SELECT location_id, room_id FROM racks WHERE id = $1`, [f.rack2])).rows[0];
    await db.pool.query(`UPDATE racks SET location_id = $2 WHERE id = $1`, [f.rack2, loc2]);
    try {
      const before = await connCount();
      const a = await port(f.sw, 20);
      const b = await port(f.sw2, 7);
      const r = await patch([{ op: "connect", port_a_id: a, port_b_id: b, purpose: "uplink" }], {}, NO_DELETE);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      const c = r.body.results[0].connection;
      assert.deepEqual([c.port_a_id, c.port_b_id].sort(), [a, b].sort());
      assert.equal(prev.room_id, null, "beide Schränke ohne Raum");
      assert.equal(await connCount(), before + 1);
      assert.equal((await patch(r.body.undo, {}, NO_DELETE)).status, 200);
      assert.equal(await connCount(), before);
    } finally {
      await db.pool.query(`UPDATE racks SET location_id = $2 WHERE id = $1`, [f.rack2, prev.location_id]);
    }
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
    const { undo_token: moveToken, ...moveBack } = mv.body.undo[0];
    assert.deepEqual(moveBack, { op: "move", id: c.id, from_port_id: to, to_port_id: from });
    assert.equal(typeof moveToken, "string");
    assert.equal((await patch(mv.body.undo)).status, 200);
    const cut = await patch([{ op: "disconnect", id: c.id }]);
    assert.equal(cut.status, 200);
    assert.equal((await db.pool.query(`SELECT COUNT(*) FROM record_trash WHERE table_name = 'connections' AND record_id = $1`, [c.id])).rows[0].count, "1");
    // Rückgängig holt dieses Kabel aus dem Papierkorb zurück
    const back = await patch(cut.body.undo);
    assert.equal(back.status, 200);
    assert.equal(back.body.results[0].connection.id, c.id);
    assert.equal((await patch([{ op: "disconnect", id: c.id }])).status, 200);
    const again = await patch([{ op: "disconnect", id: c.id }]);
    assert.equal(again.status, 404, "die getrennte Verbindung gibt es nicht mehr – wie eine fremde (K3)");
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
    // Strecke neu belegen: altes Gegenende wird mit entfernt – erst nach Rückfrage (K6), dann in den Papierkorb
    const t2body = { items: [{ port_id: await port(f.pf, 10), peer_port_id: await port(f.pf2, 2) }] };
    const ask = await json("PUT", `/api/customers/${f.kunde}/outlets`, t2body);
    assert.equal(ask.status, 409);
    assert.equal(ask.body.needs_confirm, true);
    const t2 = await json("PUT", `/api/customers/${f.kunde}/outlets`, { ...t2body, confirm: true });
    assert.equal(t2.status, 200, JSON.stringify(t2.body));
    const link2 = (await db.pool.query(`SELECT port_id FROM patch_outlets WHERE peer_port_id IS NOT NULL ORDER BY port_id`)).rows.map((x) => x.port_id);
    assert.deepEqual(link2.sort((x, y) => x - y), [await port(f.pf, 10), await port(f.pf2, 2)].sort((x, y) => x - y));
    // Leeren
    const clr = await json("PUT", `/api/customers/${f.kunde}/outlets`, { items: [], clear: [await port(f.pf, 4)] });
    assert.equal(clr.status, 200);
    assert.equal((await db.pool.query(`SELECT COUNT(*) FROM patch_outlets WHERE port_id = $1`, [await port(f.pf, 4)])).rows[0].count, "0");
    const outletAudit = audits.filter((x) => /^Gebäudeverkabelung/.test(x.detail || ""));
    assert.ok(outletAudit.length >= 3 && outletAudit.every((x) => / · Schrank (?:Verteiler|Etage)$/.test(x.detail)), "Dosen und Strecken nennen ihren Schrank");
  });

  test("Seite eines Schrankgeräts: der Verlauf nennt auch seine Kabel, aber nicht die eines gleichnamigen Geräts in einem anderen Schrank", async () => {
    const log = (type, name, action, detail) => db.pool.query(
      `INSERT INTO audit_log (customer_id, entity_type, entity_name, action, detail, actor) VALUES ($1, $2, $3, $4, $5, 'tester')`, [f.kunde, type, name, action, detail]);
    await log("device", "PF1", "created", "vorn, HE 1 · Schrank Verteiler");
    await log("connection", "PF1 Port 7 ↔ SW1 Port 3", "created", "Schrank Verteiler");
    await log("connection", "SW1 Port 4 ↔ PF1 Port 8", "created", "Schränke Verteiler und Etage");
    await log("connection", "PF1 Port 9 ↔ SW2 Port 1", "created", "Schrank Etage");
    await log("connection", "PF10 Port 1 ↔ SW1 Port 5", "created", "Schrank Verteiler");
    const { status, body } = await json("GET", `/api/devices/${f.pf}/detail`);
    assert.equal(status, 200);
    assert.deepEqual(body.audit.map((x) => x.title).sort(), [
      "Gerät im Schrank „PF1“ angelegt", "Kabel gesteckt: PF1 Port 7 ↔ SW1 Port 3", "Kabel gesteckt: SW1 Port 4 ↔ PF1 Port 8",
    ]);
    assert.equal(body.audit.filter((x) => x.sub === "cable.created").length, 2);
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
  const restoreTrash = async (table, recordId) => {
    const t = (await db.pool.query(`SELECT id FROM record_trash WHERE table_name = $1 AND record_id = $2 ORDER BY id DESC LIMIT 1`, [table, recordId])).rows[0];
    assert.ok(t, `Papierkorb-Eintrag ${table}/${recordId}`);
    const client = await db.pool.connect();
    try {
      await client.query("BEGIN");
      const r = await trash.restoreFromTrash(client, t.id);
      await client.query("COMMIT");
      return { ok: true, ...r };
    } catch (err) {
      await client.query("ROLLBACK");
      return { ok: false, error: err };
    } finally {
      client.release();
    }
  };
  const outletAt = async (portId) => (await db.pool.query(`SELECT * FROM patch_outlets WHERE port_id = $1`, [portId])).rows[0];
  const putOutlets = (body, headers) => json("PUT", `/api/customers/${f.kunde}/outlets`, body, headers);

  test("B1: ohne doku.delete kein Trennen, kein Umstecken; fremde Verbindung antwortet wie eine unbekannte (K3)", async () => {
    const r = await patch([{ op: "connect", port_a_id: await port(f.pf, 12), port_b_id: await port(f.sw, 12) }]);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const c = r.body.results[0].connection;
    const cut = await patch([{ op: "disconnect", id: c.id }], {}, NO_DELETE);
    assert.equal(cut.status, 403);
    assert.equal(cut.body.permission, "doku.delete");
    const flag = await patch([{ op: "disconnect", id: c.id, undo: true }], {}, NO_DELETE);
    assert.equal(flag.status, 403, "der alte Client-Schalter öffnet nichts");
    const mv = await patch([{ op: "move", id: c.id, from_port_id: await port(f.sw, 12), to_port_id: await port(f.sw, 21) }], {}, NO_DELETE);
    assert.equal(mv.status, 403);
    const still = (await db.pool.query(`SELECT port_a_id, port_b_id FROM connections WHERE id = $1`, [c.id])).rows[0];
    assert.deepEqual(still, { port_a_id: c.port_a_id, port_b_id: c.port_b_id });
    // Fremde Verbindung: 404 wie eine, die es nicht gibt; ihre Ports bleiben unberührt.
    const fc = (await db.pool.query(`INSERT INTO connections (port_a_id, port_b_id) VALUES ($1, $2) RETURNING id`, [await port(f.fsw, 1), await port(f.fsw, 2)])).rows[0].id;
    const fremd = await patch([{ op: "disconnect", id: fc }]);
    const unbekannt = await patch([{ op: "disconnect", id: 2147483000 }]);
    assert.equal(fremd.status, 404);
    assert.deepEqual(fremd.body, unbekannt.body);
    assert.equal((await patch([{ op: "disconnect", id: "99999999999" }])).status, 400, "zu große Kennung → 400, nicht 500 (K4)");
    await db.pool.query(`DELETE FROM connections WHERE id = $1`, [fc]);
    assert.equal((await patch([{ op: "disconnect", id: c.id }])).status, 200);
  });

  test("W3: Rückgängig nach fremder Änderung, aus anderer Sitzung oder von anderem Benutzer wird abgelehnt", async () => {
    const r = await patch([{ op: "connect", port_a_id: await port(f.pf, 13), port_b_id: await port(f.sw, 13) }], {}, NO_DELETE);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const c = r.body.results[0].connection;
    assert.equal((await patch(r.body.undo, { session: "andere-sitzung-9" }, NO_DELETE)).status, 409);
    assert.equal((await patch(r.body.undo, {}, { ...NO_DELETE, "x-user": "bert" })).status, 409);
    // Jemand bearbeitet die Verbindung (wie PUT /api/connections/:id): Rückgängig würde das überschreiben.
    await db.pool.query(`UPDATE connections SET note = 'von Bert' WHERE id = $1`, [c.id]);
    const late = await patch(r.body.undo, {}, NO_DELETE);
    assert.equal(late.status, 409);
    assert.match(late.body.error, /inzwischen geändert/);
    assert.equal((await patch(r.body.undo)).status, 409, "auch mit Löschrecht nicht über fremde Änderungen hinweg");
    assert.ok((await db.pool.query(`SELECT 1 FROM connections WHERE id = $1`, [c.id])).rows.length, "Verbindung steht noch");
    // Umstecken zurück, nachdem jemand anders umgesteckt hat: abgelehnt.
    const mv = await patch([{ op: "move", id: c.id, from_port_id: await port(f.sw, 13), to_port_id: await port(f.sw, 14) }]);
    assert.equal(mv.status, 200, JSON.stringify(mv.body));
    await db.pool.query(`UPDATE connections SET port_b_id = $2 WHERE id = $1 AND port_b_id = $3`, [c.id, await port(f.sw, 15), await port(f.sw, 14)]);
    await db.pool.query(`UPDATE connections SET port_a_id = $2 WHERE id = $1 AND port_a_id = $3`, [c.id, await port(f.sw, 15), await port(f.sw, 14)]);
    assert.equal((await patch(mv.body.undo)).status, 409);
    assert.equal((await patch([{ op: "disconnect", id: c.id }])).status, 200);
  });

  // Gemeldet am 22.12.: Stecken, Trennen, zweimal Rückgängig – der zweite Schritt fand das Kabel nicht, weil das erste Rückgängig ein
  // neues anlegte. Jetzt kommt dasselbe Kabel aus dem Papierkorb zurück, und alle früheren Schritte passen weiter.
  test("Rückgängig über ein Trennen hinweg: dasselbe Kabel kommt zurück, frühere Schritte gelten weiter", async () => {
    const [a, b, z] = [await port(f.pf, 18), await port(f.sw, 18), await port(f.sw, 19)];
    const put = await patch([{ op: "connect", port_a_id: a, port_b_id: b, note: "hin und her" }]);
    const c = put.body.results[0].connection;
    const mv = await patch([{ op: "move", id: c.id, from_port_id: b, to_port_id: z }]);
    const cut = await patch([{ op: "disconnect", id: c.id }]);
    assert.equal(await trashCount("connections", c.id), 1);

    const back = await patch(cut.body.undo);
    assert.equal(back.status, 200, JSON.stringify(back.body));
    assert.deepEqual([back.body.results[0].connection.id, back.body.results[0].connection.note, back.body.results[0].connection.port_b_id], [c.id, "hin und her", z]);
    assert.equal(await trashCount("connections", c.id), 0, "kein zweites Exemplar im Papierkorb");
    assert.equal((await patch(mv.body.undo)).status, 200, "Umstecken zurück");
    const gone = await patch(put.body.undo, {}, NO_DELETE);
    assert.equal(gone.status, 200, JSON.stringify(gone.body));
    assert.equal((await db.pool.query(`SELECT 1 FROM connections WHERE id = $1`, [c.id])).rows.length, 0);

    // Hat jemand den Eintrag inzwischen geleert, wird neu gesteckt; ein fremder Nachweis holt nichts zurück.
    const again = await patch([{ op: "connect", port_a_id: a, port_b_id: b }]);
    const id = again.body.results[0].connection.id;
    const { undo } = (await patch([{ op: "disconnect", id }])).body;
    const other = await patch(undo, { session: "andere-sitzung-9" });
    assert.notEqual(other.body.results[0].connection.id, id, "andere Sitzung: neues Kabel, der Papierkorb bleibt");
    assert.equal(await trashCount("connections", id), 1);
    const newId = other.body.results[0].connection.id;
    const { undo: undo2 } = (await patch([{ op: "disconnect", id: newId }])).body;
    await db.pool.query(`DELETE FROM record_trash WHERE table_name = 'connections'`);
    const fresh = await patch(undo2);
    assert.equal(fresh.status, 200, JSON.stringify(fresh.body));
    await patch([{ op: "disconnect", id: fresh.body.results[0].connection.id }]);
  });

  test("W1/K6/K7: Dosen – Text ändern ohne Löschrecht, Abnehmen/Ersetzen nur mit Recht, nach Rückfrage und in den Papierkorb", async () => {
    const p15 = await port(f.pf, 15);
    assert.equal((await putOutlets({ items: [{ port_id: p15, label: "3.15", room: "Lager" }] }, NO_DELETE)).status, 200);
    const before = await outletAt(p15);
    const txt = await putOutlets({ items: [{ port_id: p15, label: "3.15", room: "Büro 3" }] }, NO_DELETE);
    assert.equal(txt.status, 200, JSON.stringify(txt.body));
    const after = await outletAt(p15);
    assert.deepEqual([after.id, after.room], [before.id, "Büro 3"], "Text ändern = dieselbe Zeile");
    assert.equal((await putOutlets({ items: [], clear: [p15] }, NO_DELETE)).status, 403);
    assert.equal((await putOutlets({ items: [{ port_id: p15, peer_port_id: await port(f.pf2, 7) }] }, NO_DELETE)).status, 403);
    assert.equal((await outletAt(p15)).label, "3.15", "nichts geändert");
    // Strecke auf einen Gegen-Port mit Dose: Rückfrage, dann Dose in den Papierkorb.
    const q7 = await port(f.pf2, 7);
    assert.equal((await putOutlets({ items: [{ port_id: q7, label: "4.07" }] })).status, 200);
    const dose = await outletAt(q7);
    const p16 = await port(f.pf, 16);
    const body = { items: [{ port_id: p16, peer_port_id: q7 }] };
    const ask = await putOutlets(body);
    assert.equal(ask.status, 409);
    assert.equal(ask.body.needs_confirm, true);
    assert.match(ask.body.warnings.join(" "), /4\.07/);
    const ok = await putOutlets({ ...body, confirm: true });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(await trashCount("patch_outlets", dose.id), 1);
    // Doppelt gesendet: keine Änderung, kein weiterer Papierkorb-Eintrag.
    const twice = await putOutlets({ ...body, confirm: true });
    assert.deepEqual([twice.status, twice.body.changed, twice.body.removed], [200, 0, 0]);
    // Die Dose kommt nicht zurück, solange die Strecke dort aufliegt.
    const blocked = await restoreTrash("patch_outlets", dose.id);
    assert.equal(blocked.ok, false);
    assert.ok(blocked.error instanceof trash.TrashConflictError);
    // Strecke abnehmen: beide Zeilen in einem Papierkorb-Eintrag, zurück nur als Ganzes.
    const main = await outletAt(p16);
    assert.equal((await putOutlets({ items: [], clear: [p16] })).status, 200);
    assert.equal(await outletAt(p16), undefined);
    assert.equal(await outletAt(q7), undefined);
    const back = await restoreTrash("patch_outlets", main.id);
    assert.equal(back.ok, true, back.error && back.error.message);
    assert.equal((await outletAt(p16)).peer_port_id, q7);
    assert.equal((await outletAt(q7)).peer_port_id, p16);
    // K7: Strom-Port eines Patchfelds trägt keine Strecke.
    const power = (await db.pool.query(`SELECT id FROM ports WHERE device_id = $1 AND kind = 'power'`, [f.pf3])).rows[0].id;
    assert.equal((await putOutlets({ items: [{ port_id: await port(f.pf, 17), peer_port_id: power }] })).status, 400);
  });

  test("W4: Strecke kommt mit dem Gerät nur als Ganzes zurück, nie halb", async () => {
    const p18 = await port(f.pf, 18);
    const q9 = await port(f.pf2, 9);
    assert.equal((await putOutlets({ items: [{ port_id: p18, peer_port_id: q9 }] })).status, 200);
    const del = await json("DELETE", `/api/devices/${f.pf2}`);
    assert.ok(del.status === 200 || del.status === 204, JSON.stringify(del.body));
    assert.equal(await outletAt(p18), undefined, "Gegen-Zeile per CASCADE weg");
    assert.equal((await putOutlets({ items: [{ port_id: p18, label: "5.18" }] })).status, 200);
    const r = await restoreTrash("devices", f.pf2);
    assert.equal(r.ok, true, r.error && r.error.message);
    assert.ok(r.skipped.some((t) => /^Strecke PF1 .*PF2 .*bleibt im Papierkorb/.test(t)), JSON.stringify(r.skipped));
    assert.equal((await outletAt(p18)).label, "5.18");
    assert.equal(await outletAt(q9), undefined, "keine halbe Strecke am wiederhergestellten Patchfeld");
  });

  // Befund 2026-12-21: Verringern der Portzahl/Modellwechsel löschte Ports mit Dose; CASCADE nahm die Dose still mit.
  test("Ports mit Dose oder Strecke (auch nur als Gegenende) lassen sich nicht wegnehmen", async () => {
    const mk = async (name, pos, n) => {
      const r = await json("POST", `/api/racks/${f.rack2}/devices`, { name, type: "patchpanel", position_u: pos, height_u: 1, port_count: n });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      return r.body.device.id;
    };
    const pd = await mk("PF-Dose", 10, 8);
    const pz = await mk("PF-Ziel", 11, 8);
    await db.pool.query(`INSERT INTO patch_outlets (customer_id, port_id, label, room) VALUES ($1, $2, '2.05', 'Büro')`, [f.kunde, await port(pd, 6)]);
    // Strecke nur in einer Richtung eingetragen: PF-Ziel Port 7 hängt nur als peer_port_id daran.
    await db.pool.query(`INSERT INTO patch_outlets (customer_id, port_id, peer_port_id) VALUES ($1, $2, $3)`, [f.kunde, await port(pd, 1), await port(pz, 7)]);

    let r = await json("PATCH", `/api/devices/${pd}`, { port_count: 4 });
    assert.equal(r.status, 409);
    assert.match(r.body.error, /Anschlüsse lassen sich nicht verringern/);
    assert.match(r.body.error, /„PF-Dose“ ist die Dose „2\.05“ \(Büro\) aufgelegt – erst abnehmen/);
    assert.deepEqual(r.body.ports, [6]);
    r = await json("PATCH", `/api/devices/${pz}`, { port_count: 6 });
    assert.equal(r.status, 409);
    assert.match(r.body.error, /ist die Strecke zu „PF-Dose“ \(Port 1\) aufgelegt/);
    r = await json("PATCH", `/api/devices/${pd}`, { library_model: "generic-patch-12", port_count: 12 });
    assert.equal(r.status, 200, "Mehr Ports gehen weiter");
    assert.equal(Number((await db.pool.query(`SELECT COUNT(*) FROM patch_outlets WHERE port_id = $1`, [await port(pd, 6)])).rows[0].count), 1);

    await db.pool.query(`DELETE FROM patch_outlets WHERE port_id = $1`, [await port(pd, 6)]);
    r = await json("PATCH", `/api/devices/${pd}`, { port_count: 4 });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(Number((await db.pool.query(`SELECT COUNT(*) FROM ports WHERE device_id = $1`, [pd])).rows[0].count), 4);
  });

  // Live-Befund 2026-12-21: Modellwechsel auf ein Modell mit weniger Anschlüssen (Patchfeld 24 → 12) wurde angenommen,
  // die Portzahl blieb 24. Jetzt: freie überzählige Anschlüsse fallen weg, belegte (Kabel, Dose, Strecke) verhindern den Wechsel.
  test("Modellwechsel auf weniger Anschlüsse: freie fallen weg, belegte lehnen mit 409 ab", async () => {
    const mk = async (name, pos, n) => {
      const r = await json("POST", `/api/racks/${f.rack2}/devices`, { name, type: "patchpanel", position_u: pos, height_u: 1, port_count: n, library_model: "generic-patch-24" });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      return r.body.device.id;
    };
    const frei = await mk("PF-24-frei", 6, 24);
    const belegt = await mk("PF-24-belegt", 7, 24);
    const count = async (id) => Number((await db.pool.query(`SELECT COUNT(*) FROM ports WHERE device_id = $1 AND port_number < 1001`, [id])).rows[0].count);

    // Die Portzahl wird wie im Dialog unverändert mitgeschickt.
    let r = await json("PATCH", `/api/devices/${frei}`, { library_model: "generic-patch-12", port_count: 24 });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.device.port_count, 12);
    assert.equal(r.body.device.library_model, "generic-patch-12");
    assert.equal(await count(frei), 12);

    await db.pool.query(`INSERT INTO patch_outlets (customer_id, port_id, label, room) VALUES ($1, $2, '9.20', 'Büro')`, [f.kunde, await port(belegt, 20)]);
    r = await json("PATCH", `/api/devices/${belegt}`, { library_model: "generic-patch-12", port_count: 24 });
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.match(r.body.error, /^Modell kann nicht gewechselt werden: /);
    assert.match(r.body.error, /„PF-24-belegt“ ist die Dose „9\.20“ \(Büro\) aufgelegt – erst abnehmen/);
    assert.deepEqual(r.body.ports, [20]);
    assert.equal(await count(belegt), 24, "nichts wurde entfernt");
    assert.equal((await db.pool.query(`SELECT library_model FROM devices WHERE id = $1`, [belegt])).rows[0].library_model, "generic-patch-24");

    // Eine ausdrücklich geänderte Zahl bleibt, wie sie ist (hier: mehr als das Modell zeichnet).
    r = await json("PATCH", `/api/devices/${frei}`, { library_model: "generic-patch-24", port_count: 16 });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(await count(frei), 16);
  });
}
