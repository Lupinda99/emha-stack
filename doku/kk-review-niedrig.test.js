// Kundenkreis Welle 2: Review W1 (doku), niedrige Befunde Nr. 2, 4, 6 — ohne Datenbank, echter
// stack-scope mit Konten aus dem scope-testkit (Kunde A = lokal 1). Nr. 3, 5, 9 sind SQL- bzw.
// Ablauf-Änderungen in großen Modulen; dafür hier je eine Prüfung am Quelltext.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const kit = require("@emha/stack-core/scope-testkit");
const { createScope } = require("@emha/stack-core/stack-scope");

const CA = "aaaaaaaa-0000-4000-8000-00000000000a";
let mode = "on";
const scopes = createScope({
  app: "doku",
  isAdmin: () => false,
  username: () => "",
  localCustomers: async (cs) => cs.filter((c) => c === CA).map((c) => ({ id: 1, central_id: c })),
  permissionsFor: kit.permissionsStub(CA),
  enforce: () => mode,
  onDeny: () => {},
});
const forUser = (account) => scopes.forUser(account.username, [], undefined);

test("Nr. 2: Zustellprotokoll — Zeilen ohne Alarm nur für Unbeschränkte", async () => {
  const handlers = {};
  const app = { get: (p, fn) => { handlers[p] = fn; }, post() {}, put() {}, delete() {} };
  const seen = [];
  require("./rmm/notification-routes").register(app, {
    pool: { query: async (sql) => { seen.push(sql); return { rows: [] }; } },
    requirePermission: () => true, logAudit: async () => {}, currentUser: () => "t",
  });
  const call = async (account) => {
    await handlers["/api/rmm/notification-log"]({ scope: await forUser(account) }, { json() {} });
    return seen.at(-1);
  };
  mode = "on";
  assert.match(await call(kit.ACCOUNTS.nurA), /a\.id IS NOT NULL AND/);
  assert.match(await call(kit.ACCOUNTS.unbeschraenkt), /a\.id IS NULL OR/);
  mode = "log";
  assert.match(await call(kit.ACCOUNTS.nurA), /a\.id IS NULL OR/, "log: wie bisher");
  mode = "on";
});

test("Nr. 4: Flags — Ausnahme ohne Besitzer (Standort gelöscht) ist für Beschränkte nicht „global“", async () => {
  const handlers = {};
  const app = { get: (p, fn) => { handlers[p] = fn; }, put() {}, delete() {}, post() {} };
  const rows = [
    { id: 1, scope: "global", scope_id: null, owner_customer_id: null },
    { id: 2, scope: "location", scope_id: 9, owner_customer_id: null },
    { id: 3, scope: "customer", scope_id: 1, owner_customer_id: 1 },
  ];
  require("./flag-routes").register(app, { pool: { query: async () => ({ rows }) }, requirePermission: () => true, hasPermission: () => true });
  const ids = async (account) => {
    let body;
    await handlers["/api/rmm/flags"]({ scope: await forUser(account) }, { json: (b) => { body = b; } });
    return body.items.map((r) => r.id);
  };
  mode = "on";
  assert.deepEqual(await ids(kit.ACCOUNTS.nurA), [1, 3]);
  assert.deepEqual(await ids(kit.ACCOUNTS.unbeschraenkt), [1, 2, 3]);
});

test("Nr. 6: Papierkorb-Riegel — fremder Kunde im Papierkorb antwortet wie der Kundenkreis-Riegel", async () => {
  const { trashedCustomerGuard } = require("./lib/trashed-customer-guard");
  const pool = { query: async () => ({ rows: [{ id: 2, trashed: true }] }) };
  const run = async (account) => {
    const sc = await forUser(account);
    const guard = trashedCustomerGuard(() => pool, { scopeOf: async () => sc });
    const out = {};
    const res = { status(c) { out.status = c; return res; }, json(b) { out.body = b; return res; } };
    await guard({ method: "GET", path: "/api/devices/5" }, res, () => { out.next = true; });
    return out;
  };
  mode = "on";
  assert.deepEqual(await run(kit.ACCOUNTS.nurA), { status: 404, body: { error: "Nicht gefunden" } }, "wie ein unbekannter Datensatz");
  assert.deepEqual((await run(kit.ACCOUNTS.unbeschraenkt)).body, { error: "Nicht gefunden — der Kunde liegt im Papierkorb." }, "unbeschränkt unverändert");
  mode = "log";
  assert.deepEqual((await run(kit.ACCOUNTS.nurA)).body, { error: "Nicht gefunden — der Kunde liegt im Papierkorb." }, "log: unverändert");
  mode = "on";
});

test("Nr. 3, 5, 9: Prüfungen am Quelltext", () => {
  const src = (f) => fs.readFileSync(path.join(__dirname, f), "utf8");
  // Nr. 3: override_count nur über Geräte sichtbarer Kunden.
  assert.match(src("rmm/rmm-routes.js"), /rmm_check_overrides o JOIN general_devices ogd[\s\S]{0,120}sc\.sql\("ogd\.customer_id"\)/);
  // Nr. 5: fremdes Gerät/Ziel = 404 wie unbekannt, vor der Kundenvergleichs-400.
  assert.match(src("rmm/agents.js"), /devRes\.rows\.length === 0 \|\| \(req\.scope && !req\.scope\.has\(devRes\.rows\[0\]\.customer_id\)\)/);
  assert.match(src("documents-routes.js"), /owner\.rows\.length === 0 \|\| \(req\.scope && !req\.scope\.has\(owner\.rows\[0\]\.customer_id\)\)/);
  // Nr. 9: Sitzung je Gerät für Beschränkte abgelehnt, bevor ein Recht entsteht.
  const remote = src("rmm/remote-routes.js");
  const refuse = remote.indexOf('unrestricted(req.scope, "fernsteuerung-sitzung")');
  assert.ok(refuse > 0 && refuse < remote.indexOf("meshUsers.openGrant"), "Ablehnung vor openGrant");
  // Nachtrag Hauptsitzung: 409 bei Namenskonflikt ohne `existing` für Beschränkte.
  const cust = src("routes/customers.js");
  assert.ok(!cust.includes("existing: err.existing });"), "keine 409 mit existing an allen vorbei");
  assert.ok(cust.includes('unrestricted(scopeOf(req), "namenskonflikt") ? { error: err.message, existing: err.existing } : { error: NAME_UNAVAILABLE }'));
  // Review doku Nr. 4 (kke-klein): neutrale Absage statt „existiert bereits“, Verhalten in customer-name-oracle.test.js.
});
