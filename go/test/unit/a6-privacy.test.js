// Tiefe-Runde 2026-09-26 (Audit A6, go Paket 1 + Listen): vollständige Aufbewahrung,
// Einstellungen nur für Admins, CSV-Formelschutz, keine err.message nach außen, Seitenbildung,
// Kundenprüfung, Löschreihenfolge.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const express = require("express");
const { runRetention } = require("../../lib/retention");
const { csvEscape } = require("../../lib/stats");
const { pageParams, customerError } = require("../../routes/carriers");
const { sharedCustomersProxy } = require("../../lib/customers");

function fakePool() {
  const calls = [];
  return { calls, query: async (sql, params) => { calls.push({ sql, params }); return { rowCount: 2, rows: [] }; } };
}

test("Aufbewahrung aus (0): keine Abfrage", async () => {
  const pool = fakePool();
  const out = await runRetention({ pool, getSetting: async () => "0", log: { log() {} } });
  assert.equal(out.days, 0);
  assert.equal(pool.calls.length, 0);
});

const settingsOf = (values) => async (key, fallback) => (key in values ? values[key] : fallback);

test("Aufbewahrung 30 Tage: leert IP, Koordinaten, GPS, client, Verlauf, kürzt Adressen, pseudonymisiert Empfänger", async () => {
  const pool = fakePool();
  const out = await runRetention({ pool, getSetting: settingsOf({ ip_retention_days: "30" }), log: { log() {} } });
  assert.equal(pool.calls.length, 5);
  const [hits, first, last, recipients, visitors] = pool.calls.map((c) => c.sql);
  for (const col of ["ip = NULL", "lat = NULL", "lng = NULL", "gps_lat = NULL", "gps_lng = NULL", "gps_accuracy_m = NULL", "gps_captured_at = NULL", "client = NULL", "engagement = NULL"]) {
    assert.ok(hits.includes(col), col);
  }
  assert.match(hits, /referrer = CASE WHEN referrer ~ '\[\?#\]' THEN regexp_replace/);
  assert.match(hits, /page_url = CASE WHEN page_url ~ '\[\?#\]' THEN regexp_replace/);
  assert.match(first, /UPDATE visitors SET first_ip = NULL/);
  assert.match(first, /first_seen </);
  assert.match(last, /UPDATE visitors SET last_ip = NULL/);
  assert.match(last, /last_seen </);
  assert.match(recipients, /UPDATE mailing_recipients\s+SET email = 'entfernt-' \|\| id/);
  assert.match(recipients, /pseudonymized_at IS NULL/);
  assert.match(recipients, /sent_at IS NOT NULL OR status <> 'draft'/, "Entwürfe ohne Treffer bleiben");
  assert.match(visitors, /DELETE FROM visitors v .*NOT EXISTS \(SELECT 1 FROM hits h WHERE h\.visitor_id = v\.id\)/s);
  for (const c of pool.calls) assert.deepEqual(c.params, ["30"]);
  assert.deepEqual(out, { days: 30, hits: 2, visitorsFirst: 2, visitorsLast: 2, recipients: 2, deletedHits: 0, anonymizedHits: 0, deletedVisitors: 2 });
});

test("Re-Audit R3 G-R1: ohne Einstellung gilt die Vorgabe 90 Tage", async () => {
  const pool = fakePool();
  const out = await runRetention({ pool, getSetting: settingsOf({}), log: { log() {} } });
  assert.equal(out.days, 90);
  assert.deepEqual(pool.calls[0].params, ["90"]);
});

