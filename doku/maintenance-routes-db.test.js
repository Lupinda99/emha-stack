// Wartungsmodus-Routen (Paket G1, Migration 066) gegen eine Wegwerf-Datenbank: Wochenserien anlegen
// (mit Prüfung vor dem Speichern), Liste mit Zustandswort aktiv · geplant · Serie · beendet, Serie beenden /
// ändern / löschen, „Patches bevorzugt“, Rechte je Route (wie bisher: rmm.view lesen, rmm.alerts.ack ändern).
// Die bisherigen Einzelfenster-Fälle prüft rmm-worklist-db.test.js unverändert weiter.
// Läuft nur mit TEST_DB=1 (test-db.js), in der CI über scripts/ci.sh.
"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("./test-db");

if (!enabled) {
  test("maintenance-routes-db (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  process.env.DOKU_ENCRYPTION_KEY = process.env.DOKU_ENCRYPTION_KEY || "c".repeat(64);
  const express = require("express");
  const maintenance = require("./lib/maintenance");
  let db, server, base;
  const audit = [];
  const asked = [];
  let denied = null;

  const logAudit = async (dbc, e) => {
    audit.push(e);
    await dbc.query(`INSERT INTO audit_log (customer_id, entity_type, entity_name, action, detail, actor, device_id) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [e.customerId || null, e.entityType, e.entityName || "", e.action, e.detail || "", e.actor || "", Number.isInteger(e.deviceId) ? e.deviceId : null]);
  };

  before(async () => {
    db = await freshDb();
    const app = express();
    app.use((req, _res, next) => { req.scope = req.scope || require("@emha/stack-core/stack-scope").SYSTEM; next(); }); // Kundenkreis: unbeschränkt (ohne Riegel aus server.js)
    app.use(express.json());
    ["get", "post", "put", "patch", "delete"].forEach((method) => {
      const original = app[method].bind(app);
      app[method] = (routePath, ...handlers) =>
        original(routePath, ...handlers.map((h) => (typeof h === "function" && h.length < 4 ? (q, s, n) => Promise.resolve(h(q, s, n)).catch(n) : h)));
    });
    const requirePermission = (req, res, perm) => {
      asked.push(`${req.method} ${req.path.replace(/\d+/g, ":id")} ${perm}`);
      if (denied === perm) { res.status(403).json({ error: `Recht fehlt: ${perm}` }); return false; }
      return true;
    };
    require("./rmm/rmm-routes").register(app, { pool: db.pool, requirePermission, hasPermission: () => true, logAudit, currentUser: () => "tester", isAdminReq: () => true });
    app.use((err, _req, res, _next) => res.status(500).json({ error: err.message }));
    await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(async () => {
    await new Promise((r) => server.close(r));
    await db.drop();
  });

  const q = (sql, params) => db.pool.query(sql, params);
  async function call(method, path, body) {
    const r = await fetch(base + path, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    return { status: r.status, body: text ? JSON.parse(text) : null };
  }
  let seq = 0;
  async function customer(name) { return (await q(`INSERT INTO customers (name) VALUES ($1) RETURNING id`, [name])).rows[0].id; }
  async function location(cid, name) { return (await q(`INSERT INTO locations (customer_id, name) VALUES ($1, $2) RETURNING id`, [cid, name])).rows[0].id; }
  async function device(cid, name, locationId = null) {
    seq += 1;
    return (await q(`INSERT INTO general_devices (customer_id, name, geraetetyp, os, location_id) VALUES ($1, $2, 'Server', 'Windows Server 2022', $3) RETURNING id`, [cid, name, locationId])).rows[0].id;
  }
  const rule = (over = {}) => ({ weekdays: [7], startTime: "02:00", durationMin: 180, ...over });

  test("Serie anlegen: Serienzeile und Termine, Rückgabe mit Kennungen, Audit mit Klartext; Rechte rmm.alerts.ack", async () => {
    const cid = await customer("Serie Routen GmbH");
    const loc = await location(cid, "Zentrale Ulm");
    asked.length = 0;
    const out = await call("POST", "/api/rmm/maintenance", { scope: "location", locationId: loc, recurrence: rule(), preferPatching: true, reason: "Patchtag Server" });
    assert.equal(out.status, 200, JSON.stringify(out.body));
    assert.equal(out.body.series, true);
    assert.equal(out.body.text, "wöchentlich So 02:00–05:00 (3 h)", "Klartext für die Rückmeldung der Oberfläche");
    assert.equal(out.body.created, 1);
    assert.equal(out.body.ids.length, 1);
    assert.ok(asked.includes("POST /api/rmm/maintenance rmm.alerts.ack"));
    const master = (await q(`SELECT * FROM rmm_maintenance WHERE id = $1`, [out.body.ids[0]])).rows[0];
    assert.ok(master.recurrence && master.series_id);
    assert.equal(master.customer_id, cid, "Kunde kommt aus dem Standort, nicht aus der Eingabe");
    assert.equal(master.prefer_patching, true);
    assert.equal(master.created_by, "tester");
    const inst = (await q(`SELECT * FROM rmm_maintenance WHERE series_id = $1 AND recurrence IS NULL`, [master.series_id])).rows;
    assert.ok(inst.length >= 1 && inst.length <= 2, "ein bis zwei Termine in den nächsten sieben Tagen");
    assert.ok(inst.every((r) => r.scope === "location" && r.location_id === loc && r.prefer_patching && r.reason === "Patchtag Server"));
    const a = audit.find((e) => e.action === "maintenance-series-created");
    assert.ok(a, "Audit maintenance-series-created");
    assert.equal(a.entityName, "Zentrale Ulm");
    assert.equal(a.locationId, loc);
    assert.match(a.detail, /Wartungsserie \(Standort\): wöchentlich So 02:00–05:00 \(3 h\), Patches bevorzugt — Patchtag Server/);
    // Das Fenster-Audit „Wartung gestartet“ gibt es für die Serie nicht (sie beginnt erst mit ihren Terminen).
    assert.equal(audit.filter((e) => e.action === "maintenance-started" && e.locationId === loc).length, 0);
  });

  test("Serie anlegen: ablehnende Prüfung vor dem Speichern — nichts landet in der Tabelle", async () => {
    const cid = await customer("Prüfung Routen GmbH");
    const dev = await device(cid, "SRV-PRUEF");
    const before = (await q(`SELECT count(*)::int AS n FROM rmm_maintenance`)).rows[0].n;
    const bad = async (recurrence, over = {}) => call("POST", "/api/rmm/maintenance", { scope: "device", deviceId: dev, recurrence, ...over });
    const cases = [
      [rule({ weekdays: [] }), /Wochentag/],
      [rule({ weekdays: [0, 8] }), /Wochentage/],
      [rule({ startTime: "25:00" }), /Startzeit/],
      [rule({ durationMin: 1500 }), /Dauer/],
      [rule({ durationMin: 2 }), /Dauer/],
      [rule({ weekdays: [1, 2, 3, 4, 5, 6, 7], startTime: "00:00", durationMin: 1440 }), /Dauerwartung|ganze Woche/],
      [rule({ tz: "America/New_York" }), /Zeitzone/],
      [rule({ until: "2020-01-01" }), /Vergangenheit/],
      [rule({ until: "morgen" }), /Enddatum/],
      ["wöchentlich", /Wiederholung/],
      [[1, 2], /Wiederholung/],
    ];
    for (const [rec, re] of cases) {
      const r = await bad(rec);
      assert.equal(r.status, 400, JSON.stringify(rec));
      assert.match(r.body.error, re, JSON.stringify(rec));
    }
    assert.equal((await bad(rule(), { preferPatching: "ja" })).status, 400);
    assert.equal((await bad(rule(), { startsAt: "2020-01-01T00:00:00Z" })).status, 400);
    assert.equal((await call("POST", "/api/rmm/maintenance", { scope: "device", recurrence: rule() })).status, 400, "Gerät fehlt");
    assert.equal((await call("POST", "/api/rmm/maintenance", { scope: "device", deviceId: 99999999, recurrence: rule() })).status, 404);
    assert.equal((await call("POST", "/api/rmm/maintenance", { scope: "location", locationId: 99999999, recurrence: rule() })).status, 404);
    assert.equal((await call("POST", "/api/rmm/maintenance", { scope: "customer", customerId: 99999999, recurrence: rule() })).status, 404);
    assert.equal((await q(`SELECT count(*)::int AS n FROM rmm_maintenance`)).rows[0].n, before, "nach 17 abgelehnten Versuchen steht nichts in der Tabelle");
    // recurrence: null ist ein gewöhnliches Fenster (Dauer nötig).
    assert.match((await call("POST", "/api/rmm/maintenance", { scope: "device", deviceId: dev, recurrence: null })).body.error, /Ende oder Dauer/);
  });

  test("Serie für mehrere Geräte: eine Serie je Gerät, jedes mit seinem Kunden; ein unbekanntes Gerät bricht alles ab", async () => {
    const cid = await customer("Mehrere Routen GmbH");
    const a = await device(cid, "PC-M1");
    const b = await device(cid, "PC-M2");
    const ok = await call("POST", "/api/rmm/maintenance", { deviceIds: [a, b], recurrence: rule({ weekdays: [6] }) });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.created, 2);
    assert.equal(ok.body.series, true);
    const masters = (await q(`SELECT general_device_id, scope FROM rmm_maintenance WHERE id = ANY($1::int[]) ORDER BY general_device_id`, [ok.body.ids])).rows;
    assert.deepEqual(masters.map((m) => [m.general_device_id, m.scope]), [[a, "device"], [b, "device"]]);
    const before = (await q(`SELECT count(*)::int AS n FROM rmm_maintenance`)).rows[0].n;
    assert.equal((await call("POST", "/api/rmm/maintenance", { deviceIds: [a, 99999999], recurrence: rule() })).status, 404);
    assert.equal((await q(`SELECT count(*)::int AS n FROM rmm_maintenance`)).rows[0].n, before, "alles oder nichts");
  });

  test("Einzelfenster mit 'Patches bevorzugt': Feld wird gespeichert und streng geprüft; Audit nennt es", async () => {
    const cid = await customer("Einzel Routen GmbH");
    const dev = await device(cid, "SRV-EINZEL");
    const out = await call("POST", "/api/rmm/maintenance", { scope: "device", deviceId: dev, hours: 2, preferPatching: true, reason: "Treiber" });
    assert.equal(out.status, 200);
    assert.equal(out.body.series, undefined);
    const row = (await q(`SELECT * FROM rmm_maintenance WHERE id = $1`, [out.body.ids[0]])).rows[0];
    assert.equal(row.prefer_patching, true);
    assert.equal(row.series_id, null);
    assert.equal(row.recurrence, null);
    assert.match(audit.filter((e) => e.action === "maintenance-started").pop().detail, /Patches bevorzugt/);
    assert.equal((await call("POST", "/api/rmm/maintenance", { scope: "device", deviceId: dev, hours: 2, preferPatching: "true" })).status, 400);
    const plain = await call("POST", "/api/rmm/maintenance", { scope: "device", deviceId: dev, hours: 1 });
    assert.equal((await q(`SELECT prefer_patching FROM rmm_maintenance WHERE id = $1`, [plain.body.ids[0]])).rows[0].prefer_patching, false);
  });

  test("Liste: Zustandswort aktiv · geplant · Serie · beendet mit Zeichen, Klartext der Serie, Filter nach Gerät und Kunde; Rechte rmm.view", async () => {
    const cid = await customer("Liste Routen GmbH");
    const loc = await location(cid, "Server-Standort");
    const dev = await device(cid, "SRV-LISTE", loc);
    const other = await device(cid, "PC-ANDERS");
    const run = await call("POST", "/api/rmm/maintenance", { scope: "device", deviceId: dev, hours: 2, reason: "läuft" });
    await call("POST", "/api/rmm/maintenance", { scope: "device", deviceId: dev, startsAt: new Date(Date.now() + 3 * 3600000).toISOString(), hours: 1, reason: "kommt" });
    const done = await call("POST", "/api/rmm/maintenance", { scope: "device", deviceId: other, hours: 1, reason: "vorbei" });
    await q(`UPDATE rmm_maintenance SET ended_at = now(), ended_by = 'x' WHERE id = $1`, [done.body.ids[0]]);
    const ser = await call("POST", "/api/rmm/maintenance", { scope: "location", locationId: loc, recurrence: rule({ weekdays: [1, 2, 3, 4, 5], startTime: "22:00", durationMin: 90 }), reason: "Nachtfenster" });
    asked.length = 0;
    const list = await call("GET", `/api/rmm/maintenance?customer_id=${cid}`);
    assert.equal(list.status, 200);
    assert.deepEqual(asked, ["GET /api/rmm/maintenance rmm.view"]);
    const byReason = Object.fromEntries(list.body.items.filter((m) => !m.series_id || m.recurrence).map((m) => [m.reason, m]));
    assert.equal(byReason["läuft"].state.word, "aktiv");
    assert.equal(byReason["läuft"].state.sign, "‖");
    assert.equal(byReason["läuft"].active, true);
    assert.equal(byReason["kommt"].state.word, "geplant");
    assert.equal(byReason["Nachtfenster"].state.word, "Serie");
    assert.equal(byReason["Nachtfenster"].recurrence_text, "wöchentlich Mo–Fr 22:00–23:30 (1 h 30 min)");
    assert.equal(byReason["Nachtfenster"].id, ser.body.ids[0]);
    assert.equal(byReason["vorbei"], undefined, "beendete stehen nur mit alle=1 da");
    for (const m of list.body.items) assert.ok(m.state && m.state.word && m.state.sign, "jede Zeile hat Zustand mit Wort und Zeichen");
    // Termine der Serie: geplant (oder aktiv), mit Verweis auf die Serie.
    const instances = list.body.items.filter((m) => m.series_id && !m.recurrence);
    assert.ok(instances.length >= 1);
    assert.ok(instances.every((m) => ["geplant", "aktiv"].includes(m.state.word)));
    assert.ok(instances.every((m) => m.series_master_id === ser.body.ids[0]), "Termin kennt die Serienzeile (für Aktionen und Verlinkung)");
    // Mit alle=1 auch das Beendete.
    const all = await call("GET", `/api/rmm/maintenance?customer_id=${cid}&all=1`);
    assert.equal(all.body.items.find((m) => m.reason === "vorbei").state.word, "beendet");
    // Nach Gerät: das Gerät in der Serie (Standort) sieht Serie + seine Fenster, nicht das fremde Gerät.
    const forDev = await call("GET", `/api/rmm/maintenance?device_id=${dev}`);
    assert.ok(forDev.body.items.some((m) => m.recurrence), "Serie des Standorts gilt für das Gerät");
    assert.ok(forDev.body.items.some((m) => m.reason === "läuft"));
    const forOther = await call("GET", `/api/rmm/maintenance?device_id=${other}`);
    assert.equal(forOther.body.items.length, 0, "PC-ANDERS steht in keinem Standort; sein einziges Fenster ist beendet");
    assert.equal(forOther.body.items.some((m) => m.recurrence), false);
    void run;
  });

  test("Liste: Serie mit abgelaufenem Enddatum zeigt sich nur mit alle=1 (als beendet); Kunde im Papierkorb verschwindet", async () => {
    const cid = await customer("Alt Routen GmbH");
    const made = await call("POST", "/api/rmm/maintenance", { scope: "customer", customerId: cid, recurrence: rule({ until: new Date(Date.now() + 86400000).toISOString().slice(0, 10) }), reason: "bis morgen" });
    // Enddatum nachträglich in die Vergangenheit rücken (so wie ein Kalendertag später).
    await q(`UPDATE rmm_maintenance SET recurrence = jsonb_set(recurrence, '{until}', '"2020-01-01"') WHERE id = $1`, [made.body.ids[0]]);
    const def = await call("GET", `/api/rmm/maintenance?customer_id=${cid}`);
    assert.equal(def.body.items.some((m) => m.id === made.body.ids[0]), false, "abgelaufene Serie fehlt in der Vorgabeliste");
    const all = await call("GET", `/api/rmm/maintenance?customer_id=${cid}&all=1`);
    assert.equal(all.body.items.find((m) => m.id === made.body.ids[0]).state.word, "beendet");
    const live = await call("POST", "/api/rmm/maintenance", { scope: "customer", customerId: cid, recurrence: rule(), reason: "lebt" });
    assert.ok((await call("GET", `/api/rmm/maintenance?customer_id=${cid}`)).body.items.some((m) => m.id === live.body.ids[0]));
    await q(`UPDATE customers SET deleted_at = now() WHERE id = $1`, [cid]);
    assert.equal((await call("GET", `/api/rmm/maintenance?customer_id=${cid}&all=1`)).body.items.length, 0, "Kunde im Papierkorb");
    await q(`UPDATE customers SET deleted_at = NULL WHERE id = $1`, [cid]);
  });

  test("Serie beenden (POST …/end): Serie endet, künftige Termine verschwinden; ein einzelner Termin lässt sich weiter einzeln beenden", async () => {
    const cid = await customer("Ende Routen GmbH");
    const dev = await device(cid, "SRV-ENDE");
    const ser = await call("POST", "/api/rmm/maintenance", { scope: "device", deviceId: dev, recurrence: rule({ weekdays: [1, 2, 3, 4, 5, 6, 7], startTime: "02:00", durationMin: 60 }) });
    const seriesId = (await q(`SELECT series_id FROM rmm_maintenance WHERE id = $1`, [ser.body.ids[0]])).rows[0].series_id;
    const first = (await q(`SELECT id FROM rmm_maintenance WHERE series_id = $1 AND recurrence IS NULL ORDER BY starts_at LIMIT 1`, [seriesId])).rows[0].id;
    // Ein einzelner künftiger Termin: einzeln beenden wie bisher (409 beim zweiten Mal).
    const one = await call("POST", `/api/rmm/maintenance/${first}/end`);
    assert.equal(one.status, 200);
    assert.equal((await call("POST", `/api/rmm/maintenance/${first}/end`)).status, 409);
    asked.length = 0;
    const end = await call("POST", `/api/rmm/maintenance/${ser.body.ids[0]}/end`);
    assert.equal(end.status, 200, JSON.stringify(end.body));
    assert.ok(asked.includes(`POST /api/rmm/maintenance/:id/end rmm.alerts.ack`));
    assert.ok(end.body.ended_at);
    const left = (await q(`SELECT count(*)::int AS n FROM rmm_maintenance WHERE series_id = $1 AND recurrence IS NULL AND ended_at IS NULL AND starts_at > now()`, [seriesId])).rows[0].n;
    assert.equal(left, 0, "keine künftigen Termine mehr");
    const a = audit.filter((e) => e.action === "maintenance-series-ended").pop();
    assert.ok(a);
    assert.match(a.detail, /Serie beendet/);
    assert.equal(a.deviceId, dev);
    assert.equal((await call("POST", `/api/rmm/maintenance/${ser.body.ids[0]}/end`)).status, 409, "zweimal beenden");
    const list = await call("GET", `/api/rmm/maintenance?device_id=${dev}`);
    assert.equal(list.body.items.some((m) => m.recurrence), false, "beendete Serie nicht mehr in der Vorgabeliste");
    assert.equal((await call("GET", `/api/rmm/maintenance?device_id=${dev}&all=1`)).body.items.find((m) => m.recurrence).state.word, "beendet");
  });

  test("Serie ändern (PATCH): Enddatum, 'Patches bevorzugt', Grund — mit Prüfung, Audit und Recht; nur Serien", async () => {
    const cid = await customer("Ändern Routen GmbH");
    const dev = await device(cid, "SRV-AENDERN");
    const ser = await call("POST", "/api/rmm/maintenance", { scope: "device", deviceId: dev, recurrence: rule({ weekdays: [1, 2, 3, 4, 5, 6, 7], durationMin: 60 }), reason: "alt" });
    const id = ser.body.ids[0];
    const seriesId = (await q(`SELECT series_id FROM rmm_maintenance WHERE id = $1`, [id])).rows[0].series_id;
    asked.length = 0;
    const until = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10);
    const ok = await call("PATCH", `/api/rmm/maintenance/${id}`, { until, preferPatching: true, reason: "neu" });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.ok(asked.includes("PATCH /api/rmm/maintenance/:id rmm.alerts.ack"));
    assert.equal(ok.body.recurrence.until, until);
    assert.equal(ok.body.prefer_patching, true);
    assert.equal(ok.body.reason, "neu");
    assert.ok(ok.body.removed >= 0);
    const inst = (await q(`SELECT * FROM rmm_maintenance WHERE series_id = $1 AND recurrence IS NULL`, [seriesId])).rows;
    assert.ok(inst.every((r) => r.prefer_patching && r.reason === "neu"));
    const a = audit.filter((e) => e.action === "maintenance-series-updated").pop();
    assert.ok(a);
    assert.match(a.detail, /bis \d{2}\.\d{2}\.\d{4}/);
    assert.match(a.detail, /Patches bevorzugt/);
    // Enddatum leeren
    const cleared = await call("PATCH", `/api/rmm/maintenance/${id}`, { until: null });
    assert.equal(cleared.status, 200);
    assert.equal(cleared.body.recurrence.until, null);
    // Prüfungen
    assert.equal((await call("PATCH", `/api/rmm/maintenance/${id}`, { until: "2020-01-01" })).status, 400);
    assert.equal((await call("PATCH", `/api/rmm/maintenance/${id}`, { until: "kaputt" })).status, 400);
    assert.equal((await call("PATCH", `/api/rmm/maintenance/${id}`, { preferPatching: "ja" })).status, 400);
    assert.equal((await call("PATCH", `/api/rmm/maintenance/${id}`, {})).status, 400);
    assert.equal((await call("PATCH", `/api/rmm/maintenance/${id}`, { durationMin: 30 })).status, 400, "Rhythmus ändern geht nicht: neue Serie anlegen");
    assert.equal((await call("PATCH", "/api/rmm/maintenance/99999999", { reason: "x" })).status, 404);
    const single = await call("POST", "/api/rmm/maintenance", { scope: "device", deviceId: dev, hours: 1 });
    assert.equal((await call("PATCH", `/api/rmm/maintenance/${single.body.ids[0]}`, { reason: "x" })).status, 409, "ein Einzelfenster ist keine Serie");
    // Recht
    denied = "rmm.alerts.ack";
    try {
      assert.equal((await call("PATCH", `/api/rmm/maintenance/${id}`, { reason: "nein" })).status, 403);
      assert.equal((await call("DELETE", `/api/rmm/maintenance/${id}`)).status, 403);
      assert.equal((await call("POST", `/api/rmm/maintenance/${id}/end`)).status, 403);
      assert.equal((await call("POST", "/api/rmm/maintenance", { scope: "device", deviceId: dev, recurrence: rule() })).status, 403);
    } finally { denied = null; }
    assert.equal((await q(`SELECT reason FROM rmm_maintenance WHERE id = $1`, [id])).rows[0].reason, "neu", "abgelehnte Anfragen ändern nichts");
  });

  test("Serie löschen (DELETE): Serienzeile und künftige Termine gehen, laufender Termin bleibt; nur Serien", async () => {
    const cid = await customer("Löschen Routen GmbH");
    const dev = await device(cid, "SRV-LOESCH");
    const now = Date.now();
    // Serie, deren Termin gerade läuft (Beginn vor 20 Minuten, 3 Stunden), und weitere an den Folgetagen.
    const berlin = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Berlin", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(new Date(now - 20 * 60000));
    const hh = berlin.find((p) => p.type === "hour").value.replace("24", "00");
    const mm = berlin.find((p) => p.type === "minute").value;
    const ser = await call("POST", "/api/rmm/maintenance", { scope: "device", deviceId: dev, recurrence: rule({ weekdays: [1, 2, 3, 4, 5, 6, 7], startTime: `${hh}:${mm}`, durationMin: 180 }) });
    assert.equal(ser.status, 200, JSON.stringify(ser.body));
    const seriesId = (await q(`SELECT series_id FROM rmm_maintenance WHERE id = $1`, [ser.body.ids[0]])).rows[0].series_id;
    // Die Serie beginnt „jetzt“ — der Termin von vor 20 Minuten gehört nicht dazu. Einen laufenden von Hand einfügen:
    await q(`INSERT INTO rmm_maintenance (scope, customer_id, general_device_id, starts_at, ends_at, series_id) VALUES ('device', $1, $2, now() - interval '20 minutes', now() + interval '160 minutes', $3)`, [cid, dev, seriesId]);
    asked.length = 0;
    const del = await call("DELETE", `/api/rmm/maintenance/${ser.body.ids[0]}`);
    assert.equal(del.status, 200, JSON.stringify(del.body));
    assert.ok(asked.includes("DELETE /api/rmm/maintenance/:id rmm.alerts.ack"));
    assert.ok(del.body.removed >= 1);
    assert.equal((await q(`SELECT 1 FROM rmm_maintenance WHERE id = $1`, [ser.body.ids[0]])).rows.length, 0);
    const left = (await q(`SELECT starts_at FROM rmm_maintenance WHERE series_id = $1`, [seriesId])).rows;
    assert.equal(left.length, 1, "nur der laufende Termin bleibt");
    assert.ok(new Date(left[0].starts_at) < new Date());
    const a = audit.filter((e) => e.action === "maintenance-series-deleted").pop();
    assert.ok(a);
    assert.match(a.detail, /Serie gelöscht/);
    assert.equal((await call("DELETE", `/api/rmm/maintenance/${ser.body.ids[0]}`)).status, 404);
    const single = await call("POST", "/api/rmm/maintenance", { scope: "device", deviceId: dev, hours: 1 });
    assert.equal((await call("DELETE", `/api/rmm/maintenance/${single.body.ids[0]}`)).status, 409, "ein Einzelfenster wird beendet, nicht gelöscht");
    assert.equal((await call("DELETE", "/api/rmm/maintenance/abc")).status, 404);
  });

  test("RMM-Verwaltung zählt aktive Fenster ohne Serienzeilen und nennt die Serien extra", async () => {
    const { summary } = require("./rmm/rmm-admin-routes");
    const cid = await customer("Zähler GmbH");
    const dev = await device(cid, "SRV-ZAEHLER");
    assert.deepEqual([(await summary(db.pool, cid)).maintenanceActive, (await summary(db.pool, cid)).maintenanceSeries], [0, 0]);
    // Eine Serie, deren Buchführung (Zeitraum der ersten Dauer) gerade „läuft“, zählt nicht als aktives Fenster.
    const berlin = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Berlin", weekday: "short" }).format(new Date(Date.now() + 3 * 86400000));
    const wd = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].indexOf(berlin) + 1;
    const ser = await call("POST", "/api/rmm/maintenance", { scope: "device", deviceId: dev, recurrence: rule({ weekdays: [wd], durationMin: 600 }) });
    assert.equal(ser.status, 200);
    let s = await summary(db.pool, cid);
    assert.equal(s.maintenanceActive, 0, "die Serienzeile ist kein Fenster");
    assert.equal(s.maintenanceSeries, 1);
    await call("POST", "/api/rmm/maintenance", { scope: "device", deviceId: dev, hours: 2 });
    s = await summary(db.pool, cid);
    assert.equal(s.maintenanceActive, 1);
    assert.equal(s.maintenanceSeries, 1);
    await call("POST", `/api/rmm/maintenance/${ser.body.ids[0]}/end`);
    assert.equal((await summary(db.pool, cid)).maintenanceSeries, 0, "beendete Serie zählt nicht");
    assert.equal((await summary(db.pool, null)).maintenanceActive >= 1, true, "ohne Kunde: alle");
  });

  test("Das Fenster-Gerät-Join der Liste kennt Serien nur über recurrence — Zustandswort-Schlüssel stimmen mit lib/maintenance überein", async () => {
    const cid = await customer("Wörter Routen GmbH");
    const ser = await call("POST", "/api/rmm/maintenance", { scope: "customer", customerId: cid, recurrence: rule() });
    const list = await call("GET", `/api/rmm/maintenance?customer_id=${cid}`);
    const m = list.body.items.find((x) => x.id === ser.body.ids[0]);
    assert.deepEqual(m.state, { ...maintenance.STATES.series });
    assert.equal(list.body.maxDays, maintenance.MAX_DAYS);
    assert.deepEqual(list.body.scopes, maintenance.SCOPE_LABELS);
  });

  // Nachbesserung Welle G (Review-Rest): jede Serie legt ihre Termine der nächsten Tage als eigene Zeilen an; viele Serien füllten die
  // 200 Plätze der Liste, bevor ein später geplantes Einzelfenster drankam. Einzelfenster gehen jetzt vor, und die Kappung ist sichtbar.
  test("Liste: viele Serientermine verdrängen kein Einzelfenster; Kappung steht in der Antwort (total, truncated)", async () => {
    const cid = await customer("Viele Serien GmbH");
    const dev = await device(cid, "SRV-VIELE");
    const made = await call("POST", "/api/rmm/maintenance", { scope: "device", deviceId: dev, recurrence: rule({ weekdays: [1, 2, 3, 4, 5, 6, 7], durationMin: 60 }) });
    assert.equal(made.status, 200, JSON.stringify(made.body));
    const master = (await q(`SELECT * FROM rmm_maintenance WHERE id = $1`, [made.body.ids[0]])).rows[0];
    // 230 weitere Termine dieser Serie (frühere Startzeiten als die Einzelfenster unten)
    await q(
      `INSERT INTO rmm_maintenance (scope, customer_id, general_device_id, starts_at, ends_at, reason, created_by, series_id)
       SELECT 'device', $1, $2, now() + interval '2 hours' + (g * interval '20 minutes'), now() + interval '2 hours' + (g * interval '20 minutes') + interval '5 minutes', '', 'tester', $3
         FROM generate_series(1, 230) AS g`, [cid, dev, master.series_id]);
    const adhoc = [];
    for (const days of [20, 21, 22]) {
      const startsAt = new Date(Date.now() + days * 86400000).toISOString();
      const r = await call("POST", "/api/rmm/maintenance", { scope: "device", deviceId: dev, startsAt, hours: 2, reason: `Einzel ${days}` });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      adhoc.push(r.body.ids[0]);
    }
    const list = await call("GET", `/api/rmm/maintenance?customer_id=${cid}`);
    assert.equal(list.status, 200);
    const ids = list.body.items.map((m) => m.id);
    for (const id of adhoc) assert.ok(ids.includes(id), `Einzelfenster ${id} fehlt in der Liste`);
    assert.equal(list.body.items.length, 200, "gekappt auf 200");
    assert.ok(list.body.total > 230 && list.body.truncated === true, `total ${list.body.total}`);
    assert.equal(list.body.items.some((m) => "total_count" in m), false, "interne Spalte bleibt draußen");
    // Reihenfolge: Serie (Serienzeile) vor den Einzelfenstern, die vor den Serienterminen
    const pos = (id) => ids.indexOf(id);
    assert.ok(pos(master.id) >= 0 && pos(master.id) < Math.min(...adhoc.map(pos)), "die Serienzeile steht vor den Einzelfenstern");
    const firstInstance = list.body.items.findIndex((m) => m.series_id && !m.recurrence);
    assert.ok(firstInstance > Math.max(...adhoc.map(pos)), "alle Einzelfenster vor dem ersten Serientermin");
    // Ohne Kappung: kein Hinweis
    const other = await customer("Wenige GmbH");
    const small = await call("GET", `/api/rmm/maintenance?customer_id=${other}`);
    assert.equal(small.body.truncated, false);
    assert.equal(small.body.total, 0);
    assert.deepEqual(small.body.items, []);
  });

  // Review Welle G (Rest): Einzelfenster standen nur vor den Serienterminen, aber hinter allen Serienzeilen und laufenden Fenstern. Eine
  // Serie für viele Geräte auf einmal legt je Gerät eine Serienzeile an (bis 1000), und zur selben Stunde laufen deren Termine alle – beides
  // füllte die 200 Plätze, bevor ein geplantes Einzelfenster drankam. Jetzt behält die Kappung zuerst jedes laufende oder geplante
  // Einzelfenster; die Anzeigereihenfolge bleibt.
  test("Liste: viele Serienzeilen und laufende Serientermine verdrängen kein Einzelfenster; Anzeige wie bisher", async () => {
    const cid = await customer("Massenserie GmbH");
    const dev = await device(cid, "SRV-MASSE");
    const made = await call("POST", "/api/rmm/maintenance", { scope: "device", deviceId: dev, recurrence: rule({ weekdays: [1, 2, 3, 4, 5, 6, 7], durationMin: 60 }) });
    assert.equal(made.status, 200, JSON.stringify(made.body));
    const master = (await q(`SELECT * FROM rmm_maintenance WHERE id = $1`, [made.body.ids[0]])).rows[0];
    // 210 weitere Serienzeilen (wie „Wartungsserie für viele Geräte“) und 150 gerade laufende Termine der ersten Serie.
    await q(
      `INSERT INTO rmm_maintenance (scope, customer_id, general_device_id, starts_at, ends_at, reason, created_by, series_id, recurrence)
       SELECT 'device', $1, $2, $3, $4, '', 'tester', gen_random_uuid(), $5::jsonb FROM generate_series(1, 210)`,
      [cid, dev, master.starts_at, master.ends_at, JSON.stringify(master.recurrence)]);
    const runningInstances = (from, to) => q(
      `INSERT INTO rmm_maintenance (scope, customer_id, general_device_id, starts_at, ends_at, reason, created_by, series_id)
       SELECT 'device', $1, $2, now() - interval '30 minutes' - (g * interval '1 second'), now() + interval '30 minutes', '', 'tester', $3
         FROM generate_series($4::int, $5::int) AS g`, [cid, dev, master.series_id, from, to]);
    await runningInstances(1, 150);
    const singles = [];
    for (const days of [20, 21]) {
      const r = await call("POST", "/api/rmm/maintenance", { scope: "device", deviceId: dev, startsAt: new Date(Date.now() + days * 86400000).toISOString(), hours: 2, reason: `Einzel ${days}` });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      singles.push(r.body.ids[0]);
    }
    const running = await call("POST", "/api/rmm/maintenance", { scope: "device", deviceId: dev, hours: 1, reason: "läuft jetzt" });
    assert.equal(running.status, 200, JSON.stringify(running.body));
    const kept = [...singles, running.body.ids[0]];
    const list = await call("GET", `/api/rmm/maintenance?customer_id=${cid}`);
    assert.equal(list.status, 200);
    const ids = list.body.items.map((m) => m.id);
    for (const id of kept) assert.ok(ids.includes(id), `Einzelfenster ${id} fehlt in der Liste`);
    assert.equal(list.body.items.length, 200, "gekappt auf 200");
    // Alle Zeilen des Kunden sind laufend oder geplant (dazu die Termine, die die erste Serie selbst angelegt hat).
    const all = (await q(`SELECT count(*)::int AS n FROM rmm_maintenance WHERE customer_id = $1`, [cid])).rows[0].n;
    assert.ok(all >= 1 + 210 + 150 + 3);
    assert.equal(list.body.total, all);
    assert.equal(list.body.truncated, true);
    assert.equal(list.body.items.some((m) => "keep_rank" in m || "total_count" in m), false, "interne Spalten bleiben draußen");
    // Gekürzt wurden Serienzeilen (nach allen laufenden Terminen), nicht die Einzelfenster.
    const seriesRows = list.body.items.filter((m) => m.recurrence).length;
    assert.ok(seriesRows > 0 && seriesRows < 211, `Serienzeilen in der Liste: ${seriesRows}`);
    assert.equal(list.body.items.filter((m) => m.active).length, 200 - seriesRows - singles.length, "alle laufenden Fenster sind da");
    // Anzeige wie bisher: Laufendes zuerst, dann Serienzeilen, dann die geplanten Einzelfenster.
    const pos = (id) => ids.indexOf(id);
    const lastActive = list.body.items.map((m) => m.active).lastIndexOf(true);
    const firstSeries = list.body.items.findIndex((m) => m.recurrence);
    assert.ok(pos(running.body.ids[0]) <= lastActive && lastActive < firstSeries, "laufende Fenster oben");
    assert.ok(singles.every((id) => pos(id) > firstSeries), "geplante Einzelfenster nach den Serienzeilen");

    // Zur selben Stunde laufen mehr Termine, als die Liste fasst: die Einzelfenster bleiben trotzdem.
    await runningInstances(151, 260);
    const full = await call("GET", `/api/rmm/maintenance?customer_id=${cid}`);
    const fullIds = full.body.items.map((m) => m.id);
    for (const id of kept) assert.ok(fullIds.includes(id), `Einzelfenster ${id} fehlt, wenn viele Termine laufen`);
    assert.equal(full.body.items.length, 200);
    assert.ok(full.body.items.every((m) => m.active || singles.includes(m.id)), "sonst nur laufende Fenster");
  });
}
