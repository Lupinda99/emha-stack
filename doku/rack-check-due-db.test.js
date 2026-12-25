// Schrank: Erinnerung an die nächste Prüfung vor Ort gegen eine Wegwerf-Datenbank (2026-12-25). Geprüft wird, was gegen
// gemockte Pools nicht prüfbar ist: Migration (Spalte, CHECK, Fristart im Protokoll, Vorgabezeile, mehrfach ausführbar), die
// Rechnung in SQL gegen die reine Funktion an Monatsenden, die Sammelstelle der Fristen (Kundenkreis, Papierkorb, inaktive Kunden,
// überfällig bleibt stehen), der Erinnerungstakt (Stufe erreicht, danach nicht noch einmal, nach neuer Prüfung neues Datum), die
// Routen (Abstand setzen und ablehnen, Abschließen mit Abstand, Verlauf) und die Fristen-Route für die Kundenakte.
// Läuft nur mit TEST_DB=1.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("doku");
const svcHeaders = (from) => require("@emha/stack-core/service-auth-testkit").headers(from, "doku");

const fs = require("node:fs");
const path = require("node:path");
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled } = require("./test-db");

if (!enabled) {
  test("Schrank-Prüftermin (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  const express = require("express");
  const { rackDb } = require("./test/rack-db");
  const assetsRoutes = require("./assets-routes");
  const deadlineReminderRoutes = require("./deadline-reminder-routes");
  const due = require("./lib/rack-check-due");
  const { createReminderJob } = require("./lib/deadline-reminder");
  const { internalConsoleRouter } = require("./central-customers");
  const stackScope = require("@emha/stack-core/stack-scope");

  const CENTRAL = "5b0e3f4a-9c1d-4e2f-8a3b-6c7d8e9f0a1b";
  let k, pool, server, base, consoleServer, consoleBase;
  let admin = true;
  let scope = stackScope.SYSTEM;
  const f = {};
  const audits = () => k.audits;

  // „Heute + n“ als Berliner Kalendertag, wie die Fristen rechnen.
  const inTagen = (n) => {
    const [y, m, d] = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin" }).format(new Date()).split("-").map(Number);
    return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
  };
  const expiringLicenses = async () => [];

  // Ein Schrank mit Abstand; `last` = abgeschlossene Prüfung (Zeitpunkt), `created` = Anlegen.
  async function rack(customerId, name, { months = null, last = null, created = null } = {}) {
    const id = await k.addRack(customerId, name);
    await pool.query(`UPDATE racks SET check_months = $2, created_at = COALESCE($3::timestamptz, created_at) WHERE id = $1`, [id, months, created]);
    if (last) await pool.query(`INSERT INTO rack_checks (customer_id, rack_id, results, finished_by, finished_at, started_at) VALUES ($1, $2, '{}', 'anna', $3, $3)`, [customerId, id, last]);
    return id;
  }
  const dueOf = async (rackId) => (await due.expiringRackChecks(pool, { days: 36500 })).find((r) => r.id === rackId);
  const ablauf = async (query = "") => (await (await fetch(`${base}/api/ablauf?days=365${query}`)).json()).items;

  before(async () => {
    k = await rackDb();
    pool = k.pool;
    const app = express();
    ["get", "post", "put", "patch", "delete"].forEach((method) => {
      const original = app[method].bind(app);
      app[method] = (routePath, ...handlers) =>
        original(routePath, ...handlers.map((h) => (typeof h === "function" && h.length < 4 ? (q, s, n) => Promise.resolve(h(q, s, n)).catch(n) : h)));
    });
    app.use(express.json({ limit: "1mb" }));
    app.use((req, res, next) => { req.scope = scope; next(); });
    assetsRoutes.register(app, {
      pool, logAudit: async () => {}, currentUser: () => "tester", isAdminReq: () => admin,
      customerNameOf: async () => "", viaAssistant: (_r, d) => d, registerAttachmentRoutes: () => {},
      expiringLicenses, expiringCredentials: async () => [],
    });
    deadlineReminderRoutes.register(app, { pool, logAudit: async () => {}, currentUser: () => "tester", isAdminReq: () => admin });
    await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
    base = `http://127.0.0.1:${server.address().port}`;

    const capp = express();
    capp.use("/api/internal", internalConsoleRouter({
      getPool: () => pool, secret: "geheim", domain: "example.test", search: async () => [],
      expiringRackChecks: (days, customerId) => due.expiringRackChecks(pool, { days, customerId }),
      collectAblauf: (opts) => assetsRoutes.collectAblaufItems(pool, { ...opts, expiringLicenses, expiringCredentials: async () => [], activeOnly: true }),
    }));
    await new Promise((r) => { consoleServer = capp.listen(0, "127.0.0.1", r); });
    consoleBase = `http://127.0.0.1:${consoleServer.address().port}`;

    await pool.query(`UPDATE customers SET central_id = $2 WHERE id = $1`, [k.kunde, CENTRAL]);
    f.inaktiv = (await k.one(`INSERT INTO customers (name, active) VALUES ('Inaktiv GmbH', false) RETURNING id`)).id;
    f.papierkorb = (await k.one(`INSERT INTO customers (name, deleted_at) VALUES ('Papierkorb GmbH', now()) RETURNING id`)).id;
    await pool.query(`INSERT INTO locations (customer_id, name) VALUES ($1, 'Zentrale'), ($2, 'Zentrale')`, [f.inaktiv, f.papierkorb]);
  });

  after(async () => {
    await new Promise((r) => server.close(r));
    await new Promise((r) => consoleServer.close(r));
    await k.close();
  });

  // --- Migration -------------------------------------------------------------------------------------------------

  test("Migration: Abstand je Schrank (1 bis 60 oder leer), Fristart 'rackcheck' im Protokoll und bei Überschreibungen, Vorgabe 30/7, mehrfach ausführbar", async () => {
    const id = await k.addRack(k.kunde, "Migrationsprobe");
    assert.equal((await k.one(`SELECT check_months FROM racks WHERE id = $1`, [id])).check_months, null, "jeder vorhandene Schrank bleibt ohne Erinnerung");
    for (const bad of [0, 61, -1]) await assert.rejects(pool.query(`UPDATE racks SET check_months = $2 WHERE id = $1`, [id, bad]), /check/i, `CHECK lehnt ${bad} ab`);
    await pool.query(`UPDATE racks SET check_months = 60 WHERE id = $1`, [id]);
    const s = await k.one(`SELECT stages_json, enabled FROM doku_reminder_settings WHERE fristart = 'rackcheck'`);
    assert.deepEqual([s.stages_json, s.enabled], [[30, 7], true]);
    await pool.query(`INSERT INTO doku_reminder_overrides (kind, record_id, field_key, stages_json) VALUES ('rackcheck', $1, 'rack_check', '[14]')`, [id]);
    await pool.query(`INSERT INTO doku_reminder_log (kind, record_id, field_key, stage_days, due_date) VALUES ('rackcheck', $1, 'rack_check', 30, '2027-01-01')`, [id]);
    await assert.rejects(pool.query(`INSERT INTO doku_reminder_log (kind, record_id, field_key, stage_days, due_date) VALUES ('unbekannt', 1, '', 1, '2027-01-01')`), /check/i, "unbekannte Art bleibt verboten");
    // Ein Admin hat die Stufen geändert: ein zweiter Lauf der Migration lässt sie stehen.
    await pool.query(`UPDATE doku_reminder_settings SET stages_json = '[60, 14]' WHERE fristart = 'rackcheck'`);
    await pool.query(fs.readFileSync(path.join(__dirname, "migrations", "202612251800_schrank_pruef_abstand.sql"), "utf8"));
    assert.deepEqual((await k.one(`SELECT stages_json FROM doku_reminder_settings WHERE fristart = 'rackcheck'`)).stages_json, [60, 14]);
    assert.equal((await k.one(`SELECT count(*)::int AS n FROM doku_reminder_settings WHERE fristart = 'rackcheck'`)).n, 1);
    assert.equal((await k.one(`SELECT check_months FROM racks WHERE id = $1`, [id])).check_months, 60, "Werte bleiben");
    await pool.query(`UPDATE doku_reminder_settings SET stages_json = '[30, 7]' WHERE fristart = 'rackcheck'`);
    await pool.query(`DELETE FROM doku_reminder_log WHERE kind = 'rackcheck'`);
    await pool.query(`DELETE FROM doku_reminder_overrides WHERE kind = 'rackcheck'`);
  });

  // --- Rechnung --------------------------------------------------------------------------------------------------

  test("SQL und reine Funktion rechnen gleich: Monatsenden, Schaltjahr, Berliner Kalendertag, ohne Prüfung ab Anlegen", async () => {
    const cases = [
      { months: 6, last: "2026-08-31T10:00:00Z", want: "2027-02-28" },
      { months: 6, last: "2027-08-31T10:00:00Z", want: "2028-02-29" },
      { months: 12, last: "2028-02-29T12:00:00Z", want: "2029-02-28" },
      { months: 1, last: "2026-01-31T12:00:00Z", want: "2026-02-28" },
      { months: 3, last: "2026-11-30T12:00:00Z", want: "2027-02-28" },
      { months: 24, last: "2026-12-15T09:00:00Z", want: "2028-12-15" },
      { months: 60, last: "2026-12-31T12:00:00Z", want: "2031-12-31" },
      { months: 6, last: "2026-08-31T22:30:00Z", want: "2027-03-01" }, // Berlin: schon der 01.09.
      { months: 3, last: "2026-11-30T23:30:00Z", want: "2027-03-01" }, // Berlin: schon der 01.12.
      { months: 6, last: null, created: "2026-08-31T10:00:00Z", want: "2027-02-28" },
      { months: 12, last: null, created: "2026-03-10T09:00:00Z", want: "2027-03-10" },
    ];
    for (const c of cases) {
      const id = await rack(k.kunde, `Rechnung ${c.months} ${c.last || c.created}`, { months: c.months, last: c.last, created: c.created });
      const sql = (await dueOf(id)).due;
      const js = due.dueDay({ months: c.months, lastFinishedAt: c.last && new Date(c.last), createdAt: c.created ? new Date(c.created) : (await k.one(`SELECT created_at FROM racks WHERE id = $1`, [id])).created_at });
      assert.equal(sql, c.want, `SQL ${JSON.stringify(c)}`);
      assert.equal(js.due, c.want, `Funktion ${JSON.stringify(c)}`);
    }
  });

  test("Maßgeblich ist die letzte ABGESCHLOSSENE Prüfung; eine laufende ändert den Termin nicht", async () => {
    const id = await rack(k.kunde, "Zwei Prüfungen", { months: 12, last: "2026-02-01T10:00:00Z" });
    await pool.query(`INSERT INTO rack_checks (customer_id, rack_id, results, finished_by, finished_at, started_at) VALUES ($1, $2, '{}', 'ben', '2026-06-15T10:00:00Z', '2026-06-15T09:00:00Z')`, [k.kunde, id]);
    assert.equal((await dueOf(id)).due, "2027-06-15", "die jüngere zählt");
    const before = (await dueOf(id)).due;
    await pool.query(`INSERT INTO rack_checks (customer_id, rack_id, started_by) VALUES ($1, $2, 'carla')`, [k.kunde, id]);
    assert.equal((await dueOf(id)).due, before, "laufend zählt nicht");
  });

  // --- Sammelstelle ----------------------------------------------------------------------------------------------

  test("Sammelstelle: nur Schränke mit Abstand, überfällig bleibt stehen, Papierkorb und inaktive Kunden wie bei der Garantie", async () => {
    // Angelegt vor einem Monat minus 20 Tage: fällig in rund 20 Tagen (Monatsenden verschieben um bis zu drei Tage, unten wird mit Spielraum geprüft).
    f.faellig = await rack(k.kunde, "Fällig in 20 Tagen", { months: 1 });
    await pool.query(`UPDATE racks SET created_at = (($2::date - interval '1 month') + time '12:00') AT TIME ZONE 'Europe/Berlin' WHERE id = $1`, [f.faellig, inTagen(20)]);
    f.altschuld = await rack(k.kunde, "Seit Jahren überfällig", { months: 3, last: "2023-01-10T10:00:00Z" });
    f.fern = await rack(k.kunde, "Erst in zwei Jahren", { months: 24, last: new Date().toISOString() });
    f.ohne = await rack(k.kunde, "Ohne Erinnerung", { months: null, last: "2020-01-01T10:00:00Z" });
    f.inaktivRack = await rack(f.inaktiv, "Schrank inaktiver Kunde", { months: 3, last: "2023-01-10T10:00:00Z" });
    f.papierRack = await rack(f.papierkorb, "Schrank Papierkorb-Kunde", { months: 3, last: "2023-01-10T10:00:00Z" });
    const all = await due.expiringRackChecks(pool, { days: 90 });
    const ids = all.map((r) => r.id);
    assert.ok(ids.includes(f.faellig) && ids.includes(f.altschuld), "fällig und überfällig sind dabei");
    assert.ok(!ids.includes(f.fern), "jenseits des Zeitraums nicht");
    assert.ok(!ids.includes(f.ohne), "ohne Abstand nie");
    assert.ok(!ids.includes(f.papierRack), "Kunde im Papierkorb nie");
    assert.ok(ids.includes(f.inaktivRack), "inaktiver Kunde: in der Ansicht ja");
    const onlyActive = await due.expiringRackChecks(pool, { days: 90, activeOnly: true });
    assert.ok(!onlyActive.some((r) => r.id === f.inaktivRack), "im Erinnerungstakt (activeOnly) nein");
    assert.ok(onlyActive.some((r) => r.id === f.altschuld));
    const mine = await due.expiringRackChecks(pool, { days: 90, customerId: f.inaktiv });
    assert.deepEqual(mine.map((r) => r.id), [f.inaktivRack], "Kundenfilter");
    // Sortiert nach Termin.
    assert.deepEqual(all.map((r) => r.due), [...all.map((r) => r.due)].sort());
  });

  test("Ablauf-Liste: Fristart rackcheck mit Schrankname, Feld „Prüfung vor Ort“, Ziel /schrank/<id>; Filter art; Kundenkreis", async () => {
    const items = (await ablauf()).filter((i) => i.kind === "rackcheck");
    const faellig = items.find((i) => i.id === f.faellig);
    assert.deepEqual([faellig.title, faellig.field, faellig.typeName, faellig.url, faellig.fieldKey, faellig.customerId], ["Fällig in 20 Tagen", "Prüfung vor Ort", "Schrankprüfung", `/schrank/${f.faellig}`, "rack_check", k.kunde]);
    assert.ok(faellig.daysLeft >= 18 && faellig.daysLeft <= 22, `daysLeft ${faellig.daysLeft}`);
    assert.match(faellig.word, /^fällig in \d+ Tagen$/);
    const alt = items.find((i) => i.id === f.altschuld);
    assert.ok(alt.daysLeft < -1000 && /^überfällig seit \d+ Tagen$/.test(alt.word), "keine Untergrenze");
    assert.equal(alt.level, "abgelaufen");
    assert.equal(faellig.reminder.fristart, "rackcheck");
    assert.deepEqual(faellig.reminder.stages, [30, 7], "Vorgabe aus der Migration");
    // Filter: nur diese Art.
    const nur = await ablauf("&art=rackcheck");
    assert.ok(nur.length >= 2 && nur.every((i) => i.kind === "rackcheck"));
    assert.ok(!(await ablauf("&art=warranty")).some((i) => i.kind === "rackcheck"));
    // Kundenfilter und Papierkorb.
    assert.ok((await ablauf(`&customerId=${f.inaktiv}`)).every((i) => i.customerId === f.inaktiv));
    assert.ok(!(await ablauf()).some((i) => i.id === f.papierRack && i.kind === "rackcheck"));
    // Kundenkreis: wer den Kunden nicht sehen darf, sieht den Schrank nicht.
    scope = { filterRows: (rows, pick) => rows.filter((r) => pick(r) === f.inaktiv) };
    try {
      assert.deepEqual([...new Set((await ablauf()).map((i) => i.customerId))], [f.inaktiv]);
    } finally {
      scope = stackScope.SYSTEM;
    }
  });

  // --- Einstellungen und Überschreibung --------------------------------------------------------------------------

  test("Fristen-Einstellungen: rackcheck steht in der Liste (30/7), nur Administratoren ändern, ungültige Stufen werden abgelehnt", async () => {
    const list = await (await fetch(`${base}/api/fristen/einstellungen`)).json();
    const row = list.items.find((i) => i.fristart === "rackcheck");
    assert.deepEqual([row.label, row.stages, row.enabled], ["Schrankprüfung vor Ort", [30, 7], true]);
    const put = (body) => fetch(`${base}/api/fristen/einstellungen/rackcheck`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    admin = false;
    try {
      assert.equal((await put({ stages: [14] })).status, 403, "Nichtadmin");
    } finally {
      admin = true;
    }
    assert.equal((await put({ stages: [0] })).status, 400);
    assert.equal((await put({ stages: [400] })).status, 400);
    assert.equal((await put({ stages: [60, 14] })).status, 200);
    assert.deepEqual((await k.one(`SELECT stages_json FROM doku_reminder_settings WHERE fristart = 'rackcheck'`)).stages_json, [60, 14]);
    assert.equal((await fetch(`${base}/api/fristen/einstellungen/rackcheck`, { method: "DELETE" })).status, 200);
    await pool.query(`INSERT INTO doku_reminder_settings (fristart, stages_json, enabled, updated_by) VALUES ('rackcheck', '[30, 7]', true, 'test') ON CONFLICT (fristart) DO UPDATE SET stages_json = '[30, 7]'`);
  });

  test("Überschreibung einer einzelnen Schrankfrist: Schrank muss es geben, Art rackcheck ist erlaubt, Feldschlüssel rack_check", async () => {
    const put = (body) => fetch(`${base}/api/fristen/override`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    assert.equal((await put({ kind: "rackcheck", recordId: 99999999, stages: [3] })).status, 404);
    assert.equal((await put({ kind: "irgendwas", recordId: f.faellig, stages: [3] })).status, 400);
    assert.equal((await put({ kind: "rackcheck", recordId: f.faellig, stages: [3] })).status, 200);
    const o = await k.one(`SELECT field_key, stages_json FROM doku_reminder_overrides WHERE kind = 'rackcheck' AND record_id = $1`, [f.faellig]);
    assert.deepEqual([o.field_key, o.stages_json], ["rack_check", [3]]);
    const item = (await ablauf()).find((i) => i.kind === "rackcheck" && i.id === f.faellig);
    assert.deepEqual([item.reminder.overridden, item.reminder.stages], [true, [3]]);
    assert.equal((await put({ kind: "rackcheck", recordId: f.faellig, stages: null })).status, 200);
    assert.equal((await k.all(`SELECT 1 FROM doku_reminder_overrides WHERE kind = 'rackcheck'`)).length, 0);
  });

  // --- Erinnerungstakt -------------------------------------------------------------------------------------------

  function job(collect, sent) {
    return createReminderJob({
      pool, collectDeps: { collect }, notify: async (p) => { sent.push(p); return { ok: true, sent: 1 }; },
      baseUrl: "https://doku.example.test", log: { error() {} }, excludeCustomers: async () => new Set(),
    });
  }
  const items = (rackId, day, now) => [due.toAblaufItem({ id: rackId, name: "Verteiler Takt", customer_id: k.kunde, customer_name: "Schrank-Kunde", due: day }, new Date(now))];
  const stagesSent = async (rackId, dueDay) => (await k.all(`SELECT stage_days FROM doku_reminder_log WHERE kind = 'rackcheck' AND record_id = $1 AND due_date = $2 ORDER BY stage_days DESC`, [rackId, dueDay])).map((r) => r.stage_days);

  test("Erinnerungstakt: Stufe 30 bei Erreichen, danach nicht noch einmal, Stufe 7 später, überfällig nichts Neues, nach neuer Prüfung neues Datum", async () => {
    const id = await k.addRack(k.kunde, "Verteiler Takt");
    const sent = [];
    const now = Date.parse("2026-12-25T10:00:00Z");
    let current = items(id, "2027-01-24", now); // in 30 Tagen
    const j = job(async () => current, sent);
    assert.equal((await j.runOnce({ force: true, now })).sent, true);
    assert.match(sent[0].text, /Schrankprüfung „Verteiler Takt“: Prüfung vor Ort — Vorlauf 30 Tage, fällig 24\.01\.2027 \(in 30 Tagen\)/);
    assert.deepEqual(await stagesSent(id, "2027-01-24"), [30]);
    assert.equal((await j.runOnce({ force: true, now })).skipped, "keine-faelligen-stufen", "nicht noch einmal");
    // Sieben Tage vorher: nur die Stufe 7.
    const later = Date.parse("2027-01-17T10:00:00Z");
    current = items(id, "2027-01-24", later);
    assert.equal((await j.runOnce({ force: true, now: later })).sent, true);
    assert.deepEqual(await stagesSent(id, "2027-01-24"), [30, 7]);
    assert.equal(sent.length, 2);
    assert.doesNotMatch(sent[1].text, /Vorlauf 30 Tage/, "die Stufe 30 steht nicht noch einmal in der Mail");
    // Überfällig: alle Stufen sind schon gemeldet, es kommt nichts mehr.
    const over = Date.parse("2027-03-01T10:00:00Z");
    current = items(id, "2027-01-24", over);
    assert.equal((await j.runOnce({ force: true, now: over })).skipped, "keine-faelligen-stufen");
    // Geprüft: neuer Termin in einem Jahr, die Stufen beginnen von vorn.
    const nextYear = Date.parse("2027-12-25T10:00:00Z");
    current = items(id, "2028-01-24", nextYear);
    assert.equal((await j.runOnce({ force: true, now: nextYear })).sent, true);
    assert.deepEqual(await stagesSent(id, "2028-01-24"), [30]);
    assert.deepEqual(await stagesSent(id, "2027-01-24"), [30, 7], "der Verlauf des alten Termins bleibt");
    assert.equal(sent.length, 3);
  });

  test("Erinnerungstakt mit echter Sammelstelle: Schrank, der in rund zwei Wochen fällig ist, meldet Stufe 30, nicht 7; inaktive Kunden nie", async () => {
    const soon = await rack(k.kunde, "Schrank Takt echt", { months: 1 });
    await pool.query(`UPDATE racks SET created_at = (($2::date - interval '1 month') + time '12:00') AT TIME ZONE 'Europe/Berlin' WHERE id = $1`, [soon, inTagen(14)]);
    await pool.query(`DELETE FROM doku_reminder_log WHERE kind = 'rackcheck'`);
    const sent = [];
    const j = job((opts) => assetsRoutes.collectAblaufItems(pool, { ...opts, expiringLicenses, expiringCredentials: async () => [], activeOnly: true }), sent);
    const r = await j.runOnce({ force: true });
    assert.equal(r.sent, true);
    assert.match(sent[0].text, /Schrankprüfung „Schrank Takt echt“/);
    assert.ok(!/Schrank inaktiver Kunde/.test(sent[0].text));
    const log = await k.all(`SELECT stage_days FROM doku_reminder_log WHERE kind = 'rackcheck' AND record_id = $1`, [soon]);
    assert.deepEqual(log.map((x) => x.stage_days), [30]);
  });

  // --- Routen ----------------------------------------------------------------------------------------------------

  test("PATCH /api/racks/:id: Abstand setzen, ändern, entfernen; fehlt das Feld, bleibt der Wert; ungültige Werte werden abgelehnt; Verlauf", async () => {
    const id = await k.addRack(k.kunde, "Abstand setzen");
    const patch = (body) => k.json("PATCH", `/api/racks/${id}`, { name: "Abstand setzen", height_u: 12, ...body });
    const lastAudit = () => k.audits[k.audits.length - 1];
    let r = await patch({ check_months: 12 });
    assert.deepEqual([r.status, r.body.rack.check_months], [200, 12]);
    assert.match(lastAudit().detail, /Prüfung vor Ort: alle 12 Monate/);
    const n = k.audits.length;
    r = await patch({});
    assert.deepEqual([r.status, r.body.rack.check_months], [200, 12], "Feld fehlt: Wert bleibt");
    assert.equal(k.audits.length, n + 1);
    assert.doesNotMatch(lastAudit().detail, /Prüfung vor Ort/, "unverändert steht nicht im Verlauf");
    r = await patch({ check_months: "6" });
    assert.equal(r.body.rack.check_months, 6);
    for (const bad of [0, 61, -2, 1.5, "abc", "12 Monate", [], {}, true]) {
      r = await patch({ check_months: bad });
      assert.equal(r.status, 400, `abgelehnt: ${JSON.stringify(bad)}`);
      assert.match(r.body.error, /1 bis 60/);
    }
    assert.equal((await k.one(`SELECT check_months FROM racks WHERE id = $1`, [id])).check_months, 6, "abgelehnt heißt: nichts gespeichert");
    r = await patch({ check_months: null });
    assert.deepEqual([r.status, r.body.rack.check_months], [200, null]);
    assert.match(lastAudit().detail, /Prüfung vor Ort: ohne Erinnerung/);
    r = await patch({ check_months: 24 });
    r = await patch({ check_months: "" });
    assert.equal(r.body.rack.check_months, null, "leer = keine Erinnerung");
  });

  test("GET /api/racks/:id: ohne Abstand wie bisher (check bleibt null); mit Abstand auch ohne jede Prüfung ein Termin, mit Resttagen", async () => {
    const plain = await k.addRack(k.kunde, "Ohne alles");
    let g = (await k.json("GET", `/api/racks/${plain}`)).body;
    assert.equal(g.check, null);
    assert.equal(g.rack.check_months, null);
    const id = await rack(k.kunde, "Nie geprüft", { months: 12 });
    await pool.query(`UPDATE racks SET created_at = now() - interval '400 days' WHERE id = $1`, [id]);
    g = (await k.json("GET", `/api/racks/${id}`)).body;
    assert.equal(g.rack.check_months, 12);
    assert.deepEqual([g.check.open, g.check.last, g.check.due.never, g.check.due.months], [null, null, true, 12]);
    assert.ok(g.check.due.days_left < 0 && g.check.due.days_left > -60, `überfällig seit ${-g.check.due.days_left} Tagen`);
    assert.equal(g.check.due.due, due.addMonths(due.berlinDay((await k.one(`SELECT created_at FROM racks WHERE id = $1`, [id])).created_at), 12));
    // Eine laufende Prüfung ändert den Termin nicht.
    const sw = await k.addDevice(id, { name: "SW", type: "switch", position_u: 1, height_u: 1, port_count: 2 });
    const start = await k.json("POST", `/api/racks/${id}/check`, {});
    assert.equal(start.status, 201);
    const running = (await k.json("GET", `/api/racks/${id}`)).body.check;
    assert.deepEqual([running.due.due, running.due.never], [g.check.due.due, true]);
    assert.ok(running.open);
    await pool.query(`DELETE FROM rack_checks WHERE rack_id = $1`, [id]);
    void sw;
  });

  test("Prüfung abschließen mit „Nächste Prüfung“: Abstand wird im selben Zug gespeichert, Termin zählt ab heute, Verlauf; ungültig = nichts abgeschlossen", async () => {
    const id = await k.addRack(k.kunde, "Abschluss");
    const sw = await k.addDevice(id, { name: "SW Abschluss", type: "switch", position_u: 1, height_u: 1, port_count: 4 });
    const p1 = await k.port(sw, 1);
    const open = async () => {
      const s = await k.json("POST", `/api/racks/${id}/check`, {});
      await k.json("PATCH", `/api/rack-checks/${s.body.check.id}`, { results: [{ port_id: p1, r: "ok" }] });
      return s.body.check.id;
    };
    const finish = (checkId, body) => k.json("POST", `/api/rack-checks/${checkId}/finish`, body);
    let checkId = await open();
    // Ungültig: abgelehnt, bevor etwas gespeichert wird – die Prüfung läuft weiter.
    for (const bad of [0, 61, "abc", 2.5, []]) {
      const r = await finish(checkId, { check_months: bad });
      assert.equal(r.status, 400, JSON.stringify(bad));
    }
    assert.equal((await k.one(`SELECT finished_at FROM rack_checks WHERE id = $1`, [checkId])).finished_at, null, "nicht abgeschlossen");
    assert.equal((await k.one(`SELECT check_months FROM racks WHERE id = $1`, [id])).check_months, null);
    // Gültig.
    const before = k.audits.length;
    let r = await finish(checkId, { check_months: 12 });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual([r.body.due.months, r.body.due.never, r.body.due.due], [12, false, due.addMonths(due.berlinDay(new Date()), 12)]);
    assert.equal((await k.one(`SELECT check_months FROM racks WHERE id = $1`, [id])).check_months, 12);
    const texts = k.audits.slice(before).map((a) => a.detail);
    assert.ok(texts.some((t) => /^Vor Ort geprüft/.test(t)) && texts.includes("Prüfung vor Ort: alle 12 Monate"), texts.join(" | "));
    // Fehlt das Feld: bleibt; gleicher Wert: kein zweiter Verlaufseintrag.
    checkId = await open();
    const mid = k.audits.length;
    r = await finish(checkId, {});
    assert.equal((await k.one(`SELECT check_months FROM racks WHERE id = $1`, [id])).check_months, 12);
    assert.deepEqual([r.body.due.months], [12]);
    checkId = await open();
    await finish(checkId, { check_months: 12 });
    assert.ok(!k.audits.slice(mid).some((a) => /Prüfung vor Ort: /.test(a.detail)), "unverändert");
    // Entfernen.
    checkId = await open();
    r = await finish(checkId, { check_months: null });
    assert.equal(r.body.due, null);
    assert.equal((await k.one(`SELECT check_months FROM racks WHERE id = $1`, [id])).check_months, null);
    assert.equal(k.audits[k.audits.length - 1].detail, "Prüfung vor Ort: ohne Erinnerung");
    // Neue Prüfung, neuer Termin: nach dem Abschluss zählt der Tag des Abschlusses, nicht der alte.
    checkId = await open();
    await finish(checkId, { check_months: 6 });
    const tab = (await due.expiringRackChecks(pool, { days: 36500 })).find((x) => x.id === id);
    assert.equal(tab.due, due.addMonths(due.berlinDay(new Date()), 6));
  });

  test("Schrank im Papierkorb und zurück: der Abstand bleibt, im Papierkorb gibt es keine Frist", async () => {
    const id = await rack(k.kunde, "Papierkorb-Schrank", { months: 6, last: "2023-01-10T10:00:00Z" });
    assert.ok((await ablauf()).some((i) => i.kind === "rackcheck" && i.id === id));
    assert.equal((await k.json("DELETE", `/api/racks/${id}`)).status, 204);
    assert.ok(!(await ablauf()).some((i) => i.kind === "rackcheck" && i.id === id), "gelöscht = keine Frist");
    await k.restore("racks", id);
    assert.equal((await k.one(`SELECT check_months FROM racks WHERE id = $1`, [id])).check_months, 6);
    assert.ok((await ablauf()).some((i) => i.kind === "rackcheck" && i.id === id));
  });

  // --- Kundenakte (Fristen-Route für customers) ------------------------------------------------------------------

  test("GET /api/internal/deadlines: Schrankprüfung in der Normalform mit Link auf den Schrank", async () => {
    const r = await fetch(`${consoleBase}/api/internal/deadlines?customer=${CENTRAL}&days=90`, { headers: svcHeaders("customers") });
    assert.equal(r.status, 200);
    const body = await r.json();
    const it = body.items.find((i) => i.kind === "rackcheck" && i.title === "Fällig in 20 Tagen");
    assert.ok(it, JSON.stringify(body.items.map((i) => i.title)));
    assert.deepEqual(Object.keys(it).sort(), ["customer", "daysLeft", "due", "kind", "severity", "title", "url"]);
    assert.equal(it.url, `https://doku.example.test/?customer=${CENTRAL}#/schrank/${f.faellig}`);
    assert.equal(it.severity, "warning");
    const alt = body.items.find((i) => i.title === "Seit Jahren überfällig");
    assert.equal(alt.severity, "critical", "überfällig ist kritisch");
    assert.ok(alt.daysLeft < 0);
  });
}