test("Re-Audit R3 G-R1: Treffer ganz löschen (hit_delete_days), auch bei ausgeschaltetem Leeren", async () => {
  const pool = fakePool();
  const out = await runRetention({ pool, getSetting: settingsOf({ ip_retention_days: "0", hit_delete_days: "365" }), log: { log() {} } });
  assert.equal(pool.calls.length, 2);
  // G-9: zuerst Treffer MIT Conversion anonymisieren, dann nur Treffer OHNE Conversion löschen.
  assert.match(pool.calls[0].sql, /UPDATE hits SET ip = NULL[\s\S]*visitor_id = NULL, recipient_id = NULL, token = NULL[\s\S]*EXISTS \(SELECT 1 FROM conversions/);
  assert.match(pool.calls[1].sql, /DELETE FROM hits WHERE occurred_at <[\s\S]*AND NOT EXISTS \(SELECT 1 FROM conversions c WHERE c\.hit_id = hits\.id\)/);
  for (const c of pool.calls) assert.deepEqual(c.params, ["365"]);
  assert.equal(out.deletedHits, 2);
  assert.equal(out.anonymizedHits, 2);
});

test("Re-Audit R3 G-R1: schema.sql setzt 90 Tage nur für neue Installationen, Einstellungen zeigen den Hinweis", () => {
  const schema = fs.readFileSync(path.join(__dirname, "..", "..", "schema.sql"), "utf8");
  assert.match(schema, /VALUES \('ip_retention_days', '90'\) ON CONFLICT \(key\) DO NOTHING/);
  assert.match(schema, /ALTER TABLE mailing_recipients ADD COLUMN IF NOT EXISTS pseudonymized_at TIMESTAMPTZ/);
  const admin = fs.readFileSync(path.join(__dirname, "..", "..", "routes", "admin.js"), "utf8");
  assert.match(admin, /retention_hint: days === "0" && \(await getSetting\("ip_retention_confirmed", ""\)\) !== "1"/);
  assert.match(admin, /ALLOWED_DELETE_DAYS\.includes/);
  const ui = fs.readFileSync(path.join(__dirname, "..", "..", "public", "views-settings.js"), "utf8");
  assert.match(ui, /s\.retention_hint/);
  assert.match(ui, /Nach 90 Tagen \(Standard\)/);
});

// Gegen eine ECHTE Wegwerf-Postgres (GO_TEST_DATABASE_URL), sonst übersprungen: die SQL-Ausdrücke
// (regexp_replace, Intervalle, Pseudonym) laufen wirklich und treffen nur alte Zeilen.
const DB_URL = process.env.GO_TEST_DATABASE_URL || "";
test("Re-Audit R3 G-R1: Aufbewahrung gegen echte Postgres", { skip: DB_URL ? false : "GO_TEST_DATABASE_URL nicht gesetzt" }, async () => {
  const { Pool } = require("pg");
  const pool = new Pool({ connectionString: DB_URL });
  try {
    await pool.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    const schema = fs.readFileSync(path.join(__dirname, "..", "..", "schema.sql"), "utf8");
    await pool.query(schema);
    await pool.query(schema);
    assert.equal((await pool.query("SELECT value FROM settings WHERE key = 'ip_retention_days'")).rows[0].value, "90");
    const m = (await pool.query("INSERT INTO mailings (name, created_by) VALUES ('M', 't') RETURNING id")).rows[0].id;
    const oldR = (await pool.query("INSERT INTO mailing_recipients (mailing_id, email, name, fields, token, created_at) VALUES ($1, 'anna@kunde.de', 'Anna', '{\"firma\":\"X\"}', 'tok-old', now() - interval '200 days') RETURNING id", [m])).rows[0].id;
    const newR = (await pool.query("INSERT INTO mailing_recipients (mailing_id, email, name, token) VALUES ($1, 'bob@kunde.de', 'Bob', 'tok-new') RETURNING id", [m])).rows[0].id;
    // Alter Entwurf ohne Treffer: bleibt unangetastet.
    const draftR = (await pool.query("INSERT INTO mailing_recipients (mailing_id, email, token, created_at) VALUES ($1, 'carla@kunde.de', 'tok-draft', now() - interval '200 days') RETURNING id", [m])).rows[0].id;
    await pool.query("INSERT INTO visitors (id, first_seen, last_seen) VALUES ('00000000-0000-0000-0000-000000000001', now() - interval '300 days', now() - interval '300 days')");
    await pool.query(
      `INSERT INTO hits (carrier_type, carrier_id, event, occurred_at, ip, referrer, page_url, engagement, recipient_id, user_agent)
       VALUES ('pixel', 1, 'open', now() - interval '200 days', '10.0.0.1', 'https://mail.example/?user=anna@kunde.de#x', 'https://site.example/p?token=abc', '{"scroll":80}', $1, 'UA'),
              ('pixel', 1, 'open', now() - interval '1 day', '10.0.0.2', 'https://mail.example/?user=bob', NULL, '{"scroll":10}', $2, 'UA')`,
      [oldR, newR]
    );
    const getSetting = async (key, fallback) => {
      const { rows } = await pool.query("SELECT value FROM settings WHERE key = $1", [key]);
      return rows.length ? rows[0].value : fallback;
    };
    const out = await runRetention({ pool, getSetting, log: { log() {} } });
    assert.equal(out.days, 90);
    assert.equal(out.recipients, 1);
    assert.equal(out.deletedVisitors, 1);
    const hits = (await pool.query("SELECT * FROM hits ORDER BY occurred_at")).rows;
    assert.equal(hits[0].ip, null);
    assert.equal(hits[0].referrer, "https://mail.example/");
    assert.equal(hits[0].page_url, "https://site.example/p");
    assert.equal(hits[0].engagement, null);
    assert.equal(hits[0].recipient_id, oldR, "Zählung je Mailing bleibt möglich");
    assert.equal(hits[1].referrer, "https://mail.example/?user=bob", "junge Treffer unberührt");
    const recs = (await pool.query("SELECT * FROM mailing_recipients ORDER BY id")).rows;
    assert.equal(recs[0].email, `entfernt-${oldR}@pseudonym.invalid`);
    assert.equal(recs[0].name, null);
    assert.deepEqual(recs[0].fields, {});
    assert.ok(recs[0].pseudonymized_at);
    assert.equal(recs.find((r) => r.id === newR).email, "bob@kunde.de");
    assert.equal(recs.find((r) => r.id === draftR).email, "carla@kunde.de", "Entwurf nicht pseudonymisiert");
    // Zweiter Lauf: nichts mehr zu tun.
    const again = await runRetention({ pool, getSetting, log: { log() {} } });
    assert.equal(again.recipients, 0);
    assert.equal(again.hits, 0);
  } finally {
    await pool.end();
  }
});

test("G-9: „Treffer ganz löschen“ bewahrt Conversions (echte Postgres)", { skip: DB_URL ? false : "GO_TEST_DATABASE_URL nicht gesetzt" }, async () => {
  const { Pool } = require("pg");
  const pool = new Pool({ connectionString: DB_URL });
  try {
    await pool.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await pool.query(fs.readFileSync(path.join(__dirname, "..", "..", "schema.sql"), "utf8"));
    await pool.query("INSERT INTO visitors (id, first_seen, last_seen) VALUES ('00000000-0000-0000-0000-000000000002', now() - interval '500 days', now() - interval '500 days')");
    const mid = (await pool.query("INSERT INTO mailings (name, created_by) VALUES ('G9', 't') RETURNING id")).rows[0].id;
    const rec = (await pool.query("INSERT INTO mailing_recipients (mailing_id, email, token) VALUES ($1, 'g9@kunde.de', 'tok-g9-r') RETURNING id", [mid])).rows[0].id;
    const ins = await pool.query(
      `INSERT INTO hits (carrier_type, carrier_id, event, occurred_at, ip, user_agent, visitor_id, recipient_id, token)
       VALUES ('link', 7, 'click', now() - interval '400 days', '10.0.0.3', 'UA', '00000000-0000-0000-0000-000000000002', $1, 'tok-g9'),
              ('link', 7, 'click', now() - interval '400 days', '10.0.0.4', 'UA', NULL, NULL, NULL),
              ('link', 7, 'click', now() - interval '2 days', '10.0.0.5', 'UA', NULL, NULL, NULL)
       RETURNING id`, [rec]
    );
    const [withConv, withoutConv, young] = ins.rows.map((r) => r.id);
    await pool.query("INSERT INTO conversions (hit_id, value, label) VALUES ($1, 99, 'Kauf')", [withConv]);
    const settings = { ip_retention_days: "0", hit_delete_days: "365" };
    const getSetting = async (key, fallback) => settings[key] ?? fallback;
    const out = await runRetention({ pool, getSetting, log: { log() {} } });
    assert.equal(out.deletedHits, 1);
    assert.equal(out.anonymizedHits, 1);
    const ids = (await pool.query("SELECT id FROM hits ORDER BY id")).rows.map((r) => r.id);
    assert.deepEqual(ids, [withConv, young]);
    assert.ok(!ids.includes(withoutConv));
    const kept = (await pool.query("SELECT * FROM hits WHERE id = $1", [withConv])).rows[0];
    assert.equal(kept.ip, null);
    assert.equal(kept.user_agent, null);
    assert.equal(kept.visitor_id, null, "kein Besucher-Bezug mehr");
    assert.equal(kept.recipient_id, null, "kein Empfänger-Bezug mehr");
    assert.equal(kept.token, null, "kein Token mehr");
    assert.equal(kept.carrier_id, 7, "Zuordnung zum Träger bleibt");
    const conv = (await pool.query("SELECT * FROM conversions")).rows;
    assert.equal(conv.length, 1, "Conversion bleibt erhalten");
    assert.equal(conv[0].hit_id, withConv);
    // Zweiter Lauf: nichts mehr zu tun.
    const again = await runRetention({ pool, getSetting, log: { log() {} } });
    assert.equal(again.deletedHits, 0);
    assert.equal(again.anonymizedHits, 0);
  } finally {
    await pool.end();
  }
});

test("CSV: Formelanfänge werden entschärft, Zahlen bleiben", () => {
  assert.equal(csvEscape("=HYPERLINK(\"x\")"), "\"'=HYPERLINK(\"\"x\"\")\"");
  assert.equal(csvEscape("+49 170"), "'+49 170");
  assert.equal(csvEscape("-cmd"), "'-cmd");
  assert.equal(csvEscape("@SUM(A1)"), "'@SUM(A1)");
  assert.equal(csvEscape("\tx"), "'\tx");
  assert.equal(csvEscape("\rx"), "\"'\rx\"");
  assert.equal(csvEscape("-33.86"), "-33.86");
  assert.equal(csvEscape(-33.86), "-33.86");
  assert.equal(csvEscape("-2+3"), "'-2+3");
  assert.equal(csvEscape("example.org"), "example.org");
  assert.equal(csvEscape(null), "");
});

test("Statistik-Routen geben keine err.message mehr zurück", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "..", "routes", "stats.js"), "utf8");
  assert.doesNotMatch(src, /error: String\(err\.message/);
});

