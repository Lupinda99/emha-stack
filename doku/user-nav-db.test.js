// Favoriten, Verlauf und Einstellungen gegen eine Wegwerf-Datenbank (Ninja-Rahmen Welle 1, 2026-09-30):
// Migration 056 (Prüfungen), das echte SQL der Datenschicht (Upsert, Aufräumen auf 10, Auflösung mit
// Papierkorb, gesperrtem und verknüpftem Agenten, fremdem Kunden), Benutzertrennung über die Routen.
// Läuft nur mit TEST_DB=1 (test-db.js).
"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("./test-db");

if (!enabled) {
  test("user-nav-db (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  const express = require("express");
  const nav = require("./user-nav-routes");
  let db, server, base, store;
  const q = (sql, params) => db.pool.query(sql, params);

  before(async () => {
    db = await freshDb();
    store = nav.createStore(db.pool);
    const app = express();
    app.use(express.json());
    // Kundenkreis (P1): im Betrieb setzt der Riegel in server.js req.scope; hier „System" = alle Kunden.
    app.use((req, res, next) => { req.scope = require("@emha/stack-core/stack-scope").SYSTEM; next(); });
    ["get", "post", "put", "delete"].forEach((method) => {
      const original = app[method].bind(app);
      app[method] = (routePath, ...handlers) =>
        original(routePath, ...handlers.map((h) => (typeof h === "function" && h.length < 4 ? (a, b, n) => Promise.resolve(h(a, b, n)).catch(n) : h)));
    });
    nav.register(app, { pool: db.pool, currentUser: (req) => req.get("x-test-user") || "unbekannt", hasPermission: () => true });
    app.use((err, _req, res, _next) => { res.status(500).json({ error: err.message }); });
    await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(async () => {
    await new Promise((r) => server.close(r));
    await db.drop();
  });

  const call = async (user, method, url, body) => {
    const r = await fetch(base + url, { method, headers: { "content-type": "application/json", "x-test-user": user }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  const labels = (r) => r.body.items.map((i) => `${i.kind}:${i.ref}=${i.label}`);

  async function fixtures() {
    const c1 = (await q(`INSERT INTO customers (name, number) VALUES ('Musterbau GmbH', 'K-1001') RETURNING id`)).rows[0].id;
    const c2 = (await q(`INSERT INTO customers (name, number) VALUES ('Kanzlei Muster', 'K-1002') RETURNING id`)).rows[0].id;
    const gone = (await q(`INSERT INTO customers (name, deleted_at) VALUES ('Papierkorb GmbH', now()) RETURNING id`)).rows[0].id;
    const dev1 = (await q(`INSERT INTO general_devices (customer_id, name, geraetetyp) VALUES ($1, 'SRV-FILE01', 'server') RETURNING id`, [c1])).rows[0].id;
    const dev2 = (await q(`INSERT INTO general_devices (customer_id, name, geraetetyp) VALUES ($1, 'PC-KANZLEI', 'pc') RETURNING id`, [c2])).rows[0].id;
    const goneDev = (await q(`INSERT INTO general_devices (customer_id, name) VALUES ($1, 'ALT-PC') RETURNING id`, [gone])).rows[0].id;
    const rack = (await q(`INSERT INTO racks (customer_id, name, height_u) VALUES ($1, 'Schrank 1', 42) RETURNING id`, [c1])).rows[0].id;
    const rackDev = (await q(`INSERT INTO devices (rack_id, name, type, position_u) VALUES ($1, 'SW-CORE', 'switch', 1) RETURNING id`, [rack])).rows[0].id;
    const agent = async (name, status, linked) => (await q(
      `INSERT INTO rmm_agents (customer_id, hostname, credential_hash, status, general_device_id) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [c1, name, `hash-${name}`, status, linked ? dev1 : null])).rows[0].id;
    return {
      c1, c2, gone, dev1, dev2, goneDev, rack, rackDev,
      agentFree: await agent("DESKTOP-NEU", "active", false),
      agentRevoked: await agent("ALT", "revoked", false),
      agentLinked: await agent("VERKNUEPFT", "active", true),
    };
  }
  let F;

  test("Migration 056: Prüfungen der Tabellen", async () => {
    F = await fixtures();
    await assert.rejects(q(`INSERT INTO user_favorites (user_key, kind, ref) VALUES ('', 'customer', '1')`));
    await assert.rejects(q(`INSERT INTO user_favorites (user_key, kind, ref) VALUES ('x', 'ordner', '1')`));
    await assert.rejects(q(`INSERT INTO user_favorites (user_key, kind, ref) VALUES ('x', 'customer', '')`));
    await assert.rejects(q(`INSERT INTO user_recent (user_key, kind, ref) VALUES ('x', 'ordner', '1')`));
    // Rückhalt der Datenbank: 8 KB (die Route lässt schon bei 4 KB mit 400 ablehnen)
    await assert.rejects(q(`INSERT INTO user_prefs (user_key, key, value) VALUES ('x', 'k', $1::jsonb)`, [JSON.stringify("x".repeat(9000))]));
    await q(`INSERT INTO user_prefs (user_key, key, value) VALUES ('x', 'k', $1::jsonb)`, [JSON.stringify("x".repeat(5000))]);
    await q(`DELETE FROM user_prefs WHERE user_key = 'x'`);
    await assert.rejects(q(`INSERT INTO user_prefs (user_key, key, value) VALUES ('x', '', '1'::jsonb)`));
    await q(`INSERT INTO user_favorites (user_key, kind, ref) VALUES ('x', 'customer', '1')`);
    await assert.rejects(q(`INSERT INTO user_favorites (user_key, kind, ref) VALUES ('x', 'customer', '1')`), /unique|duplicate/i);
    await q(`DELETE FROM user_favorites WHERE user_key = 'x'`);
  });

  test("Schrank und Raum als Favorit und im Verlauf (Migration 202612232200)", async () => {
    const u = "schrank@example.com";
    const room = (await q(`INSERT INTO rack_rooms (customer_id, name) VALUES ($1, 'Serverraum') RETURNING id`, [F.c1])).rows[0].id;
    assert.equal((await call(u, "POST", "/api/me/favorites", { kind: "rack", ref: String(F.rack) })).status, 200);
    assert.equal((await call(u, "POST", "/api/me/favorites", { kind: "room", ref: String(room) })).status, 200);
    assert.equal((await call(u, "POST", "/api/me/favorites", { kind: "rack", ref: "987654" })).status, 404);
    assert.deepEqual(labels(await call(u, "GET", "/api/me/favorites")), [`rack:${F.rack}=Schrank 1`, `room:${room}=Serverraum`]);
    const r = await call(u, "POST", "/api/me/recent", { kind: "rack", ref: String(F.rack) });
    assert.equal(r.body.recorded, true);
    assert.equal(r.body.items[0].href, `#/schrank/${F.rack}`);
    await assert.rejects(q(`INSERT INTO user_favorites (user_key, kind, ref) VALUES ('x', 'ordner', '1')`), /check/i, "andere Arten lehnt die Datenbank weiter ab");
  });

  test("Favoriten über die Routen: mit Auflösung, Papierkorb, Agenten und fremdem Kunden", async () => {
    const u = "anna@example.com";
    assert.equal((await call(u, "POST", "/api/me/favorites", { kind: "customer", ref: String(F.c1) })).status, 200);
    assert.equal((await call(u, "POST", "/api/me/favorites", { kind: "device", ref: `${F.c1}:${F.dev1}` })).status, 200);
    assert.equal((await call(u, "POST", "/api/me/favorites", { kind: "device", ref: `${F.c1}:agent-${F.agentFree}` })).status, 200);
    assert.equal((await call(u, "POST", "/api/me/favorites", { kind: "device", ref: `${F.c1}:r${F.rackDev}` })).status, 200);
    assert.equal((await call(u, "POST", "/api/me/favorites", { kind: "customer", ref: String(F.gone) })).status, 404);
    assert.equal((await call(u, "POST", "/api/me/favorites", { kind: "device", ref: `${F.gone}:${F.goneDev}` })).status, 404);
    assert.equal((await call(u, "POST", "/api/me/favorites", { kind: "device", ref: `${F.c1}:agent-${F.agentRevoked}` })).status, 404);
    assert.equal((await call(u, "POST", "/api/me/favorites", { kind: "device", ref: `${F.c1}:a${F.agentLinked}` })).status, 404); // Kurzform a<id>
    assert.equal((await call(u, "POST", "/api/me/favorites", { kind: "device", ref: `${F.c1}:${F.dev2}` })).status, 404, "Gerät eines anderen Kunden");
    const r = await call(u, "GET", "/api/me/favorites");
    assert.deepEqual(labels(r), [`customer:${F.c1}=Musterbau GmbH`, `device:${F.c1}:agent-${F.agentFree}=DESKTOP-NEU`, `device:${F.c1}:${F.dev1}=SRV-FILE01`, `device:${F.c1}:r${F.rackDev}=SW-CORE`]);
    assert.equal(r.body.items[2].href, `#/kunden/${F.c1}/geraete/${F.dev1}`);
    assert.equal(r.body.items[2].customerName, "Musterbau GmbH");
    // doppelt setzen ändert nichts; Entfernen ist idempotent
    await call(u, "POST", "/api/me/favorites", { kind: "customer", ref: String(F.c1) });
    assert.equal((await q(`SELECT count(*)::int AS n FROM user_favorites WHERE user_key = $1`, [u])).rows[0].n, 4);
    assert.equal((await call(u, "DELETE", `/api/me/favorites/device/${F.c1}:agent-${F.agentFree}`)).status, 200);
    assert.equal((await call(u, "DELETE", `/api/me/favorites/device/${F.c1}:agent-${F.agentFree}`)).status, 200);
    assert.equal((await call(u, "GET", "/api/me/favorites")).body.items.length, 3);
    // Kunde im Papierkorb: die Zeile bleibt, die Antwort lässt sie weg, die Wiederherstellung bringt sie zurück
    await q(`UPDATE customers SET deleted_at = now() WHERE id = $1`, [F.c1]);
    assert.deepEqual((await call(u, "GET", "/api/me/favorites")).body.items, []);
    assert.equal((await q(`SELECT count(*)::int AS n FROM user_favorites WHERE user_key = $1`, [u])).rows[0].n, 3);
    await q(`UPDATE customers SET deleted_at = NULL WHERE id = $1`, [F.c1]);
    assert.equal((await call(u, "GET", "/api/me/favorites")).body.items.length, 3);
  });

  test("Verlauf: Upsert nach vorn, höchstens 10 je Benutzer, andere bleiben unberührt", async () => {
    const a = "bert@example.com", b = "clara@example.com";
    const ids = [];
    for (let i = 0; i < 12; i++) ids.push((await q(`INSERT INTO customers (name) VALUES ($1) RETURNING id`, [`Verlauf ${i}`])).rows[0].id);
    await call(b, "POST", "/api/me/recent", { kind: "customer", ref: String(F.c2) });
    for (const id of ids) await call(a, "POST", "/api/me/recent", { kind: "customer", ref: String(id) });
    let r = await call(a, "GET", "/api/me/recent");
    assert.equal(r.body.items.length, 10);
    assert.deepEqual(r.body.items.map((i) => i.ref), ids.slice(2).reverse().map(String));
    r = await call(a, "POST", "/api/me/recent", { kind: "customer", ref: String(ids[5]) });
    assert.equal(r.body.items.length, 10);
    assert.equal(r.body.items[0].ref, String(ids[5]));
    assert.equal((await q(`SELECT count(*)::int AS n FROM user_recent WHERE user_key = $1`, [a])).rows[0].n, 10);
    assert.deepEqual((await call(b, "GET", "/api/me/recent")).body.items.map((i) => i.ref), [String(F.c2)]);
    // unbekannt: 200, nichts geschrieben
    r = await call(a, "POST", "/api/me/recent", { kind: "customer", ref: "987654" });
    assert.equal(r.status, 200);
    assert.equal(r.body.recorded, false);
  });

  test("Einstellungen: Upsert, JSON-Werte, Benutzertrennung", async () => {
    const a = "dora@example.com", b = "emil@example.com";
    assert.equal((await call(a, "GET", "/api/me/prefs/work-side-collapsed")).body.value, null);
    await call(a, "PUT", "/api/me/prefs/work-side-collapsed", { value: { collapsed: true, groups: { fav: false } } });
    await call(a, "PUT", "/api/me/prefs/work-side-collapsed", { value: { collapsed: false } });
    assert.deepEqual((await call(a, "GET", "/api/me/prefs/work-side-collapsed")).body.value, { collapsed: false });
    assert.equal((await call(b, "GET", "/api/me/prefs/work-side-collapsed")).body.value, null);
    await call(a, "PUT", "/api/me/prefs/device-table-columns", { value: ["name", "zustand"] });
    assert.deepEqual((await call(a, "GET", "/api/me/prefs/device-table-columns")).body.value, ["name", "zustand"]);
    assert.equal((await call(a, "PUT", "/api/me/prefs/device-table-columns", { value: ["y".repeat(5000)] })).status, 400);
    // Die 4-KB-Grenze misst dasselbe wie Postgres: 100 × 36 Zeichen passen (jsonb-Text 4000 Byte), 100 × 37 (4100) nicht —
    // mit 400 von der Route, nicht als 500 aus dem CHECK.
    const fits = new Array(100).fill("x".repeat(36));
    assert.equal((await call(a, "PUT", "/api/me/prefs/device-table-columns", { value: fits })).status, 200);
    const len = (await q(`SELECT octet_length(value::text) AS n FROM user_prefs WHERE user_key = $1 AND key = 'device-table-columns'`, [a])).rows[0].n;
    assert.equal(len, Buffer.byteLength(nav.jsonbText(fits)));
    assert.ok(len <= nav.PREF_MAX_BYTES);
    assert.equal((await call(a, "PUT", "/api/me/prefs/device-table-columns", { value: new Array(100).fill("x".repeat(37)) })).status, 400);
    assert.equal((await call(a, "PUT", "/api/me/prefs/device-table-columns", { value: ["a\u0000b"] })).status, 400);
    assert.equal((await q(`SELECT count(*)::int AS n FROM user_prefs WHERE user_key = $1`, [a])).rows[0].n, 2);
  });
}
