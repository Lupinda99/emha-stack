// Kundenkreis Welle 2, Paket P6 (Spec 4.5, 5.4): Dienstpfade mit genanntem Benutzer filtern wie eine
// Browser-Anfrage — ohne Datenbank, mit echtem stack-scope (Modus on) und Dienst-Tokens aus dem
// service-auth-testkit. Konten aus dem scope-testkit: „beschränkt, leer", „beschränkt auf A",
// „unbeschränkt". Kunde A = lokal 1 / zentral c-a, Kunde B = lokal 2 / zentral c-b.
// Geprüft: Cockpit-Kundenpfade, Console (Fristen, Abgleich, Suche), „Verknüpft", Gerätekarte,
// öffentliche RMM-API (Besitzer des Schlüssels) und der Kontext des Assistenten.
"use strict";
const sat = require("@emha/stack-core/service-auth-testkit");
sat.install("doku");

const { test } = require("node:test");
const assert = require("node:assert/strict");
const kit = require("@emha/stack-core/scope-testkit");
const { createScope } = require("@emha/stack-core/stack-scope");
const { headerUtf8 } = require("@emha/stack-core/http");
const serviceAuth = require("@emha/stack-core/service-auth");

const CA = "aaaaaaaa-0000-4000-8000-00000000000a";
const CB = "bbbbbbbb-0000-4000-8000-00000000000b";
const LOCAL = { [CA]: 1, [CB]: 2 };
const MARK_B = kit.marker("B");
const { leer, nurA, unbeschraenkt } = kit.ACCOUNTS;

let mode = "on";
const scopes = createScope({
  app: "doku",
  isAdmin: () => false,
  username: () => "",
  localCustomers: async (centrals) => centrals.filter((c) => LOCAL[c]).map((c) => ({ id: LOCAL[c], central_id: c })),
  permissionsFor: kit.permissionsStub(CA),
  enforce: () => mode,
  onDeny: () => {},
});

// callerScope/apiOwnerScope aus routes/search.js mit einer Attrappe der App (keine Routen nötig).
const searchModule = require("./routes/search")({ get() {}, post() {}, use() {} }, {
  RECORD_TYPE_REGISTRY: [], getPermissions: () => ({ set: new Set() }), hasPermission: () => false,
  headerUtf8, isAdminReq: () => false, pool: {}, serviceAuth, stackPerms: {}, scopes,
});
const { callerScope, apiOwnerScope } = searchModule;

function mkReq({ method = "GET", path = "/", headers = {}, query = {}, body } = {}) {
  const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return { method, path, originalUrl: path, ip: "10.0.0.5", query, body, headers: h, get: (n) => h[n.toLowerCase()], header: (n) => h[n.toLowerCase()] };
}
function mkRes() {
  const r = { statusCode: 200, body: undefined, headersSent: false, headers: {} };
  r.status = (c) => { r.statusCode = c; return r; };
  r.set = (k, v) => { r.headers[k] = v; return r; };
  r.end = () => { r.headersSent = true; return r; };
  r.json = (b) => { r.body = b; r.headersSent = true; return r; };
  return r;
}
// Middleware bis zur Antwort (res.json/res.end) oder next(err) laufen lassen.
function run(mw, req) {
  return new Promise((resolve) => {
    const res = mkRes();
    const done = () => resolve({ res, err: null });
    const origJson = res.json;
    const origEnd = res.end;
    res.json = (b) => { origJson(b); done(); return res; };
    res.end = () => { origEnd(); done(); return res; };
    mw(req, res, (err) => resolve({ res, err: err || new Error("next ohne Fehler") }));
  });
}
const quiet = async (fn) => {
  const w = console.warn; const e = console.error; console.warn = () => {}; console.error = () => {};
  try { return await fn(); } finally { console.warn = w; console.error = e; }
};
const as = (iss, account, more = {}) => sat.headers(iss, "doku", { "X-Console-Actor": account.username, "X-Console-Groups": account.groups.join("|"), ...more });

