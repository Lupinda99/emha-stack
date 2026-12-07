// Vertiefte Gerätesuche und Hardwarealter gegen eine Wegwerf-Datenbank (Paket rl-suche-bericht,
// Migration 073). Läuft nur mit TEST_DB=1 (ci.sh mountet die Datei und listet sie), sonst übersprungen.
//
// Geprüft wird, was gegen Attrappen nicht prüfbar ist: Migration 073 (Spalte, Indizes, mehrfach
// ausführbar), das echte SQL der Kundenliste, der Liste über alle Kunden und der Palette-Zusatztreffer
// (jede Trefferart, Kundenbindung, Rechte, Wildcards), die Altersfilter und der Monatsbericht.
"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb, applyMigration } = require("./test-db");

if (!enabled) {
  test("Gerätesuche und Hardwarealter (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  const queries = require("./lib/device-search-queries");
  const deviceFile = require("./device-file-routes");
  const hardwareAge = require("./lib/hardware-age");
  const routes = require("./rmm/rmm-monthly-report-routes");
  const age = require("./public/device-age.js");

  let db;
  const ids = {};
  const q = (sql, params) => db.pool.query(sql, params);
  let seq = 0;
  const yearsAgo = (n, extraDays = 0) => {
    const [y, m, d] = age.berlinToday().split("-").map(Number);
    return new Date(Date.UTC(y - n, m - 1, d - extraDays)).toISOString().slice(0, 10);
  };

  async function device(cid, name, extra = {}) {
    const cols = { customer_id: cid, name, mac_adresse: "", serial: "", anschaffungsdatum: "", warranty_until: "", ip_adresse: "", ...extra };
    const keys = Object.keys(cols);
    const { rows } = await q(`INSERT INTO general_devices (${keys.join(", ")}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`, keys.map((k) => cols[k]));
    return rows[0].id;
  }
  async function tag(cid, deviceId, name) {
    const t = (await q(`INSERT INTO tags (customer_id, name) VALUES ($1, $2) ON CONFLICT (customer_id, lower(name)) DO UPDATE SET name = tags.name RETURNING id`, [cid, name])).rows[0].id;
    await q(`INSERT INTO tag_assignments (tag_id, entity_type, entity_id) VALUES ($1, 'general_device', $2)`, [t, deviceId]);
  }
  async function agent(cid, gid, hostname) {
    seq += 1;
    await q(`INSERT INTO rmm_agents (customer_id, general_device_id, hostname, credential_hash, status, last_seen_at) VALUES ($1, $2, $3, $4, 'active', now())`, [cid, gid, hostname, `ds-hash-${seq}`]);
  }
  const metric = (gid, user, at) => q(`INSERT INTO rmm_device_metrics (general_device_id, collected_at, logged_on_user) VALUES ($1, $2, $3)`, [gid, at, user]);
  const names = (res) => res.items.map((i) => i.name);
  const reasonOf = (res, name) => res.items.find((i) => i.name === name).match_reason;

  before(async () => {
    db = await freshDb();
    ids.A = (await q(`INSERT INTO customers (name) VALUES ('Musterbau GmbH') RETURNING id`)).rows[0].id;
    ids.B = (await q(`INSERT INTO customers (name) VALUES ('Fremd AG') RETURNING id`)).rows[0].id;
    ids.papier = (await q(`INSERT INTO customers (name, deleted_at) VALUES ('Papierkorb GmbH', now()) RETURNING id`)).rows[0].id;
    ids.name = await device(ids.A, "PC-EMPFANG", { ip_adresse: "10.0.0.5" });
    ids.mac = await device(ids.A, "NB-VERTRIEB", { mac_adresse: "AA:BB:CC:DD:EE:01, 00:1A:2B:3C:4D:5E" });
    ids.serial = await device(ids.A, "SRV-DATEI", { serial: "SN-4711-XYZ" });
    ids.tag = await device(ids.A, "PC-LAGER");
    await tag(ids.A, ids.tag, "Kasse");
    ids.host = await device(ids.A, "Arbeitsplatz 7");
    await agent(ids.A, ids.host, "DESKTOP-ZX81");
    ids.user = await device(ids.A, "PC-BUCHHALTUNG");
    await metric(ids.user, "FIRMA\\anna.mueller", "2026-09-01T08:00:00Z");
    await metric(ids.user, "FIRMA\\berta.schmidt", "2026-09-02T08:00:00Z"); // neuester Wert gilt
    ids.wild = await device(ids.A, "Lager 100%_Rest");
    // Fremder Kunde: gleiche Merkmale, darf nie in der Liste von A landen.
    ids.bMac = await device(ids.B, "NB-FREMD", { mac_adresse: "AA:BB:CC:DD:EE:01", serial: "SN-4711-XYZ" });
    await tag(ids.B, ids.bMac, "Kasse");
    ids.bPapier = await device(ids.papier, "PC-PAPIERKORB", { mac_adresse: "AA:BB:CC:DD:EE:01" });
  });
  after(async () => { await db.drop(); });

  test("Migration 073: Spalte mit Vorgabe '', Indizes vorhanden, mehrfach ausführbar", async () => {
    const col = (await q(`SELECT data_type, is_nullable, column_default FROM information_schema.columns WHERE table_name = 'general_devices' AND column_name = 'anschaffungsdatum'`)).rows[0];
    assert.equal(col.data_type, "text");
    assert.equal(col.is_nullable, "NO");
    assert.match(col.column_default, /''/);
    const idx = (await q(`SELECT indexname FROM pg_indexes WHERE indexname IN ('idx_general_devices_anschaffung', 'idx_gd_mac_norm', 'idx_tag_assignments_tag', 'idx_rmm_agents_gd_hostname')`)).rows;
    assert.equal(idx.length, 4);
    await applyMigration(db.pool, "073");
    await applyMigration(db.pool, "073");
    assert.equal((await q(`SELECT anschaffungsdatum FROM general_devices WHERE id = $1`, [ids.name])).rows[0].anschaffungsdatum, "");
  });

  test("Kundenliste: Name/IP wie bisher ohne Hinweis", async () => {
    const r = await queries.devicesOverview(db.pool, ids.A, { q: "empfang", rmm: true });
    assert.deepEqual(names(r), ["PC-EMPFANG"]);
    assert.equal(reasonOf(r, "PC-EMPFANG"), null);
    assert.deepEqual(names(await queries.devicesOverview(db.pool, ids.A, { q: "10.0.0.5", rmm: false })), ["PC-EMPFANG"]);
    assert.equal((await queries.devicesOverview(db.pool, ids.A, {})).total, 7, "ohne Suche alle Geräte des Kunden");
  });

  test("Kundenliste: MAC in jeder Schreibweise, auch die zweite Adresse, Hinweis „MAC“", async () => {
    for (const term of ["aa:bb:cc", "AA-BB-CC", "aabbcc", "aabb.ccdd", "001a2b3c4d5e", "1A:2B"]) {
      const r = await queries.devicesOverview(db.pool, ids.A, { q: term, rmm: false });
      assert.deepEqual(names(r), ["NB-VERTRIEB"], term);
      assert.equal(reasonOf(r, "NB-VERTRIEB"), "MAC", term);
    }
    // Über die Grenze zweier Adressen („…EE:01, 00:1A…“) trifft nichts.
    assert.deepEqual(names(await queries.devicesOverview(db.pool, ids.A, { q: "ee01001a", rmm: false })), []);
  });

  test("Kundenliste: Seriennummer, Tag, Hostname, Benutzer — je mit Hinweis", async () => {
    const serial = await queries.devicesOverview(db.pool, ids.A, { q: "4711", rmm: false });
    assert.deepEqual(names(serial), ["SRV-DATEI"]);
    assert.equal(reasonOf(serial, "SRV-DATEI"), "Seriennummer");
    const t = await queries.devicesOverview(db.pool, ids.A, { q: "kasse", rmm: false });
    assert.deepEqual(names(t), ["PC-LAGER"], "Tag trifft, der Tag des fremden Kunden nicht");
    assert.equal(reasonOf(t, "PC-LAGER"), "Tag");
    const host = await queries.devicesOverview(db.pool, ids.A, { q: "zx81", rmm: true });
    assert.deepEqual(names(host), ["Arbeitsplatz 7"]);
    assert.equal(reasonOf(host, "Arbeitsplatz 7"), "Hostname");
    const user = await queries.devicesOverview(db.pool, ids.A, { q: "berta", rmm: true });
    assert.deepEqual(names(user), ["PC-BUCHHALTUNG"]);
    assert.equal(reasonOf(user, "PC-BUCHHALTUNG"), "Benutzer");
  });

  test("Kundenliste: nur der letzte Messwert zählt für den Benutzer", async () => {
    assert.deepEqual(names(await queries.devicesOverview(db.pool, ids.A, { q: "anna.mueller", rmm: true })), []);
  });

  test("Kundenliste: Benutzer und Hostname nur mit rmm.view, Benutzer erst ab drei Zeichen", async () => {
    assert.deepEqual(names(await queries.devicesOverview(db.pool, ids.A, { q: "berta", rmm: false })), [], "ohne Recht kein Benutzertreffer");
    assert.deepEqual(names(await queries.devicesOverview(db.pool, ids.A, { q: "zx81", rmm: false })), [], "ohne Recht kein Hostnametreffer");
    assert.deepEqual(names(await queries.devicesOverview(db.pool, ids.A, { q: "hm", rmm: true })), [], "zwei Zeichen suchen den Benutzer nicht");
    assert.deepEqual(names(await queries.devicesOverview(db.pool, ids.A, { q: "hmi", rmm: true })), ["PC-BUCHHALTUNG"]);
  });

  // Review Welle I (niedrig): ohne rmm.view zeigte die Liste in „Verbindung“ weiter den letzten Lauf des Collectors (last_seen_at,
  // last_source = Collector) – beides schreibt nur der Agent. Ebenso Alarmzahl und Agent: RMM-Angaben, ohne das Recht leer.
  test("Kundenliste: ohne rmm.view weder Collector-Zeit noch -Herkunft, Alarmzahl oder Agent; die Dokumentation bleibt", async () => {
    await q(`UPDATE general_devices SET last_seen_at = now(), last_source = 'Collector' WHERE id = $1`, [ids.host]);
    const withRmm = (await queries.devicesOverview(db.pool, ids.A, { q: "Arbeitsplatz 7", rmm: true })).items[0];
    assert.equal(withRmm.last_source, "Collector");
    assert.ok(withRmm.last_seen_at instanceof Date);
    assert.equal(withRmm.open_alerts, 0);
    assert.equal(typeof withRmm.agent_id, "number");
    const without = (await queries.devicesOverview(db.pool, ids.A, { q: "Arbeitsplatz 7", rmm: false })).items[0];
    assert.equal(without.name, "Arbeitsplatz 7");
    assert.equal(without.last_seen_at, null);
    assert.equal(without.last_source, "");
    assert.equal(without.open_alerts, null);
    assert.equal(without.agent_id, null);
    assert.equal(without.mesh_unsynced, false);
    // Ohne Suchbegriff ebenso, für jede Zeile.
    const all = await queries.devicesOverview(db.pool, ids.A, { rmm: false });
    assert.ok(all.items.every((r) => r.last_seen_at === null && r.last_source === "" && r.open_alerts === null && r.agent_id === null));
  });

  test("Kundenliste: % und _ sind Text, Kundenbindung bleibt", async () => {
    assert.deepEqual(names(await queries.devicesOverview(db.pool, ids.A, { q: "%", rmm: true })), ["Lager 100%_Rest"]);
    assert.deepEqual(names(await queries.devicesOverview(db.pool, ids.A, { q: "0%_R", rmm: true })), ["Lager 100%_Rest"]);
    assert.deepEqual(names(await queries.devicesOverview(db.pool, ids.A, { q: "_", rmm: true })), ["Lager 100%_Rest"]);
    // Gleiche MAC/Seriennummer/Tag beim fremden Kunden: nur dessen Liste zeigt sie.
    const b = await queries.devicesOverview(db.pool, ids.B, { q: "aabbcc", rmm: true });
    assert.deepEqual(names(b), ["NB-FREMD"]);
    assert.deepEqual(names(await queries.devicesOverview(db.pool, ids.B, { q: "4711", rmm: true })), ["NB-FREMD"]);
  });

  test("Alle Geräte: dieselben Trefferarten, Hinweis je Zeile, Papierkorb-Kunden nie", async () => {
    const all = (term, rmm) => deviceFile.queryDeviceFileItemsAllCustomers(db.pool, { q: term, rmm, pageSize: 50 });
    const mac = await all("AA-BB-CC-DD-EE-01", true);
    assert.deepEqual(mac.items.map((i) => i.name).sort(), ["NB-FREMD", "NB-VERTRIEB"], "beide Kunden, nicht der im Papierkorb");
    assert.ok(mac.items.every((i) => i.matchReason === "MAC"));
    const ser = await all("sn-4711", false);
    assert.deepEqual(ser.items.map((i) => i.name).sort(), ["NB-FREMD", "SRV-DATEI"]);
    assert.ok(ser.items.every((i) => i.matchReason === "Seriennummer"));
    const user = await all("berta", true);
    assert.deepEqual(user.items.map((i) => i.name), ["PC-BUCHHALTUNG"]);
    assert.equal(user.items[0].matchReason, "Benutzer");
    assert.equal((await all("berta", false)).items.length, 0, "ohne rmm.view kein Benutzer");
    assert.equal((await all("kasse", false)).items.length, 2, "Tags beider Kunden");
    const direct = await all("MUSTERBAU", false);
    assert.ok(direct.items.length >= 6 && direct.items.every((i) => i.matchReason === null), "Kundenname ist ein direkter Treffer");
    assert.equal((await all("%", true)).items.length, 1, "% ist Text");
  });

  test("Palette: Zusatztreffer mit Kunde, Gerät und Grund; Treffer über Name stehen nicht doppelt (Registry)", async () => {
    const hits = await queries.extraDeviceHits(db.pool, "aabbccdd", { rmm: true, serial: true });
    assert.deepEqual(hits.map((h) => [h.name, h.customer_name, h.match_reason]).sort(), [["NB-FREMD", "Fremd AG", "MAC"], ["NB-VERTRIEB", "Musterbau GmbH", "MAC"]]);
    const user = await queries.extraDeviceHits(db.pool, "berta", { rmm: true, serial: true });
    assert.deepEqual(user.map((h) => h.name), ["PC-BUCHHALTUNG"]);
    assert.deepEqual(await queries.extraDeviceHits(db.pool, "berta", { rmm: false, serial: false }), [], "ohne Recht nichts");
    assert.deepEqual(await queries.extraDeviceHits(db.pool, "4711", { rmm: false, serial: false }), [], "Seriennummer nur mit Recht");
    assert.equal((await queries.extraDeviceHits(db.pool, "4711", { rmm: true, serial: true })).length, 2);
    assert.deepEqual(await queries.extraDeviceHits(db.pool, "   ", { rmm: true, serial: true }), [], "leerer Begriff ist keine Suche");
    assert.deepEqual(await queries.extraDeviceHits(db.pool, "empfang", { rmm: true, serial: true }), [], "nur Zusatztreffer, Name steht in der Registry-Suche");
  });

  test("Altersfilter: strikt älter als fünf Jahre, Freitext und Zukunft zählen nicht, Berliner Tag", async () => {
    ids.alt = await device(ids.A, "ALT-1", { anschaffungsdatum: yearsAgo(5, 1), warranty_until: yearsAgo(2) });
    ids.grenze = await device(ids.A, "ALT-GENAU-5", { anschaffungsdatum: yearsAgo(5) });
    ids.jung = await device(ids.A, "JUNG-2", { anschaffungsdatum: yearsAgo(2) });
    ids.frei = await device(ids.A, "FREITEXT", { anschaffungsdatum: "irgendwann" });
    ids.zukunft = await device(ids.A, "ZUKUNFT", { anschaffungsdatum: yearsAgo(-1) });
    ids.altB = await device(ids.B, "ALT-B", { anschaffungsdatum: yearsAgo(8) });
    const r = await deviceFile.queryDeviceFileItemsAllCustomers(db.pool, { alter5: true, pageSize: 50 });
    assert.deepEqual(r.items.map((i) => i.name).sort(), ["ALT-1", "ALT-B"]);
    assert.equal(r.items.find((i) => i.name === "ALT-1").acquiredAt, yearsAgo(5, 1));
    const one = await deviceFile.queryDeviceFileItemsAllCustomers(db.pool, { alter5: true, customer: ids.A, pageSize: 50 });
    assert.deepEqual(one.items.map((i) => i.name), ["ALT-1"]);
    // Dieselbe Regel wie der reine Teil.
    for (const [name, date] of [["ALT-1", yearsAgo(5, 1)], ["ALT-GENAU-5", yearsAgo(5)], ["JUNG-2", yearsAgo(2)]]) {
      const sql = (await q(`SELECT ${hardwareAge.olderThanSql("t.d", 5)} AS old FROM (SELECT $1::text AS d) t`, [date])).rows[0].old;
      assert.equal(sql, age.isOlderThan(date, 5), name);
    }
    // Kundenliste (Geräteakte) trägt das Datum.
    const file = await deviceFile.queryDeviceFileItems(db.pool, ids.A);
    assert.equal(file.find((i) => i.name === "ALT-1").acquiredAt, yearsAgo(5, 1));
    assert.equal(file.find((i) => i.name === "PC-EMPFANG").acquiredAt, null);
  });

  test("Altersfilter und Suche zusammen: eine Abfrage, Parameter passen", async () => {
    const r = await deviceFile.queryDeviceFileItemsAllCustomers(db.pool, { alter5: true, q: "alt", rmm: false, pageSize: 50 });
    assert.deepEqual(r.items.map((i) => i.name).sort(), ["ALT-1", "ALT-B"]);
  });

  test("Dashboard-Zahlen: Geräte über fünf Jahre je Kunde", async () => {
    const { rows } = await q(
      `SELECT customer_id, count(*) FILTER (WHERE ${hardwareAge.olderThanSql("anschaffungsdatum", 5)})::int AS old, count(*) FILTER (WHERE ${hardwareAge.datedSql("anschaffungsdatum")})::int AS dated
         FROM general_devices WHERE customer_id = ANY($1) GROUP BY 1 ORDER BY 1`, [[ids.A, ids.B]]);
    assert.deepEqual(rows.map((r) => [r.customer_id, r.old, r.dated]), [[ids.A, 1, 3], [ids.B, 1, 1]]);
  });

  test("Monatsbericht: Hardwarealter aus den echten Daten, ohne Daten der feste Satz", async () => {
    const withData = await routes.buildMonthlyReport(db.pool, ids.A, "2026-09");
    const h = withData.hardwareAge;
    assert.equal(h.dated, 3, "ALT-1, ALT-GENAU-5, JUNG-2 — Freitext und Zukunft nicht");
    assert.equal(h.total, 12);
    assert.deepEqual(h.buckets, { lt3: 1, mid: 1, gt5: 1 });
    assert.equal(h.oldest[0].name, "ALT-1");
    assert.match(h.oldest[0].warranty, /^Garantie (bis|abgelaufen am) /);
    const ohne = await q(`INSERT INTO customers (name) VALUES ('Leer GmbH') RETURNING id`);
    await device(ohne.rows[0].id, "PC-OHNE-DATUM");
    const empty = await routes.buildMonthlyReport(db.pool, ohne.rows[0].id, "2026-09");
    assert.equal(empty.hardwareAge.dated, 0);
    assert.equal(age.summaryLine(empty.hardwareAge), "Keine Anschaffungsdaten gepflegt.");
  });

  // --- Routen: Recht je Aufruf, Zahlen im Dashboard -------------------------------------------
  async function withApp(rmmAllowed, fn) {
    const express = require("express");
    const rmmRoutes = require("./rmm/rmm-routes");
    const app = express();
    app.use((req, _res, next) => { req.scope = req.scope || require("@emha/stack-core/stack-scope").SYSTEM; next(); }); // Kundenkreis: unbeschränkt (ohne Riegel aus server.js)
    ["get", "post", "put", "patch", "delete"].forEach((method) => {
      const original = app[method].bind(app);
      app[method] = (routePath, ...handlers) =>
        original(routePath, ...handlers.map((h) => (typeof h === "function" && h.length < 4 ? (rq, rs, n) => Promise.resolve(h(rq, rs, n)).catch(n) : h)));
    });
    app.use(express.json());
    // Kundenkreis (P1): im Betrieb setzt der Riegel in server.js req.scope; hier „System" = alle Kunden.
    app.use((req, res, next) => { req.scope = require("@emha/stack-core/stack-scope").SYSTEM; next(); });
    deviceFile.register(app, { pool: db.pool, fetchImpl: async () => { throw new Error("kein Netz"); }, hasPermission: (_req, perm) => (perm === "rmm.view" ? rmmAllowed : true) });
    rmmRoutes.register(app, { pool: db.pool, requirePermission: () => true, logAudit: async () => {}, currentUser: () => "tester", isAdminReq: () => true });
    const server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
    try { return await fn(`http://127.0.0.1:${server.address().port}`); } finally { await new Promise((resolve) => server.close(resolve)); }
  }
  const getJson = async (base, path) => (await fetch(`${base}${path}`)).json();

  test("GET /api/device-file-list-all: Benutzersuche nur mit rmm.view, hasAge, alter5, matchReason", async () => {
    await withApp(true, async (base) => {
      const r = await getJson(base, "/api/device-file-list-all?q=berta");
      assert.deepEqual(r.items.map((i) => [i.name, i.matchReason]), [["PC-BUCHHALTUNG", "Benutzer"]]);
      assert.equal(r.hasAge, true);
      const old = await getJson(base, "/api/device-file-list-all?alter5=1&customer=" + ids.A);
      assert.deepEqual(old.items.map((i) => i.name), ["ALT-1"]);
      assert.equal((await getJson(base, "/api/device-file-list-all?q=%25")).total, 1, "% ist Text");
    });
    await withApp(false, async (base) => {
      assert.equal((await getJson(base, "/api/device-file-list-all?q=berta")).total, 0);
      assert.equal((await getJson(base, "/api/device-file-list-all?q=aa-bb-cc-dd-ee-01")).total, 2, "MAC sucht auch ohne rmm.view");
    });
  });

  test("GET /api/rmm/overview: hw_dated und hw_old je Kunde", async () => {
    await withApp(true, async (base) => {
      const o = await getJson(base, "/api/rmm/overview");
      const a = o.customers.find((c) => c.id === ids.A);
      assert.equal(a.hw_dated, 3);
      assert.equal(a.hw_old, 1);
    });
  });

  // Nachbesserung Welle G (Befund 8): Attention „Fernsteuerung nicht abgleichbar“ führt auf Kunde › Geräte mit
  // ?filter=fernsteuerung. Die Liste markiert die betroffenen Geräte (mesh_unsynced) — nur mit rmm.view.
  test("Kundenliste: mesh_unsynced markiert Geräte mit einem Fernsteuerungs-Recht, das MeshCentral nicht bestätigt; ohne rmm.view immer false", async () => {
    const c = (await q(`INSERT INTO customers (name) VALUES ('Fernsteuer GmbH') RETURNING id`)).rows[0].id;
    const other = (await q(`INSERT INTO customers (name) VALUES ('Anderer Kunde') RETURNING id`)).rows[0].id;
    let n = 0;
    async function withGrant(cid, name, { synced, missing }) {
      n += 1;
      const gd = await device(cid, name);
      const ag = (await q(`INSERT INTO rmm_agents (customer_id, general_device_id, hostname, credential_hash, status, mesh_node_id, mesh_group) VALUES ($1, $2, $3, $4, 'active', $5, 'consent') RETURNING id`,
        [cid, gd, `H-${n}`, `ds-mesh-${n}`, `node//m${n}`])).rows[0].id;
      await q(`INSERT INTO rmm_remote_grants (agent_id, mesh_user, node_id, mode, granted_by, expires_at, revoked_at, revoke_reason, mesh_synced, mesh_missing_since)
               VALUES ($1, $2, $3, 'desktop', 'tech@example.test', now() - interval '1 hour', now() - interval '1 hour', 'fehler', $4, $5)`,
        [ag, `user//t-m${n}`, `node//m${n}`, synced, missing ? new Date(Date.now() - 600000) : null]);
      return gd;
    }
    await withGrant(c, "PC-OFFEN", { synced: false, missing: true });
    await withGrant(c, "PC-ABGEGLICHEN", { synced: true, missing: false });
    await withGrant(c, "PC-NUR-VERSUCH", { synced: false, missing: false }); // MeshCentral kennt den Knoten, Abgleich läuft nur
    await device(c, "PC-OHNE-AGENT");
    await withGrant(other, "PC-FREMD", { synced: false, missing: true });
    const flagged = async (rmm) => {
      const r = await queries.devicesOverview(db.pool, c, { rmm });
      return r.items.filter((i) => i.mesh_unsynced).map((i) => i.name);
    };
    assert.deepEqual(await flagged(true), ["PC-OFFEN"], "nur das Gerät, dessen Knoten MeshCentral nicht kennt");
    assert.deepEqual(await flagged(false), [], "ohne rmm.view keine RMM-Angabe");
    const all = await queries.devicesOverview(db.pool, c, { rmm: true });
    assert.equal(all.total, 4);
    assert.ok(all.items.every((i) => typeof i.mesh_unsynced === "boolean"), "immer ein Wahrheitswert");
    // zusammen mit einer Suche: Parameter passen, Kundenbindung bleibt
    const found = await queries.devicesOverview(db.pool, c, { q: "pc-offen", rmm: true });
    assert.deepEqual(found.items.map((i) => [i.name, i.mesh_unsynced]), [["PC-OFFEN", true]]);
    assert.deepEqual((await queries.devicesOverview(db.pool, other, { rmm: true })).items.map((i) => [i.name, i.mesh_unsynced]), [["PC-FREMD", true]]);
  });
}
