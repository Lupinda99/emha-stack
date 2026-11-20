// Standort-Adresse, Zugang und Arbeitsplätze über die Standort-API (Kunden-Starter schreibt sie,
// hier werden sie angezeigt und gepflegt). Ohne TEST_DB=1 übersprungen (siehe test-db.js).
"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("./test-db");

if (!enabled) {
  test("Standort-Adresse (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  let db, server, base, customerId;
  before(async () => {
    db = await freshDb();
    const express = require("express");
    const app = express();
    app.use(express.json());
    require("./routes/locations")(app, {
      pool: db.pool,
      currentUser: () => "tester",
      logAudit: async () => {},
      locationInfo: async () => null,
    });
    server = app.listen(0);
    base = `http://127.0.0.1:${server.address().port}`;
    customerId = (await db.pool.query(`INSERT INTO customers (name) VALUES ('Standort-Test') RETURNING id`)).rows[0].id;
  });
  after(async () => {
    if (server) server.close();
    if (db) await db.drop();
  });
  const call = async (method, path, body) => {
    const res = await fetch(base + path, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json() };
  };

  test("location address roundtrip and partial patch keeps fields", async () => {
    const made = await call("POST", `/api/customers/${customerId}/locations`, { name: "Hauptsitz", street: " Weg 1 ", zip: "89077", city: "Ulm", workplaces: "12", access_notes: "Schlüssel Empfang" });
    assert.equal(made.status, 201);
    assert.equal(made.body.location.street, "Weg 1");
    assert.equal(made.body.location.workplaces, 12);
    const id = made.body.location.id;
    const patched = await call("PATCH", `/api/locations/${id}`, { name: "Zentrale", notes: "" });
    assert.equal(patched.status, 200);
    assert.equal(patched.body.location.city, "Ulm", "nicht gesendete Felder bleiben");
    const cleared = await call("PATCH", `/api/locations/${id}`, { name: "Zentrale", workplaces: "", city: "" });
    assert.equal(cleared.body.location.workplaces, null);
    assert.equal(cleared.body.location.city, null);
    const list = await call("GET", `/api/customers/${customerId}/locations`);
    assert.equal(list.body.locations[0].street, "Weg 1");
  });

  test("location rejects invalid workplaces before writing", async () => {
    const bad = await call("POST", `/api/customers/${customerId}/locations`, { name: "Lager", workplaces: "-3" });
    assert.equal(bad.status, 400);
    const n = (await db.pool.query(`SELECT count(*)::int AS n FROM locations WHERE name = 'Lager'`)).rows[0].n;
    assert.equal(n, 0);
  });
}