test("Seitenbildung: Standard 100, Grenzen 1..500, offset ≥ 0", () => {
  assert.deepEqual(pageParams({}), { limit: 100, offset: 0 });
  assert.deepEqual(pageParams({ limit: "9999", offset: "-5" }), { limit: 500, offset: 0 });
  assert.deepEqual(pageParams({ limit: "20", offset: "40" }), { limit: 20, offset: 40 });
});

test("Listen: LEFT JOIN über alle Treffer nur noch beim Sortieren nach Treffern, sonst LATERAL je Seite", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "..", "routes", "carriers.js"), "utf8");
  assert.match(src, /LEFT JOIN LATERAL/);
  assert.match(src, /LIMIT \$\$\{limitIdx\} OFFSET \$\$\{offsetIdx\}/);
});

test("Löschen: erst Datenbank (mit Treffern, in einer Transaktion), dann Datei", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "..", "routes", "carriers.js"), "utf8");
  const body = src.slice(src.indexOf("async function deleteCarrier"), src.indexOf("function parseLinkExtras"));
  assert.ok(body.indexOf("DELETE FROM hits") < body.indexOf("COMMIT"));
  assert.ok(body.indexOf("COMMIT") < body.indexOf("deleteUpload("));
});

test("customerError: unbekannt, Papierkorb, Kundenstamm nicht erreichbar", async () => {
  const proxy = sharedCustomersProxy();
  const orig = { trashedIds: proxy.trashedIds, exists: proxy.exists };
  try {
    proxy.trashedIds = async () => new Set(["weg"]);
    proxy.exists = async (id) => id === "da";
    assert.equal(await customerError(null), null);
    assert.equal(await customerError("da"), null);
    assert.equal(await customerError("fremd"), "Unbekannter Kunde.");
    assert.equal(await customerError("weg"), "Kunde im Papierkorb");
    proxy.exists = async () => null; // Kundenstamm nicht erreichbar → wie bisher annehmen
    assert.equal(await customerError("fremd"), null);
  } finally {
    Object.assign(proxy, orig);
  }
});

test("PUT /api/settings: ohne Recht „go.einstellungen“ 403, bevor irgendetwas geschrieben wird", async () => {
  // Seit dem Rechte-Katalog 2026-09-26 prüft die Regeltabelle (lib/permissions.js) vor den Routen —
  // wie in server.js eingehängt. Ohne Rolle gelten die Standardrechte, und die enthalten es nicht.
  const admin = require("../../routes/admin");
  const { RULES, guard } = require("../../lib/permissions");
  const app = express();
  app.use(express.json());
  app.use("/api", guard.middleware(RULES));
  admin.mount(app);
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/settings`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", "X-Authentik-Groups": "tool-go" },
      body: JSON.stringify({ ip_retention_days: "30" }),
    });
    assert.equal(res.status, 403);
  } finally {
    server.close();
  }
});

test("Mailing-Empfänger: Bereits vorhanden nur bei echter Dublette", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "..", "routes", "mailings.js"), "utf8");
  assert.match(src, /SELECT lower\(email\) AS email FROM mailing_recipients WHERE mailing_id = \$1/);
  assert.match(src, /Konnte nicht gespeichert werden/);
});