// --- callerScope selbst -----------------------------------------------------------------------------
test("callerScope: nur vom berechtigten Absender, ohne Benutzer null, Kreis wie im Browser", async () => {
  await quiet(async () => {
    assert.equal(await callerScope(mkReq({ headers: sat.headers("customers", "doku") })), null, "kein Benutzer → null (ungefiltert)");
    // Absender nicht berechtigt (status): Kopfzeilen zählen nicht → null.
    const statusReq = mkReq({ headers: as("status", nurA) });
    serviceAuth.authenticateService(statusReq, { app: "doku", allow: ["status"] });
    assert.equal(await callerScope(statusReq), null);
    const r = mkReq({ headers: as("customers", nurA) });
    serviceAuth.authenticateService(r, { app: "doku", allow: ["customers"] });
    const sc = await callerScope(r);
    assert.equal(sc.all, false);
    assert.equal(sc.has(1), true);
    assert.equal(sc.has(2), false);
    // admins in X-Console-Groups (vom Absender geprüft) → alle.
    const adm = mkReq({ headers: as("customers", kit.ACCOUNTS.superuser) });
    serviceAuth.authenticateService(adm, { app: "doku", allow: ["customers"] });
    assert.equal((await callerScope(adm)).all, true);
    // API-Besitzer: nie Admin-Bypass, Kreis des Kontos.
    assert.equal((await apiOwnerScope(leer.username)).has(1), false);
    assert.equal((await apiOwnerScope(unbeschraenkt.username)).all, true);
  });
});

// --- Cockpit-Kundenpfade (/api/internal/customers/:central/*) ----------------------------------------
test("Kundenpfade mit X-Console-Actor: fremder Kunde = unbekannter (leere 404), ohne Benutzer ungefiltert", async () => {
  const { internalCustomersRouter } = require("./central-customers");
  // Pool: bekannter Kunde → Abfrage wirft („bis zum Zusammenbau gekommen"), unbekannter → keine Zeile (404).
  const pool = { query: async (sql, p) => {
    if (/SELECT id FROM customers WHERE central_id/.test(sql)) {
      if (LOCAL[p[0]]) throw new Error("ZUSAMMENBAU");
      return { rows: [] };
    }
    return { rows: [] };
  } };
  const mw = internalCustomersRouter({ getPool: () => pool, domain: "example.test", scopeFor: (req, trusted) => callerScope(req, { trusted }) });
  const reach = async (central, headers) => quiet(() => run(mw, mkReq({ path: `/${central}/summary`, headers })));

  // Unbekannte Kennung beim Unbeschränkten: leere 404 nach der Abfrage — dieselbe Form bekommt der
  // Beschränkte für einen fremden Kunden, nur schon VOR jeder Abfrage.
  const unknown = await reach("cccccccc-0000-4000-8000-00000000000c", as("customers", unbeschraenkt));
  assert.equal(unknown.err, null);
  assert.equal(unknown.res.statusCode, 404);
  const fremd = await reach(CB, as("customers", nurA));
  assert.equal(fremd.err, null);
  assert.equal(fremd.res.statusCode, unknown.res.statusCode);
  assert.equal(fremd.res.body, unknown.res.body, "leere 404 wie bei einer unbekannten ID (res.end())");

  const eigen = await reach(CA, as("customers", nurA));
  assert.match(String(eigen.err && eigen.err.message), /ZUSAMMENBAU/, "eigener Kunde wird gebaut");

  for (const c of [CA, CB]) {
    const l = await reach(c, as("customers", leer));
    assert.equal(l.res.statusCode, 404, `leer: ${c}`);
    assert.equal(l.err, null);
    const u = await reach(c, as("customers", unbeschraenkt));
    assert.match(String(u.err && u.err.message), /ZUSAMMENBAU/, `unbeschränkt: ${c}`);
    const sys = await reach(c, sat.headers("customers", "doku"));
    assert.match(String(sys.err && sys.err.message), /ZUSAMMENBAU/, `ohne Benutzer: ${c}`);
  }
});

// --- Console: Fristen, Abgleich, Suche --------------------------------------------------------------
function consolePool() {
  return { query: async (sql) => {
    if (/SELECT id, name, central_id FROM customers/.test(sql)) {
      return { rows: [{ id: 1, name: "Kunde A", central_id: CA }, { id: 2, name: `Kunde B ${MARK_B}`, central_id: CB }] };
    }
    return { rows: [] };
  } };
}
const soon = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
const ablauf = async ({ customerId }) => [
  { kind: "license", id: 1, title: "Lizenz A", date: soon, customerId: 1 },
  { kind: "license", id: 2, title: `Lizenz ${MARK_B}`, date: soon, customerId: 2 },
].filter((i) => customerId == null || i.customerId === customerId);

