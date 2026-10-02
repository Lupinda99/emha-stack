// Enrollment-Token befristen gegen eine Wegwerf-Datenbank (Paket H1 „Härtung klein“, Punkt 1).
// Läuft nur mit TEST_DB=1 (ci.sh mountet die Datei und listet sie), sonst übersprungen.
//
// Geprüft wird, was gegen gemockte Pools nicht prüfbar ist: der Nachtrag der Migration 068 auf einem
// Altbestand (aktive mit Gnadenfrist, inaktive, schon befristete unverändert, Verlaufseintrag je
// Profil, registrierte Agenten unberührt), zweimal ausgeführt ohne Wirkung, NOT NULL, Vorgabe 30 Tage
// und der Trigger (NULL und mehr als 90 Tage abgelehnt, spätere Änderungen an Altprofilen erlaubt).
"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb, applyMigration } = require("./test-db");

const DAY = 86400000;

if (!enabled) {
  test("Enrollment-Token befristen (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  let db;
  const fx = {};
  const q = (sql, params) => db.pool.query(sql, params);

  async function profile(customerId, name, { createdDaysAgo = 0, expiresInDays = null, enabled = true, revoked = false } = {}) {
    const { rows } = await q(
      `INSERT INTO rmm_enrollment_profiles (customer_id, name, token_hash, created_at, expires_at, enabled, revoked_at)
       VALUES ($1, $2, md5($2 || random()::text), now() - make_interval(days => $3::int),
               CASE WHEN $4::int IS NULL THEN NULL ELSE now() + make_interval(days => $4::int) END,
               $5::boolean, CASE WHEN $6::boolean THEN now() ELSE NULL END)
       RETURNING id`,
      [customerId, name, createdDaysAgo, expiresInDays, enabled, revoked]
    );
    return rows[0].id;
  }
  const row = async (id) => (await q(`SELECT * FROM rmm_enrollment_profiles WHERE id = $1`, [id])).rows[0];
  const audits = async () => (await q(`SELECT * FROM audit_log WHERE entity_type = 'rmm_enrollment_profiles' AND actor = 'system' ORDER BY id`)).rows;

  before(async () => {
    // Altbestand: alle Migrationen VOR 068, Profile wie vor dem Paket (ohne Ablauf möglich).
    db = await freshDb({ upto: "067" });
    fx.c = (await q(`INSERT INTO customers (name) VALUES ('Muster GmbH') RETURNING id`)).rows[0].id;
    fx.young = await profile(fx.c, "Jung", { createdDaysAgo: 10 });
    fx.old = await profile(fx.c, "Alt", { createdDaysAgo: 200 });
    fx.revoked = await profile(fx.c, "Widerrufen", { createdDaysAgo: 300, enabled: false, revoked: true });
    fx.dated = await profile(fx.c, "Befristet", { createdDaysAgo: 5, expiresInDays: 20 });
    fx.datedBefore = (await row(fx.dated)).expires_at;
    fx.agent = (await q(
      `INSERT INTO rmm_agents (customer_id, profile_id, hostname, credential_hash, status) VALUES ($1, $2, 'PC-ALT', 'cred', 'active') RETURNING id`,
      [fx.c, fx.old])).rows[0].id;
    fx.agentBefore = (await q(`SELECT status, credential_hash, profile_id FROM rmm_agents WHERE id = $1`, [fx.agent])).rows[0];
    await applyMigration(db.pool, "068");
  });
  after(async () => { if (db) await db.drop(); });

  test("Nachtrag: junges aktives Profil gilt bis Ausstellung + 90 Tage", async () => {
    const r = await row(fx.young);
    assert.ok(r.expires_at);
    const span = new Date(r.expires_at) - new Date(r.created_at);
    assert.ok(Math.abs(span - 90 * DAY) < 5000, `Spanne ${span / DAY} Tage`);
  });

  test("Nachtrag: altes aktives Profil bekommt mindestens 7 Tage ab heute (laufender Rollout bricht nicht sofort)", async () => {
    const r = await row(fx.old);
    const left = new Date(r.expires_at) - Date.now();
    assert.ok(left > 7 * DAY - 60000 && left < 7 * DAY + 60000, `Rest ${left / DAY} Tage`);
  });

  test("Nachtrag: widerrufenes Profil bekommt Ausstellung + 90 Tage (keine Gnadenfrist nötig)", async () => {
    const r = await row(fx.revoked);
    const span = new Date(r.expires_at) - new Date(r.created_at);
    assert.ok(Math.abs(span - 90 * DAY) < 5000);
    assert.ok(new Date(r.expires_at) < new Date(), "liegt in der Vergangenheit");
  });

  test("schon befristetes Profil bleibt unverändert", async () => {
    assert.equal(new Date((await row(fx.dated)).expires_at).getTime(), new Date(fx.datedBefore).getTime());
  });

  test("je nachgetragenem Profil genau ein Verlaufseintrag mit Datum, keiner für das befristete", async () => {
    const a = await audits();
    assert.equal(a.length, 3);
    const byName = new Map(a.map((x) => [x.entity_name, x]));
    assert.match(byName.get("Jung").detail, /^Migration 068: Enrollment-Token hatte kein Ablaufdatum — gilt jetzt bis \d{2}\.\d{2}\.\d{4}/);
    assert.match(byName.get("Alt").detail, /Bereits registrierte Agenten sind nicht betroffen/);
    assert.match(byName.get("Widerrufen").detail, /bereits widerrufen oder abgeschaltet/);
    assert.equal(byName.has("Befristet"), false);
    for (const x of a) {
      assert.equal(x.customer_id, fx.c);
      assert.equal(x.customer_name, "Muster GmbH");
      assert.equal(x.action, "updated");
    }
  });

  test("registrierter Agent am Altprofil bleibt unberührt (Credential ist kein Enrollment-Token)", async () => {
    const now = (await q(`SELECT status, credential_hash, profile_id FROM rmm_agents WHERE id = $1`, [fx.agent])).rows[0];
    assert.deepEqual(now, fx.agentBefore);
  });

  test("zweimal ausgeführt: keine Änderung, kein weiterer Verlaufseintrag", async () => {
    const before2 = (await q(`SELECT id, expires_at FROM rmm_enrollment_profiles ORDER BY id`)).rows;
    await applyMigration(db.pool, "068");
    const after2 = (await q(`SELECT id, expires_at FROM rmm_enrollment_profiles ORDER BY id`)).rows;
    assert.deepEqual(after2, before2);
    assert.equal((await audits()).length, 3);
  });

  test("expires_at ist Pflicht: NULL abgelehnt, ohne Angabe 30 Tage", async () => {
    const col = (await q(`SELECT is_nullable FROM information_schema.columns WHERE table_name = 'rmm_enrollment_profiles' AND column_name = 'expires_at'`)).rows[0];
    assert.equal(col.is_nullable, "NO");
    await assert.rejects(
      q(`INSERT INTO rmm_enrollment_profiles (customer_id, name, token_hash, expires_at) VALUES ($1, 'x', md5('n1'), NULL)`, [fx.c]),
      /ohne Ablaufdatum/
    );
    const id = (await q(`INSERT INTO rmm_enrollment_profiles (customer_id, name, token_hash) VALUES ($1, 'Vorgabe', md5('n2')) RETURNING id`, [fx.c])).rows[0].id;
    const r = await row(id);
    const span = new Date(r.expires_at) - new Date(r.created_at);
    assert.ok(Math.abs(span - 30 * DAY) < 5000, `Vorgabe ${span / DAY} Tage`);
  });

  test("Trigger: mehr als 90 Tage ab Ausstellung abgelehnt, genau 90 erlaubt — auch bei Ausstellung in der Vergangenheit", async () => {
    await assert.rejects(
      q(`INSERT INTO rmm_enrollment_profiles (customer_id, name, token_hash, expires_at) VALUES ($1, 'zu lang', md5('n3'), now() + interval '91 days')`, [fx.c]),
      /höchstens 90 Tage/
    );
    await assert.rejects(
      q(`INSERT INTO rmm_enrollment_profiles (customer_id, name, token_hash, created_at, expires_at)
         VALUES ($1, 'Seed alt', md5('n4'), now() - interval '80 days', now() + interval '60 days')`, [fx.c]),
      /höchstens 90 Tage/
    );
    const ok = await q(`INSERT INTO rmm_enrollment_profiles (customer_id, name, token_hash, expires_at) VALUES ($1, 'genau 90', md5('n5'), now() + make_interval(hours => 24 * 90)) RETURNING id`, [fx.c]);
    assert.equal(ok.rows.length, 1);
  });

  test("Altprofil mit Gnadenfrist bleibt beim Registrieren änderbar (Trigger nur beim Anlegen)", async () => {
    await q(`UPDATE rmm_enrollment_profiles SET use_count = use_count + 1, last_used_at = now() WHERE id = $1`, [fx.old]);
    assert.equal((await row(fx.old)).use_count, 1);
  });
}
