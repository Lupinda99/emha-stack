// Geräteseite (Ninja-Umbau Welle 1, 2026-09-30) gegen eine Wegwerf-Datenbank: Details ›
// Schwachstellen fragt /api/rmm/vulnerabilities?device=<id> — nur die Programme dieses Doku-Geräts,
// und die Antwort nennt das Gerät zurück (die Oberfläche prüft das, damit ein älterer Server ohne
// Filter nicht die Liste aller Kunden als Liste dieses Geräts ausgibt).
// Läuft nur mit TEST_DB=1 (siehe test-db.js).
"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("./test-db");

if (!enabled) {
  test("device-page-db (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  const express = require("express");
  let db, server, base;

  before(async () => {
    db = await freshDb();
    const app = express();
    app.use((req, _res, next) => { req.scope = req.scope || require("@emha/stack-core/stack-scope").SYSTEM; next(); }); // Kundenkreis: unbeschränkt (ohne Riegel aus server.js)
    app.use(express.json());
    require("./rmm/software-inventory").register(app, {
      pool: db.pool, requirePermission: () => true, logAudit: async () => {}, currentUser: () => "tester",
    });
    await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(async () => {
    await new Promise((r) => server.close(r));
    await db.drop();
  });

  const q = (sql, params) => db.pool.query(sql, params);
  const get = async (path) => { const r = await fetch(base + path); return { status: r.status, body: await r.json() }; };

  test("Schwachstellen je Gerät: nur die Programme dieses Geräts, Gerät in der Antwort", async () => {
    const c = (await q(`INSERT INTO customers (name) VALUES ('Schwach GmbH') RETURNING id`)).rows[0].id;
    const mk = async (name, n) => {
      const d = (await q(`INSERT INTO general_devices (customer_id, name) VALUES ($1, $2) RETURNING id`, [c, name])).rows[0].id;
      const a = (await q(`INSERT INTO rmm_agents (customer_id, general_device_id, hostname, credential_hash, status) VALUES ($1, $2, $3, $4, 'active') RETURNING id`,
        [c, d, name, `vuln-hash-${n}`])).rows[0].id;
      return { d, a };
    };
    const one = await mk("PC-EINS", 1);
    const two = await mk("PC-ZWEI", 2);
    await q(`INSERT INTO rmm_device_software (agent_id, name, version, name_key) VALUES ($1, '7-Zip', '23.01', '7zip'), ($2, 'Notepad++', '8.6', 'notepadpp')`, [one.a, two.a]);
    await q(`INSERT INTO rmm_software_cves (name_key, version, cve_id, cvss, summary) VALUES ('7zip', '23.01', 'CVE-2024-0001', 7.8, 'x'), ('notepadpp', '8.6', 'CVE-2024-0002', 9.1, 'y')`);
    const all = await get(`/api/rmm/vulnerabilities?customer=${c}`);
    assert.equal(all.status, 200);
    assert.equal(all.body.items.length, 2);
    assert.equal(all.body.device, null);
    const mine = await get(`/api/rmm/vulnerabilities?device=${one.d}`);
    assert.deepEqual(mine.body.items.map((v) => v.cve_id), ["CVE-2024-0001"]);
    assert.equal(mine.body.device, one.d);
    // Unsinn als Gerät = kein Filter (und nichts zurückgenannt).
    assert.equal((await get(`/api/rmm/vulnerabilities?device=abc`)).body.device, null);
  });
}
