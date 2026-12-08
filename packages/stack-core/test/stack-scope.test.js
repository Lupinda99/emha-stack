// stack-scope + Kundenkreis in stack-perms (Spec 2026-12-07 „Rechte je Kunde", 2.1, 4.1–4.5).
"use strict";
const { test, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const perms = require("../stack-perms");
const scopeMod = require("../stack-scope");
const kit = require("../scope-testkit");
const { createScope, scopeLock, ScopeDeniedError, SYSTEM, GLOBAL } = scopeMod;

const ENV_KEYS = ["SCOPE_ENFORCE", "NODE_ENV", "STACK_ENV", "STACK_PERMS_STRICT"];
let saved;
beforeEach(() => {
  saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  for (const k of ENV_KEYS) delete process.env[k];
  perms.clearCache();
});
afterEach(() => {
  for (const k of ENV_KEYS) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
  perms.clearCache();
});

// Lokale Tabelle: Kunde A (lokal 3, zentral c-a), B (7, c-b), C (12, c-c), D ohne central_id (20).
const LOCAL = [{ id: 3, central_id: "c-a" }, { id: 7, central_id: "c-b" }, { id: 12, central_id: "c-c" }, { id: 20, central_id: null }];
function localCustomers(centrals) {
  localCustomers.calls.push([...centrals]);
  return Promise.resolve(LOCAL.filter((r) => r.central_id && centrals.includes(r.central_id)));
}
localCustomers.calls = [];

const NOT_FOUND_BODY = { error: "Nicht gefunden." };
function make(extra = {}) {
  const calls = [];
  const reports = [];
  const scopes = {
    "nur-a": { mode: "beschraenkt", customers: ["c-a"], locations: {} },
    "a-und-c": { mode: "beschraenkt", customers: ["c-a", "c-c"], locations: { "c-b": ["5"] } },
    leer: { mode: "beschraenkt", customers: [], locations: {} },
    alle: { mode: "alle", customers: [], locations: {} },
    kaputt: { mode: "beschraenkt", customers: [{}] },
  };
  const s = createScope({
    app: "test",
    isAdmin: (req) => String(req.headers["x-authentik-groups"] || "").split("|").includes("admins"),
    username: (req) => req.headers["x-authentik-username"] || "",
    localCustomers,
    permissionsFor: async (u) => {
      calls.push(u);
      return { source: "rollen", roles: [], permissions: new Set(), scope: perms.effectiveScope({ scope: scopes[u] }) };
    },
    notFound: (req, res) => res.status(404).set("x-app", "test").json(NOT_FOUND_BODY),
    onDeny: (req, info) => reports.push(info),
    ...extra,
  });
  return { s, calls, reports };
}
const req = (user, more = {}) => ({ method: "GET", path: "/api/x", baseUrl: "", headers: { "x-authentik-username": user, ...(more.headers || {}) }, ...more });

// --- stack-perms ---------------------------------------------------------------------------------
test("normalizeScope: gültige Formen, Bereinigung, Einfrieren", () => {
  assert.deepEqual(perms.normalizeScope({ mode: "alle" }), { mode: "alle", customers: [], locations: {} });
  const s = perms.normalizeScope({ mode: "beschraenkt", customers: [" c-a ", "c-a", 17], locations: { "c-b": [4, "4", "x"] } });
  assert.deepEqual(s, { mode: "beschraenkt", customers: ["c-a", "17"], locations: { "c-b": ["4", "x"] } });
  assert.ok(Object.isFrozen(s) && Object.isFrozen(s.customers) && Object.isFrozen(s.locations["c-b"]));
  assert.deepEqual(perms.normalizeScope({ mode: "beschraenkt", customers: [] }), { mode: "beschraenkt", customers: [], locations: {} });
});

test("normalizeScope: alles Ungültige → null (ein kaputter Eintrag reicht)", () => {
  for (const bad of [null, undefined, "alle", [], { mode: "ALLE" }, { mode: "beschraenkt" }, { mode: "beschraenkt", customers: "c-a" },
    { mode: "beschraenkt", customers: ["c-a", ""] }, { mode: "beschraenkt", customers: [-1] }, { mode: "beschraenkt", customers: ["a\nb"] },
    { mode: "beschraenkt", customers: ["x".repeat(129)] }, { mode: "beschraenkt", customers: [], locations: [] },
    { mode: "beschraenkt", customers: [], locations: { a: "1" } }, { mode: "beschraenkt", customers: [], locations: { a: [null] } }]) {
    assert.equal(perms.normalizeScope(bad), null, JSON.stringify(bad));
  }
});

test("scopeEnforce: Vorgabe off, Synonyme, Unbekanntes gilt als on", () => {
  assert.equal(perms.scopeEnforce({}), "off");
  assert.equal(perms.scopeEnforce({ SCOPE_ENFORCE: " LOG " }), "log");
  assert.equal(perms.scopeEnforce({ SCOPE_ENFORCE: "true" }), "on");
  assert.equal(perms.scopeEnforce({ SCOPE_ENFORCE: "0" }), "off");
  const orig = console.error;
  console.error = () => {};
  try { assert.equal(perms.scopeEnforce({ SCOPE_ENFORCE: "jaa" }), "on"); } finally { console.error = orig; }
});

test("effectiveScope: fehlend/ungültig → bei off „alle“, sonst „beschränkt, leer“", () => {
  assert.equal(perms.effectiveScope({}).mode, "alle");
  assert.equal(perms.effectiveScope(null).mode, "alle");
  process.env.SCOPE_ENFORCE = "log";
  assert.deepEqual(perms.effectiveScope({}), perms.SCOPE_EMPTY);
  assert.deepEqual(perms.effectiveScope({ scope: { mode: "x" } }), perms.SCOPE_EMPTY);
  assert.equal(perms.effectiveScope({ scope: { mode: "alle" } }).mode, "alle");
});

test("permissionsFor reicht scope durch; fehlt es, gilt bei off „alle“ und bei on „beschränkt, leer“", async () => {
  const table = { u1: { mode: "beschraenkt", customers: ["c-a"], locations: { "c-b": ["9"] } }, u2: undefined, u3: { mode: "kaputt" } };
  const stub = kit.settingsStub({ app: "doku", scopes: table, permissions: ["doku.write", "gibt-es-nicht"] });
  try {
    const a1 = await perms.permissionsFor("u1");
    assert.deepEqual(a1.scope, { mode: "beschraenkt", customers: ["c-a"], locations: { "c-b": ["9"] } });
    assert.deepEqual([...a1.permissions], ["doku.write"]);
    assert.equal(a1.source, "rollen");
    const off = await perms.permissionsFor("u2");
    assert.equal(off.scope.mode, "alle");
    assert.equal(off.scopeFallback, undefined);
    // derselbe Cache-Eintrag, aber jetzt durchgesetzt → leer
    process.env.SCOPE_ENFORCE = "on";
    const warn = console.warn;
    console.warn = () => {};
    try {
      const on = await perms.permissionsFor("u2");
      assert.deepEqual(on.scope, perms.SCOPE_EMPTY);
      assert.equal(on.scopeFallback, "fehlt");
      const bad = await perms.permissionsFor("u3");
      assert.deepEqual(bad.scope, perms.SCOPE_EMPTY);
      assert.equal(bad.scopeFallback, "ungueltig");
    } finally { console.warn = warn; }
    assert.equal(stub.calls.filter((u) => u === "u2").length, 1, "zweiter Abruf kommt aus dem Cache");
  } finally {
    stub.restore();
  }
});

test("permissionsFor: settings weg → letzte Antwort samt Kundenkreis; ohne Antwort gesperrt = leer (nur wenn nicht off)", async () => {
  const stub = kit.settingsStub({ app: "doku", scopes: { u1: { mode: "beschraenkt", customers: ["c-a"] } } });
  const warn = console.warn;
  console.warn = () => {};
  const realNow = Date.now;
  try {
    await perms.permissionsFor("u1");
    globalThis.fetch = async () => { throw new Error("weg"); };
    Date.now = () => realNow() + 2 * 60 * 1000; // nicht mehr frisch
    const cached = await perms.permissionsFor("u1");
    assert.deepEqual(cached.scope.customers, ["c-a"]);
    assert.ok(cached.cachedAt);
    const lockedOff = await perms.permissionsFor("niemand");
    assert.equal(lockedOff.source, "gesperrt");
    assert.equal(lockedOff.scope.mode, "alle", "bei off ändert sich nichts");
    process.env.SCOPE_ENFORCE = "on";
    const lockedOn = await perms.permissionsFor("niemand");
    assert.deepEqual(lockedOn.scope, perms.SCOPE_EMPTY);
    assert.equal(lockedOn.scopeFallback, "gesperrt");
    assert.deepEqual((await perms.permissionsFor("")).scope, perms.SCOPE_EMPTY);
  } finally {
    Date.now = realNow;
    console.warn = warn;
    stub.restore();
  }
});

test("permissionsFor: settings länger als 1 h weg → Kreis „beschränkt, leer“ (veraltet), Rechte bleiben; off unverändert (Review N1)", async () => {
  const stub = kit.settingsStub({ app: "doku", scopes: { u1: { mode: "alle" } } });
  const warn = console.warn;
  console.warn = () => {};
  const realNow = Date.now;
  try {
    process.env.SCOPE_ENFORCE = "on";
    const fresh = await perms.permissionsFor("u1");
    assert.equal(fresh.scope.mode, "alle");
    globalThis.fetch = async () => { throw new Error("weg"); };
    Date.now = () => realNow() + 30 * 60 * 1000;
    assert.equal((await perms.permissionsFor("u1")).scope.mode, "alle", "nach 30 min noch die letzte Antwort");
    Date.now = () => realNow() + perms.SCOPE_STALE_MAX_MS + 1000;
    const stale = await perms.permissionsFor("u1");
    assert.deepEqual(stale.scope, perms.SCOPE_EMPTY);
    assert.equal(stale.scopeFallback, "veraltet");
    assert.deepEqual([...stale.permissions], [...fresh.permissions], "Rechte gelten weiter bis 8 h");
    process.env.SCOPE_ENFORCE = "off";
    assert.equal((await perms.permissionsFor("u1")).scope.mode, "alle");
  } finally {
    Date.now = realNow;
    console.warn = warn;
    stub.restore();
  }
});

// Laute Meldungen einsammeln statt in die Testausgabe zu schreiben.
async function quiet(fn) {
  const orig = { warn: console.warn, error: console.error };
  const lines = { warn: [], error: [] };
  console.warn = (...a) => lines.warn.push(a.join(" "));
  console.error = (...a) => lines.error.push(a.join(" "));
  try { await fn(lines); } finally { console.warn = orig.warn; console.error = orig.error; }
  return lines;
}

test("ohne Dienstschlüssel und ohne Produktionskennung: off „alle“, log/on fail-closed „beschränkt, leer“ und laut (Review W1 Nr. 6)", async (t) => {
  const savedOff = process.env.SERVICE_OFF;
  process.env.SERVICE_OFF = "settings"; // Anbindung an settings abgeschaltet = kein Dienstschlüssel
  t.after(() => { if (savedOff === undefined) delete process.env.SERVICE_OFF; else process.env.SERVICE_OFF = savedOff; });
  assert.equal(require("../service-auth").canCall("settings"), false);
  perms.resetHealth();
  const off = await perms.permissionsFor("u1");
  assert.equal(off.source, "standard");
  assert.equal(off.scope.mode, "alle", "off: wie bisher");
  assert.equal(perms.healthLine(), "ok");
  for (const mode of ["on", "log"]) {
    process.env.SCOPE_ENFORCE = mode;
    perms.resetHealth();
    const lines = await quiet(async () => {
      const a = await perms.permissionsFor("u1");
      assert.deepEqual(a.scope, perms.SCOPE_EMPTY, `${mode}: nie still „alle“`);
      assert.equal(a.scopeFallback, "kein-secret");
      assert.deepEqual([...a.permissions].sort(), [...perms.STANDARD_KEYS].sort(), "Rechte (Entwicklung) unverändert");
      assert.deepEqual(perms.effectiveScope(a), perms.SCOPE_EMPTY);
    });
    assert.ok(lines.error.some((l) => /KEIN Dienst-Schlüssel/.test(l) && l.includes(`SCOPE_ENFORCE=${mode}`)), "laut im Log");
    const h = perms.scopeHealth();
    assert.equal(h.state, "kein-secret");
    assert.equal(h.scopeAffected, true);
    assert.match(perms.healthLine(), /^ok \(kundenkreis: kein-secret/);
  }
  perms.resetHealth();
});

test("scopeHealth/healthLine: ok → gestoert → veraltet (laut, /healthz) → ok; gesperrt ohne je eine Antwort (Review W1 Nr. 5)", async () => {
  const stub = kit.settingsStub({ app: "doku", scopes: { u1: { mode: "beschraenkt", customers: ["c-a"] } } });
  const realNow = Date.now;
  const realFetch = globalThis.fetch;
  try {
    process.env.SCOPE_ENFORCE = "on";
    perms.resetHealth();
    assert.equal(perms.scopeHealth().state, "ok", "vor der ersten Anfrage");
    const lines = await quiet(async (l) => {
      await perms.permissionsFor("u1");
      assert.equal(perms.scopeHealth().state, "ok");
      const t0 = realNow();
      const okFetch = globalThis.fetch;
      globalThis.fetch = async () => { throw new Error("weg"); };
      Date.now = () => t0 + 2 * 60 * 1000;
      await perms.permissionsFor("u1");
      assert.equal(perms.scopeHealth().state, "gestoert");
      assert.equal(perms.scopeHealth().scopeAffected, false, "letzte Kreise gelten noch");
      assert.equal(perms.healthLine(), "ok");
      assert.equal(l.error.length, 0, "gestört allein ist nicht laut");
      Date.now = () => t0 + perms.SCOPE_STALE_MAX_MS + 1000;
      const stale = await perms.permissionsFor("u1");
      assert.equal(stale.scopeFallback, "veraltet");
      const h = perms.scopeHealth();
      assert.equal(h.state, "veraltet");
      assert.equal(h.scopeAffected, true);
      assert.match(perms.healthLine(), /^ok \(kundenkreis: veraltet, seit 60 min; SCOPE_ENFORCE=on/);
      assert.equal(l.error.filter((x) => /KUNDENKREIS VERALTET/.test(x)).length, 1, "genau einmal laut");
      await perms.permissionsFor("u1");
      perms.scopeHealth();
      assert.equal(l.error.filter((x) => /KUNDENKREIS VERALTET/.test(x)).length, 1, "nicht bei jeder Anfrage");
      // off: der Kreis ist nicht betroffen, /healthz bleibt "ok"
      process.env.SCOPE_ENFORCE = "off";
      assert.equal(perms.scopeHealth().scopeAffected, false);
      assert.equal(perms.healthLine(), "ok");
      process.env.SCOPE_ENFORCE = "on";
      // settings wieder da
      globalThis.fetch = okFetch;
      perms.clearCache();
      await perms.permissionsFor("u1");
      assert.equal(perms.scopeHealth().state, "ok");
      assert.ok(l.warn.some((x) => /wieder erreichbar \(vorher: veraltet\)/.test(x)));
    });
    assert.ok(lines.error.length >= 1);
    // Neustart während des Ausfalls: nie eine Antwort → gesperrt
    perms.resetHealth();
    perms.clearCache();
    globalThis.fetch = async () => { throw new Error("weg"); };
    const l2 = await quiet(async () => {
      const a = await perms.permissionsFor("u1");
      assert.equal(a.source, "gesperrt");
    });
    assert.equal(perms.scopeHealth().state, "gesperrt");
    assert.match(perms.healthLine(), /^ok \(kundenkreis: gesperrt/);
    assert.ok(l2.error.some((x) => /RECHTE GESPERRT/.test(x)));
  } finally {
    Date.now = realNow;
    globalThis.fetch = realFetch;
    stub.restore();
    perms.resetHealth();
  }
});

test("permissionsFor schickt die Uid als &uid= mit; Cache je Benutzer und Uid; createScope/forUser/createGuard reichen sie durch", async () => {
  const stub = kit.settingsStub({ app: "doku", scopes: { u1: { mode: "alle" } } });
  try {
    await perms.permissionsFor("u1");
    await perms.permissionsFor("u1", " ak-uid-1 ");
    await perms.permissionsFor("u1", "ak-uid-1");
    await perms.permissionsFor("u1", "ak-uid-2");
    await perms.permissionsFor("u1", "bad\nuid");
    assert.deepEqual(stub.requests, [
      { user: "u1", uid: null }, { user: "u1", uid: "ak-uid-1" }, { user: "u1", uid: "ak-uid-2" },
    ], "ungültige Uid = ohne Uid (Cache-Treffer), gleiche Uid aus dem Cache");
    process.env.SCOPE_ENFORCE = "on";
    const s = createScope({ app: "t", isAdmin: () => false, username: (r) => r.headers["x-authentik-username"], localCustomers });
    await s.load(req("u1", { headers: { "x-authentik-username": "u1", "x-authentik-uid": "ak-uid-3" } }));
    await s.forUser("u1", [], "ak-uid-4");
    const g = perms.createGuard({ isAdmin: () => false, username: () => "u1" });
    await g.load({ headers: {}, get: (n) => (n === "x-authentik-uid" ? "ak-uid-5" : undefined) });
    assert.deepEqual(stub.requests.slice(3).map((r) => r.uid), ["ak-uid-3", "ak-uid-4", "ak-uid-5"]);
  } finally {
    stub.restore();
  }
});

test("createGuard: Admin-Antwort trägt „alle“", async () => {
  const g = perms.createGuard({ isAdmin: () => true, username: () => "x" });
  const a = await g.load({});
  assert.equal(a.scope.mode, "alle");
});

// --- createScope / req.scope ---------------------------------------------------------------------
test("createScope prüft seine Optionen", () => {
  assert.throws(() => createScope({}), /app/);
  assert.throws(() => createScope({ app: "x", isAdmin: () => false, username: () => "" }), /localCustomers/);
  assert.doesNotThrow(() => createScope({ app: "x", isAdmin: () => false, username: () => "", idType: "text" }));
  assert.throws(() => createScope({ app: "x", isAdmin: () => false, username: () => "", localCustomers, idType: "uuid" }), /idType/);
});

test("off (Vorgabe): req.scope ist „alle“, ohne Abruf bei settings", async () => {
  const { s, calls } = make();
  const r = req("nur-a");
  const sc = await s.load(r);
  assert.equal(r.scope, sc);
  assert.equal(sc.all, true);
  assert.equal(sc.mode, "off");
  assert.equal(sc.restricted, false);
  assert.equal(sc.sql("t.customer_id"), "TRUE");
  assert.deepEqual(calls, []);
});

test("on: beschränkt auf A → lokale IDs, SQL-Baustein, has/hasCentral, filterRows", async () => {
  process.env.SCOPE_ENFORCE = "on";
  const { s } = make();
  const sc = await s.load(req("a-und-c"));
  assert.equal(sc.all, false);
  assert.equal(sc.restricted, true);
  assert.deepEqual([...sc.localIds].sort((a, b) => a - b), [3, 12]);
  assert.deepEqual([...sc.partial], [[7, ["5"]]], "B nur über Standort: teilweise, nicht in localIds");
  assert.equal(sc.has(3), true);
  assert.equal(sc.has("12"), true);
  assert.equal(sc.has(7), false, "teilweise sichtbar zählt als nicht sichtbar");
  assert.equal(sc.has(null), false);
  assert.equal(sc.has("3 OR 1=1"), false);
  assert.equal(sc.hasCentral("c-a"), true);
  assert.equal(sc.hasCentral("c-b"), false);
  assert.equal(sc.sql("al.customer_id"), "al.customer_id IN (3,12)");
  assert.equal(sc.sqlOrGlobal("customer_id"), "(customer_id IS NULL OR customer_id IN (3,12))");
  assert.deepEqual(sc.filterRows([{ c: 3 }, { c: 7 }, { c: null }, { c: 12 }], "c"), [{ c: 3 }, { c: 12 }]);
  assert.deepEqual(sc.filterRows([{ x: { c: 7 } }, { x: { c: 3 } }], (r) => r.x.c), [{ x: { c: 3 } }]);
  for (const bad of ["c; DROP TABLE x", "a.b.c", "", null, "1col"]) assert.throws(() => sc.sql(bad), TypeError);
});

test("on: „beschränkt, leer“ und ungültiger Kreis → FALSE / nur globale Zeilen", async () => {
  process.env.SCOPE_ENFORCE = "on";
  const { s } = make();
  for (const u of ["leer", "kaputt", "unbekannt"]) {
    const sc = await s.load(req(u));
    assert.equal(sc.all, false, u);
    assert.equal(sc.sql("customer_id"), "FALSE");
    assert.equal(sc.sqlOrGlobal("t.customer_id"), "t.customer_id IS NULL");
    assert.deepEqual(sc.filterRows([{ c: 3 }], "c"), []);
  }
});

test("Kunde ohne central_id und zentrale IDs ohne lokale Zeile bleiben unsichtbar", async () => {
  process.env.SCOPE_ENFORCE = "on";
  const { s } = make({ localCustomers: async () => [{ id: 3, central_id: "c-a" }, { id: 20, central_id: null }, { id: "x", central_id: "c-a" }, null] });
  const sc = await s.load(req("nur-a"));
  assert.deepEqual([...sc.localIds], [3]);
});

test("unbeschränkt und Superuser: alle, localCustomers wird nicht gefragt", async () => {
  process.env.SCOPE_ENFORCE = "on";
  const { s, calls } = make();
  localCustomers.calls = [];
  assert.equal((await s.load(req("alle"))).all, true);
  assert.equal((await s.load(req("nur-a", { headers: { "x-authentik-username": "nur-a", "x-authentik-groups": "admins" } }))).all, true);
  assert.deepEqual(calls, ["alle"], "Superuser: keine Rechte-Abfrage");
  assert.deepEqual(localCustomers.calls, []);
});

test("load: einmal je Anfrage, auch bei gleichzeitigen Aufrufen; req.permAnswer wird genutzt", async () => {
  process.env.SCOPE_ENFORCE = "on";
  const { s, calls } = make();
  const r = req("nur-a");
  const [a, b] = await Promise.all([s.load(r), s.load(r)]);
  assert.equal(a, b);
  assert.deepEqual(calls, ["nur-a"]);
  const r2 = req("nur-a", { permAnswer: { source: "rollen", permissions: new Set(), scope: { mode: "alle", customers: [], locations: {} } } });
  assert.equal((await s.load(r2)).all, true);
  assert.deepEqual(calls, ["nur-a"]);
});

test("idType text (Kundenstamm): lokale ID = zentrale ID, sicher gequotet", async () => {
  process.env.SCOPE_ENFORCE = "on";
  const s = createScope({
    app: "customers", idType: "text", isAdmin: () => false, username: () => "u",
    permissionsFor: async () => ({ scope: { mode: "beschraenkt", customers: ["b-2", "a-1", "o'neil"], locations: {} } }),
  });
  const sc = await s.load(req("u"));
  assert.equal(sc.sql("c.id"), "c.id IN ('a-1','b-2')", "Kennung mit Anführungszeichen fällt heraus");
  assert.equal(sc.has("a-1"), true);
  assert.equal(sc.has("o'neil"), false);
});

test("require: fremdes oder leeres Ziel → ScopeDeniedError (404); errorHandler antwortet wie die App", async () => {
  process.env.SCOPE_ENFORCE = "on";
  const { s, reports } = make();
  const sc = await s.load(req("nur-a"));
  assert.equal(sc.require(3), true);
  assert.equal(sc.require([3, "3"]), true);
  assert.throws(() => sc.require([3, 7]), (e) => e instanceof ScopeDeniedError && e.status === 404);
  assert.throws(() => sc.require(null), ScopeDeniedError);
  assert.equal(reports.at(-1).reason, "fremder-kunde");
  const handler = s.errorHandler();
  const out = await kit.runMiddleware((rq, rs, next) => handler(new ScopeDeniedError(), rq, rs, next));
  assert.equal(out.status, 404);
  assert.deepEqual(out.json, NOT_FOUND_BODY);
  const passed = await kit.runMiddleware((rq, rs, next) => handler(new Error("x"), rq, rs, next));
  assert.equal(passed.next, true);
  assert.equal(passed.err.message, "x");
});

test("require([]): beschränkt → ScopeDeniedError, unbeschränkt/Superuser/off true, log meldet (Review M3)", async () => {
  process.env.SCOPE_ENFORCE = "on";
  const { s, reports } = make();
  const restricted = await s.load(req("nur-a"));
  assert.throws(() => restricted.require([]), ScopeDeniedError);
  assert.equal(reports.at(-1).reason, "leere-zielliste");
  assert.equal((await s.load(req("alle"))).require([]), true);
  assert.equal((await s.load(req("x", { headers: { "x-authentik-username": "x", "x-authentik-groups": "admins" } }))).require([]), true);
  assert.equal(SYSTEM.require([]), true);
  process.env.SCOPE_ENFORCE = "log";
  const logged = make();
  assert.equal((await logged.s.load(req("nur-a"))).require([]), true);
  assert.equal(logged.reports.at(-1).reason, "log-require");
  delete process.env.SCOPE_ENFORCE;
  assert.equal((await make().s.load(req("nur-a"))).require([]), true, "off");
});

test("notFound je Stelle und je Regel: require(ids, { notFound }), rule.notFound, errorHandler (Review M5)", async () => {
  process.env.SCOPE_ENFORCE = "on";
  const { s } = make();
  const device404 = (rq, rs) => rs.status(404).json({ error: "Gerät nicht gefunden" });
  const sc = await s.load(req("nur-a"));
  const err = (() => { try { sc.require(7, { notFound: device404 }); } catch (e) { return e; } })();
  assert.ok(err instanceof ScopeDeniedError);
  assert.equal(err.notFound, device404);
  const handler = s.errorHandler();
  const viaErr = await kit.runMiddleware((rq, rs, next) => handler(err, rq, rs, next));
  assert.deepEqual(viaErr.json, { error: "Gerät nicht gefunden" });

  // Regel mit eigener 404: Riegel UND ScopeDeniedError aus dem Handler dieser Route nehmen sie.
  const g = s.guard([
    { path: "/api/devices/:id", class: "kunde", customer: "id", notFound: device404 },
    { method: "GET", path: "/api/devices", class: "liste", notFound: device404 },
    { path: "/api/customers/:id", class: "kunde", customer: "id" },
  ]);
  const fremd = await through(g, "nur-a", "GET", "/api/devices/7");
  assert.deepEqual(fremd.json, { error: "Gerät nicht gefunden" });
  const app404 = await through(g, "nur-a", "GET", "/api/customers/7");
  assert.deepEqual(app404.json, NOT_FOUND_BODY, "ohne Regel-404 die der App");
  const list = await through(g, "nur-a", "GET", "/api/devices");
  assert.equal(list.next, true);
  const fromHandler = await kit.runMiddleware((rq, rs, next) => handler(new ScopeDeniedError(), list.req, rs, next));
  assert.deepEqual(fromHandler.json, { error: "Gerät nicht gefunden" }, "ScopeDeniedError im liste-Handler → 404 der Regel");
  assert.throws(() => s.guard([{ path: "/api/x", class: "liste", notFound: "x" }]), /notFound/);
});

test("guard: RegExp-Regel ohne ^ wird abgelehnt (Review N7)", () => {
  const { s } = make();
  assert.throws(() => s.guard([{ path: /\/api\/checks\/(\d+)$/, class: "kunde", customer: "1" }]), /verankert/);
  assert.doesNotThrow(() => s.guard([{ path: /^\/api\/checks\/(\d+)$/, class: "kunde", customer: "1" }]));
});

test("compilePattern: Express-Einschränkung :id(\\d+) wird übernommen, Unbrauchbares beim Start abgelehnt (Review W1 Nr. 8)", () => {
  const { compilePattern, compileScopeMap, classifyRoute } = scopeMod;
  const re = compilePattern("/api/checks/:id(\\d+)");
  assert.ok(re.test("/api/checks/17"));
  assert.ok(!re.test("/api/checks/abc"), "vorher traf die Regel jedes Segment");
  assert.ok(!re.test("/api/checks/17/x"));
  // Eine spätere, strengere Regel wird nicht mehr verdeckt: /api/checks/stats fällt durch zur nächsten Regel.
  const compiled = compileScopeMap([
    { path: "/api/checks/:id(\\d+)", class: "kunde", customer: "id" },
    { method: "GET", path: "/api/checks/stats", class: "nur-unbeschraenkt" },
  ]);
  assert.equal(classifyRoute(compiled, "GET", "/api/checks/stats").cls, "nur-unbeschraenkt");
  const hit = classifyRoute(compiled, "DELETE", "/api/checks/42");
  assert.equal(hit.cls, "kunde");
  assert.equal(hit.params.id, "42");
  // Mehrere Einschränkungen, Alternativen, optional
  const multi = compilePattern("/api/rmm/:kind(job|run)/:id(\\d+)/*");
  assert.ok(multi.test("/api/rmm/job/3") && multi.test("/api/RMM/Run/3/log") && !multi.test("/api/rmm/check/3"));
  const opt = compilePattern("/api/x/:id(\\d+)?");
  assert.ok(opt.test("/api/x") && opt.test("/api/x/5") && !opt.test("/api/x/a"), "wie Express: Schrägstrich davor ebenfalls optional");
  assert.ok(compilePattern("/api/y/:id?").test("/api/y"), "auch ohne Einschränkung");
  // Ablehnen: leer, Klammern (Express liest nur bis zur ersten „)“), ungültiger Ausdruck
  assert.throws(() => compilePattern("/api/x/:id()"), /leer/);
  assert.throws(() => compilePattern("/api/x/:id((?:a|b))"), /Klammern/);
  assert.throws(() => compilePattern("/api/x/:id([a-)"), /kein gültiger Ausdruck/);
  assert.throws(() => compileScopeMap([{ path: "/api/x/:id(", class: "liste" }]), TypeError);
});

test("log: alles offen (TRUE, has true, require ok), aber gemeldet; restricted und strict gesetzt", async () => {
  process.env.SCOPE_ENFORCE = "log";
  const { s, reports } = make();
  const sc = await s.load(req("nur-a"));
  assert.equal(sc.all, true);
  assert.equal(sc.mode, "log");
  assert.equal(sc.restricted, true);
  assert.equal(sc.strict.all, false);
  assert.equal(sc.sql("customer_id"), "TRUE");
  assert.equal(sc.has(7), true);
  assert.equal(sc.require([7]), true);
  assert.equal(sc.filterRows([{ c: 3 }, { c: 7 }], "c").length, 2);
  assert.ok(reports.length >= 3);
  assert.ok(reports.every((r) => r.enforced === false));
  assert.equal(reports.find((r) => r.reason === "log-filterRows").hidden, 1);
  // Listen-Baustein: bleibt offen, meldet aber, dass die Liste bei „on" gefiltert würde.
  assert.ok(reports.some((r) => r.reason === "log-sql"), "sql() meldet im Probebetrieb");
  const before = reports.length;
  assert.equal(sc.sqlOrGlobal("customer_id"), "TRUE");
  assert.equal(reports.length, before + 1);
  assert.equal(reports.at(-1).reason, "log-sql");
});

test("log: unbeschränkte Konten melden bei sql() nichts", async () => {
  process.env.SCOPE_ENFORCE = "log";
  const { s, reports } = make();
  const sc = await s.load(req("alle"));
  assert.equal(sc.sql("customer_id"), "TRUE");
  assert.equal(sc.sqlOrGlobal("customer_id"), "TRUE");
  assert.deepEqual(reports, []);
});

test("log: Fehler beim Auflösen bricht nichts (offen + Meldung); on: Fehler geht weiter", async () => {
  process.env.SCOPE_ENFORCE = "log";
  const { s, reports } = make({ localCustomers: async () => { throw new Error("db weg"); } });
  assert.equal((await s.load(req("nur-a"))).all, true);
  assert.match(reports[0].reason, /db weg/);
  process.env.SCOPE_ENFORCE = "on";
  await assert.rejects(s.load(req("nur-a")), /db weg/);
});

test("forUser: Admin nur mit geprüften Gruppen, sonst Kundenkreis des Benutzers", async () => {
  const { s } = make();
  assert.equal((await s.forUser("nur-a")).all, true, "off");
  process.env.SCOPE_ENFORCE = "on";
  assert.equal((await s.forUser("nur-a", ["admins"])).all, true);
  const sc = await s.forUser("nur-a", []);
  assert.deepEqual([...sc.localIds], [3]);
  assert.equal((await s.forUser("nur-a", "admins")).all, false, "Gruppen nur als geprüfte Liste");
  assert.equal((await s.forUser("")).all, false);
});

test("SYSTEM ist ausdrücklich „alle“ und eingefroren", () => {
  assert.equal(SYSTEM.all, true);
  assert.equal(SYSTEM.mode, "system");
  assert.equal(SYSTEM.sql("customer_id"), "TRUE");
  assert.ok(Object.isFrozen(SYSTEM));
  assert.equal(make().s.SYSTEM, SYSTEM);
});

// --- guard (Riegel) ------------------------------------------------------------------------------
const DB = { tickets: { 1: 3, 2: 7, 4: null }, checks: { 5: GLOBAL } };
const MAP = [
  { path: "/api/internal/*", class: "intern" },
  { path: "/api/agent/*", class: "agent" },
  { method: "GET", path: "/api/me", class: "global" },
  { path: "/api/customers/:id/*", class: "kunde", customer: "id" },
  { path: "/api/tickets/:tid/*", class: "kunde", customer: async (p) => (p.tid in DB.tickets ? DB.tickets[p.tid] : undefined) },
  { path: /^\/api\/checks\/(\d+)$/, class: "kunde", customer: (p) => DB.checks[p[1]] ?? 3 },
  { method: "POST", path: "/api/link", class: "kunde", customer: () => [3, 7] },
  { method: "GET,HEAD", path: "/api/tickets", class: "liste" },
  { path: "/api/rmm/flags", class: "nur-unbeschraenkt" },
  { path: "/r/:token", class: "oeffentlich" },
  { path: "/export/:id", class: "kunde", customer: "id" },
];
const RESOLVE_FAIL = [{ path: "/api/boom/:id", class: "kunde", customer: () => { throw new Error("lookup kaputt"); } }];

async function through(guard, user, method, path, more = {}) {
  return kit.runMiddleware(guard, { method, path, headers: { "x-authentik-username": user, ...(more.headers || {}) } });
}

test("guard: compileScopeMap lehnt unbekannte Klassen und kunde ohne customer ab", () => {
  const { s } = make();
  assert.throws(() => s.guard([{ path: "/api/x", class: "kunden" }]), /unbekannte Klasse/);
  assert.throws(() => s.guard([{ path: "/api/x", class: "kunde" }]), /customer/);
  assert.throws(() => s.guard([{ path: "api/x", class: "liste" }]), /beginnen/);
  assert.throws(() => s.guard({}), /Liste/);
});

test("guard on, beschränkt auf A: Klassen wie in 4.2", async () => {
  process.env.SCOPE_ENFORCE = "on";
  const { s, reports } = make();
  const g = s.guard([...MAP, ...RESOLVE_FAIL]);
  const ok = async (m, p) => assert.equal((await through(g, "nur-a", m, p)).next, true, `${m} ${p} sollte durch`);
  const no = async (m, p, reason) => {
    const out = await through(g, "nur-a", m, p);
    assert.equal(out.status, 404, `${m} ${p} sollte 404 sein`);
    assert.deepEqual(out.json, NOT_FOUND_BODY);
    if (reason) assert.equal(reports.at(-1).reason, reason);
  };
  await ok("GET", "/api/customers/3");
  await ok("DELETE", "/api/customers/3/devices/9");
  await no("GET", "/api/customers/7", "fremder-kunde");
  await no("GET", "/api/customers/abc");
  await ok("PUT", "/api/tickets/1/comments");
  await no("GET", "/api/tickets/2", "fremder-kunde");
  await no("GET", "/api/tickets/4", "unbekannt");
  await no("GET", "/api/tickets/999", "unbekannt");
  await ok("GET", "/api/checks/5");
  await no("PUT", "/api/checks/5", "global-aendern");
  await ok("GET", "/api/checks/6");
  await no("POST", "/api/link", "fremder-kunde");
  await ok("GET", "/api/tickets");
  await ok("HEAD", "/api/tickets");
  await no("POST", "/api/tickets", "nicht-eingeordnet");
  await ok("GET", "/api/me");
  await no("GET", "/api/rmm/flags", "nur-unbeschraenkt");
  await no("GET", "/api/neu-und-vergessen", "nicht-eingeordnet");
  await ok("GET", "/index.html");
  await ok("GET", "/r/abc");
  await no("GET", "/export/7");
  await ok("GET", "/API/Customers/3/");
  const err = await through(g, "nur-a", "GET", "/api/boom/1");
  assert.equal(err.next, true);
  assert.match(err.err.message, /lookup kaputt/);
});

test("guard: 404 des Riegels ist byte-gleich zur 404 der App", async () => {
  process.env.SCOPE_ENFORCE = "on";
  const { s } = make();
  const g = s.guard(MAP);
  const fremd = await through(g, "nur-a", "GET", "/api/customers/7");
  const app404 = await kit.runMiddleware((rq, rs) => s.deny(rq, rs));
  kit.assertSame404(fremd, app404);
});

test("guard: unbeschränkt/Superuser unberührt, Auflöser wird nicht gerufen; intern ohne Rechte-Abfrage", async () => {
  process.env.SCOPE_ENFORCE = "on";
  let resolved = 0;
  const { s, calls } = make();
  const g = s.guard([{ path: "/api/tickets/:id", class: "kunde", customer: () => { resolved += 1; return 7; } }, ...MAP]);
  assert.equal((await through(g, "alle", "GET", "/api/tickets/2")).next, true);
  assert.equal((await through(g, "alle", "GET", "/api/rmm/flags")).next, true);
  assert.equal((await through(g, "alle", "GET", "/api/nicht-eingeordnet")).next, true);
  assert.equal((await through(g, "x", "GET", "/api/rmm/flags", { headers: { "x-authentik-groups": "admins" } })).next, true);
  assert.equal(resolved, 0);
  calls.length = 0;
  assert.equal((await through(g, "nur-a", "POST", "/api/internal/sync")).next, true);
  assert.equal((await through(g, "nur-a", "POST", "/api/agent/checkin")).next, true);
  assert.deepEqual(calls, []);
});

test("guard: „beschränkt, leer“ → jede kunde-Route 404, liste durch", async () => {
  process.env.SCOPE_ENFORCE = "on";
  const { s } = make();
  const g = s.guard(MAP);
  assert.equal((await through(g, "leer", "GET", "/api/customers/3")).status, 404);
  assert.equal((await through(g, "leer", "GET", "/api/tickets/1")).status, 404);
  const list = await through(g, "leer", "GET", "/api/tickets");
  assert.equal(list.next, true);
  assert.equal(list.req.scope.sql("customer_id"), "FALSE");
});

test("guard log: nichts verweigert, aber jede Ablehnung gemeldet", async () => {
  process.env.SCOPE_ENFORCE = "log";
  const { s, reports } = make();
  const g = s.guard(MAP);
  for (const p of ["/api/customers/7", "/api/rmm/flags", "/api/unbekannt"]) assert.equal((await through(g, "nur-a", "GET", p)).next, true, p);
  assert.deepEqual(reports.map((r) => [r.reason, r.enforced]), [["fremder-kunde", false], ["nur-unbeschraenkt", false], ["nicht-eingeordnet", false]]);
});

test("guard off: kein Abruf, alles durch", async () => {
  const { s, calls } = make();
  const g = s.guard(MAP);
  assert.equal((await through(g, "nur-a", "GET", "/api/customers/7")).next, true);
  assert.deepEqual(calls, []);
});

test("guard.classify und eigenes covers", () => {
  const { s } = make();
  const g = s.guard(MAP, { covers: /^\/(api|export)\//i });
  assert.equal(g.classify("GET", "/api/customers/3/x").cls, "kunde");
  assert.equal(g.classify("GET", "/api/customers/3/x").params.id, "3");
  assert.equal(g.classify("POST", "/api/me"), null);
  assert.ok(g.covers.test("/export/1"));
});

// --- scopeLock -----------------------------------------------------------------------------------
function lock(extra = {}) {
  const reports = [];
  const mw = scopeLock({
    app: "know",
    isAdmin: (r) => r.headers["x-authentik-groups"] === "admins",
    username: (r) => r.headers["x-authentik-username"],
    permissionsFor: kit.permissionsStub("c-a"),
    onDeny: (r, info) => reports.push(info),
    ...extra,
  });
  return { mw, reports };
}

test("scopeLock: off nichts; on beschränkte Konten 403 auf /api, interne Pfade und Seiten frei", async () => {
  const { mw, reports } = lock();
  const run = (acc, path, method = "GET") => kit.runMiddleware(mw, { method, path, headers: kit.headersFor(acc) });
  assert.equal((await run("nurA", "/api/entries")).next, true, "off");
  process.env.SCOPE_ENFORCE = "on";
  for (const acc of ["nurA", "leer"]) {
    const out = await run(acc, "/api/entries");
    assert.equal(out.status, 403);
    assert.equal(out.json.scopeLocked, true);
    assert.equal(out.json.error, scopeMod.LOCK_MESSAGE);
  }
  assert.equal((await run("nurA", "/api/internal/x")).next, true);
  assert.equal((await run("nurA", "/index.html")).next, true);
  assert.equal((await run("unbeschraenkt", "/api/entries")).next, true);
  const admin = await kit.runMiddleware(mw, { path: "/api/entries", headers: { "x-authentik-username": "scope-admin", "x-authentik-groups": "admins" } });
  assert.equal(admin.next, true);
  assert.equal((await kit.runMiddleware(mw, { path: "/api/entries", headers: { "x-authentik-username": "fremd" } })).status, 403, "ohne scope = leer");
  process.env.SCOPE_ENFORCE = "log";
  assert.equal((await run("nurA", "/api/entries", "POST")).next, true);
  assert.equal(reports.at(-1).enforced, false);
  assert.equal(reports.at(-1).reason, "app-gesperrt");
});

// Probebetrieb 12-07: in know liegt auch das Handbuch (Kapitel aus Dateien, ohne Kundenbezug). Mit
// `readable` bleiben einzelne Pfade zum LESEN offen; Schreiben und alles andere bleibt gesperrt.
test("scopeLock: readable öffnet einzelne Pfade nur für GET/HEAD", async () => {
  const saved = process.env.SCOPE_ENFORCE;
  const { mw, reports } = lock({ readable: /^\/api\/handbuch(\/kapitel\/[^/]+)?$/i });
  const run = (acc, path, method = "GET") => kit.runMiddleware(mw, { method, path, headers: kit.headersFor(acc) });
  process.env.SCOPE_ENFORCE = "on";
  try {
    for (const acc of ["nurA", "leer"]) {
      assert.equal((await run(acc, "/api/handbuch")).next, true, acc);
      assert.equal((await run(acc, "/api/handbuch/")).next, true, "Schrägstrich am Ende");
      assert.equal((await run(acc, "/api/Handbuch/kapitel/start", "HEAD")).next, true, "HEAD, Großschreibung");
      assert.equal((await run(acc, "/api/handbuch", "POST")).status, 403, "Schreiben bleibt zu");
      assert.equal((await run(acc, "/api/handbuch/kapitel/start", "PUT")).status, 403);
      assert.equal((await run(acc, "/api/handbuch/kapitel/start/portal")).status, 403, "tiefer liegender Pfad");
      assert.equal((await run(acc, "/api/entries")).status, 403, "Rest der App");
    }
    assert.equal(reports.some((r) => r.method === "GET" && r.path === "/api/handbuch"), false, "Lesbares wird nicht gemeldet");
  } finally {
    if (saved === undefined) delete process.env.SCOPE_ENFORCE;
    else process.env.SCOPE_ENFORCE = saved;
  }
  assert.throws(() => lock({ readable: "/api/handbuch" }), TypeError, "readable muss ein RegExp sein");
});

// Durchklick Phase O (12-08): ohne Hinweis sah eine gesperrte App aus wie kaputt (Maske da, Knöpfe ohne
// Wirkung, Kontomenü „Unbekannt“). Der Riegel kennzeichnet deshalb jede Antwort an ein gesperrtes Konto
// mit X-Scope-Locked (shared/account-menu.js liest es, shared/app-shell.js zeigt die Sperrseite), und die
// 403-Antwort auf GET /api/me nennt Namen und Adresse des Kontos selbst.
test("scopeLock: gesperrte Konten bekommen X-Scope-Locked; GET /api/me nennt im 403 Name und Adresse", async () => {
  const saved = process.env.SCOPE_ENFORCE;
  const { mw, reports } = lock({ readable: /^\/api\/handbuch$/i });
  const who = { "X-Authentik-Name": "Tina Technik", "X-Authentik-Email": "tina@firma.test" };
  const run = (acc, path, method = "GET") => kit.runMiddleware(mw, { method, path, headers: kit.headersFor(acc, who) });
  try {
    process.env.SCOPE_ENFORCE = "on";
    const denied = await run("nurA", "/api/entries");
    assert.equal(denied.status, 403);
    assert.equal(denied.headers["x-scope-locked"], "1");
    assert.deepEqual(denied.json, { error: scopeMod.LOCK_MESSAGE, scopeLocked: true }, "andere Pfade nennen nichts über das Konto");

    for (const method of ["GET", "HEAD"]) {
      const me = await run("nurA", "/api/me", method);
      assert.equal(me.status, 403, method);
      assert.equal(me.headers["x-scope-locked"], "1");
      assert.deepEqual(me.json, { error: scopeMod.LOCK_MESSAGE, scopeLocked: true, name: "Tina Technik", email: "tina@firma.test" });
    }
    assert.deepEqual((await run("nurA", "/api/me", "DELETE")).json, { error: scopeMod.LOCK_MESSAGE, scopeLocked: true }, "nur Lesen");
    assert.deepEqual((await run("nurA", "/api/me/x")).json, { error: scopeMod.LOCK_MESSAGE, scopeLocked: true }, "nur genau /api/me");

    const open = await run("nurA", "/api/handbuch");
    assert.equal(open.next, true, "Lesbares bleibt offen");
    assert.equal(open.headers["x-scope-locked"], "1", "auch dort steht das Kennzeichen");
    assert.equal(reports.some((r) => r.path === "/api/handbuch"), false, "Lesbares wird nicht gemeldet");

    for (const [name, out] of [
      ["unbeschränkt", await run("unbeschraenkt", "/api/me")],
      ["unbeschränkt, lesbarer Pfad", await run("unbeschraenkt", "/api/handbuch")],
      ["admin", await kit.runMiddleware(mw, { path: "/api/me", headers: { "x-authentik-username": "scope-admin", "x-authentik-groups": "admins" } })],
      ["Seite", await run("nurA", "/index.html")],
      ["intern", await run("nurA", "/api/internal/x")],
    ]) {
      assert.equal(out.next, true, name);
      assert.equal(out.headers["x-scope-locked"], undefined, `${name}: kein Kennzeichen`);
    }

    process.env.SCOPE_ENFORCE = "log";
    for (const p of ["/api/me", "/api/entries", "/api/handbuch"]) {
      const out = await run("nurA", p);
      assert.equal(out.next, true, `log sperrt nie: ${p}`);
      assert.equal(out.headers["x-scope-locked"], undefined, `log kennzeichnet nie: ${p}`);
    }
  } finally {
    if (saved === undefined) delete process.env.SCOPE_ENFORCE;
    else process.env.SCOPE_ENFORCE = saved;
  }
});

// Review vor Ausrollen 3, Befund 2: scheitert die Rechteauskunft bei `on`, bleibt die App zu (wie bisher),
// aber die Sperrseite darf dann nicht behaupten, das Konto sei auf Kunden beschränkt — das träfe auch
// unbeschränkte Konten. Eigener Wert am Kopf, eigener Text im 403.
test("scopeLock: Rechteauskunft scheitert → on bleibt zu mit X-Scope-Locked: unknown, log und off bleiben offen", async () => {
  const saved = process.env.SCOPE_ENFORCE;
  const { mw, reports } = lock({ readable: /^\/api\/handbuch$/i, permissionsFor: async () => { throw new Error("settings weg"); } });
  // Authentik schickt UTF-8, Node liest Kopfzeilen als Latin-1: so kommt ein Umlaut wirklich an.
  const asHeader = (text) => Buffer.from(text, "utf8").toString("latin1");
  const run = (path, method = "GET") => kit.runMiddleware(mw, { method, path, headers: kit.headersFor("unbeschraenkt", { "X-Authentik-Name": asHeader("Uwe Unbeschränkt") }) });
  try {
    process.env.SCOPE_ENFORCE = "on";
    const denied = await run("/api/entries");
    assert.equal(denied.status, 403);
    assert.equal(denied.headers["x-scope-locked"], "unknown");
    assert.deepEqual(denied.json, { error: scopeMod.LOCK_UNKNOWN_MESSAGE, scopeLocked: true, scopeUnknown: true });
    assert.notEqual(scopeMod.LOCK_UNKNOWN_MESSAGE, scopeMod.LOCK_MESSAGE);
    assert.equal(reports.at(-1).reason, "app-gesperrt");
    const me = await run("/api/me");
    assert.equal(me.status, 403);
    assert.equal(me.json.name, "Uwe Unbeschränkt", "das Kontomenü bekommt auch dann den Namen (UTF-8 dekodiert)");
    const open = await run("/api/handbuch");
    assert.equal(open.next, true, "Lesbares bleibt offen wie bisher");
    assert.equal(open.headers["x-scope-locked"], "unknown", "die Seite erfährt trotzdem, warum der Rest nicht lädt");
    const admin = await kit.runMiddleware(mw, { path: "/api/entries", headers: { "x-authentik-username": "scope-admin", "x-authentik-groups": "admins" } });
    assert.equal(admin.next, true, "Admins brauchen keine Auskunft");
    assert.equal(admin.headers["x-scope-locked"], undefined);

    // Dasselbe, wenn die Auskunft nicht wirft, sondern den sicheren Ersatz liefert (settings seit mehr
    // als einer Stunde weg: „beschränkt, leer" mit scopeFallback) oder gar keinen gültigen Kreis nennt.
    const perms = require("../stack-perms");
    for (const [name, answer] of [
      ["veraltet", { source: "rollen", roles: [], permissions: new Set(), scope: perms.SCOPE_EMPTY, scopeFallback: "veraltet" }],
      ["gesperrt", { source: "gesperrt", roles: [], permissions: new Set(), scope: perms.SCOPE_EMPTY, scopeFallback: "gesperrt" }],
      ["ohne Kreis", { source: "rollen", roles: [], permissions: new Set() }],
      ["kaputter Kreis", { source: "rollen", roles: [], permissions: new Set(), scope: { mode: "quatsch" } }],
    ]) {
      const fallback = lock({ permissionsFor: async () => answer });
      const out = await kit.runMiddleware(fallback.mw, { path: "/api/entries", headers: kit.headersFor("unbeschraenkt") });
      assert.equal(out.status, 403, name);
      assert.equal(out.headers["x-scope-locked"], "unknown", name);
      assert.equal(out.json.scopeUnknown, true, name);
    }
    // Ein wirklich zugewiesener leerer Kreis ist KEIN Ersatz: das Konto ist beschränkt.
    const real = lock();
    const leer = await kit.runMiddleware(real.mw, { path: "/api/entries", headers: kit.headersFor("leer") });
    assert.equal(leer.headers["x-scope-locked"], "1");
    assert.deepEqual(leer.json, { error: scopeMod.LOCK_MESSAGE, scopeLocked: true });

    for (const mode of ["log", "off"]) {
      process.env.SCOPE_ENFORCE = mode;
      for (const p of ["/api/entries", "/api/me", "/api/handbuch"]) {
        const out = await run(p);
        assert.equal(out.next, true, `${mode}: ${p}`);
        assert.equal(out.headers["x-scope-locked"], undefined, `${mode}: ${p}`);
      }
    }
  } finally {
    if (saved === undefined) delete process.env.SCOPE_ENFORCE;
    else process.env.SCOPE_ENFORCE = saved;
  }
});
