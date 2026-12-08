// Gerätesicht im Kundenportal gegen eine Wegwerf-Datenbank (lib/portal-devices.js, echtes SQL):
// Kundentrennung in den Abfragen, Agent/Alarme/Patches/Hersteller-Modell, inaktive und gelöschte Kunden,
// ausgemusterte Agenten. Läuft nur mit TEST_DB=1 (ci.sh), sonst übersprungen.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("doku");

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("./test-db");

if (!enabled) {
  test("Portal-Geräte (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  const { devicesFor } = require("./lib/portal-devices");
  const A = "aaaaaaaa-0000-0000-0000-00000000000a";
  const B = "bbbbbbbb-0000-0000-0000-00000000000b";
  const C_INACTIVE = "cccccccc-0000-0000-0000-00000000000c";
  const C_DELETED = "dddddddd-0000-0000-0000-00000000000d";
  let db;
  const fx = {};
  const q = (sql, params) => db.pool.query(sql, params);

  async function customer(name, central, { active = true, deleted = false } = {}) {
    return (await q(`INSERT INTO customers (name, active, central_id, deleted_at) VALUES ($1, $2, $3, ${deleted ? "now()" : "NULL"}) RETURNING id`, [name, active, central])).rows[0].id;
  }
  async function device(customerId, name, extra = {}) {
    return (await q(
      `INSERT INTO general_devices (customer_id, name, geraetetyp, os, standort, anschaffungsdatum, warranty_until, passwort, username, ip_adresse, serial, bemerkungen)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'geheim', 'admin', '10.0.0.5', 'SN-1', 'intern') RETURNING id`,
      [customerId, name, extra.kind || "PC", extra.os || "", extra.standort || "", extra.purchase || "", extra.warranty || ""])).rows[0].id;
  }
  let seq = 0;
  async function agent(customerId, deviceId, { status = "active", retired = false, seenMinutes = 2, patchScan = true } = {}) {
    seq += 1;
    return (await q(
      `INSERT INTO rmm_agents (customer_id, general_device_id, hostname, credential_hash, status, agent_version, service_mode,
                               last_seen_at, last_heartbeat_at, enrolled_at, os, last_patch_scan_at, retired_at)
       VALUES ($1, $2, 'HOST', $3, $4, '2.9.0', true, now() - ($5 || ' minutes')::interval, now() - ($5 || ' minutes')::interval, now() - interval '30 days', 'Windows 11 Pro',
               ${patchScan ? "now() - interval '2 hours'" : "NULL"}, ${retired ? "now()" : "NULL"}) RETURNING id`,
      [customerId, deviceId, `portal-dev-hash-${seq}`, status, String(seenMinutes)])).rows[0].id;
  }

  before(async () => {
    db = await freshDb();
    fx.a = await customer("Kunde A", A);
    fx.b = await customer("Kunde B", B);
    fx.inactive = await customer("Inaktiv", C_INACTIVE, { active: false });
    fx.deleted = await customer("Gelöscht", C_DELETED, { deleted: true });
    fx.a1 = await device(fx.a, "A-PC-1", { os: "Windows 11 Pro", purchase: "2021-03-01", warranty: "2099-01-01" });
    fx.a2 = await device(fx.a, "A-Drucker", { kind: "Drucker", purchase: "kaputt", warranty: "2020-01-01" });
    fx.a3 = await device(fx.a, "A-PC-Alt");
    fx.b1 = await device(fx.b, "B-PC-1");
    fx.i1 = await device(fx.inactive, "I-PC");
    fx.d1 = await device(fx.deleted, "D-PC");
    fx.agentA1 = await agent(fx.a, fx.a1);
    await agent(fx.a, fx.a3, { retired: true });
    await agent(fx.b, fx.b1);
    // Ein Agent von Kunde B, der (Fehler in den Daten) an ein Gerät von Kunde A hängt: darf bei A nie auftauchen.
    await agent(fx.b, fx.a2);
    await q(`INSERT INTO rmm_alerts (customer_id, general_device_id, title, severity, status) VALUES
              ($1, $2, 'Alarm 1', 'warning', 'open'), ($1, $2, 'Alarm 2', 'critical', 'acknowledged'), ($1, $2, 'Alt', 'warning', 'resolved')`, [fx.a, fx.a1]);
    await q(`INSERT INTO rmm_device_patches (agent_id, update_id, status) VALUES ($1, 'u1', 'detected'), ($1, 'u2', 'failed'), ($1, 'u3', 'installed')`, [fx.agentA1]);
    await q(`INSERT INTO rmm_inventory_uploads (customer_id, agent_id, payload, received_at) VALUES
              ($1, $2, '{"server":{"manufacturer":"Alt","model":"Alt","serialNumber":"SN-GEHEIM"}}'::jsonb, now() - interval '5 days'),
              ($1, $2, '{"server":{"manufacturer":"Dell Inc.","model":"OptiPlex 7090","serialNumber":"SN-GEHEIM"}}'::jsonb, now())`, [fx.a, fx.agentA1]);
  });
  after(async () => { if (db) await db.drop(); });

  test("Kunde A sieht genau seine Geräte, nie die von B, inaktiven oder gelöschten Kunden", async () => {
    const a = await devicesFor(db.pool, A);
    assert.deepEqual(a.map((d) => d.name), ["A-Drucker", "A-PC-1", "A-PC-Alt"]);
    const b = await devicesFor(db.pool, B);
    assert.deepEqual(b.map((d) => d.name), ["B-PC-1"]);
    assert.deepEqual(await devicesFor(db.pool, C_INACTIVE), []);
    assert.deepEqual(await devicesFor(db.pool, C_DELETED), []);
    assert.deepEqual(await devicesFor(db.pool, "unbekannt"), []);
  });

  test("Einzelabruf: eigenes Gerät ja, fremdes Gerät nie (auch nicht mit erratener Kennung)", async () => {
    assert.equal((await devicesFor(db.pool, A, { ref: `g${fx.a1}` })).length, 1);
    assert.deepEqual(await devicesFor(db.pool, A, { ref: `g${fx.b1}` }), []);
    assert.deepEqual(await devicesFor(db.pool, B, { ref: `g${fx.a1}` }), []);
    assert.deepEqual(await devicesFor(db.pool, A, { ref: `g${fx.i1}` }), []);
  });

  test("Gerät mit Agent: online, zwei offene Alarme (gelöste nicht), zwei offene Updates, jüngster Hersteller/Modell", async () => {
    const [d] = await devicesFor(db.pool, A, { ref: `g${fx.a1}` });
    assert.equal(d.state, "online");
    assert.equal(d.openAlerts, 2);
    assert.equal(d.patchState, "pending");
    assert.equal(d.manufacturer, "Dell Inc.");
    assert.equal(d.model, "OptiPlex 7090");
    assert.equal(d.purchaseDate, "2021-03-01");
    assert.equal(d.warrantyState, "valid");
    assert.ok(!JSON.stringify(d).includes("SN-GEHEIM"));
  });

  test("Ausgemusterter Agent und fremder Agent zählen nicht; Freitext-Datum und abgelaufene Garantie", async () => {
    const list = await devicesFor(db.pool, A);
    const alt = list.find((d) => d.name === "A-PC-Alt");
    assert.equal(alt.state, "none", "der einzige Agent ist ausgemustert");
    const drucker = list.find((d) => d.name === "A-Drucker");
    assert.equal(drucker.state, "none", "ein Agent von Kunde B am Gerät von A wird nicht beachtet");
    assert.equal(drucker.purchaseDate, null);
    assert.equal(drucker.warrantyState, "expired");
  });

  // Review 2026-12-04, A-N1. Steht zuletzt, weil der Test die Standorte der Geräte ändert.
  test("Standort: genannt wird nur ein Standort desselben Kunden; zeigt das Gerät auf einen fremden, gilt der Freitext", async () => {
    const locA = (await q(`INSERT INTO locations (customer_id, name) VALUES ($1, 'Zentrale A') RETURNING id`, [fx.a])).rows[0].id;
    const locB = (await q(`INSERT INTO locations (customer_id, name) VALUES ($1, 'Lager von B') RETURNING id`, [fx.b])).rows[0].id;
    await q(`UPDATE general_devices SET location_id = $2 WHERE id = $1`, [fx.a1, locA]);
    // Fehler in den Daten: Gerät von A zeigt auf einen Standort von B.
    await q(`UPDATE general_devices SET location_id = $2, standort = 'Empfang' WHERE id = $1`, [fx.a2, locB]);
    const list = await devicesFor(db.pool, A);
    assert.equal(list.find((d) => d.name === "A-PC-1").location, "Zentrale A");
    assert.equal(list.find((d) => d.name === "A-Drucker").location, "Empfang");
    assert.ok(!JSON.stringify(list).includes("Lager von B"), "der Standortname eines anderen Kunden geht nie hinaus");
  });
}
