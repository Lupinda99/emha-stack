// Scan-Seite (Paket P11) gegen eine Wegwerf-Datenbank: Migration 062 (scan_token je Gerät), die
// Auflösung Token → Gerät (lib/scan-routes.js) mit Papierkorb, Rechten und Weiterleitung nach einer
// Gerätezusammenführung, und die Kurzadresse im Geräte-Angebot für labels (central-customers.js).
//
// Läuft nur mit TEST_DB=1 und erreichbarem Postgres (siehe test-db.js); sonst übersprungen.
//
// WICHTIG für die CI: scripts/ci.sh mountet für den TEST_DB-Lauf nur einzelne Testdateien — diese
// Datei steht dort mit eigener Zeile und in der Liste der Testdateien.
"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { enabled, freshDb, applyMigration } = require("./test-db");

if (!enabled) {
  test("Scan-Seite (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  const { isScanToken } = require("./lib/scan-token");
  const scanRoutes = require("./lib/scan-routes");
  const { buildDevices } = require("./central-customers");
  const deviceMerge = require("./device-merge");

  const MIGRATION_062 = fs.readFileSync(path.join(__dirname, "migrations", "062_scan_token.sql"), "utf8");
  const everything = { rmm: true };
  const noRmm = { rmm: false };

  let db;
  let old; // Stand vor 062 mit Altbestand
  const ids = {};

  before(async () => {
    // Altbestand VOR der Migration: Kunden, Geräte, Schrank, Rack-Gerät, Agent — wie auf einem laufenden Server.
    old = await freshDb({ upto: "058" });
    const c = await old.pool.query(`INSERT INTO customers (name, central_id) VALUES ('Alt GmbH', 'central-alt') RETURNING id`);
    ids.customer = c.rows[0].id;
    const loc = await old.pool.query(`INSERT INTO locations (customer_id, name) VALUES ($1, 'Hauptsitz') RETURNING id`, [ids.customer]);
    ids.location = loc.rows[0].id;
    for (let i = 1; i <= 25; i++) {
      await old.pool.query(`INSERT INTO general_devices (customer_id, name, geraetetyp, location_id) VALUES ($1, $2, 'Client', $3)`, [ids.customer, `PC-${i}`, ids.location]);
    }
    const rack = await old.pool.query(`INSERT INTO racks (customer_id, name, height_u, location_id) VALUES ($1, 'Schrank 1', 42, $2) RETURNING id`, [ids.customer, ids.location]);
    for (let i = 1; i <= 3; i++) {
      await old.pool.query(`INSERT INTO devices (rack_id, name, type, position_u) VALUES ($1, $2, 'switch', $3)`, [rack.rows[0].id, `SW-${i}`, i]);
    }
    await applyMigration(old.pool, "062");
    await applyMigration(old.pool, "202612241500"); // connections.end_device_id: das hängt die Gerätezusammenführung unten mit um
    await applyMigration(old.pool, "202612251930"); // devices.planned: geplante Geräte bietet buildDevices nicht an
    db = old;
  });
  after(async () => {
    await old.drop();
  });

  test("Migration 062: jedes vorhandene Gerät (Doku-Gerät und Schrankgerät) bekommt einen eigenen Token im Muster", async () => {
    const g = await db.pool.query(`SELECT scan_token FROM general_devices`);
    const r = await db.pool.query(`SELECT scan_token FROM devices`);
    assert.equal(g.rows.length, 25);
    assert.equal(r.rows.length, 3);
    const all = [...g.rows, ...r.rows].map((x) => x.scan_token);
    for (const t of all) assert.ok(isScanToken(t), `kein gültiger Token: ${t}`);
    assert.equal(new Set(all).size, all.length, "Tokens müssen über beide Tabellen eindeutig sein");
  });

  test("Migration 062: idempotent — ein zweiter Lauf lässt alle Tokens stehen", async () => {
    const before1 = (await db.pool.query(`SELECT id, scan_token FROM general_devices ORDER BY id`)).rows;
    const before2 = (await db.pool.query(`SELECT id, scan_token FROM devices ORDER BY id`)).rows;
    await db.pool.query(MIGRATION_062);
    assert.deepEqual((await db.pool.query(`SELECT id, scan_token FROM general_devices ORDER BY id`)).rows, before1);
    assert.deepEqual((await db.pool.query(`SELECT id, scan_token FROM devices ORDER BY id`)).rows, before2);
  });

  test("neue Geräte bekommen den Token von selbst, auf jedem Weg (kein INSERT muss ihn kennen)", async () => {
    const a = await db.pool.query(`INSERT INTO general_devices (customer_id, name) VALUES ($1, 'neu-1') RETURNING scan_token`, [ids.customer]);
    const b = await db.pool.query(`INSERT INTO general_devices (customer_id, name) VALUES ($1, 'neu-2') RETURNING scan_token`, [ids.customer]);
    assert.ok(isScanToken(a.rows[0].scan_token) && isScanToken(b.rows[0].scan_token));
    assert.notEqual(a.rows[0].scan_token, b.rows[0].scan_token);
    const rack = await db.pool.query(`SELECT id FROM racks LIMIT 1`);
    const d = await db.pool.query(`INSERT INTO devices (rack_id, name, type, position_u) VALUES ($1, 'neu-sw', 'switch', 10) RETURNING scan_token`, [rack.rows[0].id]);
    assert.ok(isScanToken(d.rows[0].scan_token));
  });

  test("Tokens sind eindeutig und halten das Muster ein, auch bei vielen Zeilen und gegen die Datenbank erzwungen", async () => {
    await db.pool.query(`INSERT INTO general_devices (customer_id, name) SELECT $1, 'bulk-' || g FROM generate_series(1, 2000) g`, [ids.customer]);
    const { rows } = await db.pool.query(`SELECT count(*)::int AS n, count(DISTINCT scan_token)::int AS d FROM general_devices`);
    assert.equal(rows[0].n, rows[0].d);
    // Falsches Muster und doppelter Token werden von der Datenbank abgelehnt.
    await assert.rejects(() => db.pool.query(`UPDATE general_devices SET scan_token = 'zu-kurz' WHERE name = 'PC-1'`), /check|violates/i);
    const one = (await db.pool.query(`SELECT scan_token FROM general_devices WHERE name = 'PC-2'`)).rows[0].scan_token;
    await assert.rejects(() => db.pool.query(`UPDATE general_devices SET scan_token = $1 WHERE name = 'PC-3'`, [one]), /unique|duplicate/i);
  });

  test("doku_scan_token(): 16 Byte base64url ohne Auffüllung, jedes Zeichen des Alphabets kommt vor", async () => {
    const { rows } = await db.pool.query(`SELECT doku_scan_token() AS t FROM generate_series(1, 400)`);
    const seen = new Set();
    for (const r of rows) {
      assert.match(r.t, /^[A-Za-z0-9_-]{22}$/);
      assert.equal(Buffer.from(r.t, "base64url").length, 16);
      for (const ch of r.t) seen.add(ch);
    }
    assert.equal(new Set(rows.map((r) => r.t)).size, rows.length);
    assert.ok(seen.size >= 55, `zu wenig verschiedene Zeichen (${seen.size}) — Zufall verdächtig`);
  });

  // --- Auflösung Token → Gerät ------------------------------------------------------------------

  async function tokenOf(table, name) {
    return (await db.pool.query(`SELECT scan_token FROM ${table} WHERE name = $1`, [name])).rows[0].scan_token;
  }

  test("loadScan: Doku-Gerät mit Kunde, Standort, Agent und offenem Alarm; Zugangsdaten nur als Zahl", async () => {
    const dev = (await db.pool.query(`SELECT id FROM general_devices WHERE name = 'PC-5'`)).rows[0].id;
    ids.dev = dev;
    await db.pool.query(`UPDATE general_devices SET passwort = 'ENC:geheim', username = 'admin', ip_adresse = '10.0.0.5' WHERE id = $1`, [dev]);
    const agent = await db.pool.query(
      `INSERT INTO rmm_agents (customer_id, general_device_id, hostname, credential_hash, status, service_mode, last_heartbeat_at, last_seen_at)
       VALUES ($1, $2, 'PC-5', 'hash-scan-1', 'active', true, now(), now()) RETURNING id`, [ids.customer, dev]);
    await db.pool.query(
      `INSERT INTO rmm_device_secrets (agent_id, customer_id, kind, label, secret_enc, state) VALUES ($1, $2, 'bitlocker', 'C:', 'ENC:bitlocker-wert', 'current')`, [agent.rows[0].id, ids.customer]);
    await db.pool.query(
      `INSERT INTO rmm_alerts (customer_id, general_device_id, title, severity, status) VALUES ($1, $2, 'Platte voll', 'warning', 'open'), ($1, $2, 'Alt', 'warning', 'resolved')`, [ids.customer, dev]);
    await db.pool.query(
      `INSERT INTO audit_log (customer_id, entity_type, entity_name, action, detail, actor) VALUES ($1, 'general_device', 'PC-5', 'updated', 'IP geändert', 'tech@example.test')`, [ids.customer]);

    const data = await scanRoutes.loadScan(db.pool, await tokenOf("general_devices", "PC-5"), everything);
    assert.ok(data);
    assert.equal(data.device.key, `g${dev}`);
    assert.equal(data.device.source, "general");
    assert.equal(data.device.name, "PC-5");
    assert.equal(data.customer.name, "Alt GmbH");
    assert.equal(data.customer.centralId, "central-alt");
    assert.equal(data.location, "Hauptsitz");
    assert.equal(data.rmm.agent.hostname, "PC-5");
    assert.equal(data.rmm.alerts.total, 1);
    assert.equal(data.rmm.alerts.items[0].title, "Platte voll");
    assert.equal(data.credentials.count, 2, "Gerätepasswort + BitLocker-Schlüssel, nur gezählt");
    assert.equal(data.activity.length, 1);
    // Nie Inhalte: weder Passwort, Benutzername noch Chiffrat in der Antwort.
    const json = JSON.stringify(data);
    for (const secret of ["ENC:geheim", "ENC:bitlocker-wert", "admin", "passwort", "secret_enc", "username"]) {
      assert.ok(!json.includes(secret), `Antwort enthält ${secret}`);
    }
  });

  test("loadScan ohne RMM-Recht: keine Agent-, Alarm- und Schlüsselangaben, Zugangsdaten nur das Gerätepasswort als Zahl", async () => {
    const data = await scanRoutes.loadScan(db.pool, await tokenOf("general_devices", "PC-5"), noRmm);
    assert.equal(data.rmm, null);
    assert.equal(data.credentials.count, 1);
    assert.equal(data.device.name, "PC-5");
  });

  test("loadScan: Schrankgerät über seinen Token, Schrank als Standortzusatz, ohne RMM-Angaben", async () => {
    const data = await scanRoutes.loadScan(db.pool, await tokenOf("devices", "SW-2"), everything);
    assert.ok(data);
    assert.equal(data.device.source, "rack");
    assert.match(data.device.key, /^r\d+$/);
    assert.equal(data.device.name, "SW-2");
    assert.equal(data.rack, "Schrank 1");
    assert.equal(data.location, "Hauptsitz");
    assert.equal(data.rmm.agent, null);
    assert.equal(data.credentials.count, 0);
  });

  test("loadScan: unbekannter Token und Kunde im Papierkorb sehen gleich aus (null)", async () => {
    assert.equal(await scanRoutes.loadScan(db.pool, "A".repeat(22), everything), null);
    const c = await db.pool.query(`INSERT INTO customers (name, central_id) VALUES ('Weg GmbH', 'central-weg') RETURNING id`);
    await db.pool.query(`INSERT INTO general_devices (customer_id, name) VALUES ($1, 'Papierkorb-PC')`, [c.rows[0].id]);
    const token = await tokenOf("general_devices", "Papierkorb-PC");
    assert.ok(await scanRoutes.loadScan(db.pool, token, everything));
    await db.pool.query(`UPDATE customers SET deleted_at = now() WHERE id = $1`, [c.rows[0].id]);
    assert.equal(await scanRoutes.loadScan(db.pool, token, everything), null);
    await db.pool.query(`UPDATE customers SET deleted_at = NULL WHERE id = $1`, [c.rows[0].id]);
    assert.ok(await scanRoutes.loadScan(db.pool, token, everything), "nach Wiederherstellen wieder erreichbar");
  });

  test("Gerätezusammenführung: das Etikett des entfernten Geräts führt zum behaltenen", async () => {
    const keep = (await db.pool.query(`INSERT INTO general_devices (customer_id, name) VALUES ($1, 'Behalter') RETURNING id`, [ids.customer])).rows[0].id;
    const lose = (await db.pool.query(`INSERT INTO general_devices (customer_id, name) VALUES ($1, 'Doppelt') RETURNING id`, [ids.customer])).rows[0].id;
    const loseToken = await tokenOf("general_devices", "Doppelt");
    const keepToken = await tokenOf("general_devices", "Behalter");
    await deviceMerge.mergeDevicesTx(db.pool, { customerId: ids.customer, keepId: keep, dropIds: [lose], actor: "tester" });
    assert.equal((await db.pool.query(`SELECT 1 FROM general_devices WHERE id = $1`, [lose])).rows.length, 0);
    const viaOld = await scanRoutes.loadScan(db.pool, loseToken, everything);
    assert.ok(viaOld, "altes Etikett muss gültig bleiben");
    assert.equal(viaOld.device.key, `g${keep}`);
    assert.equal(viaOld.device.name, "Behalter");
    const viaNew = await scanRoutes.loadScan(db.pool, keepToken, everything);
    assert.equal(viaNew.device.key, `g${keep}`);
  });

  // --- Kurzadresse im Geräte-Angebot für labels -------------------------------------------------

  test("buildDevices: jedes Gerät trägt die Kurzadresse (go) mit seinem Token, sonst nichts Sprechendes", async () => {
    const out = await buildDevices(db.pool, "central-alt", { domain: "example.test" });
    assert.ok(out && out.devices.length > 25);
    for (const d of out.devices) {
      assert.match(d.scanUrl, /^https:\/\/go\.example\.test\/d\/[A-Za-z0-9_-]{22}$/, d.name);
      assert.ok(!d.scanUrl.includes(encodeURIComponent(d.name)), "Name darf nicht in der Kurzadresse stehen");
    }
    const pc5 = out.devices.find((d) => d.name === "PC-5");
    assert.equal(pc5.scanUrl, `https://go.example.test/d/${await tokenOf("general_devices", "PC-5")}`);
    // Die lange Adresse bleibt für ältere labels-Stände erhalten.
    assert.match(pc5.url, /^https:\/\/doku\.example\.test\/\?customer=central-alt&device=g\d+#\/geraet$/);
    const sw = out.devices.find((d) => d.name === "SW-1");
    assert.equal(sw.scanUrl, `https://go.example.test/d/${await tokenOf("devices", "SW-1")}`);
  });
}
