// Audit K4: REMOTE_INSTALL meldet die MeshCentral-Node-ID des Geräts. Meldet ein Agent eine Node-ID,
// die schon ein anderer aktiver Agent trägt, wird sie nicht übernommen (sonst öffnete „Fernsteuerung"
// für Gerät A das Gerät B, und B wanderte in As Gruppe). Läuft nur mit TEST_DB=1.
"use strict";
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("./test-db");

if (!enabled) {
  test("remote-node-id-db (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  const { ingestResult } = require("./rmm/remote-routes");
  let db;
  before(async () => { db = await freshDb(); });
  after(async () => { await db.drop(); });
  const q = (sql, params) => db.pool.query(sql, params);
  let seq = 0;
  async function agent(customerId, status = "active", node = "") {
    seq += 1;
    return (await q(
      `INSERT INTO rmm_agents (customer_id, hostname, credential_hash, status, mesh_node_id) VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [customerId, `PC-${seq}`, `h-${seq}`, status, node])).rows[0];
  }
  const install = (a, nodeId) => ingestResult(db.pool, a, { type: "REMOTE_INSTALL", params: { group: "standard" } }, "success", { nodeId });
  const nodeOf = async (a) => (await q(`SELECT mesh_node_id FROM rmm_agents WHERE id = $1`, [a.id])).rows[0].mesh_node_id;

  test("fremde Node-ID eines aktiven Agenten wird nicht übernommen; eigene/freie schon", async () => {
    const c = (await q(`INSERT INTO customers (name) VALUES ('Node GmbH') RETURNING id`)).rows[0].id;
    const b = await agent(c, "active", "node//BBBBBBBBBBBB");
    const a = await agent(c);
    await install(a, "node//BBBBBBBBBBBB");
    assert.equal(await nodeOf(a), "", "Bs Node-ID bleibt bei B");
    assert.equal(await nodeOf(b), "node//BBBBBBBBBBBB");
    await install(a, "node//AAAAAAAAAAAA");
    assert.equal(await nodeOf(a), "node//AAAAAAAAAAAA", "eigene, freie Node-ID wie bisher");
    // Neuinstallation: der alte, widerrufene Agent gibt seine Node-ID frei.
    const old = await agent(c, "revoked", "node//CCCCCCCCCCCC");
    const neu = await agent(c);
    await install(neu, "node//CCCCCCCCCCCC");
    assert.equal(await nodeOf(neu), "node//CCCCCCCCCCCC");
    assert.ok(old.id);
  });
}
