// M365-Abgleich gegen eine Wegwerf-Datenbank: Migration 037, Ablage des Schnappschusses, Vorschläge
// (nie still überschreiben), Übernehmen/Ignorieren über die Routen, Fehler je Tenant, Fristen.
// Läuft nur mit TEST_DB=1 (Muster deadline-reminder-db.test.js), sonst übersprungen.
"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { enabled, freshDb } = require("./test-db");

if (!enabled) {
  test("M365-Abgleich (übersprungen: TEST_DB=1 und Postgres nötig)", { skip: true }, () => {});
} else {
  const express = require("express");
  const m365 = require("./lib/m365-sync");
  const m365Routes = require("./m365-routes");
  const assetsRoutes = require("./assets-routes");

  const T1 = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  const T2 = "bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  const inDays = (n) => new Date(Date.now() + n * 86400000).toISOString();
  const day = (n) => inDays(n).slice(0, 10);

  function snapshot({ users, subs, warnings = [], mfa = "ok" }) {
    return {
      tenantId: T1, demo: false, fetchedAt: new Date().toISOString(),
      organization: { displayName: "Muster GmbH", primaryDomain: "muster.example" },
      capabilities: { mfaReport: mfa, signIn: mfa === "ok", entraP1: mfa === "ok", lifecycleDates: true },
      warnings, users, subscriptions: subs,
    };
  }
  const U = (o) => ({ objectId: "o-anna", upn: "anna@muster.example", displayName: "Anna Albrecht", mail: "anna@muster.example", accountEnabled: true, userType: "Member", jobTitle: "", department: "Vertrieb", onPremSynced: false, lastSignInAt: inDays(-1), mfaState: "registered", mfaMethods: ["microsoftAuthenticatorPush"], isAdmin: false, adminRoles: [], skuIds: ["sku-spb"], ...o });
  const S = (o) => ({ skuId: "sku-spb", skuPartNumber: "SPB", friendlyName: "Microsoft 365 Business Premium", free: false, enabledUnits: 5, consumedUnits: 3, suspendedUnits: 0, warningUnits: 0, capabilityStatus: "Enabled", nextLifecycleAt: `${day(25)}T12:00:00.000Z`, ...o });

  // Attrappe von settings' interner API.
  const fake = { tenants: [], snaps: {}, fail: {} };
  const settings = {
    configured: () => true,
    tenants: async () => ({ demoMode: false, tenants: fake.tenants }),
    snapshot: async (tid) => {
      if (fake.fail[tid]) throw Object.assign(new Error(fake.fail[tid]), { status: 502 });
      return fake.snaps[tid];
    },
  };

  let db, server, base, sync;
  const audit = [];
  let perms = new Set(["doku.m365", "doku.write"]);
  const ids = {};

  before(async () => {
    db = await freshDb();
    const pool = db.pool;
    const app = express();
    ["get", "post", "put", "patch", "delete"].forEach((method) => {
      const original = app[method].bind(app);
      app[method] = (routePath, ...handlers) =>
        original(routePath, ...handlers.map((h) => (typeof h === "function" && h.length < 4 ? (q, s, n) => Promise.resolve(h(q, s, n)).catch(n) : h)));
    });
    app.use(express.json());
    // Kundenkreis (P1): im Betrieb setzt der Riegel in server.js req.scope; hier „System" = alle Kunden.
    app.use((req, res, next) => { req.scope = require("@emha/stack-core/stack-scope").SYSTEM; next(); });
    const logAudit = async (_db, entry) => { audit.push(entry); };
    sync = m365.createM365Sync({ pool, settings, logAudit, log: { error() {} } });
    m365Routes.register(app, {
      pool, logAudit, sync, settings,
      currentUser: () => "tester",
      hasPermission: (_req, p) => perms.has(p),
      requirePermission: (_req, res, p) => {
        if (perms.has(p)) return true;
        res.status(403).json({ error: "Dafür fehlt das Recht." });
        return false;
      },
      // Wie insertRecordRow in server.js, ohne Verschlüsselung (die Felder hier sind keine Geheimnisse).
      createRecord: async (_req, seg, customerId, body) => {
        const table = seg === "users" ? "it_users" : "licenses";
        const cols = Object.keys(body);
        const { rows } = await pool.query(
          `INSERT INTO ${table} (customer_id, ${cols.join(", ")}, created_by) VALUES ($1, ${cols.map((_, i) => `$${i + 2}`).join(", ")}, 'tester') RETURNING *`,
          [customerId, ...cols.map((c) => body[c])]
        );
        return rows[0];
      },
      updateRecord: async (_req, _seg, id, fields) => {
        const keys = Object.keys(fields);
        const { rows } = await pool.query(
          `UPDATE licenses SET ${keys.map((k, i) => `${k} = $${i + 1}`).join(", ")} WHERE id = $${keys.length + 1} RETURNING *`,
          [...keys.map((k) => fields[k]), id]
        );
        return rows[0];
      },
    });
    assetsRoutes.register(app, {
      pool, logAudit, currentUser: () => "tester", isAdminReq: () => true, customerNameOf: async () => "",
      viaAssistant: (_r, d) => d, registerAttachmentRoutes: () => {}, expiringLicenses: async () => [], expiringCredentials: async () => [],
    });
    app.use((err, _req, res, _next) => res.status(500).json({ error: err.message }));
    await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
    base = `http://127.0.0.1:${server.address().port}`;

    ids.kunde = (await pool.query(`INSERT INTO customers (name, central_id) VALUES ('Muster GmbH', 'c-muster') RETURNING id`)).rows[0].id;
    ids.andere = (await pool.query(`INSERT INTO customers (name, central_id) VALUES ('Andere AG', 'c-andere') RETURNING id`)).rows[0].id;
    ids.ben = (await pool.query(`INSERT INTO it_users (customer_id, benutzer, email) VALUES ($1, 'Ben', 'ben@muster.example') RETURNING id`, [ids.kunde])).rows[0].id;
    ids.lizenzAlt = (await pool.query(`INSERT INTO licenses (customer_id, produkt, lizenz, ablaufdatum) VALUES ($1, 'Exchange Online (Plan 1)', 'alt', '2027-01-01') RETURNING id`, [ids.kunde])).rows[0].id;
  });

  after(async () => {
    await new Promise((r) => server.close(r));
    await db.drop();
  });

  const call = async (method, path, body) => {
    const res = await fetch(base + path, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const q = (sql, p) => db.pool.query(sql, p).then((r) => r.rows);

  test("erster Abgleich: Tenant, Benutzer, Abos, Zuordnung und nur Vorschläge — it_users/licenses unberührt", async () => {
    fake.tenants = [{ customerCentralId: "c-muster", tenantId: T1, tenantName: "Muster GmbH", primaryDomain: "muster.example", demo: false }, { customerCentralId: "c-unbekannt", tenantId: T2, tenantName: "X" }];
    fake.snaps[T1] = snapshot({
      users: [
        U({}),
        U({ objectId: "o-ben", upn: "ben@muster.example", displayName: "Ben Brandt", mail: "ben@muster.example", mfaState: "not_registered", mfaMethods: [], isAdmin: true, adminRoles: ["Globaler Administrator"] }),
        U({ objectId: "o-gast", upn: "x#EXT#@muster.example", displayName: "Gast", userType: "Guest", skuIds: [] }),
        U({ objectId: "o-alt", upn: "alt@muster.example", displayName: "Ehemalig", accountEnabled: false }),
      ],
      subs: [S({}), S({ skuId: "sku-exo", skuPartNumber: "EXCHANGESTANDARD", friendlyName: "Exchange Online (Plan 1)", enabledUnits: 2, consumedUnits: 1 }), S({ skuId: "sku-free", skuPartNumber: "FLOW_FREE", friendlyName: "Power Automate (kostenlos)", free: true, enabledUnits: 10000, consumedUnits: 1 })],
    });
    const before = { it: (await q(`SELECT count(*)::int n FROM it_users`))[0].n, lic: (await q(`SELECT count(*)::int n FROM licenses`))[0].n };
    const r = await sync.runAll({ trigger: "manuell", actor: "tester" });
    assert.equal(r.results.find((x) => x.tenantId === T1).status, "ok");
    assert.equal(r.results.find((x) => x.tenantId === T2).skipped, "kunde-unbekannt");
    assert.equal((await q(`SELECT count(*)::int n FROM it_users`))[0].n, before.it, "nichts still angelegt");
    assert.equal((await q(`SELECT count(*)::int n FROM licenses`))[0].n, before.lic);
    const users = await q(`SELECT * FROM m365_users ORDER BY object_id`);
    assert.equal(users.length, 4);
    assert.deepEqual(users.find((u) => u.object_id === "o-ben").admin_roles, ["Globaler Administrator"]);
    const pairs = await q(`SELECT count(*)::int n FROM m365_user_licenses`);
    assert.equal(pairs[0].n, 3, "Anna, Ben, Ehemalig je SPB");
    const sugg = await q(`SELECT kind, title FROM m365_suggestions WHERE status = 'pending' ORDER BY kind, title`);
    assert.deepEqual(sugg.map((s) => s.kind), ["benutzer_neu", "benutzer_verknuepfen", "lizenz_aenderung", "lizenz_neu"]);
    const view = await call("GET", `/api/customers/${ids.kunde}/m365`);
    assert.equal(view.status, 200);
    assert.equal(view.body.summary.members, 2);
    assert.equal(view.body.summary.mfaRegistered, 1);
    assert.equal(view.body.summary.mfaMissing, 1);
    assert.equal(view.body.summary.adminsWithoutMfa, 1);
    assert.equal(view.body.summary.disabledLicensed, 1);
    assert.equal(view.body.summary.guests, 1);
    assert.equal(view.body.tenants[0].last_status, "ok");
  });

  test("Übernehmen: neuer Benutzer, Verknüpfung, Lizenz neu/ändern — mit Rechteprüfung", async () => {
    const pending = await q(`SELECT id, kind FROM m365_suggestions WHERE status = 'pending'`);
    const byKind = (k) => pending.find((p) => p.kind === k).id;
    perms = new Set();
    assert.equal((await call("POST", `/api/m365/suggestions/${byKind("benutzer_neu")}/accept`)).status, 403);
    assert.equal((await call("POST", `/api/customers/${ids.kunde}/m365/sync`)).status, 403);
    perms = new Set(["doku.m365", "doku.write"]);

    let r = await call("POST", `/api/m365/suggestions/${byKind("benutzer_neu")}/accept`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const anna = (await q(`SELECT * FROM it_users WHERE id = $1`, [r.body.itUserId]))[0];
    assert.equal(anna.email, "anna@muster.example");
    assert.equal(anna.passwort, "", "kein Passwort");
    assert.equal((await q(`SELECT it_user_id FROM m365_users WHERE object_id = 'o-anna'`))[0].it_user_id, anna.id);
    assert.equal((await call("POST", `/api/m365/suggestions/${byKind("benutzer_neu")}/accept`)).status, 404, "nur einmal");

    r = await call("POST", `/api/m365/suggestions/${byKind("benutzer_verknuepfen")}/accept`);
    assert.equal(r.status, 200);
    assert.equal((await q(`SELECT it_user_id FROM m365_users WHERE object_id = 'o-ben'`))[0].it_user_id, ids.ben);

    r = await call("POST", `/api/m365/suggestions/${byKind("lizenz_neu")}/accept`);
    assert.equal(r.status, 200);
    const lic = (await q(`SELECT * FROM licenses WHERE id = $1`, [r.body.licenseId]))[0];
    assert.equal(lic.produkt, "Microsoft 365 Business Premium");
    assert.equal(lic.ablaufdatum, day(25));

    r = await call("POST", `/api/m365/suggestions/${byKind("lizenz_aenderung")}/accept`);
    assert.equal(r.status, 200);
    const alt = (await q(`SELECT * FROM licenses WHERE id = $1`, [ids.lizenzAlt]))[0];
    assert.equal(alt.lizenz, "Microsoft 365 · 2 Lizenzen");
    assert.equal(alt.produkt, "Exchange Online (Plan 1)", "Produkt bleibt");
    assert.equal((await q(`SELECT license_id FROM m365_subscriptions WHERE sku_id = 'sku-exo'`))[0].license_id, ids.lizenzAlt);
  });

  test("zweiter Abgleich: Offboarding bei deaktiviert/gelöscht, Ignorieren bleibt ignoriert, Überholtes wird superseded", async () => {
    fake.snaps[T1] = snapshot({
      users: [U({ accountEnabled: false }), U({ objectId: "o-gast", upn: "x#EXT#@muster.example", displayName: "Gast", userType: "Guest", skuIds: [] }), U({ objectId: "o-neu", upn: "neu@muster.example", displayName: "Neu" })],
      subs: [S({ enabledUnits: 6 }), S({ skuId: "sku-exo", skuPartNumber: "EXCHANGESTANDARD", friendlyName: "Exchange Online (Plan 1)", enabledUnits: 2, consumedUnits: 1 })],
      mfa: "nicht-verfuegbar",
    });
    fake.snaps[T1].users.forEach((u) => { u.mfaState = "unknown"; });
    const r = await call("POST", `/api/customers/${ids.kunde}/m365/sync`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const ben = (await q(`SELECT removed_in_tenant_at FROM m365_users WHERE object_id = 'o-ben'`))[0];
    assert.ok(ben.removed_in_tenant_at, "Ben im Tenant gelöscht");
    const kinds = (await q(`SELECT kind, fingerprint FROM m365_suggestions WHERE status = 'pending' ORDER BY kind, fingerprint`)).map((x) => `${x.kind}:${x.fingerprint}`);
    assert.ok(kinds.includes("benutzer_offboarding:o-anna:deaktiviert"));
    assert.ok(kinds.includes("benutzer_offboarding:o-ben:entfernt"));
    assert.ok(kinds.some((k) => k.startsWith("lizenz_aenderung:sku-spb:")), "Menge 5 → 6");
    assert.ok(kinds.includes("benutzer_neu:o-neu"));
    const tenant = (await q(`SELECT mfa_source FROM m365_tenants WHERE tenant_id = $1`, [T1]))[0];
    assert.equal(tenant.mfa_source, "nicht-verfuegbar");

    const neu = (await q(`SELECT id FROM m365_suggestions WHERE status = 'pending' AND kind = 'benutzer_neu'`))[0];
    assert.equal((await call("POST", `/api/m365/suggestions/${neu.id}/ignore`)).status, 200);
    await call("POST", `/api/customers/${ids.kunde}/m365/sync`);
    assert.equal((await q(`SELECT count(*)::int n FROM m365_suggestions WHERE status = 'pending' AND kind = 'benutzer_neu'`))[0].n, 0, "ignoriert bleibt ignoriert");

    // Anna wieder aktiv → der offene Offboarding-Vorschlag ist überholt.
    fake.snaps[T1].users[0].accountEnabled = true;
    await call("POST", `/api/customers/${ids.kunde}/m365/sync`);
    const anna = await q(`SELECT status FROM m365_suggestions WHERE fingerprint = 'o-anna:deaktiviert'`);
    assert.equal(anna[0].status, "superseded");
    // Offboarding übernehmen schreibt nichts, nennt aber den Benutzer.
    const off = (await q(`SELECT id FROM m365_suggestions WHERE status = 'pending' AND kind = 'benutzer_offboarding'`))[0];
    const a = await call("POST", `/api/m365/suggestions/${off.id}/accept`);
    assert.equal(a.body.itUserId, ids.ben);
  });

  test("Übernehmen atomar; Lizenz nur, wenn sie seit dem Vorschlag unverändert ist", async () => {
    const pend = (await q(`SELECT id FROM m365_suggestions WHERE status = 'pending' AND kind = 'lizenz_aenderung' AND fingerprint LIKE 'sku-spb:%'`))[0];
    assert.ok(pend, "Mengenänderung 5 → 6 liegt vor");
    const licId = (await q(`SELECT license_id FROM m365_subscriptions WHERE sku_id = 'sku-spb' AND tenant_row_id = (SELECT id FROM m365_tenants WHERE tenant_id = $1)`, [T1]))[0].license_id;
    await db.pool.query(`UPDATE licenses SET lizenz = 'von Hand gepflegt' WHERE id = $1`, [licId]);
    const r = await call("POST", `/api/m365/suggestions/${pend.id}/accept`);
    assert.equal(r.status, 409);
    assert.match(r.body.error, /seit dem Vorschlag geändert/);
    assert.equal((await q(`SELECT lizenz FROM licenses WHERE id = $1`, [licId]))[0].lizenz, "von Hand gepflegt", "Handpflege gewinnt");
    assert.equal((await q(`SELECT status FROM m365_suggestions WHERE id = $1`, [pend.id]))[0].status, "superseded");

    await call("POST", `/api/customers/${ids.kunde}/m365/sync`);
    const neu = (await q(`SELECT id FROM m365_suggestions WHERE status = 'pending' AND kind = 'lizenz_aenderung' AND fingerprint LIKE 'sku-spb:%'`))[0];
    assert.ok(neu, "der nächste Abgleich schlägt neu vor");
    const [a, b] = await Promise.all([call("POST", `/api/m365/suggestions/${neu.id}/accept`), call("POST", `/api/m365/suggestions/${neu.id}/accept`)]);
    assert.deepEqual([a.status, b.status].sort(), [200, 404], "nur ein Klick gewinnt");
    assert.equal((await q(`SELECT lizenz FROM licenses WHERE id = $1`, [licId]))[0].lizenz, "Microsoft 365 · 6 Lizenzen");
  });

  test("Fehler je Tenant sichtbar, Lauf protokolliert; Fristen enthalten Verlängerungen (Art m365)", async () => {
    fake.fail[T1] = "Anmeldung bei Microsoft fehlgeschlagen: AADSTS7000215";
    const r = await call("POST", `/api/customers/${ids.kunde}/m365/sync`);
    assert.equal(r.status, 200);
    assert.equal(r.body.results[0].status, "fehler");
    const t = (await q(`SELECT last_status, last_error FROM m365_tenants WHERE tenant_id = $1`, [T1]))[0];
    assert.equal(t.last_status, "fehler");
    assert.match(t.last_error, /AADSTS7000215/);
    const runs = await q(`SELECT status, error FROM m365_sync_runs WHERE customer_id = $1 ORDER BY id DESC LIMIT 1`, [ids.kunde]);
    assert.equal(runs[0].status, "fehler");
    delete fake.fail[T1];

    const ab = await call("GET", `/api/ablauf?days=60&art=m365`);
    assert.equal(ab.status, 200);
    assert.ok(ab.body.items.some((i) => i.kind === "m365" && i.title === "Microsoft 365 Business Premium" && i.date === day(25)));
    // Reminder-Protokoll nimmt die neue Art an (CHECK aus Migration 037).
    await db.pool.query(`INSERT INTO doku_reminder_log (kind, record_id, field_key, stage_days, due_date) VALUES ('m365', 1, 'verlaengerung', 30, now()::date)`);

    // Getrennt in settings → connected = false, Daten bleiben, Frist verschwindet.
    fake.tenants = [];
    await sync.runAll({ trigger: "manuell" });
    assert.equal((await q(`SELECT connected FROM m365_tenants WHERE tenant_id = $1`, [T1]))[0].connected, false);
    assert.ok((await q(`SELECT count(*)::int n FROM m365_users`))[0].n > 0);
    assert.equal((await call("GET", `/api/ablauf?days=60&art=m365`)).body.items.length, 0);
    assert.equal((await call("POST", `/api/customers/${ids.kunde}/m365/sync`)).status, 404);
  });

  test("Tenant wandert zu anderem Kunden: alte Daten gehen mit, nichts landet beim falschen Kunden", async () => {
    fake.tenants = [{ customerCentralId: "c-andere", tenantId: T1, tenantName: "Muster GmbH" }];
    await sync.runAll({ trigger: "manuell" });
    const rows = await q(`SELECT DISTINCT customer_id FROM m365_users`);
    assert.deepEqual(rows.map((r) => r.customer_id), [ids.andere]);
    assert.equal((await q(`SELECT count(*)::int n FROM m365_suggestions WHERE customer_id = $1`, [ids.kunde]))[0].n, 0);
  });
}