test("Console /deadlines: nur Fristen im Kreis; fremder ?customer= wie unbekannter; leer = nichts", async () => {
  const { internalConsoleRouter } = require("./central-customers");
  const mw = internalConsoleRouter({ getPool: consolePool, domain: "example.test", collectAblauf: ablauf, search: async () => [], scopeFor: (req, trusted) => callerScope(req, { trusted }) });
  const get = async (headers, query = {}) => (await quiet(() => run(mw, mkReq({ path: "/deadlines", headers, query })))).res;

  const a = await get(as("customers", nurA));
  assert.deepEqual(a.body.items.map((i) => i.title), ["Lizenz A"]);
  kit.assertNoMarker(a.body, [MARK_B]);
  const fremd = await get(as("customers", nurA), { customer: CB });
  const unbekannt = await get(as("customers", nurA), { customer: "cccccccc-0000-4000-8000-00000000000c" });
  assert.deepEqual(fremd.body, { items: [], days: 90, customer: CB });
  assert.deepEqual({ ...unbekannt.body, customer: CB }, fremd.body, "gleiche Form wie ein unbekannter Kunde");
  assert.deepEqual((await get(as("customers", leer))).body.items, []);
  assert.equal((await get(as("customers", unbeschraenkt))).body.items.length, 2);
  // Monatsbericht von tickets nennt keinen Benutzer → ungefiltert (Verantwortung bei tickets).
  assert.equal((await get(sat.headers("tickets", "doku"))).body.items.length, 2);
});

test("Console /reconcile leer für Beschränkte; /search bekommt den Kreis des Aufrufers", async () => {
  const { internalConsoleRouter } = require("./central-customers");
  let seen = "nie";
  const mw = internalConsoleRouter({ getPool: consolePool, domain: "example.test", collectAblauf: ablauf,
    search: async (q, req, scope) => { seen = scope; return []; }, scopeFor: (req, trusted) => callerScope(req, { trusted }) });
  const rec = (await quiet(() => run(mw, mkReq({ path: "/reconcile", headers: as("customers", nurA) })))).res;
  assert.deepEqual(rec.body, { unadopted: 0, unadoptedNames: [], mergedSourcesWithData: [] });
  await quiet(() => run(mw, mkReq({ path: "/search", headers: as("customers", nurA), query: { q: "Kunde" } })));
  assert.equal(seen.has(1), true);
  assert.equal(seen.has(2), false);
  await quiet(() => run(mw, mkReq({ path: "/search", headers: sat.headers("customers", "doku"), query: { q: "Kunde" } })));
  assert.equal(seen, null, "ohne Benutzer kein Kreis");
});

test("keepInScope: fremde und kundenlose Einträge fallen bei Beschränkten weg, im Probebetrieb bleibt alles", async () => {
  const { keepInScope } = require("./central-customers");
  const items = [{ customer: { id: CA } }, { customer: { id: CB } }, { customer: null }];
  const pick = (it) => it.customer && it.customer.id;
  assert.equal(keepInScope(null, items, pick).length, 3);
  assert.deepEqual(keepInScope(await apiOwnerScope(nurA.username), items, pick), [items[0]]);
  assert.equal(keepInScope(await apiOwnerScope(unbeschraenkt.username), items, pick).length, 3);
  mode = "log";
  try {
    assert.equal(keepInScope(await apiOwnerScope(nurA.username), items, pick).length, 3);
  } finally { mode = "on"; }
});

// --- „Verknüpft" und Gerätekarte --------------------------------------------------------------------
test("„Verknüpft“ (customers): fremder Kunde liefert keine Gruppen, unbeschränkt schon", async () => {
  const { relatedRouter } = require("./lib/related");
  const pool = { query: async (sql, p) => {
    if (/SELECT id, central_id FROM customers WHERE central_id/.test(sql)) return { rows: LOCAL[p[0]] ? [{ id: LOCAL[p[0]], central_id: p[0] }] : [] };
    if (/n_devices/.test(sql)) return { rows: [{ n_devices: 3 }] };
    return { rows: [] };
  } };
  const mw = relatedRouter({ getPool: () => pool, domain: "example.test", permissionsOf: async () => new Set(["rmm.view"]), scopeOf: (req) => callerScope(req, { trusted: ["customers"] }) });
  const ask = async (account, central) => (await quiet(() => run(mw, mkReq({ path: "/", headers: as("customers", account), query: { ref: `emha:customers:customer:${central}` } })))).res.body;
  assert.deepEqual(await ask(nurA, CB), { groups: [] });
  assert.equal((await ask(nurA, CA)).groups.length, 1);
  assert.deepEqual(await ask(leer, CA), { groups: [] });
  assert.equal((await ask(unbeschraenkt, CB)).groups.length, 1);
});

