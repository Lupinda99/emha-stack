// Schrank- und Kabelverwaltung Stufe 2 gegen eine Wegwerf-Datenbank: Bibliotheksmodell an Gerät
// und Vorlage (library_model), Vorlage aus der Bibliothek, Prüfung der Kennung, Schnell-Hinzufügen-
// Quelle. Aufbau wie rack-schicht-db.test.js; läuft nur mit TEST_DB=1.
"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("./test-db");

if (!enabled) {
  test("Schrank Stufe 2 (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  const express = require("express");
  const registerRackRoutes = require("./rack-routes");

  let db, server, base;
  const audit = [];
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
      logAudit: async (_db, entry) => { audit.push(entry); },
      currentUser: () => "tester",
      isAdminReq: () => true,
      viaAssistant: (_req, detail) => detail,
      safeUrl: (v) => (/^https?:\/\//i.test(String(v || "").trim()) ? String(v).trim() : ""),
      parseVlanList: (v) => String(v || ""),
      publicBaseUrl: () => "https://doku.test",
      deleteAttachmentsFor: async () => {},
      DEVICE_TYPES: ["switch", "patchpanel", "firewall", "router", "server", "ups", "other"],
      resolveLocationId: async (customerId, provided) => {
        if (provided) return parseInt(provided, 10);
        const { rows } = await db.pool.query(`SELECT id FROM locations WHERE customer_id = $1 ORDER BY id LIMIT 1`, [customerId]);
        if (rows[0]) return rows[0].id;
        const neu = await db.pool.query(`INSERT INTO locations (customer_id, name) VALUES ($1, 'Hauptstandort') RETURNING id`, [customerId]);
        return neu.rows[0].id;
      },
    });
    await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
    base = `http://127.0.0.1:${server.address().port}`;

    f.kunde = (await db.pool.query(`INSERT INTO customers (name) VALUES ('Bibliothek-Kunde') RETURNING id`)).rows[0].id;
    f.fremd = (await db.pool.query(`INSERT INTO customers (name) VALUES ('Fremd') RETURNING id`)).rows[0].id;
  });

  after(async () => {
    await new Promise((r) => server.close(r));
    await db.drop();
  });

  const json = async (method, path, body) => {
    const res = await fetch(base + path, {
      method,
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: res.status === 204 ? null : await res.json() };
  };
  const portsOf = async (deviceId) =>
    (await db.pool.query(`SELECT id, port_number, kind FROM ports WHERE device_id = $1 ORDER BY port_number`, [deviceId])).rows;

  test("Vorlage aus der Bibliothek: Felder kommen vom Modell, ausdrückliche Werte gewinnen", async () => {
    const t = await json("POST", "/api/device-templates", { library_model: "generic-switch-24-poe" });
    assert.equal(t.status, 201, JSON.stringify(t.body));
    const tpl = t.body.template;
    assert.equal(tpl.name, "Switch 24 Port PoE+ + 4 SFP, 1 HE");
    assert.equal(tpl.type, "switch");
    assert.equal(tpl.port_count, 24);
    assert.equal(tpl.sfp_port_count, 4);
    assert.equal(tpl.power_port_count, 1);
    assert.equal(tpl.poe, true);
    assert.equal(tpl.depth_mm, 330);
    assert.equal(tpl.library_model, "generic-switch-24-poe");
    f.tpl = tpl.id;

    const eigen = await json("POST", "/api/device-templates", { library_model: "generic-server-2u", name: "Hyper-V-Host", power_w: 600 });
    assert.equal(eigen.status, 201);
    assert.equal(eigen.body.template.name, "Hyper-V-Host");
    assert.equal(eigen.body.template.power_w, 600);
    assert.equal(eigen.body.template.height_u, 2);

    // Eine Vorlage ohne Modell bleibt gültig (Altbestand).
    const alt = await json("POST", "/api/device-templates", { name: "Eigene Vorlage", type: "switch", port_count: 8 });
    assert.equal(alt.status, 201);
    assert.equal(alt.body.template.library_model, null);

    assert.equal((await json("POST", "/api/device-templates", { library_model: "gibt-es-nicht" })).status, 400);
    assert.equal((await json("POST", "/api/device-templates", { library_model: "x'; drop table devices;--" })).status, 400);
  });

  test("Gerät mit Modell anlegen, ändern, lösen; unbekanntes Modell abgelehnt", async () => {
    const r = await json("POST", `/api/customers/${f.kunde}/racks`, { name: "Bibliotheksschrank", height_u: 12, depth_mm: 800 });
    f.rack = r.body.rack.id;

    const dev = await json("POST", `/api/racks/${f.rack}/devices`, {
      name: "Core-Switch", type: "switch", position_u: 1, port_count: 24, sfp_port_count: 4, poe: true, power_port_count: 1,
      library_model: "generic-switch-24-poe",
    });
    assert.equal(dev.status, 201, JSON.stringify(dev.body));
    assert.equal(dev.body.device.library_model, "generic-switch-24-poe");
    f.dev = dev.body.device.id;

    const ohne = await json("POST", `/api/racks/${f.rack}/devices`, { name: "Altgerät", type: "switch", position_u: 3, port_count: 8 });
    assert.equal(ohne.status, 201);
    assert.equal(ohne.body.device.library_model, null);

    const falsch = await json("POST", `/api/racks/${f.rack}/devices`, { name: "Falsch", type: "switch", position_u: 5, library_model: "gibt-es-nicht" });
    assert.equal(falsch.status, 400);
    assert.match(falsch.body.error, /Unbekanntes Bibliotheksmodell/);

    // GET liefert das Modell mit; fehlendes Feld beim PATCH lässt es stehen.
    const umzug = await json("PATCH", `/api/devices/${f.dev}`, { name: "Core-Switch", position_u: 2 });
    assert.equal(umzug.status, 200);
    assert.equal(umzug.body.device.library_model, "generic-switch-24-poe", "Verschieben darf das Modell nicht lösen");
    const full = await json("GET", `/api/racks/${f.rack}`);
    assert.equal(full.body.devices.find((d) => d.id === f.dev).library_model, "generic-switch-24-poe");

    // Modell nachträglich zuordnen (Altgerät) und lösen.
    const zu = await json("PATCH", `/api/devices/${ohne.body.device.id}`, { library_model: "generic-switch-8" });
    assert.equal(zu.status, 200);
    assert.equal(zu.body.device.library_model, "generic-switch-8");
    assert.match(audit.filter((a) => a.entityType === "device" && a.action === "updated").pop().detail, /Bibliotheksmodell/);
    assert.equal((await json("PATCH", `/api/devices/${ohne.body.device.id}`, { library_model: "gibt-es-nicht" })).status, 400);
    const los = await json("PATCH", `/api/devices/${ohne.body.device.id}`, { library_model: "" });
    assert.equal(los.status, 200);
    assert.equal(los.body.device.library_model, null);
  });

  test("Schnell-Hinzufügen: Vorlagen tragen das Modell mit", async () => {
    const q = await json("GET", `/api/racks/${f.rack}/quick-add`);
    assert.equal(q.status, 200);
    const t = q.body.templates.find((x) => x.id === f.tpl);
    assert.ok(t);
    assert.equal(t.library_model, "generic-switch-24-poe");
    assert.ok(q.body.templates.some((x) => x.library_model === null), "Altvorlagen bleiben dabei");
  });

  test("Migration: die Spalten sind nullable und der CHECK lehnt Müll ab", async () => {
    const col = await db.pool.query(
      `SELECT table_name, is_nullable FROM information_schema.columns WHERE column_name = 'library_model' AND table_name IN ('devices', 'device_templates') ORDER BY table_name`
    );
    assert.deepEqual(col.rows.map((r) => `${r.table_name}:${r.is_nullable}`), ["device_templates:YES", "devices:YES"]);
    await assert.rejects(db.pool.query(`UPDATE devices SET library_model = 'Gross Geschrieben' WHERE id = $1`, [f.dev]), /check/i);
  });
}
