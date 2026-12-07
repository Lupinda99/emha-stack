// Kundengruppen gegen echtes Postgres (Migration 074): Spiegel aus dem Kundenstamm, Katalog-Route, Filter
// „Kundengruppe“ der Geräteliste über alle Kunden (SQL, Zähler, Seiten). Läuft nur mit TEST_DB=1 (test-db.js).
"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("./test-db");

if (!enabled) {
  test("customer-groups-db (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  process.env.DOKU_ENCRYPTION_KEY = process.env.DOKU_ENCRYPTION_KEY || "d".repeat(64);
  const sync = require("./lib/customer-groups-sync");
  const routes = require("./customer-groups-routes");
  const { queryDeviceFileItemsAllCustomers } = require("./device-file-routes");
  let db, a, b, c;
  const q = (sql, p) => db.pool.query(sql, p);

  before(async () => {
    db = await freshDb();
    a = (await q(`INSERT INTO customers (name, central_id, central_version) VALUES ('Alpha GmbH', 'c-a', 1) RETURNING id`)).rows[0].id;
    b = (await q(`INSERT INTO customers (name, central_id, central_version) VALUES ('Beta AG', 'c-b', 1) RETURNING id`)).rows[0].id;
    c = (await q(`INSERT INTO customers (name, central_id, central_version) VALUES ('Gamma KG', 'c-c', 1) RETURNING id`)).rows[0].id;
    for (const [cid, name] of [[a, "ALPHA-PC"], [b, "BETA-PC"], [c, "GAMMA-PC"]]) {
      await q(`INSERT INTO general_devices (customer_id, name, os) VALUES ($1, $2, 'Windows 11 Pro')`, [cid, name]);
    }
  });
  after(async () => { if (db) await db.drop(); });

  const payload = (extra = {}) => ({
    groups: [{ id: "g-gold", name: "Wartungsvertrag Gold", color: "gelb", sort: 10 }, { id: "g-sued", name: "Region Süd", color: "blau", sort: 20 }, { id: "g-leer", name: "Ohne Vertrag", color: "grau", sort: 30 }],
    customers: [
      { id: "c-a", version: 5, groups: [{ id: "g-gold", name: "Wartungsvertrag Gold", color: "gelb" }, { id: "g-sued", name: "Region Süd", color: "blau" }] },
      { id: "c-b", version: 6, groups: [{ id: "g-sued", name: "Region Süd", color: "blau" }] },
    ],
    ...extra,
  });

  async function applyInTx(data, cursor) {
    const client = await db.pool.connect();
    try {
      await client.query("BEGIN");
      const r = await sync.apply(client, data, { cursor });
      await client.query("COMMIT");
      return r;
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  test("074: Tabellen und Zeiger da; Spiegel schreibt Katalog und Zugehörigkeit", async () => {
    assert.equal((await q(`SELECT version FROM customer_groups_sync WHERE id = 1`)).rows[0].version, 0);
    const r = await applyInTx(payload(), 0);
    assert.equal(r.cursor, 6);
    assert.deepEqual((await q(`SELECT id, color FROM customer_groups ORDER BY sort`)).rows.map((g) => `${g.id}:${g.color}`), ["g-gold:gelb", "g-sued:blau", "g-leer:grau"]);
    const members = (await q(`SELECT customer_id, group_id FROM customer_group_members ORDER BY customer_id, group_id`)).rows;
    assert.deepEqual(members.map((m) => `${m.customer_id}:${m.group_id}`), [`${a}:g-gold`, `${a}:g-sued`, `${b}:g-sued`]);
  });

  test("Spiegel ist wiederholbar und ersetzt: Entfernen und Löschen der Gruppe wirken", async () => {
    await applyInTx(payload(), 6);
    assert.equal((await q(`SELECT count(*)::int AS n FROM customer_group_members`)).rows[0].n, 3, "zweiter Lauf ändert nichts");
    await applyInTx({
      groups: [{ id: "g-gold", name: "Wartung Gold", color: "rot", sort: 10 }, { id: "g-sued", name: "Region Süd", color: "blau", sort: 20 }],
      customers: [{ id: "c-a", version: 9, groups: [{ id: "g-gold", name: "Wartung Gold", color: "rot" }] }],
    }, 6);
    assert.equal((await q(`SELECT name FROM customer_groups WHERE id = 'g-gold'`)).rows[0].name, "Wartung Gold");
    assert.equal((await q(`SELECT count(*)::int AS n FROM customer_groups WHERE id = 'g-leer'`)).rows[0].n, 0, "gelöschte Gruppe weg");
    assert.deepEqual((await q(`SELECT group_id FROM customer_group_members WHERE customer_id = $1`, [a])).rows.map((r) => r.group_id), ["g-gold"]);
    // zurück auf den Ausgangszustand für die folgenden Tests
    await applyInTx(payload({ customers: [
      { id: "c-a", version: 10, groups: [{ id: "g-gold", name: "Wartungsvertrag Gold", color: "gelb" }, { id: "g-sued", name: "Region Süd", color: "blau" }] },
      { id: "c-b", version: 11, groups: [{ id: "g-sued", name: "Region Süd", color: "blau" }] },
    ] }), 9);
  });

  test("Kunde endgültig weg in doku: Zuordnung verschwindet per CASCADE", async () => {
    const x = (await q(`INSERT INTO customers (name, central_id) VALUES ('Temp AG', 'c-t') RETURNING id`)).rows[0].id;
    await applyInTx({ groups: payload().groups, customers: [{ id: "c-t", version: 12, groups: [{ id: "g-sued", name: "Region Süd", color: "blau" }] }] }, 11);
    assert.equal((await q(`SELECT count(*)::int AS n FROM customer_group_members WHERE customer_id = $1`, [x])).rows[0].n, 1);
    await q(`DELETE FROM customers WHERE id = $1`, [x]);
    assert.equal((await q(`SELECT count(*)::int AS n FROM customer_group_members WHERE customer_id = $1`, [x])).rows[0].n, 0);
  });

  test("Katalog-Route: Zähler und Zuordnung stimmen mit der Tabelle", async () => {
    const handlers = {};
    routes.register({ get: (p, fn) => { handlers[p] = fn; } }, { pool: db.pool });
    const res = { set() {}, json(body) { this.body = body; } };
    await handlers["/api/customer-groups"]({ scope: require("@emha/stack-core/stack-scope").SYSTEM }, res);
    const byId = Object.fromEntries(res.body.groups.map((g) => [g.id, g]));
    assert.equal(byId["g-sued"].count, 2);
    assert.equal(byId["g-gold"].count, 1);
    assert.deepEqual(res.body.members[a].sort(), ["g-gold", "g-sued"]);
    // Kunde im doku-Papierkorb zählt nicht mehr
    await q(`UPDATE customers SET deleted_at = now() WHERE id = $1`, [b]);
    const res2 = { set() {}, json(body) { this.body = body; } };
    await handlers["/api/customer-groups"]({ scope: require("@emha/stack-core/stack-scope").SYSTEM }, res2);
    assert.equal(res2.body.groups.find((g) => g.id === "g-sued").count, 1);
    assert.equal(res2.body.members[b], undefined);
    await q(`UPDATE customers SET deleted_at = NULL WHERE id = $1`, [b]);
  });

  test("Geräteliste über alle Kunden: Filter Kundengruppe (mehrere), Gesamtzahl und Namen", async () => {
    const names = async (group) => (await queryDeviceFileItemsAllCustomers(db.pool, { group })).items.map((i) => i.name).sort();
    assert.deepEqual(await names(""), ["ALPHA-PC", "BETA-PC", "GAMMA-PC"]);
    assert.deepEqual(await names("g-gold"), ["ALPHA-PC"]);
    assert.deepEqual(await names("g-sued"), ["ALPHA-PC", "BETA-PC"]);
    assert.deepEqual(await names("g-gold,g-sued"), ["ALPHA-PC", "BETA-PC"], "mindestens eine Gruppe, Gerät nicht doppelt");
    assert.deepEqual(await names("gibt-es-nicht"), []);
    const out = await queryDeviceFileItemsAllCustomers(db.pool, { group: "g-sued", pageSize: 1 });
    assert.equal(out.total, 2);
    assert.equal(out.items.length, 1);
    // kombiniert mit Kunde: Schnittmenge
    assert.deepEqual((await queryDeviceFileItemsAllCustomers(db.pool, { group: "g-gold", customer: b })).items, []);
  });
}