test("Gerätekarte (tickets, ?user=): Gerät eines fremden Kunden → {} wie unbekannt", async () => {
  const { briefRouter } = require("./lib/device-brief");
  const pool = { query: async (sql, p) => {
    if (/FROM general_devices gd/.test(sql) && /WHERE gd.id = \$1/.test(sql)) {
      const id = p[0];
      return { rows: id === 12 ? [{ id: 12, name: "PC-A", customer_id: 1, central_id: CA, customer_name: "Kunde A" }]
        : id === 13 ? [{ id: 13, name: `PC ${MARK_B}`, customer_id: 2, central_id: CB, customer_name: "Kunde B" }] : [] };
    }
    return { rows: [] };
  } };
  const mw = briefRouter({ getPool: () => pool, permissionsOf: async () => new Set(), scopeOf: (req) => callerScope(req, { trusted: ["tickets"], user: String(req.query.user || "") }) });
  const ask = async (account, key) => (await quiet(() => run(mw, mkReq({ path: `/${key}/brief`, headers: sat.headers("tickets", "doku", { "X-Console-Groups": account.groups.join("|") }), query: { user: account.username } })))).res.body;
  assert.deepEqual(await ask(nurA, "g13"), {});
  assert.deepEqual(await ask(nurA, "g99"), {});
  assert.equal((await ask(nurA, "g12")).name, "PC-A");
  assert.deepEqual(await ask(leer, "g12"), {});
  assert.equal((await ask(unbeschraenkt, "g13")).name, `PC ${MARK_B}`);
});

// --- Öffentliche RMM-API: Kundenkreis des Schlüssel-Besitzers ------------------------------------------
test("RMM-API: Alarmliste im SQL gefiltert, fremdes Gerät/Alarm/Kunde = 404 wie unbekannt", async () => {
  const api = require("./lib/rmm-api");
  const seen = [];
  const pool = { query: async (sql, p) => {
    seen.push(sql);
    if (/FROM general_devices gd\s+JOIN customers c/.test(sql)) {
      return { rows: p[0] === 12 ? [{ device_id: 12, agent_id: null, customer_id: 2, central_id: CB, customer_name: "B" }] : [] };
    }
    if (/FROM rmm_alerts al JOIN customers c/.test(sql) && /al.id = \$1/.test(sql)) {
      return { rows: p[0] === 5 ? [{ id: 5, title: "x", severity: "critical", status: "open", customer_id: 2, central_id: CB }] : [] };
    }
    if (/FROM customers c WHERE central_id = \$1/.test(sql)) return { rows: p[0] === CB ? [{ id: 2, central_id: CB, customer_name: "B" }] : [] };
    return { rows: [] };
  } };
  const mw = api.rmmApiRouter({
    getPool: () => pool, dispatch: async () => ({ status: 500 }),
    ownerPermissions: async () => new Set(["rmm.view"]),
    ownerScope: (u, uid) => apiOwnerScope(u, uid),
    customerSummary: async () => ({}), customerHealth: async () => null,
  });
  const call = async (account, path) => (await quiet(() => run(mw, mkReq({ path, headers: sat.headers("tickets", "doku", { "X-Api-Actor": account.username }) })))).res;

  await call(nurA, "/alerts");
  assert.match(seen.at(-1), /al\.customer_id IN \(1\)/);
  await call(leer, "/alerts");
  assert.match(seen.at(-1), /AND FALSE/);
  await call(unbeschraenkt, "/alerts");
  assert.doesNotMatch(seen.at(-1), /al\.customer_id IN/);

  for (const [fremd, unbekannt] of [["/devices/g12/inventory", "/devices/g99/inventory"], ["/alerts/5", "/alerts/6"], [`/customers/${CB}/rmm`, "/customers/c-x/rmm"]]) {
    const f = await call(nurA, fremd);
    const u = await call(nurA, unbekannt);
    assert.equal(f.statusCode, 404, fremd);
    assert.deepEqual(f.body, u.body, `${fremd} byte-gleich zu ${unbekannt}`);
  }
  assert.equal((await call(unbeschraenkt, "/alerts/5")).statusCode, 200);
});

