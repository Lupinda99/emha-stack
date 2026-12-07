// Garantie als Fristart und die Fristen-Route gegen eine Wegwerf-Datenbank (Paket P17 fristen).
// Läuft nur mit TEST_DB=1 (ci.sh mountet die Datei und listet sie), sonst übersprungen.
//
// Geprüft wird, was gegen gemockte Pools nicht prüfbar ist: Migration 064 (CHECK-Bedingungen,
// Vorgabezeile, mehrfach ausführbar), das echte SQL von lib/warranty.js (Freitext-Altwerte,
// Fenster, Papierkorb, inaktive Kunden), collectAblaufItems mit der neuen Quelle, der Erinnerungstakt
// mit echtem Protokoll und GET /api/internal/deadlines.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("doku"); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const svcHeaders = (from) => require("@emha/stack-core/service-auth-testkit").headers(from, "doku");

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb, applyMigration } = require("./test-db");

if (!enabled) {
  test("Garantie-Fristen (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  const express = require("express");
  const assetsRoutes = require("./assets-routes");
  const deadlineReminderRoutes = require("./deadline-reminder-routes");
  const warranty = require("./lib/warranty");
  const { createReminderJob } = require("./lib/deadline-reminder");
  const { internalConsoleRouter } = require("./central-customers");

  const CENTRAL = "0f9a1c2d-3e4b-4a5c-8d9e-0a1b2c3d4e5f";
  let db, server, base, consoleServer, consoleBase;
  const fx = {};

  // „Heute + n“ nach Berliner Kalendertag, wie die Fristen rechnen (assets.daysUntil, Fristen-Route) —
  // mit dem UTC-Tag stand die Route zwischen 22 und 24 Uhr UTC auf 14 statt 15.
  const inTagen = (n) => {
    const [y, m, d] = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin" }).format(new Date()).split("-").map(Number);
    return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
  };

  async function customer(name, { active = true, central = null, deleted = false } = {}) {
    const { rows } = await db.pool.query(
      `INSERT INTO customers (name, active, central_id, deleted_at) VALUES ($1, $2, $3, ${deleted ? "now()" : "NULL"}) RETURNING id`,
      [name, active, central]
    );
    return rows[0].id;
  }
  async function device(customerId, name, warrantyUntil) {
    const { rows } = await db.pool.query(
      `INSERT INTO general_devices (customer_id, name, warranty_until) VALUES ($1, $2, $3) RETURNING id`,
      [customerId, name, warrantyUntil]
    );
    return rows[0].id;
  }
  const expiringLicenses = async (days, customerId, activeOnly) => {
    const params = [days];
    let filter = "";
    if (customerId) { params.push(customerId); filter = ` AND l.customer_id = $${params.length}`; }
    const { rows } = await db.pool.query(
      `SELECT l.id, l.produkt, l.lizenz, l.ablaufdatum, l.installiert_auf, c.id AS customer_id, c.name AS customer_name
         FROM licenses l JOIN customers c ON c.id = l.customer_id
        WHERE l.ablaufdatum ~ '^\\d{4}-\\d{2}-\\d{2}$' AND l.ablaufdatum::date <= (now() + ($1 || ' days')::interval)::date
          AND c.deleted_at IS NULL${activeOnly ? " AND c.active" : ""}${filter}`,
      params
    );
    return rows;
  };

  before(async () => {
    db = await freshDb();
    fx.kunde = await customer("Musterbau GmbH", { central: CENTRAL });
    fx.inaktiv = await customer("Inaktiv GmbH", { active: false, central: "11111111-2222-4333-8444-555555555555" });
    fx.papierkorb = await customer("Papierkorb GmbH", { deleted: true });
    fx.in15 = await device(fx.kunde, "Notebook Vertrieb 3", inTagen(15));
    fx.in100 = await device(fx.kunde, "Server neu", inTagen(100));
    fx.vor10 = await device(fx.kunde, "Drucker EG", inTagen(-10));
    fx.vor60 = await device(fx.kunde, "Altgerät", inTagen(-60));
    fx.deutsch = await device(fx.kunde, "Freitext deutsch", "31.12.2099");
    fx.unmoeglich = await device(fx.kunde, "Unmögliches Datum", "2026-02-30");
    fx.leer = await device(fx.kunde, "Ohne Datum", "");
    fx.inaktivGeraet = await device(fx.inaktiv, "Gerät inaktiver Kunde", inTagen(20));
    fx.papierkorbGeraet = await device(fx.papierkorb, "Gerät im Papierkorb", inTagen(20));

    const app = express();
    ["get", "post", "put", "patch", "delete"].forEach((method) => {
      const original = app[method].bind(app);
      app[method] = (routePath, ...handlers) =>
        original(routePath, ...handlers.map((h) => (typeof h === "function" && h.length < 4 ? (q, s, n) => Promise.resolve(h(q, s, n)).catch(n) : h)));
    });
    app.use(express.json({ limit: "1mb" }));
    // Kundenkreis (P1): im Betrieb setzt der Riegel in server.js req.scope; hier „System" = alle Kunden.
    app.use((req, res, next) => { req.scope = require("@emha/stack-core/stack-scope").SYSTEM; next(); });
    assetsRoutes.register(app, {
      pool: db.pool, logAudit: async () => {}, currentUser: () => "tester", isAdminReq: () => true,
      customerNameOf: async () => "", viaAssistant: (_r, d) => d, registerAttachmentRoutes: () => {},
      expiringLicenses, expiringCredentials: async () => [],
    });
    deadlineReminderRoutes.register(app, { pool: db.pool, logAudit: async () => {}, currentUser: () => "tester", isAdminReq: () => true });
    await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
    base = `http://127.0.0.1:${server.address().port}`;

    const capp = express();
    capp.use("/api/internal", internalConsoleRouter({
      getPool: () => db.pool, secret: "geheim", domain: "example.test", search: async () => [],
      expiringWarranties: (days, customerId) => warranty.expiringWarranties(db.pool, { days, customerId }),
      collectAblauf: (opts) => assetsRoutes.collectAblaufItems(db.pool, { ...opts, expiringLicenses, expiringCredentials: async () => [], activeOnly: true }),
    }));
    await new Promise((r) => { consoleServer = capp.listen(0, "127.0.0.1", r); });
    consoleBase = `http://127.0.0.1:${consoleServer.address().port}`;
  });

  after(async () => {
    await new Promise((r) => server.close(r));
    await new Promise((r) => consoleServer.close(r));
    await db.drop();
  });

  const json = async (url, headers) => {
    const res = await fetch(url, { headers });
    return { status: res.status, body: await res.json() };
  };

  // --- Migration 064 ---------------------------------------------------------------------------

  test("Migration 064: Vorgabezeile warranty mit 90/30 Tagen, Art 'warranty' im Protokoll und bei Überschreibungen erlaubt", async () => {
    const { rows } = await db.pool.query(`SELECT stages_json, enabled FROM doku_reminder_settings WHERE fristart = 'warranty'`);
    assert.equal(rows.length, 1);
    assert.deepEqual(rows[0].stages_json, [90, 30]);
    assert.equal(rows[0].enabled, true);
    await db.pool.query(`INSERT INTO doku_reminder_log (kind, record_id, field_key, stage_days, due_date) VALUES ('warranty', 1, 'warranty_until', 90, '2099-01-01')`);
    await db.pool.query(`INSERT INTO doku_reminder_overrides (kind, record_id, field_key, stages_json) VALUES ('warranty', 1, 'warranty_until', '[45]'::jsonb)`);
    await assert.rejects(
      () => db.pool.query(`INSERT INTO doku_reminder_log (kind, record_id, field_key, stage_days, due_date) VALUES ('geraet', 1, '', 90, '2099-01-01')`),
      /check/i
    );
    await db.pool.query(`DELETE FROM doku_reminder_log WHERE kind = 'warranty'`);
    await db.pool.query(`DELETE FROM doku_reminder_overrides WHERE kind = 'warranty'`);
  });

  test("Migration 064 ist mehrfach ausführbar und überschreibt eine eigene Einstellung nicht", async () => {
    await db.pool.query(`UPDATE doku_reminder_settings SET stages_json = '[120, 14]'::jsonb WHERE fristart = 'warranty'`);
    await applyMigration(db.pool, "064");
    const { rows } = await db.pool.query(`SELECT stages_json FROM doku_reminder_settings WHERE fristart = 'warranty'`);
    assert.deepEqual(rows[0].stages_json, [120, 14]);
    await db.pool.query(`UPDATE doku_reminder_settings SET stages_json = '[90, 30]'::jsonb WHERE fristart = 'warranty'`);
  });

  // --- Abfrage -----------------------------------------------------------------------------------

  test("expiringWarranties: Fenster 90 Tage vor, 30 Tage zurück; Freitext, unmögliches Datum, leer, Papierkorb fallen heraus", async () => {
    const rows = await warranty.expiringWarranties(db.pool, { days: 90 });
    const names = rows.map((r) => r.name);
    assert.deepEqual(names, ["Drucker EG", "Notebook Vertrieb 3", "Gerät inaktiver Kunde"]);
    assert.ok(!names.includes("Server neu"), "in 100 Tagen: außerhalb des Fensters");
    assert.ok(!names.includes("Altgerät"), "seit 60 Tagen abgelaufen: kein Termin mehr");
    assert.ok(!names.includes("Gerät im Papierkorb"));
    for (const r of rows) assert.match(r.warranty_until, /^\d{4}-\d{2}-\d{2}$/);
  });

  test("expiringWarranties: activeOnly lässt inaktive Kunden weg, customerId engt ein", async () => {
    const active = (await warranty.expiringWarranties(db.pool, { days: 90, activeOnly: true })).map((r) => r.name);
    assert.ok(!active.includes("Gerät inaktiver Kunde"));
    const one = await warranty.expiringWarranties(db.pool, { days: 90, customerId: fx.inaktiv });
    assert.deepEqual(one.map((r) => r.name), ["Gerät inaktiver Kunde"]);
  });

  // --- collectAblaufItems / Ablauf-Ansicht -------------------------------------------------------

  test("collectAblaufItems enthält die Garantie als Art 'warranty'; art=warranty liefert nur sie", async () => {
    const all = await assetsRoutes.collectAblaufItems(db.pool, { days: 90, expiringLicenses, expiringCredentials: async () => [] });
    const w = all.find((i) => i.kind === "warranty" && i.id === fx.in15);
    assert.ok(w, "Garantie in 15 Tagen fehlt");
    assert.equal(w.fieldKey, "warranty_until");
    assert.equal(w.typeId, null);
    assert.equal(w.title, "Notebook Vertrieb 3");
    assert.equal(w.daysLeft, 15);
    assert.equal(w.url, `/kunden/${fx.kunde}/geraete/${fx.in15}`);
    const only = await assetsRoutes.collectAblaufItems(db.pool, { days: 90, kind: "warranty", expiringLicenses, expiringCredentials: async () => [] });
    assert.ok(only.length >= 2 && only.every((i) => i.kind === "warranty"));
    const noWarranty = await assetsRoutes.collectAblaufItems(db.pool, { days: 90, kind: "license", expiringLicenses, expiringCredentials: async () => [] });
    assert.ok(!noWarranty.some((i) => i.kind === "warranty"));
  });

  test("GET /api/ablauf?art=warranty: Zeile mit Erinnerungsinfo 90/30 und nächster Stufe 90", async () => {
    const { status, body } = await json(`${base}/api/ablauf?days=90&art=warranty`);
    assert.equal(status, 200);
    const row = body.items.find((i) => i.id === fx.in15);
    assert.ok(row);
    assert.equal(row.reminder.fristart, "warranty");
    assert.deepEqual(row.reminder.stages, [90, 30]);
    assert.equal(row.reminder.next, null, "15 Tage Rest: 90 und 30 sind schon erreicht, keine weitere Stufe");
  });

  test("Fristart-Vorgaben: warranty steht mit 90/30 in der Liste, ist speicherbar und setzt auf 90/30 zurück", async () => {
    const list = await json(`${base}/api/fristen/einstellungen`);
    const item = list.body.items.find((i) => i.fristart === "warranty");
    assert.ok(item);
    assert.deepEqual(item.stages, [90, 30]);
    const put = await fetch(`${base}/api/fristen/einstellungen/warranty`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ stages: [120, 60, 14], enabled: true }) });
    assert.equal(put.status, 200);
    const reset = await fetch(`${base}/api/fristen/einstellungen/warranty`, { method: "DELETE" });
    const body = await reset.json();
    assert.deepEqual(body.stages, [90, 30], "Zurücksetzen gilt Garantie-Vorgabe, nicht 60/30/7");
    // ohne Zeile gilt weiterhin 90/30 im Code
    const after = await json(`${base}/api/ablauf?days=90&art=warranty`);
    assert.deepEqual(after.body.items.find((i) => i.id === fx.in15).reminder.stages, [90, 30]);
    await db.pool.query(`INSERT INTO doku_reminder_settings (fristart, stages_json, enabled, updated_by) VALUES ('warranty', '[90, 30]'::jsonb, true, 'Test') ON CONFLICT DO NOTHING`);
  });

  test("Frist-Überschreibung für ein Gerät (kind warranty) ist möglich, ein unbekanntes Gerät 404", async () => {
    const ok = await fetch(`${base}/api/fristen/override`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind: "warranty", recordId: fx.in15, stages: [20] }) });
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).fieldKey, "warranty_until");
    const missing = await fetch(`${base}/api/fristen/override`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind: "warranty", recordId: 999999, stages: [20] }) });
    assert.equal(missing.status, 404);
    await db.pool.query(`DELETE FROM doku_reminder_overrides WHERE kind = 'warranty'`);
  });

  // --- Erinnerungstakt mit echtem Protokoll ------------------------------------------------------

  test("Erinnerungstakt: Garantie in 15 Tagen meldet die Stufen 90 und 30 genau einmal, Protokoll mit Art 'warranty'", async () => {
    require("@emha/stack-core/service-auth-testkit").install("doku");
    const sent = [];
    const job = createReminderJob({
      pool: db.pool,
      collectDeps: { collect: (opts) => assetsRoutes.collectAblaufItems(db.pool, { ...opts, expiringLicenses, expiringCredentials: async () => [], activeOnly: true }) },
      notify: async (p) => { sent.push(p); return { ok: true, sent: 1 }; },
      baseUrl: "https://doku.example.test", log: { error() {} },
      excludeCustomers: async () => new Set(),
    });
    const first = await job.runOnce({ force: true });
    assert.equal(first.sent, true);
    assert.match(sent[0].text, /Garantie „Notebook Vertrieb 3“/);
    assert.ok(!/Gerät inaktiver Kunde|Gerät im Papierkorb/.test(sent[0].text), "inaktiv und Papierkorb werden nicht gemeldet");
    const log = await db.pool.query(`SELECT stage_days FROM doku_reminder_log WHERE kind = 'warranty' AND record_id = $1 ORDER BY stage_days DESC`, [fx.in15]);
    assert.deepEqual(log.rows.map((r) => r.stage_days), [90, 30]);
    const second = await job.runOnce({ force: true });
    assert.equal(second.skipped, "keine-faelligen-stufen");
    assert.equal(sent.length, 1);
  });

  // --- Fristen-Route -------------------------------------------------------------------------------

  test("GET /api/internal/deadlines: Kundenfilter, Normalform, Garantie, nur aktive Kunden", async () => {
    const auth = svcHeaders("customers");
    const r = await json(`${consoleBase}/api/internal/deadlines?customer=${CENTRAL}&days=90`, auth);
    assert.equal(r.status, 200);
    const titles = r.body.items.map((i) => i.title);
    assert.ok(titles.includes("Notebook Vertrieb 3"));
    assert.ok(titles.includes("Drucker EG"));
    assert.ok(!titles.includes("Gerät inaktiver Kunde"));
    for (const it of r.body.items) {
      assert.deepEqual(Object.keys(it).sort(), ["customer", "daysLeft", "due", "kind", "severity", "title", "url"]);
    }
    const w = r.body.items.find((i) => i.title === "Notebook Vertrieb 3");
    assert.equal(w.kind, "warranty");
    assert.equal(w.daysLeft, 15);
    assert.equal(w.severity, "warning");
    assert.equal(w.url, `https://doku.example.test/?customer=${CENTRAL}&device=g${fx.in15}#/geraet`);
    // Ohne Geheimnis 404 mit leerem Körper (res.status(404).end()) — kein JSON zum Lesen.
    assert.equal((await fetch(`${consoleBase}/api/internal/deadlines?customer=${CENTRAL}&days=90`)).status, 404);
  });

  test("Attention enthält die Garantie in 15 Tagen (nur bis 30 Tage vor Ablauf), nicht die abgelaufene", async () => {
    const { buildAttention } = require("./central-customers");
    const { items } = await buildAttention(db.pool, {
      domain: "example.test",
      expiringWarranties: (days, customerId) => warranty.expiringWarranties(db.pool, { days, customerId }),
    });
    assert.ok(items.some((i) => i.id === `doku:warranty:${fx.in15}` && i.kind === "frist"));
    assert.ok(!items.some((i) => i.id === `doku:warranty:${fx.vor10}`));
  });
}
