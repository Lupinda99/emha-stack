// API-Tests für Fristen-Erinnerungen (Fristart-Vorgaben, Frist-Überschreibungen, und wie sie in
// GET /api/ablauf erscheinen) gegen eine Wegwerf-Datenbank. Muster: assets-db.test.js — läuft nur
// mit TEST_DB=1, sonst übersprungen.
"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("./test-db");

if (!enabled) {
  test("Fristen-Erinnerungen (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  const express = require("express");
  const assetsRoutes = require("./assets-routes");
  const deadlineReminderRoutes = require("./deadline-reminder-routes");

  let db, server, base;
  const audit = [];
  let currentGroups = "admins";
  const fixture = {};

  before(async () => {
    db = await freshDb();
    const app = express();
    ["get", "post", "put", "patch", "delete"].forEach((method) => {
      const original = app[method].bind(app);
      app[method] = (routePath, ...handlers) =>
        original(routePath, ...handlers.map((h) => (typeof h === "function" && h.length < 4 ? (q, s, n) => Promise.resolve(h(q, s, n)).catch(n) : h)));
    });
    app.use(express.json({ limit: "1mb" }));
    // Kundenkreis (P1): im Betrieb setzt der Riegel in server.js req.scope; hier „System" = alle Kunden.
    app.use((req, res, next) => { req.scope = require("@emha/stack-core/stack-scope").SYSTEM; next(); });

    const logAuditFn = async (_db, entry) => { audit.push(entry); };
    const currentUserFn = (req) => req.header("x-test-user") || "tester";
    const isAdminReqFn = () => currentGroups.split("|").includes("admins");
    const customerNameOfFn = async (id) => {
      const { rows } = await db.pool.query(`SELECT name FROM customers WHERE id = $1`, [id]);
      return rows[0] ? rows[0].name : "";
    };

    assetsRoutes.register(app, {
      pool: db.pool,
      logAudit: logAuditFn,
      currentUser: currentUserFn,
      isAdminReq: isAdminReqFn,
      customerNameOf: customerNameOfFn,
      viaAssistant: (_req, detail) => detail,
      registerAttachmentRoutes: () => {},
      expiringLicenses: async (days, customerId, activeOnly) => {
        const params = [days];
        let filter = "";
        if (customerId) { params.push(customerId); filter = ` AND l.customer_id = $${params.length}`; }
        const { rows } = await db.pool.query(
          `SELECT l.id, l.produkt, l.lizenz, l.ablaufdatum, l.installiert_auf, c.id AS customer_id, c.name AS customer_name
             FROM licenses l JOIN customers c ON c.id = l.customer_id
            WHERE l.ablaufdatum ~ '^\\d{4}-\\d{2}-\\d{2}$'
              AND l.ablaufdatum::date <= (now() + ($1 || ' days')::interval)::date
              AND c.deleted_at IS NULL${activeOnly ? " AND c.active" : ""}${filter}
            ORDER BY l.ablaufdatum ASC`,
          params
        );
        return rows;
      },
      expiringCredentials: async () => [],
    });
    deadlineReminderRoutes.register(app, {
      pool: db.pool, logAudit: logAuditFn, currentUser: currentUserFn, isAdminReq: isAdminReqFn,
    });

    await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
    base = `http://127.0.0.1:${server.address().port}`;

    fixture.kunde = await customer("Bäckerei Muster");
    const sslType = await typeByName("SSL-Zertifikat");
    fixture.sslTypeId = sslType.id;
    fixture.zertifikat = await asset(fixture.kunde, sslType.id, "shop.example.de", { gueltig_bis: inTagen(45) });
    fixture.lizenz = await license(fixture.kunde, "Microsoft 365", inTagen(20));
  });

  after(async () => {
    await new Promise((r) => server.close(r));
    await db.drop();
  });

  const req = (method, path, body, headers) =>
    fetch(base + path, {
      method,
      headers: { "content-type": "application/json", ...(headers || {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const json = async (method, path, body, headers) => {
    const res = await req(method, path, body, headers);
    return { status: res.status, body: res.status === 204 ? null : await res.json() };
  };

  // „Heute + n“ nach Berliner Kalendertag, wie die Fristen rechnen (assets.daysUntil) — mit dem
  // UTC-Tag wäre der Test zwischen 22 und 24 Uhr UTC um einen Tag daneben.
  function inTagen(n) {
    const [y, m, d] = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin" }).format(new Date()).split("-").map(Number);
    return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
  }
  async function customer(name) {
    const { rows } = await db.pool.query(`INSERT INTO customers (name) VALUES ($1) RETURNING id`, [name]);
    return rows[0].id;
  }
  async function license(customerId, produkt, ablaufdatum) {
    const { rows } = await db.pool.query(
      `INSERT INTO licenses (customer_id, produkt, ablaufdatum) VALUES ($1, $2, $3) RETURNING id`,
      [customerId, produkt, ablaufdatum]);
    return rows[0].id;
  }
  async function asset(customerId, typeId, name, values) {
    const { rows } = await db.pool.query(
      `INSERT INTO assets (customer_id, type_id, name, values_json) VALUES ($1, $2, $3, $4::jsonb) RETURNING id`,
      [customerId, typeId, name, JSON.stringify(values || {})]
    );
    return rows[0].id;
  }
  async function typeByName(name) {
    const { body } = await json("GET", "/api/asset-types?archived=1");
    return body.items.find((t) => t.name === name);
  }

  // --- Fristart-Vorgaben (nur Admins) -------------------------------------------------------------

  test("GET /api/fristen/einstellungen listet license, credential und jeden Asset-Typ mit Ablauffeld, mit Vorgabewerten", async () => {
    const { status, body } = await json("GET", "/api/fristen/einstellungen");
    assert.equal(status, 200);
    assert.deepEqual(body.defaultStages, [60, 30, 7]);
    const keys = body.items.map((i) => i.fristart);
    assert.ok(keys.includes("license"));
    assert.ok(keys.includes("credential"));
    assert.ok(keys.includes(`asset:${fixture.sslTypeId}`));
    const ssl = body.items.find((i) => i.fristart === `asset:${fixture.sslTypeId}`);
    assert.deepEqual(ssl.stages, [60, 30, 7]);
    assert.equal(ssl.enabled, true);
    assert.equal(ssl.custom, false);
  });

  test("GET /api/fristen/einstellungen ist Administratoren vorbehalten", async () => {
    currentGroups = "mitarbeiter";
    try {
      const { status, body } = await json("GET", "/api/fristen/einstellungen");
      assert.equal(status, 403);
      assert.match(body.error, /Administratoren/);
    } finally {
      currentGroups = "admins";
    }
  });

  test("PUT /api/fristen/einstellungen/:fristart speichert eigene Stufen, GET spiegelt sie, DELETE setzt zurück", async () => {
    const fristart = `asset:${fixture.sslTypeId}`;
    const saved = await json("PUT", `/api/fristen/einstellungen/${fristart}`, { stages: [30, 14], enabled: true });
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.body.stages, [30, 14]);

    const list = await json("GET", "/api/fristen/einstellungen");
    const ssl = list.body.items.find((i) => i.fristart === fristart);
    assert.deepEqual(ssl.stages, [30, 14]);
    assert.equal(ssl.custom, true);

    const reset = await json("DELETE", `/api/fristen/einstellungen/${fristart}`);
    assert.equal(reset.status, 200);
    assert.deepEqual(reset.body.stages, [60, 30, 7]);
    assert.equal(reset.body.custom, false);
  });

  test("PUT /api/fristen/einstellungen lehnt ungültige Stufen und unbekannte Fristarten ab", async () => {
    const bad = await json("PUT", `/api/fristen/einstellungen/asset:${fixture.sslTypeId}`, { stages: [0] });
    assert.equal(bad.status, 400);
    const unknownType = await json("PUT", "/api/fristen/einstellungen/asset:999999", { stages: [7] });
    assert.equal(unknownType.status, 404);
    const unknownFristart = await json("PUT", "/api/fristen/einstellungen/irgendwas", { stages: [7] });
    assert.equal(unknownFristart.status, 400);
  });

  // --- Frist-Überschreibung (jeder mit Schreibrecht) ----------------------------------------------

  test("PUT /api/fristen/override setzt eigene Stufen für genau eine Frist, sichtbar in GET /api/ablauf", async () => {
    const set = await json("PUT", "/api/fristen/override", {
      kind: "asset", recordId: fixture.zertifikat, fieldKey: "gueltig_bis", stages: [40],
    });
    assert.equal(set.status, 200);
    assert.deepEqual(set.body.stages, [40]);

    const ablauf = await json("GET", "/api/ablauf?days=90");
    const row = ablauf.body.items.find((i) => i.kind === "asset" && i.id === fixture.zertifikat);
    assert.ok(row, "Zertifikat sollte in der Ablaufliste stehen");
    assert.deepEqual(row.reminder.stages, [40]);
    assert.equal(row.reminder.overridden, true);
    assert.equal(row.reminder.next, 40); // 45 Tage Rest, Stufe 40 noch nicht erreicht
  });

  test("PUT /api/fristen/override mit leeren Stufen schaltet die Erinnerung für genau diese Frist ab", async () => {
    const off = await json("PUT", "/api/fristen/override", {
      kind: "asset", recordId: fixture.zertifikat, fieldKey: "gueltig_bis", stages: [],
    });
    assert.equal(off.status, 200);
    const ablauf = await json("GET", "/api/ablauf?days=90");
    const row = ablauf.body.items.find((i) => i.kind === "asset" && i.id === fixture.zertifikat);
    assert.equal(row.reminder.enabled, false);
  });

  test("PUT /api/fristen/override mit stages:null entfernt die Überschreibung wieder (Fristart-Vorgabe gilt erneut)", async () => {
    const removed = await json("PUT", "/api/fristen/override", {
      kind: "asset", recordId: fixture.zertifikat, fieldKey: "gueltig_bis", stages: null,
    });
    assert.equal(removed.status, 200);
    assert.equal(removed.body.stages, null);
    const ablauf = await json("GET", "/api/ablauf?days=90");
    const row = ablauf.body.items.find((i) => i.kind === "asset" && i.id === fixture.zertifikat);
    assert.equal(row.reminder.overridden, false);
    assert.deepEqual(row.reminder.stages, [60, 30, 7]);
  });

  test("PUT /api/fristen/override lehnt unbekannte Art, ungültigen Datensatz und ein nicht vorhandenes Ziel ab", async () => {
    const badKind = await json("PUT", "/api/fristen/override", { kind: "device", recordId: 1, stages: [] });
    assert.equal(badKind.status, 400);
    const badId = await json("PUT", "/api/fristen/override", { kind: "asset", recordId: 0, stages: [] });
    assert.equal(badId.status, 400);
    const notFound = await json("PUT", "/api/fristen/override", { kind: "license", recordId: 999999, stages: [] });
    assert.equal(notFound.status, 404);
  });

  test("Fristen für eine Lizenz laufen unter der Fristart 'license'", async () => {
    const ablauf = await json("GET", "/api/ablauf?days=90&art=license");
    const row = ablauf.body.items.find((i) => i.id === fixture.lizenz);
    assert.equal(row.reminder.fristart, "license");
    assert.deepEqual(row.reminder.stages, [60, 30, 7]);
  });
}
