// Schrank- und Kabelverwaltung Stufe 1 gegen eine Wegwerf-Datenbank: Einbauseite vorn/hinten mit
// Tiefenprüfung, Stromanschlüsse (Port-Art 'power'), Kabelzweck und -länge, Verbindung ändern,
// Schnell-Hinzufügen aus dem Inventar. Aufbau wie rack-db.test.js (rack-routes.js mit schlanken
// Doppeln für Audit/Benutzer/Standort); läuft nur mit TEST_DB=1.
"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("./test-db");

if (!enabled) {
  test("Schrank Stufe 1 (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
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

    f.kunde = (await db.pool.query(`INSERT INTO customers (name) VALUES ('Schicht-Kunde') RETURNING id`)).rows[0].id;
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

  test("Schrank mit Tiefe anlegen; ungültige Tiefe abgelehnt", async () => {
    assert.equal((await json("POST", `/api/customers/${f.kunde}/racks`, { name: "X", height_u: 12, depth_mm: 50 })).status, 400);
    const r = await json("POST", `/api/customers/${f.kunde}/racks`, { name: "Serverschrank", height_u: 24, depth_mm: 1000 });
    assert.equal(r.status, 201);
    assert.equal(r.body.rack.depth_mm, 1000);
    f.rack = r.body.rack.id;
  });

  test("vorn + hinten auf derselben HE nur, wenn die Tiefen passen", async () => {
    const srv = await json("POST", `/api/racks/${f.rack}/devices`, {
      name: "Server 1", type: "server", position_u: 10, height_u: 2, depth_mm: 600, power_w: 350, power_port_count: 2,
    });
    assert.equal(srv.status, 201);
    assert.equal(srv.body.device.mount_side, "front", "Vorgabe vorn");
    f.server = srv.body.device.id;

    const gleicheSeite = await json("POST", `/api/racks/${f.rack}/devices`, { name: "Kollision", type: "switch", position_u: 11 });
    assert.equal(gleicheSeite.status, 409);
    assert.match(gleicheSeite.body.error, /„Server 1“ \(vorn\)/);

    const zuTief = await json("POST", `/api/racks/${f.rack}/devices`, { name: "Tief", type: "switch", position_u: 11, mount_side: "rear", depth_mm: 500 });
    assert.equal(zuTief.status, 409);
    assert.match(zuTief.body.error, /500 \+ 600 mm/);

    const tieferAlsSchrank = await json("POST", `/api/racks/${f.rack}/devices`, { name: "Riese", type: "server", position_u: 20, depth_mm: 1200 });
    assert.equal(tieferAlsSchrank.status, 400);

    const hinten = await json("POST", `/api/racks/${f.rack}/devices`, {
      name: "Patch hinten", type: "patchpanel", position_u: 11, mount_side: "rear", depth_mm: 120, port_count: 24,
    });
    assert.equal(hinten.status, 201, JSON.stringify(hinten.body));
    f.hinten = hinten.body.device.id;
    assert.match(audit.filter((a) => a.entityType === "device" && a.action === "created").pop().detail, /hinten, HE 11/);

    assert.equal((await json("POST", `/api/racks/${f.rack}/devices`, { name: "Seite?", type: "switch", position_u: 1, mount_side: "oben" })).status, 400);
  });

  test("Schranktiefe verkleinern: abgelehnt, wenn ein Paar nicht mehr passt", async () => {
    const eng = await json("PATCH", `/api/racks/${f.rack}`, { name: "Serverschrank", height_u: 24, depth_mm: 700 });
    assert.equal(eng.status, 409);
    assert.match(eng.body.error, /Die Tiefe 700 mm passt nicht/);
    assert.match(eng.body.error, /„Server 1“ \(vorn, 600 mm\) und „Patch hinten“ \(hinten, 120 mm\)/, "nennt die kollidierenden Geräte");
    const unverandert = await json("GET", `/api/racks/${f.rack}`);
    assert.equal(unverandert.body.rack.depth_mm, 1000, "abgelehnt heißt: nichts gespeichert");
    const ok = await json("PATCH", `/api/racks/${f.rack}`, { name: "Serverschrank", height_u: 24, depth_mm: 800 });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.rack.depth_mm, 800);
    const ohne = await json("PATCH", `/api/racks/${f.rack}`, { name: "Serverschrank", height_u: 24 });
    assert.equal(ohne.body.rack.depth_mm, 800, "fehlendes Feld lässt die Tiefe stehen");
  });

  test("Gerät umziehen auf die andere Seite: PATCH prüft dieselben Regeln", async () => {
    const umzug = await json("PATCH", `/api/devices/${f.hinten}`, { mount_side: "front" });
    assert.equal(umzug.status, 409);
    const ok = await json("PATCH", `/api/devices/${f.hinten}`, { power_w: "" , depth_mm: 150 });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.device.mount_side, "rear");
    assert.equal(ok.body.device.depth_mm, 150);
    assert.match(audit.filter((a) => a.entityType === "device" && a.action === "updated").pop().detail, /Einbautiefe/);
  });

  test("Stromanschlüsse: Port-Art power hinter RJ45/SFP, Umnummerieren beim Ändern", async () => {
    const pdu = await json("POST", `/api/racks/${f.rack}/devices`, {
      name: "PDU A", type: "other", position_u: 24, port_count: 0, power_port_count: 4,
    });
    assert.equal(pdu.status, 201);
    f.pdu = pdu.body.device.id;
    assert.deepEqual((await portsOf(f.pdu)).map((p) => `${p.kind}${p.port_number}`), ["power1", "power2", "power3", "power4"]);

    const sw = await json("POST", `/api/racks/${f.rack}/devices`, {
      name: "Switch", type: "switch", position_u: 1, port_count: 4, sfp_port_count: 2, power_port_count: 1,
    });
    f.switch = sw.body.device.id;
    assert.deepEqual((await portsOf(f.switch)).map((p) => `${p.kind}${p.port_number}`),
      ["rj451", "rj452", "rj453", "rj454", "sfp5", "sfp6", "power7"]);

    const stromId = (await portsOf(f.switch)).find((p) => p.kind === "power").id;
    const mehr = await json("PATCH", `/api/devices/${f.switch}`, { port_count: 6 });
    assert.equal(mehr.status, 200);
    const nachher = await portsOf(f.switch);
    assert.deepEqual(nachher.map((p) => `${p.kind}${p.port_number}`),
      ["rj451", "rj452", "rj453", "rj454", "rj455", "rj456", "sfp7", "sfp8", "power9"]);
    assert.equal(nachher.find((p) => p.kind === "power").id, stromId, "der Stromanschluss behält seine Kennung");
  });

  test("Verbindungen: Strom nur zwischen Stromanschlüssen und nur mit Stromzweck", async () => {
    const srvPorts = await portsOf(f.server);
    const pduPorts = await portsOf(f.pdu);
    const swPorts = await portsOf(f.switch);
    const rj = swPorts.find((p) => p.kind === "rj45");
    const srvPower = srvPorts.filter((p) => p.kind === "power");
    assert.equal(srvPower.length, 2);

    assert.equal((await json("POST", "/api/connections", { port_a_id: rj.id, port_b_id: pduPorts[0].id, purpose: "strom_a" })).status, 400);
    assert.equal((await json("POST", "/api/connections", { port_a_id: srvPower[0].id, port_b_id: pduPorts[0].id })).status, 400);
    assert.equal((await json("POST", "/api/connections", { port_a_id: srvPower[0].id, port_b_id: pduPorts[0].id, purpose: "rot" })).status, 400);
    const ok = await json("POST", "/api/connections", { port_a_id: srvPower[0].id, port_b_id: pduPorts[0].id, purpose: "strom_a", length_cm: 100 });
    assert.equal(ok.status, 201);
    assert.equal(ok.body.connection.purpose, "strom_a");
    assert.equal(ok.body.connection.length_cm, 100);
    f.strom = ok.body.connection.id;

    const daten = await json("POST", "/api/connections", { port_a_id: rj.id, port_b_id: swPorts[1].id });
    assert.equal(daten.status, 201);
    assert.equal(daten.body.connection.purpose, "", "ohne Angabe leer (Anzeige: Daten)");
    f.daten = daten.body.connection.id;

    // Ein verkabelter Stromanschluss fällt beim Verringern nicht weg.
    const weniger = await json("PATCH", `/api/devices/${f.pdu}`, { power_port_count: 0 });
    assert.equal(weniger.status, 409);
  });

  test("Verbindung ändern: Zweck, Länge, Notiz; Enden bleiben; Verlauf nennt die Felder", async () => {
    const r = await json("PATCH", `/api/connections/${f.daten}`, { purpose: "uplink", length_cm: 50, note: "Kern", port_a_id: 1 });
    assert.equal(r.status, 200);
    assert.equal(r.body.connection.purpose, "uplink");
    assert.equal(r.body.connection.length_cm, 50);
    assert.equal(r.body.connection.note, "Kern");
    const eintrag = audit.filter((a) => a.entityType === "connection" && a.action === "updated").pop();
    assert.match(eintrag.detail, /Zweck/);
    assert.match(eintrag.detail, /Länge/);
    assert.match(eintrag.detail, /Notiz/);

    assert.equal((await json("PATCH", `/api/connections/${f.daten}`, { purpose: "strom_a" })).status, 400);
    assert.equal((await json("PATCH", `/api/connections/${f.strom}`, { purpose: "daten" })).status, 400);
    assert.equal((await json("PATCH", `/api/connections/${f.daten}`, { vlan: "abc" })).status, 400);
    assert.equal((await json("PATCH", `/api/connections/999999`, { purpose: "ha" })).status, 404);

    const vorher = audit.length;
    assert.equal((await json("PATCH", `/api/connections/${f.daten}`, {})).status, 200);
    assert.equal(audit.length, vorher, "ohne Änderung kein Verlaufseintrag");
  });

  test("GET /api/racks/:id liefert die neuen Felder", async () => {
    const r = await json("GET", `/api/racks/${f.rack}`);
    assert.equal(r.body.rack.depth_mm, 800);
    const srv = r.body.devices.find((d) => d.id === f.server);
    assert.equal(srv.mount_side, "front");
    assert.equal(srv.depth_mm, 600);
    assert.equal(srv.power_w, 350);
    assert.equal(srv.power_port_count, 2);
    const strom = r.body.connections.find((c) => c.id === f.strom);
    assert.equal(strom.purpose, "strom_a");
    const liste = await json("GET", `/api/customers/${f.kunde}/connections`);
    const zeile = liste.body.connections.find((c) => c.id === f.strom);
    assert.equal(zeile.port_a_kind, "power");
    assert.equal(zeile.rack_a_id, f.rack);
  });

  test("Schnell-Hinzufügen: Vorlagen + nicht eingebaute Inventargeräte, Einbau verknüpft", async () => {
    await db.pool.query(`INSERT INTO device_templates (name, type, height_u, power_port_count, depth_mm, power_w) VALUES ('Steckdosenleiste 8-fach', 'other', 1, 8, 60, 0)`);
    const frei = (await db.pool.query(`INSERT INTO general_devices (customer_id, name, geraetetyp, passwort) VALUES ($1, 'nas01', 'NAS', 'geheim') RETURNING id`, [f.kunde])).rows[0].id;
    const schon = (await db.pool.query(`INSERT INTO general_devices (customer_id, name, linked_device_id) VALUES ($1, 'srv01', $2) RETURNING id`, [f.kunde, String(f.server)])).rows[0].id;
    const fremd = (await db.pool.query(`INSERT INTO general_devices (customer_id, name) VALUES ($1, 'fremd01') RETURNING id`, [f.fremd])).rows[0].id;

    const q = await json("GET", `/api/racks/${f.rack}/quick-add`);
    assert.equal(q.status, 200);
    assert.ok(q.body.templates.some((t) => t.name === "Steckdosenleiste 8-fach" && t.power_port_count === 8));
    const ids = q.body.inventory.map((g) => g.id);
    assert.ok(ids.includes(frei));
    assert.ok(!ids.includes(schon), "schon eingebaut");
    assert.ok(!ids.includes(fremd), "anderer Kunde");
    assert.ok(q.body.inventory.every((g) => !("passwort" in g)), "kein Passwortfeld");
    assert.equal((await json("GET", `/api/racks/999999/quick-add`)).status, 404);

    assert.equal((await json("POST", `/api/racks/${f.rack}/devices`, { name: "x", type: "server", position_u: 15, general_device_id: fremd })).status, 404);
    assert.equal((await json("POST", `/api/racks/${f.rack}/devices`, { name: "x", type: "server", position_u: 15, general_device_id: schon })).status, 409);
    const ein = await json("POST", `/api/racks/${f.rack}/devices`, { name: "nas01", type: "server", position_u: 15, general_device_id: frei });
    assert.equal(ein.status, 201);
    const link = await db.pool.query(`SELECT linked_device_id, passwort FROM general_devices WHERE id = $1`, [frei]);
    assert.equal(link.rows[0].linked_device_id, String(ein.body.device.id));
    assert.equal(link.rows[0].passwort, "geheim");
    const danach = await json("GET", `/api/racks/${f.rack}/quick-add`);
    assert.ok(!danach.body.inventory.some((g) => g.id === frei));
  });

  test("Wettlauf: zwei Einbauten auf dieselbe HE bzw. mit demselben Inventargerät — genau einer gewinnt", async () => {
    const rack = (await json("POST", `/api/customers/${f.kunde}/racks`, { name: "Wettlauf", height_u: 12 })).body.rack.id;
    const zwei = await Promise.all([1, 2].map((n) => json("POST", `/api/racks/${rack}/devices`, { name: `sw${n}`, type: "switch", position_u: 3 })));
    assert.deepEqual(zwei.map((r) => r.status).sort(), [201, 409]);
    const inv = (await db.pool.query(`INSERT INTO general_devices (customer_id, name) VALUES ($1, 'race01') RETURNING id`, [f.kunde])).rows[0].id;
    const beide = await Promise.all([6, 8].map((u) => json("POST", `/api/racks/${rack}/devices`, { name: "race01", type: "server", position_u: u, general_device_id: inv })));
    assert.deepEqual(beide.map((r) => r.status).sort(), [201, 409]);
    const { rows } = await db.pool.query(`SELECT count(*)::int AS n FROM devices WHERE rack_id = $1 AND name = 'race01'`, [rack]);
    assert.equal(rows[0].n, 1);
  });

  test("Vorlage mit Tiefe, Leistung und Stromanschlüssen anlegen", async () => {
    const t = await json("POST", "/api/device-templates", { name: "Server 2 HE", type: "server", height_u: 2, depth_mm: 650, power_w: 350, power_port_count: 2 });
    assert.equal(t.status, 201);
    assert.equal(t.body.template.power_port_count, 2);
    assert.equal((await json("POST", "/api/device-templates", { name: "Kaputt", type: "server", power_w: "viel" })).status, 400);
  });
}
