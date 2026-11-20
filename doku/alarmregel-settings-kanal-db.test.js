// Migration 202611201200_alarmregel_settings_kanal: Kanal-ID aus settings als eigene Spalte statt
// Präfix 'settings:<ID>' in recipients — leere Datenbank, Altbestand mit Präfix, zweiter Lauf,
// Übernahme alter Regeln (importLegacy) gegen echtes Postgres. Läuft nur mit TEST_DB=1 (test-db.js).
"use strict";
const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { enabled, freshDb } = require("./test-db");

const FILE = path.join(__dirname, "migrations", "202611201200_alarmregel_settings_kanal.sql");

if (!enabled) {
  test("alarmregel-settings-kanal-db (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  process.env.DOKU_ENCRYPTION_KEY = process.env.DOKU_ENCRYPTION_KEY || "d".repeat(64);
  const central = require("./lib/central-channels");
  const { migratePostgres, quiet } = require("@emha/stack-core/migrate");
  const dbs = [];
  after(async () => { for (const d of dbs) await d.drop(); });
  const insert = (pool, name, channel, recipients) => pool.query(
    `INSERT INTO rmm_notification_rules (name, channel, recipients) VALUES ($1, $2, $3) RETURNING id`, [name, channel, recipients]).then((r) => r.rows[0].id);

  test("leere Datenbank: Spalte da, CHECK lehnt ungültige ID und E-Mail/SMS mit Kanal ab", async () => {
    const db = await freshDb();
    dbs.push(db);
    const q = (sql, p) => db.pool.query(sql, p);
    const applied = (await q(`SELECT name FROM stack_migrations WHERE name LIKE '202611201200_%'`)).rows;
    assert.equal(applied.length, 1);
    const id = (await q(`INSERT INTO rmm_notification_rules (name, channel, settings_channel_id) VALUES ('Teams', 'webhook', 'ch-1') RETURNING id`)).rows[0].id;
    assert.equal((await q(`SELECT settings_channel_id FROM rmm_notification_rules WHERE id = $1`, [id])).rows[0].settings_channel_id, "ch-1");
    await assert.rejects(q(`INSERT INTO rmm_notification_rules (name, channel, settings_channel_id) VALUES ('x', 'webhook', 'a/b')`), /check/i);
    await assert.rejects(q(`INSERT INTO rmm_notification_rules (name, channel, recipients, settings_channel_id) VALUES ('x', 'email', 'a@b.de', 'ch-1')`), /check/i);
    await assert.rejects(q(`INSERT INTO rmm_notification_rules (name, channel, recipients, settings_channel_id) VALUES ('x', 'sms', '+491701234567', 'ch-1')`), /check/i);
    // zweiter Lauf der Datei ändert nichts und scheitert nicht (IF NOT EXISTS / DROP CONSTRAINT IF EXISTS)
    await q(fs.readFileSync(FILE, "utf8"));
    assert.equal((await q(`SELECT settings_channel_id FROM rmm_notification_rules WHERE id = $1`, [id])).rows[0].settings_channel_id, "ch-1");
  });

  test("Altbestand mit Präfix: zieht um, recipients leer; E-Mail/SMS/ungültig bleiben; zweiter Lauf ändert nichts", async () => {
    const db = await freshDb({ upto: "080" });
    dbs.push(db);
    const q = (sql, p) => db.pool.query(sql, p);
    const neu = await insert(db.pool, "Kanal neu", "webhook", "settings:ch-1");
    const uebernommen = await insert(db.pool, "Teams übernommen", "teams", "settings:imp_2");
    const mail = await insert(db.pool, "Mail", "email", "technik@example.test, it-team");
    const sms = await insert(db.pool, "SMS", "sms", "+491701234567");
    const kaputt = await insert(db.pool, "Kaputt", "webhook", "settings:a/b");
    const alt = await insert(db.pool, "Alter Webhook", "webhook", "");

    await migratePostgres(db.pool, { dir: path.join(__dirname, "migrations"), legacy: /^\d{3}_.+\.sql$/, log: quiet });
    const rows = async () => new Map((await q(`SELECT id, channel, recipients, settings_channel_id FROM rmm_notification_rules`)).rows.map((r) => [r.id, r]));
    const m = await rows();
    assert.deepEqual([m.get(neu).settings_channel_id, m.get(neu).recipients, m.get(neu).channel], ["ch-1", "", "webhook"]);
    assert.deepEqual([m.get(uebernommen).settings_channel_id, m.get(uebernommen).recipients, m.get(uebernommen).channel], ["imp_2", "", "teams"]);
    assert.deepEqual([m.get(mail).settings_channel_id, m.get(mail).recipients], [null, "technik@example.test, it-team"]);
    assert.deepEqual([m.get(sms).settings_channel_id, m.get(sms).recipients], [null, "+491701234567"]);
    assert.deepEqual([m.get(kaputt).settings_channel_id, m.get(kaputt).recipients], [null, "settings:a/b"], "ungültige ID wird nicht geraten");
    assert.equal(m.get(alt).settings_channel_id, null);
    assert.equal(central.settingsChannelOf(m.get(neu)), "ch-1");
    assert.equal(central.settingsChannelOf(m.get(uebernommen)), "imp_2");
    assert.equal(central.settingsChannelOf(m.get(kaputt)), null);

    await q(fs.readFileSync(FILE, "utf8"));
    const again = await rows();
    for (const [id, r] of m) assert.deepEqual(again.get(id), r, `Zeile ${id} unverändert`);
  });

  test("importLegacy gegen Postgres: setzt settings_channel_id, ein zweiter Lauf übernimmt nichts doppelt", async () => {
    const db = await freshDb();
    dbs.push(db);
    const q = (sql, p) => db.pool.query(sql, p);
    const hook = await insert(db.pool, "Hook", "webhook", "");
    const done = (await q(`INSERT INTO rmm_notification_rules (name, channel, settings_channel_id) VALUES ('Schon zentral', 'webhook', 'ch-9') RETURNING id`)).rows[0].id;
    let posts = 0;
    const fetchImpl = async () => { posts += 1; return { ok: true, status: 201, json: async () => ({ id: "imp-1", created: true }) }; };
    const openSecret = () => ({ url: "https://h.example.test/x" });
    assert.deepEqual(await central.importLegacy(db.pool, openSecret, { fetchImpl }), { imported: 1, failed: 0, blocked: 0 });
    const r = (await q(`SELECT recipients, settings_channel_id FROM rmm_notification_rules WHERE id = $1`, [hook])).rows[0];
    assert.deepEqual([r.settings_channel_id, r.recipients], ["imp-1", ""]);
    assert.equal((await q(`SELECT settings_channel_id FROM rmm_notification_rules WHERE id = $1`, [done])).rows[0].settings_channel_id, "ch-9");
    assert.deepEqual(await central.importLegacy(db.pool, openSecret, { fetchImpl }), { imported: 0, failed: 0, blocked: 0 });
    assert.equal(posts, 1);
  });
}
