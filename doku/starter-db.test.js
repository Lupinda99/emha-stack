// Kunden-Starter (Plan docs/superpowers/plans/2026-11-20-kunden-starter.md, Welle 1): Migration und
// Entwurfs-API gegen eine Wegwerf-Datenbank. Ohne TEST_DB=1 übersprungen (siehe test-db.js).
"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("./test-db");

if (!enabled) {
  test("Kunden-Starter DB (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  process.env.DOKU_ENCRYPTION_KEY = process.env.DOKU_ENCRYPTION_KEY || "e".repeat(64);
  const express = require("express");
  const registerStarterDrafts = require("./routes/starter-drafts");

  let db, server, base;
  before(async () => {
    db = await freshDb();
    const app = express();
    // Dieselbe Umhüllung wie in server.js (abgewiesene Zusage → Fehler statt hängender Anfrage).
    ["get", "post", "put", "patch", "delete"].forEach((method) => {
      const original = app[method].bind(app);
      app[method] = (routePath, ...handlers) =>
        original(routePath, ...handlers.map((h) => (typeof h === "function" && h.length < 4 ? (q, s, n) => Promise.resolve(h(q, s, n)).catch(n) : h)));
    });
    app.use(express.json({ limit: "1mb" }));
    registerStarterDrafts(app, {
      pool: db.pool,
      currentUser: (req) => req.get("X-User") || "unbekannt",
      hasPermission: (req, name) => String(req.get("X-Perms") || "").split(",").includes(name),
    });
    app.use((err, _req, res, _next) => res.status(err.status || 500).json({ error: err.message }));
    await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(async () => {
    if (server) await new Promise((r) => server.close(r));
    if (db) await db.drop();
  });

  async function call(method, path, { user = "alice", perms = "doku.write,doku.secrets", body } = {}) {
    const res = await fetch(base + path, {
      method,
      headers: { "Content-Type": "application/json", "X-User": user, "X-Perms": perms },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, data: text ? JSON.parse(text) : null };
  }

  const SAMPLE = {
    kunde: { name: "Entwurf GmbH" },
    zugaenge: [{ wofuer: "Router / Firewall", adresse: "https://192.168.10.1", benutzer: "admin" }],
  };

  test("draft roundtrip encrypts secrets", async () => {
    const created = await call("POST", "/api/starter/drafts", { body: { payload: SAMPLE, secrets: { "zugaenge.0.passwort": "Klartext-Geheim-42" } } });
    assert.equal(created.status, 201);
    assert.equal(created.data.version, 1);
    const id = created.data.id;

    const raw = await db.pool.query(`SELECT secrets_enc, payload::text AS payload, title FROM starter_drafts WHERE id = $1`, [id]);
    assert.ok(raw.rows[0].secrets_enc);
    assert.ok(!raw.rows[0].secrets_enc.includes("Klartext-Geheim-42"));
    assert.ok(!raw.rows[0].payload.includes("Klartext-Geheim-42"));
    assert.equal(raw.rows[0].title, "Entwurf GmbH");

    const got = await call("GET", `/api/starter/drafts/${id}`);
    assert.equal(got.status, 200);
    assert.deepEqual(got.data.payload, SAMPLE);
    assert.deepEqual(got.data.secrets, { "zugaenge.0.passwort": "Klartext-Geheim-42" });
    assert.equal(got.data.status, "entwurf");

    // Ein Passwort, das versehentlich im payload steht, wandert in den verschlüsselten Teil.
    const payload2 = { ...SAMPLE, zugaenge: [{ ...SAMPLE.zugaenge[0], passwort: "aus-dem-payload" }] };
    const put = await call("PUT", `/api/starter/drafts/${id}`, { body: { payload: payload2, secrets: {}, version: 1 } });
    assert.equal(put.status, 200);
    assert.equal(put.data.version, 2);
    const raw2 = await db.pool.query(`SELECT payload::text AS payload, secrets_enc FROM starter_drafts WHERE id = $1`, [id]);
    assert.ok(!raw2.rows[0].payload.includes("aus-dem-payload"));
    assert.ok(!raw2.rows[0].secrets_enc.includes("aus-dem-payload"));
    assert.deepEqual((await call("GET", `/api/starter/drafts/${id}`)).data.secrets, { "zugaenge.0.passwort": "aus-dem-payload" });

    const listed = await call("GET", "/api/starter/drafts");
    assert.ok(listed.data.drafts.some((d) => d.id === id && d.title === "Entwurf GmbH" && d.status === "entwurf"));
    assert.deepEqual(Object.keys(listed.data.drafts[0]).sort(), ["id", "status", "title", "updated_at"]);

    const v = await call("POST", `/api/starter/drafts/${id}/validate`);
    assert.equal(v.status, 200);
    assert.deepEqual(v.data.errors, []);
    assert.equal(v.data.counts.zugaenge, 1);

    assert.equal((await call("DELETE", `/api/starter/drafts/${id}`)).status, 204);
    assert.equal((await call("GET", `/api/starter/drafts/${id}`)).status, 404);
  });

  test("other user cannot read draft", async () => {
    const { data } = await call("POST", "/api/starter/drafts", { body: { payload: SAMPLE } });
    assert.equal((await call("GET", `/api/starter/drafts/${data.id}`, { user: "bob" })).status, 404);
    assert.equal((await call("PUT", `/api/starter/drafts/${data.id}`, { user: "bob", body: { payload: SAMPLE, version: 1 } })).status, 404);
    assert.equal((await call("DELETE", `/api/starter/drafts/${data.id}`, { user: "bob" })).status, 404);
    assert.equal((await call("POST", `/api/starter/drafts/${data.id}/validate`, { user: "bob" })).status, 404);
    const listed = await call("GET", "/api/starter/drafts", { user: "bob" });
    assert.ok(!listed.data.drafts.some((d) => d.id === data.id));
  });

  test("stale version is rejected", async () => {
    const { data } = await call("POST", "/api/starter/drafts", { body: { payload: SAMPLE } });
    const first = await call("PUT", `/api/starter/drafts/${data.id}`, { body: { payload: { kunde: { name: "Tab A" } }, version: 1 } });
    assert.equal(first.status, 200);
    const stale = await call("PUT", `/api/starter/drafts/${data.id}`, { body: { payload: { kunde: { name: "Tab B" } }, version: 1 } });
    assert.equal(stale.status, 409);
    assert.equal(stale.data.version, 2);
    assert.equal((await call("GET", `/api/starter/drafts/${data.id}`)).data.payload.kunde.name, "Tab A");
    assert.equal((await call("PUT", `/api/starter/drafts/${data.id}`, { body: { payload: SAMPLE } })).status, 400, "ohne version");
  });

  test("secrets masked without doku.secrets", async () => {
    const { data } = await call("POST", "/api/starter/drafts", { body: { payload: SAMPLE, secrets: { "zugaenge.0.passwort": "nur-fuer-berechtigte" } } });
    const masked = await call("GET", `/api/starter/drafts/${data.id}`, { perms: "doku.write" });
    assert.equal(masked.status, 200);
    assert.deepEqual(masked.data.secrets, { "zugaenge.0.passwort": "••••" });
    // Zurückgeschickte Maske lässt den gespeicherten Wert stehen.
    const put = await call("PUT", `/api/starter/drafts/${data.id}`, { perms: "doku.write", body: { payload: SAMPLE, secrets: masked.data.secrets, version: 1 } });
    assert.equal(put.status, 200);
    assert.deepEqual((await call("GET", `/api/starter/drafts/${data.id}`)).data.secrets, { "zugaenge.0.passwort": "nur-fuer-berechtigte" });
  });

  test("drafts older than 30 days are purged", async () => {
    const old = await db.pool.query(`INSERT INTO starter_drafts (created_by, title, updated_at) VALUES ('alice', 'alt', now() - interval '31 days') RETURNING id`);
    const fresh = await db.pool.query(`INSERT INTO starter_drafts (created_by, title, updated_at) VALUES ('alice', 'frisch', now() - interval '29 days') RETURNING id`);
    const removed = await registerStarterDrafts.purgeOldDrafts(db.pool);
    assert.ok(removed >= 1);
    const left = await db.pool.query(`SELECT id FROM starter_drafts WHERE id = ANY($1::int[])`, [[old.rows[0].id, fresh.rows[0].id]]);
    assert.deepEqual(left.rows.map((r) => r.id), [fresh.rows[0].id]);
  });

  test("migration adds location address columns and starter_drafts", async () => {
    const c = await db.pool.query(`INSERT INTO customers (name) VALUES ('Starter Migration GmbH') RETURNING id`);
    const loc = await db.pool.query(
      `INSERT INTO locations (customer_id, name, street, zip, city, access_notes, workplaces)
       VALUES ($1, 'Zentrale', 'Hauptstr. 1', '89077', 'Ulm', 'Schlüssel beim Empfang', 12)
       RETURNING street, zip, city, access_notes, workplaces`,
      [c.rows[0].id]
    );
    assert.deepEqual(loc.rows[0], { street: "Hauptstr. 1", zip: "89077", city: "Ulm", access_notes: "Schlüssel beim Empfang", workplaces: 12 });

    const d = await db.pool.query(`INSERT INTO starter_drafts (created_by, title) VALUES ('tester', 'Test') RETURNING status, version, payload`);
    assert.equal(d.rows[0].status, "entwurf");
    assert.equal(d.rows[0].version, 1);
    assert.deepEqual(d.rows[0].payload, {});

    await assert.rejects(
      db.pool.query(`INSERT INTO starter_drafts (created_by, status) VALUES ('tester', 'foo')`),
      /check constraint/i
    );
  });
}
