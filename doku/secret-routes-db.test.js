// API-Tests für den Passwort-Einzelabruf und die Passwort-Historie (secret-routes.js,
// lib/secret-history.js, Migration 036) gegen eine Wegwerf-Datenbank. Muster: tools-db.test.js.
//
// Läuft nur mit TEST_DB=1 und erreichbarem Postgres (siehe test-db.js); sonst übersprungen.
//
// WICHTIG für die CI: scripts/ci.sh mountet für den TEST_DB-Lauf einzelne Testdateien — diese
// Datei braucht dort eine eigene `-v`-Zeile UND einen Eintrag in der Dateiliste dahinter.
"use strict";

const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("./test-db");

if (!enabled) {
  test("Passwort-Abruf/Historie (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  process.env.DOKU_ENCRYPTION_KEY = "b".repeat(64);

  const express = require("express");
  const permissions = require("./permissions");
  const rateLimit = require("./rate-limit");
  const { idParam } = require("./id-param");
  const { encryptField, decryptField, fieldAad } = require("./crypto-fields");
  const secretRoutes = require("./secret-routes");
  const secretHistory = require("./lib/secret-history");

  // Dieselben Einträge wie die vier geheimen registerRecordType()-Aufrufe in server.js
  // (secret-exposure.test.js hält die Liste gegen server.js fest).
  const REGISTRY = [
    { table: "general_devices", urlSegment: "general-devices", encryptedField: "passwort", entityType: "general_device", entityLabel: "Gerät", nameField: "name", secret: true },
    { table: "it_users", urlSegment: "users", encryptedField: "passwort", entityType: "user", entityLabel: "Benutzer", nameField: "benutzer", secret: true },
    { table: "access_credentials", urlSegment: "access-credentials", encryptedField: "passwort", entityType: "access_credential", entityLabel: "Zugang", nameField: "anwendung", secret: true },
    { table: "licenses", urlSegment: "licenses", encryptedField: "bemerkung_user_passwort", entityType: "license", entityLabel: "Lizenz", nameField: "produkt", secret: true },
    { table: "vlans", urlSegment: "vlans", encryptedField: "bemerkung", entityType: "vlan", entityLabel: "VLAN", nameField: "vlan_id", secret: false },
  ];

  const PW = {
    cred: "Zugang-Geheim-9f1",
    device: "Geraet-Geheim-3c2",
    user: "Benutzer-Geheim-77a",
    license: "Lizenz-Geheim-5d0",
    wlan: "Wlan-Geheim-2b8",
    domain: "Domaene-Geheim-4e6",
  };

  let db, server, base;
  const audit = [];
  const fx = {};

  const q = (sql, params) => db.pool.query(sql, params).then((r) => r.rows);

  async function call(method, path, { groups = "admins", body, user = "tester" } = {}) {
    const res = await fetch(base + path, {
      method,
      headers: { "content-type": "application/json", "x-test-groups": groups, "x-test-user": user },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* kein JSON */ }
    return { status: res.status, json, text, headers: res.headers };
  }

  before(async () => {
    db = await freshDb();
    const app = express();
    ["get", "post", "put", "patch", "delete"].forEach((method) => {
      const original = app[method].bind(app);
      app[method] = (routePath, ...handlers) =>
        original(routePath, ...handlers.map((h) => (typeof h === "function" && h.length < 4 ? (q2, s, n) => Promise.resolve(h(q2, s, n)).catch(n) : h)));
    });
    app.use(express.json());
    app.param(["id"], idParam);
    const permsOf = (req) => permissions.permissionsFor(String(req.header("x-test-groups") || "").split("|").filter(Boolean));
    const requirePermission = (req, res, name) => {
      if (permsOf(req).has(name)) return true;
      audit.push({ action: "denied", detail: `Recht ${name} fehlt` });
      res.status(403).json({ error: "Dafür fehlt das Recht." });
      return false;
    };
    secretRoutes.register(app, {
      pool: db.pool,
      requirePermission,
      logAudit: async (_db, entry) => { audit.push(entry); },
      currentUser: (req) => req.header("x-test-user") || "tester",
      registry: REGISTRY,
      rateLimit,
    });
    await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
    base = `http://127.0.0.1:${server.address().port}`;

    const enc = (table, field, cid, v) => encryptField(v, fieldAad(table, field, cid));
    [{ id: fx.kunde }] = await q(`INSERT INTO customers (name) VALUES ('Geheim & Co') RETURNING id`);
    [{ id: fx.fremd }] = await q(`INSERT INTO customers (name) VALUES ('Fremdkunde') RETURNING id`);
    [{ id: fx.loc }] = await q(`INSERT INTO locations (customer_id, name) VALUES ($1, 'Hauptstandort') RETURNING id`, [fx.kunde]);
    [{ id: fx.cred }] = await q(
      `INSERT INTO access_credentials (customer_id, anwendung, benutzer, passwort, kategorie) VALUES ($1, 'Portal X', 'admin', $2, 'portal') RETURNING id`,
      [fx.kunde, enc("access_credentials", "passwort", fx.kunde, PW.cred)]
    );
    [{ id: fx.leer }] = await q(
      `INSERT INTO access_credentials (customer_id, anwendung, passwort, kategorie) VALUES ($1, 'Ohne Passwort', '', 'anwendung') RETURNING id`,
      [fx.kunde]
    );
    [{ id: fx.device }] = await q(
      `INSERT INTO general_devices (customer_id, name, passwort) VALUES ($1, 'SRV-01', $2) RETURNING id`,
      [fx.kunde, enc("general_devices", "passwort", fx.kunde, PW.device)]
    );
    [{ id: fx.user }] = await q(
      `INSERT INTO it_users (customer_id, benutzer, passwort) VALUES ($1, 'm.muster', $2) RETURNING id`,
      [fx.kunde, enc("it_users", "passwort", fx.kunde, PW.user)]
    );
    [{ id: fx.license }] = await q(
      `INSERT INTO licenses (customer_id, produkt, bemerkung_user_passwort) VALUES ($1, 'Office', $2) RETURNING id`,
      [fx.kunde, enc("licenses", "bemerkung_user_passwort", fx.kunde, PW.license)]
    );
    [{ id: fx.wlan }] = await q(
      `INSERT INTO wlans (location_id, ssid, passwort, verschluesselung) VALUES ($1, 'Buero', $2, 'WPA2') RETURNING id`,
      [fx.loc, enc("wlans", "passwort", fx.kunde, PW.wlan)]
    );
    await q(
      `INSERT INTO network_overview (location_id, customer_id, domaenen_admin_passwort) VALUES ($1, $2, $3)`,
      [fx.loc, fx.kunde, enc("network_overview", "domaenen_admin_passwort", fx.kunde, PW.domain)]
    );
  });

  after(async () => {
    if (server) await new Promise((r) => server.close(r));
    if (db) await db.drop();
  });

  beforeEach(() => {
    audit.length = 0;
    rateLimit._reset();
  });

  const cases = () => [
    { name: "Zugang", path: `/api/access-credentials/${fx.cred}`, value: PW.cred, entityType: "access_credential" },
    { name: "Gerät", path: `/api/general-devices/${fx.device}`, value: PW.device, entityType: "general_device" },
    { name: "Benutzer", path: `/api/users/${fx.user}`, value: PW.user, entityType: "user" },
    { name: "Lizenz", path: `/api/licenses/${fx.license}`, value: PW.license, entityType: "license" },
    { name: "WLAN", path: `/api/wlans/${fx.wlan}`, value: PW.wlan, entityType: "wlan" },
    { name: "Netzwerkübersicht", path: `/api/locations/${fx.loc}/network-overview`, value: PW.domain, entityType: "network_overview" },
  ];

  test("Einzelabruf liefert den Klartext mit no-store und genau einem Verlaufseintrag je Abruf", async () => {
    for (const c of cases()) {
      audit.length = 0;
      const r = await call("POST", `${c.path}/reveal`, { body: { purpose: "reveal" } });
      assert.equal(r.status, 200, c.name);
      assert.equal(r.json.value, c.value, c.name);
      assert.equal(r.headers.get("cache-control"), "no-store", c.name);
      assert.equal(audit.length, 1, c.name);
      assert.equal(audit[0].action, "secret-revealed", c.name);
      assert.equal(audit[0].entityType, c.entityType, c.name);
      assert.equal(audit[0].customerId, fx.kunde, c.name);
      assert.equal(audit[0].actor, "tester", c.name);
      // Der Verlauf nennt Datensatz und Feld, nie den Wert.
      assert.ok(!JSON.stringify(audit[0]).includes(c.value), c.name);
      assert.match(audit[0].detail, /angezeigt/, c.name);
    }
  });

  test("Kopieren ohne Aufdecken wird als eigener Zweck protokolliert", async () => {
    const r = await call("POST", `/api/access-credentials/${fx.cred}/reveal`, { body: { purpose: "copy" } });
    assert.equal(r.status, 200);
    assert.equal(r.json.value, PW.cred);
    assert.equal(audit.length, 1);
    assert.equal(audit[0].action, "secret-copied");
    assert.match(audit[0].detail, /kopiert/);
  });

  test("Übergabe an einen Einmal-Link (TX-04) wird als eigener Zweck protokolliert, nie mit dem Wert", async () => {
    const r = await call("POST", `/api/access-credentials/${fx.cred}/reveal`, { body: { purpose: "share" } });
    assert.equal(r.status, 200);
    assert.equal(r.json.value, PW.cred);
    assert.equal(r.headers.get("cache-control"), "no-store");
    assert.equal(audit.length, 1);
    assert.equal(audit[0].action, "secret-copied");
    assert.match(audit[0].detail, /für einen Einmal-Link an .+ übergeben/);
    assert.ok(!JSON.stringify(audit[0]).includes(PW.cred));
  });

  test("Zweck „share“ umgeht nichts: ohne Passwortrecht 403 ohne Wert, und er zählt in derselben Grenze", async () => {
    const denied = await call("POST", `/api/access-credentials/${fx.cred}/reveal`, { groups: "doku-no-secrets", body: { purpose: "share" } });
    assert.equal(denied.status, 403);
    assert.ok(!denied.text.includes(PW.cred));
    assert.ok(audit.every((a) => a.action === "denied"));
    const rest = 60000 - (Date.now() % 60000);
    if (rest < 15000) await new Promise((r) => setTimeout(r, rest + 100));
    let last;
    for (let i = 0; i <= secretRoutes.REVEAL_PER_MINUTE; i++) {
      last = await call("POST", `/api/access-credentials/${fx.cred}/reveal`, { body: { purpose: "share" }, user: "teilen-schleife" });
    }
    assert.equal(last.status, 429);
    assert.ok(!last.text.includes(PW.cred));
  });

  test("Gerät: der Verlaufseintrag trägt die Gerätekennung, WLAN den Standort", async () => {
    await call("POST", `/api/general-devices/${fx.device}/reveal`, { body: {} });
    assert.equal(audit[0].deviceId, fx.device);
    audit.length = 0;
    await call("POST", `/api/wlans/${fx.wlan}/reveal`, { body: {} });
    assert.equal(audit[0].locationId, fx.loc);
  });

  test("ohne Passwortrecht (doku-no-secrets): 403, kein Wert, kein Reveal-Eintrag", async () => {
    for (const c of cases()) {
      audit.length = 0;
      const r = await call("POST", `${c.path}/reveal`, { groups: "doku-no-secrets", body: {} });
      assert.equal(r.status, 403, c.name);
      assert.ok(!r.text.includes(c.value), c.name);
      assert.equal(r.headers.get("cache-control"), "no-store", c.name);
      assert.ok(audit.every((a) => a.action === "denied"), c.name);
    }
  });

  test("unbekannter Zweck ist ein 400, bevor irgendetwas gelesen wird", async () => {
    const r = await call("POST", `/api/access-credentials/${fx.cred}/reveal`, { body: { purpose: "export" } });
    assert.equal(r.status, 400);
    assert.equal(audit.length, 0);
  });

  test("leeres Passwort: leerer Wert, kein Verlaufseintrag; unbekannte Kennung: 404", async () => {
    const r = await call("POST", `/api/access-credentials/${fx.leer}/reveal`, { body: {} });
    assert.equal(r.status, 200);
    assert.equal(r.json.value, "");
    assert.equal(audit.length, 0);
    assert.equal((await call("POST", `/api/access-credentials/999999/reveal`, { body: {} })).status, 404);
  });

  test("Kunde im Papierkorb: Einzelabruf 404", async () => {
    await q(`UPDATE customers SET deleted_at = now() WHERE id = $1`, [fx.kunde]);
    try {
      const r = await call("POST", `/api/access-credentials/${fx.cred}/reveal`, { body: {} });
      assert.equal(r.status, 404);
      assert.ok(!r.text.includes(PW.cred));
    } finally {
      await q(`UPDATE customers SET deleted_at = NULL WHERE id = $1`, [fx.kunde]);
    }
  });

  test("Grenze je Nutzer: nach 60 Abrufen in der Minute 429", async () => {
    // rate-limit.js zählt im festen Minutenfenster: kurz vor der Minutengrenze begonnen, zählte der
    // Rest der Schleife im neuen Fenster wieder ab 1 (rote CI 2026-10-01). Dann erst danach starten.
    const rest = 60000 - (Date.now() % 60000);
    if (rest < 15000) await new Promise((r) => setTimeout(r, rest + 100));
    let last;
    for (let i = 0; i <= secretRoutes.REVEAL_PER_MINUTE; i++) {
      last = await call("POST", `/api/access-credentials/${fx.cred}/reveal`, { body: {}, user: "schleife" });
    }
    assert.equal(last.status, 429);
    // Ein anderer Nutzer ist davon nicht betroffen.
    assert.equal((await call("POST", `/api/access-credentials/${fx.cred}/reveal`, { body: {}, user: "andere" })).status, 200);
  });

  test("Schreibsperre: isRevealPath erkennt genau die Abrufpfade", () => {
    assert.ok(secretRoutes.isRevealPath(`/api/access-credentials/5/reveal`));
    assert.ok(secretRoutes.isRevealPath(`/api/locations/5/network-overview/reveal`));
    assert.ok(secretRoutes.isRevealPath(`/api/secret-history/5/reveal`));
    assert.ok(!secretRoutes.isRevealPath(`/api/access-credentials/5`));
    assert.ok(!secretRoutes.isRevealPath(`/api/customers/5/reveal`));
    assert.ok(!secretRoutes.isRevealPath(`/api/access-credentials/5/reveal/x`));
  });

  test("maskSecret: Wert weg, has_secret sagt nur ob", () => {
    assert.deepEqual(secretRoutes.maskSecret({ id: 1, passwort: "x:abc" }, "passwort"), { id: 1, passwort: "", has_secret: true });
    assert.deepEqual(secretRoutes.maskSecret({ id: 1, passwort: "" }, "passwort"), { id: 1, passwort: "", has_secret: false });
  });

  // --- Historie ------------------------------------------------------------------------------

  async function changePassword(table, field, recordId, newPlain, actor = "tester") {
    const key = secretHistory.TARGETS[table].key;
    const [row] = await q(`SELECT ${field} AS v FROM ${table} WHERE ${key} = $1`, [recordId]);
    const changed = await secretHistory.recordChange(db.pool, {
      customerId: fx.kunde, table, recordId, field, oldEnc: row.v, newPlain, actor,
    });
    await q(`UPDATE ${table} SET ${field} = $1 WHERE ${key} = $2`, [encryptField(newPlain, fieldAad(table, field, fx.kunde)), recordId]);
    return changed;
  }

  test("Historie: alte Fassung bleibt mit derselben AAD verschlüsselt und ist einzeln abrufbar", async () => {
    const [{ passwort: oldEnc }] = await q(`SELECT passwort FROM access_credentials WHERE id = $1`, [fx.cred]);
    assert.equal(await changePassword("access_credentials", "passwort", fx.cred, "Zugang-Neu-1"), true);
    const [h] = await q(`SELECT * FROM secret_history WHERE table_name = 'access_credentials' AND record_id = $1`, [fx.cred]);
    // Dasselbe Chiffrat, nicht neu verschlüsselt — und lesbar nur mit der AAD dieses Kunden.
    assert.equal(h.value_enc, oldEnc);
    assert.equal(decryptField(h.value_enc, fieldAad("access_credentials", "passwort", fx.kunde)), PW.cred);
    assert.ok(!h.value_enc.includes(PW.cred));

    const list = await call("GET", `/api/access-credentials/${fx.cred}/secret-history`);
    assert.equal(list.status, 200);
    assert.equal(list.json.items.length, 1);
    assert.equal(list.json.keep, 10);
    // Die Liste nennt nur Zeitpunkt und Person, nie einen Wert und kein Chiffrat.
    assert.deepEqual(Object.keys(list.json.items[0]).sort(), ["id", "replaced_at", "replaced_by"]);
    assert.ok(!list.text.includes(PW.cred) && !list.text.includes(oldEnc));

    audit.length = 0;
    const r = await call("POST", `/api/secret-history/${h.id}/reveal`, { body: { purpose: "reveal" } });
    assert.equal(r.status, 200);
    assert.equal(r.json.value, PW.cred);
    assert.equal(audit.length, 1);
    assert.equal(audit[0].action, "secret-revealed");
    assert.match(audit[0].detail, /frühere Fassung/);

    assert.equal((await call("POST", `/api/secret-history/${h.id}/reveal`, { groups: "doku-no-secrets", body: {} })).status, 403);
    assert.equal((await call("GET", `/api/access-credentials/${fx.cred}/secret-history`, { groups: "doku-no-secrets" })).status, 403);
  });

  test("Historie: unverändert zurückgeschicktes Passwort und leeres altes Passwort ergeben keine Fassung", async () => {
    const before = (await q(`SELECT count(*)::int AS n FROM secret_history`))[0].n;
    assert.equal(await changePassword("access_credentials", "passwort", fx.cred, "Zugang-Neu-1"), false);
    assert.equal(await changePassword("access_credentials", "passwort", fx.leer, "Erstes-Passwort"), false);
    assert.equal((await q(`SELECT count(*)::int AS n FROM secret_history`))[0].n, before);
  });

  test("Historie: höchstens 10 Fassungen je Datensatz und Feld, die neuesten bleiben", async () => {
    for (let i = 0; i < 12; i++) await changePassword("it_users", "passwort", fx.user, `Benutzer-Runde-${i}`);
    const rows = await q(
      `SELECT value_enc FROM secret_history WHERE table_name = 'it_users' AND record_id = $1 ORDER BY replaced_at DESC, id DESC`,
      [fx.user]
    );
    assert.equal(rows.length, secretHistory.KEEP);
    const plain = rows.map((r) => decryptField(r.value_enc, fieldAad("it_users", "passwort", fx.kunde)));
    assert.equal(plain[0], "Benutzer-Runde-10");
    assert.ok(!plain.includes(PW.user), "die älteste Fassung ist weg");
  });

  test("Historie für WLAN und Netzwerkübersicht (Schlüssel location_id)", async () => {
    await changePassword("wlans", "passwort", fx.wlan, "Wlan-Neu");
    await changePassword("network_overview", "domaenen_admin_passwort", fx.loc, "Domaene-Neu");
    const w = await call("GET", `/api/wlans/${fx.wlan}/secret-history`);
    const n = await call("GET", `/api/locations/${fx.loc}/network-overview/secret-history`);
    assert.equal(w.json.items.length, 1);
    assert.equal(n.json.items.length, 1);
    const r = await call("POST", `/api/secret-history/${n.json.items[0].id}/reveal`, { body: {} });
    assert.equal(r.json.value, PW.domain);
  });

  test("purgeOrphans: Papierkorb hält die Fassungen, endgültig gelöscht nimmt sie mit", async () => {
    await changePassword("general_devices", "passwort", fx.device, "Geraet-Neu");
    const count = async () =>
      (await q(`SELECT count(*)::int AS n FROM secret_history WHERE table_name = 'general_devices' AND record_id = $1`, [fx.device]))[0].n;
    assert.equal(await count(), 1);
    // Im Papierkorb: Zeile weg, Eintrag da — Fassung bleibt (Wiederherstellen behält die id).
    const [row] = await q(`SELECT * FROM general_devices WHERE id = $1`, [fx.device]);
    await q(`INSERT INTO record_trash (customer_id, table_name, record_id, payload) VALUES ($1, 'general_devices', $2, $3)`, [
      fx.kunde, fx.device, JSON.stringify({ row }),
    ]);
    await q(`DELETE FROM general_devices WHERE id = $1`, [fx.device]);
    await secretHistory.purgeOrphans(db.pool);
    assert.equal(await count(), 1);
    // Papierkorb abgelaufen: Fassung geht mit.
    await q(`DELETE FROM record_trash WHERE table_name = 'general_devices' AND record_id = $1`, [fx.device]);
    await secretHistory.purgeOrphans(db.pool);
    assert.equal(await count(), 0);
  });

  test("Historie: Datensatz endgültig gelöscht → Fassung sofort nicht mehr aufdeckbar (ohne purgeOrphans)", async () => {
    const [{ id: lid }] = await q(
      `INSERT INTO licenses (customer_id, produkt, bemerkung_user_passwort) VALUES ($1, 'Weg-Lizenz', $2) RETURNING id`,
      [fx.kunde, encryptField("Weg-Alt", fieldAad("licenses", "bemerkung_user_passwort", fx.kunde))]
    );
    await changePassword("licenses", "bemerkung_user_passwort", lid, "Weg-Neu");
    const [h] = await q(`SELECT id FROM secret_history WHERE table_name = 'licenses' AND record_id = $1`, [lid]);
    // Im Papierkorb: weiter lesbar.
    const [row] = await q(`SELECT * FROM licenses WHERE id = $1`, [lid]);
    await q(`INSERT INTO record_trash (customer_id, table_name, record_id, payload) VALUES ($1, 'licenses', $2, $3)`, [fx.kunde, lid, JSON.stringify({ row })]);
    await q(`DELETE FROM licenses WHERE id = $1`, [lid]);
    let r = await call("POST", `/api/secret-history/${h.id}/reveal`, { body: {} });
    assert.equal(r.status, 200);
    assert.equal(r.json.value, "Weg-Alt");
    // Papierkorb-Eintrag weg (endgültig gelöscht), Aufräumlauf noch nicht gelaufen: 404.
    await q(`DELETE FROM record_trash WHERE table_name = 'licenses' AND record_id = $1`, [lid]);
    audit.length = 0;
    r = await call("POST", `/api/secret-history/${h.id}/reveal`, { body: {} });
    assert.equal(r.status, 404);
    assert.ok(!r.text.includes("Weg-Alt"));
    assert.equal(audit.length, 0);
  });

  test("purgeOrphans: WLAN im Papierkorb eines Standorts behält seine Fassungen", async () => {
    const [{ id: loc2 }] = await q(`INSERT INTO locations (customer_id, name) VALUES ($1, 'Außenstelle') RETURNING id`, [fx.kunde]);
    const [{ id: w2 }] = await q(
      `INSERT INTO wlans (location_id, ssid, passwort) VALUES ($1, 'Lager', $2) RETURNING id`,
      [loc2, encryptField("Lager-Alt", fieldAad("wlans", "passwort", fx.kunde))]
    );
    await changePassword("wlans", "passwort", w2, "Lager-Neu");
    const [w] = await q(`SELECT * FROM wlans WHERE id = $1`, [w2]);
    await q(`INSERT INTO record_trash (customer_id, table_name, record_id, payload) VALUES ($1, 'locations', $2, $3)`, [
      fx.kunde, loc2, JSON.stringify({ row: { id: loc2 }, children: { wlans: [w] } }),
    ]);
    await q(`DELETE FROM wlans WHERE id = $1`, [w2]);
    await q(`DELETE FROM locations WHERE id = $1`, [loc2]);
    await secretHistory.purgeOrphans(db.pool);
    const n = async () => (await q(`SELECT count(*)::int AS n FROM secret_history WHERE table_name = 'wlans' AND record_id = $1`, [w2]))[0].n;
    assert.equal(await n(), 1);
    await q(`DELETE FROM record_trash WHERE table_name = 'locations' AND record_id = $1`, [loc2]);
    await secretHistory.purgeOrphans(db.pool);
    assert.equal(await n(), 0);
  });

  test("rekeyForTakeover: frühere Fassungen sind danach mit dem Zielkunden lesbar", async () => {
    const [{ id: src }] = await q(`INSERT INTO customers (name) VALUES ('Quelle') RETURNING id`);
    const [{ id: dst }] = await q(`INSERT INTO customers (name) VALUES ('Ziel') RETURNING id`);
    const oldEnc = encryptField("Uebernahme-Alt", fieldAad("licenses", "bemerkung_user_passwort", src));
    await q(
      `INSERT INTO secret_history (customer_id, table_name, record_id, field, value_enc) VALUES ($1, 'licenses', 4242, 'bemerkung_user_passwort', $2)`,
      [src, oldEnc]
    );
    const client = await db.pool.connect();
    try {
      const r = await secretHistory.rekeyForTakeover(client, src, dst);
      assert.deepEqual(r, { rekeyed: 1, skipped: 0 });
    } finally {
      client.release();
    }
    const [h] = await q(`SELECT value_enc FROM secret_history WHERE record_id = 4242`);
    assert.equal(decryptField(h.value_enc, fieldAad("licenses", "bemerkung_user_passwort", dst)), "Uebernahme-Alt");
  });

  test("Kunde endgültig gelöscht: Historie geht per ON DELETE CASCADE mit", async () => {
    const [{ id: c }] = await q(`INSERT INTO customers (name) VALUES ('Weg') RETURNING id`);
    await q(
      `INSERT INTO secret_history (customer_id, table_name, record_id, field, value_enc) VALUES ($1, 'it_users', 1, 'passwort', 'k:x')`,
      [c]
    );
    await q(`DELETE FROM customers WHERE id = $1`, [c]);
    assert.equal((await q(`SELECT count(*)::int AS n FROM secret_history WHERE customer_id = $1`, [c]))[0].n, 0);
  });
}