// --- Assistent: Kontext nur aus dem Kundenkreis --------------------------------------------------------
test("Assistent: Prompt nennt nur Kunden im Kreis; fremder Kunde im Seitenkontext liefert keine Topologie", async () => {
  process.env.ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY || "test-nur-attrappe";
  const queries = [];
  const pool = { query: async (sql, p) => {
    queries.push({ sql, p });
    if (/SELECT id, name FROM customers WHERE deleted_at IS NULL/.test(sql)) {
      const all = [{ id: 1, name: "Kunde A" }, { id: 2, name: `Kunde ${MARK_B}` }];
      if (/AND FALSE/.test(sql)) return { rows: [] };
      const m = /id IN \(([\d,]+)\)/.exec(sql);
      return { rows: m ? all.filter((c) => m[1].split(",").map(Number).includes(c.id)) : all };
    }
    return { rows: [] };
  } };
  let system = "";
  const handlers = {};
  const fakeApp = { get: (p, ...fns) => { handlers[`GET ${p}`] = fns.at(-1); }, post: (p, ...fns) => { handlers[`POST ${p}`] = fns.at(-1); } };
  const handoff = require("@emha/stack-core/assistant-handoff");
  require("./routes/assistant")(fakeApp, {
    ASSISTANT_HANDOFF: { ...handoff, createCatalogClient: () => ({ forUser: async () => [] }) },
    SERVICE_READY: false, DEVICE_TYPES: [], DOMAIN: "example.test", currentUser: () => "t",
    // Attrappe statt Anthropic: kein Aufruf nach außen, nur der Prompt wird festgehalten.
    anthropic: { messages: { create: async (args) => { system = args.system; return { content: [{ text: '{"understood": false, "message": "ok"}' }] }; } } },
    getPermissions: () => ({ set: new Set(), canWrite: false }), headerUtf8, pool, serviceAuth,
  });
  const interpret = handlers["POST /api/assistant/interpret"];
  const ask = async (account, pageContext) => {
    const req = mkReq({ method: "POST", path: "/api/assistant/interpret", headers: kit.headersFor(account), body: { message: "Was gibt es?", pageContext } });
    req.scope = await apiOwnerScope(account.username);
    const res = mkRes();
    await quiet(() => interpret(req, res));
    return res;
  };

  await ask(nurA, { customerId: 2 });
  assert.match(system, /Kunde A/);
  kit.assertNoMarker(system, [MARK_B]);
  assert.match(system, /KEIN KUNDE GEÖFFNET/, "fremder Kunde im Seitenkontext zählt wie keiner");
  assert.ok(!queries.some((q) => /FROM racks/.test(q.sql) && q.p && q.p[0] === 2), "keine Topologie des fremden Kunden gelesen");

  await ask(leer, {});
  assert.doesNotMatch(system, /Kunde A/);
  kit.assertNoMarker(system, [MARK_B]);

  await ask(unbeschraenkt, {});
  assert.match(system, new RegExp(MARK_B), "unbeschränkt: alle Kunden wie bisher");
});

// --- Uid des genannten Kontos (Vertrag kk2: X-Console-Uid, ?uid=, X-Api-Actor-Uid) ------------------------
test("Uid reist mit: X-Console-Uid bzw. ?uid= an forUser, ungültige Uid fällt weg; RMM-API nimmt X-Console-Uid", async () => {
  const seenUid = [];
  const spy = { ...scopes, forUser: (n, g, u) => { seenUid.push(u); return scopes.forUser(n, g, u); } };
  const m = require("./routes/search")({ get() {}, post() {}, use() {} }, {
    RECORD_TYPE_REGISTRY: [], getPermissions: () => ({ set: new Set() }), hasPermission: () => false,
    headerUtf8, isAdminReq: () => false, pool: {}, serviceAuth, stackPerms: {}, scopes: spy,
  });
  const authed = (headers) => { const r = mkReq({ headers }); serviceAuth.authenticateService(r, { app: "doku", allow: ["customers", "tickets"] }); return r; };
  await quiet(async () => {
    await m.callerScope(authed(as("customers", nurA, { "X-Console-Uid": "uid-123" })));
    await m.callerScope(authed(as("customers", nurA, { "X-Console-Uid": "bad uid!" })));
    await m.callerScope(authed(sat.headers("tickets", "doku")), { trusted: ["tickets"], user: nurA.username, uid: "uid-9" });
  });
  assert.deepEqual(seenUid, ["uid-123", undefined, "uid-9"]);

  const api = require("./lib/rmm-api");
  const owners = [];
  const mw = api.rmmApiRouter({
    getPool: () => ({ query: async () => ({ rows: [] }) }), dispatch: async () => ({ status: 500 }),
    ownerPermissions: async () => new Set(["rmm.view"]), ownerScope: (u, uid) => { owners.push(uid); return apiOwnerScope(u, uid); },
    customerSummary: async () => ({}), customerHealth: async () => null,
  });
  await quiet(() => run(mw, mkReq({ path: "/alerts", headers: sat.headers("tickets", "doku", { "X-Api-Actor": nurA.username, "X-Console-Uid": "uid-7" }) })));
  assert.deepEqual(owners, ["uid-7"]);
});
