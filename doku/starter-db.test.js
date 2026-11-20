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
      hasCentralPermission: async (req, key) => String(req.get("X-Central") || "").split(",").includes(key),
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
    // Zeilen mit Geheimnis bekommen eine feste Kennung, sonst bleibt der payload unverändert.
    assert.match(got.data.payload.zugaenge[0]._key, /^[0-9a-f]{12}$/);
    const { _key, ...row0 } = got.data.payload.zugaenge[0];
    assert.deepEqual({ ...got.data.payload, zugaenge: [row0] }, SAMPLE);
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
    const put = await call("PUT", `/api/starter/drafts/${data.id}`, { perms: "doku.write", body: { payload: masked.data.payload, secrets: masked.data.secrets, version: 1 } });
    assert.equal(put.status, 200);
    assert.deepEqual((await call("GET", `/api/starter/drafts/${data.id}`)).data.secrets, { "zugaenge.0.passwort": "nur-fuer-berechtigte" });
  });

  test("secrets follow their row, not the index", async () => {
    const payload = {
      kunde: { name: "Zeilen GmbH" },
      zugaenge: [{ wofuer: "Router" }, { wofuer: "Domänen-Admin" }, { wofuer: "M365" }],
    };
    const secrets = { "zugaenge.0.passwort": "pw-router", "zugaenge.1.passwort": "pw-domaene", "zugaenge.2.passwort": "pw-m365" };
    const { data } = await call("POST", "/api/starter/drafts", { body: { payload, secrets } });
    const masked = await call("GET", `/api/starter/drafts/${data.id}`, { perms: "doku.write" });
    // Ohne doku.secrets die mittlere Zeile löschen und die Masken zurückschicken (Indizes rutschen).
    const rows = masked.data.payload.zugaenge;
    const put = await call("PUT", `/api/starter/drafts/${data.id}`, {
      perms: "doku.write",
      body: { payload: { ...masked.data.payload, zugaenge: [rows[0], rows[2]] }, secrets: { "zugaenge.0.passwort": "••••", "zugaenge.1.passwort": "••••" }, version: 1 },
    });
    assert.equal(put.status, 200);
    assert.deepEqual((await call("GET", `/api/starter/drafts/${data.id}`)).data.secrets, { "zugaenge.0.passwort": "pw-router", "zugaenge.1.passwort": "pw-m365" });

    // Autosave ohne secrets lässt alles stehen; "" löscht ausdrücklich.
    const cur = await call("GET", `/api/starter/drafts/${data.id}`);
    assert.equal((await call("PUT", `/api/starter/drafts/${data.id}`, { body: { payload: cur.data.payload, version: 2 } })).status, 200);
    assert.deepEqual((await call("GET", `/api/starter/drafts/${data.id}`)).data.secrets, { "zugaenge.0.passwort": "pw-router", "zugaenge.1.passwort": "pw-m365" });
    assert.equal((await call("PUT", `/api/starter/drafts/${data.id}`, { body: { payload: cur.data.payload, secrets: { "zugaenge.0.passwort": "" }, version: 3 } })).status, 200);
    assert.deepEqual((await call("GET", `/api/starter/drafts/${data.id}`)).data.secrets, { "zugaenge.1.passwort": "pw-m365" });
  });

  test("draft in nacharbeit is neither editable nor purged", async () => {
    const { data } = await call("POST", "/api/starter/drafts", { body: { payload: SAMPLE } });
    await db.pool.query(`UPDATE starter_drafts SET status = 'nacharbeit', updated_at = now() - interval '40 days' WHERE id = $1`, [data.id]);
    assert.equal((await call("PUT", `/api/starter/drafts/${data.id}`, { body: { payload: SAMPLE, version: 1 } })).status, 409);
    await registerStarterDrafts.purgeOldDrafts(db.pool);
    assert.equal((await call("GET", `/api/starter/drafts/${data.id}`)).status, 200);
  });

  test("drafts older than 30 days are purged", async () => {
    const old = await db.pool.query(`INSERT INTO starter_drafts (created_by, title, updated_at) VALUES ('alice', 'alt', now() - interval '31 days') RETURNING id`);
    const fresh = await db.pool.query(`INSERT INTO starter_drafts (created_by, title, updated_at) VALUES ('alice', 'frisch', now() - interval '29 days') RETURNING id`);
    const removed = await registerStarterDrafts.purgeOldDrafts(db.pool);
    assert.ok(removed >= 1);
    const left = await db.pool.query(`SELECT id FROM starter_drafts WHERE id = ANY($1::int[])`, [[old.rows[0].id, fresh.rows[0].id]]);
    assert.deepEqual(left.rows.map((r) => r.id), [fresh.rows[0].id]);
  });

  // --- Task 3: Schreibfunktionen in einer Transaktion -------------------------------------------
  const dokuEvents = require("./lib/doku-events");
  const { logAudit, flushAudits } = require("./lib/audit-log");
  const { loadRecordWriters } = require("./test/starter-kit");

  function captureEvents() {
    const calls = [];
    const original = dokuEvents.fromAudit;
    dokuEvents.fromAudit = (e) => { calls.push(e); };
    return { calls, restore: () => { dokuEvents.fromAudit = original; } };
  }

  test("insertRecordRow with client rolls back with transaction", async () => {
    const { insertRecordRow, rt } = loadRecordWriters(db.pool);
    const c = await db.pool.query(`INSERT INTO customers (name) VALUES ('Rollback GmbH') RETURNING id`);
    const customerId = c.rows[0].id;
    const ev = captureEvents();
    const client = await db.pool.connect();
    try {
      const audit = [];
      await client.query("BEGIN");
      const item = await insertRecordRow({}, rt("access_credentials"), customerId, "Rollback GmbH",
        { anwendung: "Router", benutzer: "admin", passwort: "geheim" }, "tester", "", { db: client, audit });
      assert.ok(item.id);
      assert.equal((await client.query(`SELECT count(*)::int AS n FROM access_credentials WHERE customer_id = $1`, [customerId])).rows[0].n, 1);
      assert.equal(audit.length, 1, "Verlaufseintrag gesammelt");
      await client.query("ROLLBACK");
    } finally {
      client.release();
      ev.restore();
    }
    assert.equal((await db.pool.query(`SELECT count(*)::int AS n FROM access_credentials WHERE customer_id = $1`, [customerId])).rows[0].n, 0);
    assert.equal((await db.pool.query(`SELECT count(*)::int AS n FROM audit_log WHERE customer_id = $1`, [customerId])).rows[0].n, 0);
    assert.equal(ev.calls.length, 0, "kein Ereignis für eine zurückgerollte Zeile");

    // Ohne opts bleibt alles wie bisher: Pool, Verlauf und Ereignis sofort.
    const ev2 = captureEvents();
    try {
      await insertRecordRow({}, rt("general_devices"), customerId, "Rollback GmbH", { name: "NAS01", ip_adresse: "192.168.10.6" }, "tester", "");
    } finally {
      ev2.restore();
    }
    assert.equal((await db.pool.query(`SELECT count(*)::int AS n FROM general_devices WHERE customer_id = $1`, [customerId])).rows[0].n, 1);
    assert.equal(ev2.calls.length, 1);
  });

  test("logAudit emit:false emits no event", async () => {
    const c = await db.pool.query(`INSERT INTO customers (name) VALUES ('Ereignis GmbH') RETURNING id`);
    const entry = { customerId: c.rows[0].id, customerName: "Ereignis GmbH", entityType: "general_device", entityName: "SRV01",
      action: "created", actor: "tester", recordTable: "general_devices", recordId: 4711, deviceId: 4711 };
    const ev = captureEvents();
    try {
      await logAudit(db.pool, entry, { emit: false });
      assert.equal(ev.calls.length, 0);
      assert.equal((await db.pool.query(`SELECT count(*)::int AS n FROM audit_log WHERE customer_id = $1`, [entry.customerId])).rows[0].n, 1);
      flushAudits([entry]);
      assert.equal(ev.calls.length, 1);
      assert.equal(ev.calls[0].recordId, 4711);
      await logAudit(db.pool, entry);
      assert.equal(ev.calls.length, 2, "Vorgabe emit:true wie bisher");
    } finally {
      ev.restore();
    }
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

  // --- Task 9: Excel-Mappe vorbefüllen ------------------------------------------------------------
  let ExcelJS = null;
  try { ExcelJS = require("exceljs"); } catch { /* ohne node_modules */ }
  const needsDeps = { skip: ExcelJS ? false : "exceljs fehlt — läuft im doku-Image" };

  // Nachbau der Kundenvorlage (wie bulk-import.test.js): Geräteblatt mit Netzkopf, Zugangsdaten, Benutzer.
  async function workbookBuffer() {
    const wb = new ExcelJS.Workbook();
    const g = wb.addWorksheet("Geräte");
    g.getRow(2).values = ["Telefonanlage", "3CX", null, "Domänen", "firma.local"];
    g.getRow(3).values = ["Domänen Admin", "administrator"];
    g.getRow(4).values = ["Passwort Domänen Admin", "domaenen-geheim"];
    g.getRow(6).values = ["IP Adressbereich", "192.168.10.0/24"];
    g.getRow(9).values = ["Gateway", "192.168.10.1"];
    g.getRow(12).values = ["IP-Adresse", "Gerätename", "Gerätetyp", "Standort / Host", "Username", "Passwort", "OS", "MAC-Adresse", "Bemerkungen"];
    g.getRow(13).values = ["192.168.10.2", "SW-EG", "Switch", "Serverschrank"];
    g.getRow(14).values = ["192.168.10.20", "DRUCKER-EG", "Drucker"];
    const u = wb.addWorksheet("Benutzer");
    u.getRow(2).values = ["Benutzer", "Passwort", "E-Mail", "Gerät", "Sonstiges"];
    u.getRow(3).values = ["m.muster", "pw1", "m@firma.de", "PC-01", ""];
    const z = wb.addWorksheet("Zugangsdaten");
    z.getRow(2).values = ["Anwendung", "Portal", "Benutzer ", "Passwort", "Bemerkung"];
    z.getRow(3).values = ["Microsoft 365", "admin.microsoft.com", "admin@firma.de", "m365-geheim", "-"];
    return Buffer.from(await wb.xlsx.writeBuffer());
  }

  async function upload(id, buffer, { user = "alice", perms = "doku.write,doku.secrets,doku.secrets-edit" } = {}) {
    const form = new FormData();
    if (buffer) form.append("file", new Blob([buffer]), "mappe.xlsx");
    const res = await fetch(`${base}/api/starter/drafts/${id}/import-workbook`, { method: "POST", headers: { "X-User": user, "X-Perms": perms }, body: form });
    const text = await res.text();
    return { status: res.status, data: text ? JSON.parse(text) : null };
  }

  test("workbook prefill appends devices and credentials", needsDeps, async () => {
    const draftPayload = {
      kunde: { name: "Mappe GmbH" },
      standorte: [{ name: "Hauptsitz" }],
      zugaenge: [{ wofuer: "Router / Firewall" }, { wofuer: "Domänen-Admin" }],
      geraete: [{ name: "FW01", typ: "firewall", ip: "192.168.10.1" }],
      netzwerk: [{ standortIndex: 0, lan: { gateway: "10.0.0.1" } }],
    };
    const { data } = await call("POST", "/api/starter/drafts", { body: { payload: draftPayload, secrets: { "zugaenge.0.passwort": "router-pw" } } });
    const buffer = await workbookBuffer();

    const r = await upload(data.id, buffer);
    assert.equal(r.status, 200);
    assert.equal(r.data.version, 2);
    assert.equal(r.data.added.geraete, 2);
    // Domänen-Admin füllt die vorgeschlagene Zeile, Microsoft 365 wird angehängt.
    assert.equal(r.data.added.zugaenge, 2);
    assert.deepEqual(r.data.payload.geraete.map((g) => [g.name, g.typ, g.ip]), [
      ["FW01", "firewall", "192.168.10.1"], ["SW-EG", "switch", "192.168.10.2"], ["DRUCKER-EG", "drucker", "192.168.10.20"],
    ]);
    const z = r.data.payload.zugaenge;
    assert.equal(z.length, 3);
    assert.equal(z[1].wofuer, "Domänen-Admin");
    assert.equal(z[1].benutzer, "administrator");
    assert.equal(z[2].wofuer, "Microsoft 365");
    assert.equal(z[2].adresse, "admin.microsoft.com");
    assert.ok(z.every((row) => row.passwort === undefined), "kein Passwort im payload");
    // Netzkopf: nur leere Felder — das vorhandene Gateway bleibt.
    assert.equal(r.data.payload.netzwerk[0].lan.gateway, "10.0.0.1");
    assert.equal(r.data.payload.netzwerk[0].lan.netz, "192.168.10.0/24");
    assert.equal(r.data.payload.netzwerk[0].lan.domaene, "firma.local");
    assert.deepEqual(r.data.skippedSheets.map((s) => s.sheet), ["Benutzer"]);

    // Passwörter verschlüsselt, das vorhandene bleibt, Mappen-Passwörter gehören zu ihren Zeilen.
    const raw = await db.pool.query(`SELECT secrets_enc, payload::text AS payload FROM starter_drafts WHERE id = $1`, [data.id]);
    for (const secret of ["router-pw", "domaenen-geheim", "m365-geheim"]) {
      assert.ok(!raw.rows[0].secrets_enc.includes(secret));
      assert.ok(!raw.rows[0].payload.includes(secret));
    }
    const got = await call("GET", `/api/starter/drafts/${data.id}`);
    assert.deepEqual(got.data.secrets, { "zugaenge.0.passwort": "router-pw", "zugaenge.1.passwort": "domaenen-geheim", "zugaenge.2.passwort": "m365-geheim" });

    // Zweiter Import derselben Mappe: nichts doppelt.
    const again = await upload(data.id, buffer);
    assert.equal(again.status, 200);
    assert.equal(again.data.added.geraete, 0);
    assert.equal(again.data.added.zugaenge, 0);
    assert.equal(again.data.payload.geraete.length, 3);
    assert.equal(again.data.payload.zugaenge.length, 3);
  });

  test("workbook prefill needs doku.secrets-edit for passwords, rejects bad files and foreign drafts", needsDeps, async () => {
    const { data } = await call("POST", "/api/starter/drafts", { body: { payload: { kunde: { name: "Rechte GmbH" } } } });
    const buffer = await workbookBuffer();
    const noEdit = await upload(data.id, buffer, { perms: "doku.write" });
    assert.equal(noEdit.status, 200);
    assert.equal(noEdit.data.added.zugaenge, 2);
    assert.deepEqual(noEdit.data.secrets, {}, "ohne Recht keine Passwörter aus der Mappe");
    assert.equal((await upload(data.id, null)).status, 400, "ohne Datei");
    assert.equal((await upload(data.id, Buffer.from("kein xlsx"))).status, 400, "keine Mappe");
    assert.equal((await upload(data.id, buffer, { user: "bob" })).status, 404);
  });

  test("capabilities report what the user may do in the starter", async () => {
    const own = await call("GET", "/api/starter/capabilities", { perms: "doku.write,doku.secrets-edit" });
    assert.equal(own.status, 200);
    assert.deepEqual(own.data, { anlegen: false, write: true, secretsEdit: true, secretsView: false, enrollment: false });
    const res = await fetch(`${base}/api/starter/capabilities`, { headers: { "X-User": "alice", "X-Perms": "doku.write,rmm.enrollment.manage", "X-Central": "customers.anlegen" } });
    assert.equal((await res.json()).anlegen, true);
  });
}
