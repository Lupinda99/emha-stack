"use strict";
// Kundenkreis-Matrix für doku (Paket P1, Spec 5.1). server.js lässt sich ohne Datenbank und Port
// nicht laden (initDb + listen am Dateiende) — die Routenliste kommt deshalb aus dem Quelltext
// (app.<methode>("…")), die dynamischen Vorlagen (`${urlSegment}` …) werden hier fest aufgefächert.
// Was das NICHT beweist: dass die SQL-Filter der Listen-Handler gegen echte Daten richtig rechnen
// (dafür die *-db.test.js mit TEST_DB=1) und dass Routen außerhalb von app.<methode>(…) (Router
// unter /api/internal) eingeordnet sind — die sind Dienstpfade (Klasse intern).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createScope, compileScopeMap, classifyRoute } = require("@emha/stack-core/stack-scope");
const kit = require("@emha/stack-core/scope-testkit");
const { createScopeMap, REF_PATH } = require("./scope-map");
const { refFor } = require("./trashed-customer-guard");
const userNav = require("../user-nav-routes");

const ROOT = path.join(__dirname, "..");
const SKIP_DIRS = new Set(["node_modules", "public", ".git", "test", "dev", "data", "migrations"]);

function sourceRoutes() {
  const files = [];
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (SKIP_DIRS.has(e.name)) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".js") && !e.name.endsWith(".test.js")) files.push(p);
    }
  })(ROOT);
  const re = /\bapp\.(get|post|put|patch|delete|all)\(\s*(\[[^\]]*\]|["'`][^"'`]*["'`])/g;
  const out = [];
  for (const f of files) {
    const src = fs.readFileSync(f, "utf8");
    const rel = path.relative(ROOT, f).split(path.sep).join("/");
    for (const m of src.matchAll(re)) {
      const paths = m[2].startsWith("[") ? [...m[2].matchAll(/["'`]([^"'`]*)["'`]/g)].map((x) => x[1]) : [m[2].slice(1, -1)];
      for (const p of paths) out.push({ file: rel, method: m[1].toUpperCase(), path: p });
    }
  }
  return out;
}

// Aufgefächerte Werte der dynamischen Vorlagen (registerRecordType, Anhänge, Dokumente, Geheimnisse).
const RECORD_SEGMENTS = ["users", "access-credentials", "licenses", "vlans", "general-devices"];
const EXPAND = {
  "${urlPrefix}": ["racks", "devices", "documents", "assets", ...RECORD_SEGMENTS],
  "${urlSegment}": RECORD_SEGMENTS,
  "${segment}": ["general-devices", "devices", "access-credentials", "licenses", "locations"],
};
const KIND_BASES = [...RECORD_SEGMENTS.map((s) => `/api/${s}/:id`), "/api/wlans/:id", "/api/locations/:id/network-overview"];
const KNOWN_TEMPLATES = [
  "${kind.base}/reveal", "${kind.base}/secret-history", "/api/${segment}/:id/documents",
  "/api/${urlPrefix}/:id/attachments", "/api/${urlSegment}/:id", "/api/customers/:id/${urlSegment}",
];
function expand(p) {
  for (const [k, vals] of Object.entries(EXPAND)) if (p.includes(k)) return vals.map((v) => p.replace(k, v));
  if (p.includes("${kind.base}")) return KIND_BASES.map((b) => p.replace("${kind.base}", b));
  return [p];
}
const UUID = (n) => `0b4f6c1e-8d2a-4c3b-9e7f-${String(n).padStart(12, "0")}`;
function sample(p, id) {
  return p
    .replace(/^\/api\/(commands|transfers|terminal)\/:\w+/, (_m, a) => `/api/${a}/${UUID(id)}`)
    .replace(/:(id|uploadId|agentId|deviceId|eventId|v|key|updateId|centralId|token)\b/g, String(id))
    .replace(/:\w+/g, "x");
}

const ROUTES = sourceRoutes();
const API = [];
for (const r of ROUTES) if (r.path.startsWith("/api/") || r.path.startsWith("${")) for (const p of expand(r.path)) API.push({ ...r, path: p });

// Kunde A = lokale 1 (zentral "cA"), Kunde B = 2, 999 = gibt es nicht. Jede Auflösungsabfrage liefert
// die ID selbst als Kunde zurück — so trägt jedes Ziel genau den Kunden seiner Nummer.
const KNOWN = new Map([[1, 1], [2, 2]]);
const custOf = (v) => {
  const n = /^0b4f6c1e/.test(String(v)) ? Number(String(v).slice(-12)) : Number(v);
  return KNOWN.has(n) ? KNOWN.get(n) : undefined;
};
const fakePool = {
  async query(sql, params = []) {
    if (/central_id::text = ANY/.test(sql)) return { rows: params[0].includes("cA") ? [{ id: 1, central_id: "cA" }] : [] };
    const p = params[0];
    const ids = Array.isArray(p) ? p : [p];
    const rows = [];
    for (const v of ids) { const c = custOf(v); if (c !== undefined) rows.push({ id: Number(String(v).slice(-12)) || Number(v), customer_id: c, agent_id: Number(v), local_id: c }); }
    return { rows };
  },
};
const stubById = async (id) => (custOf(id) === undefined ? null : custOf(id));

function makeGuard({ enforce = "on" } = {}) {
  const scopes = createScope({
    app: "doku",
    isAdmin: (req) => String(req.header("x-authentik-groups") || "").split("|").includes("admins"),
    username: (req) => req.header("x-authentik-username") || "",
    permissionsFor: kit.permissionsStub("cA"),
    localCustomers: async (centrals) => (await fakePool.query("central_id::text = ANY($1::text[])", [centrals])).rows,
    notFound: (req, res) => res.status(404).json({ error: "Nicht gefunden" }),
    onDeny: () => {},
    enforce: () => enforce,
  });
  const map = createScopeMap({ pool: () => fakePool, attachmentCustomer: stubById, scanCustomer: stubById, ownerSql: require("../assets-routes").OWNER_SQL });
  return { scopes, guard: scopes.guard(map), compiled: compileScopeMap(map) };
}

const H = (account) => {
  const a = kit.ACCOUNTS[account];
  return { "X-Authentik-Username": a.username, "X-Authentik-Groups": a.groups.join("|") };
};
// Dieselbe ID in Pfad, Rumpf und Abfrage — Sammelaktionen und Rumpf-Resolver bekommen so ihr Ziel.
const bodyFor = (id) => ({
  customerId: id, customer_id: id, customer: id, deviceId: id, agentId: id, agentIds: [id], ids: [id], deviceIds: [id],
  targets: [{ type: "agent", id }], target: { type: "customer", id }, from: { type: "customer", id }, to: { type: "customer", id },
});
const call = (guard, method, p, account, id) =>
  kit.runMiddleware(guard, { method, path: p, headers: H(account), props: { body: bodyFor(id), query: { customer: String(id), customerId: String(id) }, params: {} } });

const { compiled: COMPILED, guard: GUARD } = makeGuard();
const CLASSIFIED = API.filter((r) => r.path.startsWith("/api/")).map((r) => ({ ...r, hit: classifyRoute(COMPILED, r.method, sample(r.path, 1)) }));

test("Routenliste: dynamische Vorlagen sind bekannt und aufgefächert", () => {
  assert.ok(ROUTES.length > 400, `nur ${ROUTES.length} Routen gefunden — Extraktion kaputt?`);
  const templates = [...new Set(ROUTES.filter((r) => r.path.includes("${")).map((r) => r.path))].sort();
  assert.deepEqual(templates, [...KNOWN_TEMPLATES].sort(), "neue dynamische Route: hier auffächern und einordnen");
});

test("jede /api-Route von doku ist in der scope-map eingeordnet (fail-closed)", () => {
  const missing = CLASSIFIED.filter((r) => !r.hit).map((r) => `${r.method} ${r.path} (${r.file})`);
  assert.deepEqual(missing, []);
  const counts = {};
  for (const r of CLASSIFIED) counts[r.hit.cls] = (counts[r.hit.cls] || 0) + 1;
  for (const cls of ["kunde", "liste", "nur-unbeschraenkt", "global", "intern", "agent"]) assert.ok(counts[cls] > 0, cls);
});

test("generische Kundenregel: jeder Pfad, den REF_PATH trifft, löst über refFor auf", () => {
  for (const r of CLASSIFIED) {
    const p = sample(r.path, 1);
    if (r.hit.cls === "kunde" && REF_PATH.test(p)) assert.ok(refFor(p), `${r.method} ${p}: refFor fehlt`);
  }
});

// Schrank- und Kabelverwaltung Stufe 1: die neuen Routen hängen am Kunden ihres Schranks bzw. ihrer
// Verbindung (REF_PATH über racks/connections) — für Beschränkte also nur im eigenen Kundenkreis.
test("Schrank Stufe 1: Schnell-Hinzufügen und Verbindung ändern sind kundengebunden", async () => {
  for (const [method, p] of [["GET", "/api/racks/:id/quick-add"], ["PATCH", "/api/connections/:id"]]) {
    const r = CLASSIFIED.find((x) => x.method === method && x.path === p);
    assert.ok(r, `${method} ${p} fehlt im Quelltext`);
    assert.equal(r.hit.cls, "kunde", `${method} ${p}`);
    assert.ok(REF_PATH.test(sample(p, 1)), `${method} ${p}: nicht über REF_PATH`);
    assert.deepEqual(refFor(sample(p, 7)).key, p.split("/")[2]);
    assert.equal((await call(GUARD, method, sample(p, 1), "nurA", 1)).next, true, "eigener Kunde");
    kit.assertSame404(await call(GUARD, method, sample(p, 2), "nurA", 2), await call(GUARD, method, sample(p, 999), "nurA", 999));
  }
});

test("nicht eingeordnete /api-Route: für Beschränkte 404, für Unbeschränkte weiter", async () => {
  const probe = "/api/gibt-es-nicht/1";
  kit.assertSame404(await call(GUARD, "GET", probe, "nurA", 1), await call(GUARD, "GET", "/api/customers/999", "nurA", 999));
  assert.equal((await call(GUARD, "GET", probe, "unbeschraenkt", 1)).next, true);
  assert.equal((await call(GUARD, "GET", probe, "superuser", 1)).next, true);
});

test("Matrix kunde: fremde ID = unbekannte ID (byte-gleich 404), eigene ID geht weiter", async () => {
  const ownBlocked = [];
  for (const r of CLASSIFIED.filter((x) => x.hit.cls === "kunde")) {
    const foreign = await call(GUARD, r.method, sample(r.path, 2), "nurA", 2);
    const unknown = await call(GUARD, r.method, sample(r.path, 999), "nurA", 999);
    assert.ok(!foreign.next, `${r.method} ${r.path}: fremder Kunde kommt durch`);
    kit.assertSame404(foreign, unknown);
    const leer = await call(GUARD, r.method, sample(r.path, 1), "leer", 1);
    assert.ok(!leer.next, `${r.method} ${r.path}: „beschränkt, leer" kommt durch`);
    for (const acc of ["unbeschraenkt", "superuser"]) {
      const res = await call(GUARD, r.method, sample(r.path, 2), acc, 2);
      assert.equal(res.next, true, `${acc} ${r.method} ${r.path}`);
      assert.equal(res.err, undefined);
    }
    const own = await call(GUARD, r.method, sample(r.path, 1), "nurA", 1);
    if (!own.next) ownBlocked.push(`${r.method} ${r.path}`);
  }
  // Eigene ID: im Fake hat jedes Ziel genau den Kunden seiner Nummer. Wo die Regel ein GLOBAL-Ziel
  // ergibt (Schreiben ohne Kunde) oder der Resolver eine echte Tabelle braucht, bleibt die Anfrage
  // zu — das ist sicher, aber die Liste darf nicht unbemerkt wachsen.
  // Diese vier lesen Rumpf/Abfrage in eigener Form (Typ + ID, Fristschlüssel) — der Fake trifft sie nicht.
  assert.deepEqual(ownBlocked.sort(), ["GET /api/related", "POST /api/connections", "POST /api/relations", "PUT /api/fristen/override"]);
});

test("nur-unbeschraenkt: Beschränkte 404, Unbeschränkte/Superuser weiter", async () => {
  for (const r of CLASSIFIED.filter((x) => x.hit.cls === "nur-unbeschraenkt")) {
    const p = sample(r.path, 1);
    assert.equal((await call(GUARD, r.method, p, "nurA", 1)).status, 404, `${r.method} ${p}`);
    assert.equal((await call(GUARD, r.method, p, "unbeschraenkt", 1)).next, true, `${r.method} ${p}`);
    assert.equal((await call(GUARD, r.method, p, "superuser", 1)).next, true, `${r.method} ${p}`);
  }
});

test("liste: Beschränkte kommen in den Handler und tragen req.scope", async () => {
  for (const r of CLASSIFIED.filter((x) => x.hit.cls === "liste")) {
    const res = await call(GUARD, r.method, sample(r.path, 1), "nurA", 1);
    assert.equal(res.next, true, `${r.method} ${r.path}`);
    assert.equal(res.req.scope.all, false);
    assert.equal(res.req.scope.has(1), true);
    assert.equal(res.req.scope.has(2), false);
  }
});

test("Sammelaktion mit einem fremden Ziel: ganze Anfrage abgelehnt", async () => {
  const bulk = (ids) => kit.runMiddleware(GUARD, { method: "POST", path: "/api/rmm/alerts/bulk", headers: H("nurA"), props: { body: { ids }, query: {} } });
  assert.equal((await bulk([1])).next, true);
  assert.equal((await bulk([1, 2])).status, 404);
  assert.equal((await bulk([1, 999])).status, 404);
  assert.equal((await bulk([])).status, 404, "leere Zielliste ist nie „alles\"");
});

test("SCOPE_ENFORCE=off: beschränkte Konten unverändert", async () => {
  const { guard } = makeGuard({ enforce: "off" });
  for (const r of CLASSIFIED.filter((x) => x.hit.cls === "kunde" || x.hit.cls === "nur-unbeschraenkt").slice(0, 80)) {
    assert.equal((await call(guard, r.method, sample(r.path, 2), "nurA", 2)).next, true, `${r.method} ${r.path}`);
  }
});

// --- Listen des Doku-Teils (Quelltext + Einheit) ------------------------------------------------

const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
function handler(src, head) {
  const i = src.indexOf(head);
  assert.ok(i >= 0, `${head} fehlt`);
  const rest = src.slice(i + head.length);
  const end = rest.search(/\n\s{0,2}app\.(get|post|put|patch|delete)\(/);
  return end < 0 ? rest : rest.slice(0, end);
}

test("Listen-Handler des Doku-Teils filtern mit req.scope", () => {
  const cases = [
    ["routes/customers.js", 'app.get("/api/customers"', /req\.scope\.sql\("c\.id"\)/],
    ["routes/customers.js", 'app.get("/api/customer-risks"', /req\.scope\.sql\("c\.id"\)/],
    ["routes/search.js", 'app.get("/api/search"', /scope: req\.scope/],
    ["routes/search.js", 'app.get("/api/audit-log"', /req\.scope\.sql\("customer_id"\)/],
    ["assets-routes.js", 'app.get("/api/ablauf"', /req\.scope\.filterRows/],
    ["tools-routes.js", 'app.get("/api/customer-completeness"', /req\.scope\.filterRows/],
    ["secret-routes.js", 'app.get("/api/secret-rotation-flags"', /req\.scope\.sql\("customer_id"\)/],
    ["flag-routes.js", 'app.get("/api/rmm/flags"', /req\.scope\.(all|has)/],
    ["server.js", 'app.get("/api/licenses/expiring"', /req\.scope\.filterRows/],
    ["device-file-routes.js", 'app.get("/api/device-file-list-all"', /scope: req\.scope/],
    ["device-file-routes.js", 'app.get("/api/device-file-monitors-all"', /scopedTargets\(/],
    ["device-file-routes.js", 'app.get("/api/customers/:id/device-file-monitors"', /scopedTargets\(/],
    ["trash.js", 'app.get("/api/customers/:id/trash"', /req\.scope/],
  ];
  for (const [f, head, re] of cases) assert.match(handler(read(f), head), re, `${f} ${head}`);
  const groups = read("customer-groups-routes.js");
  assert.equal((groups.match(/req\.scope\.sql\("c\.id"\)/g) || []).length, 2, "Kundengruppen: Zähler und Mitglieder");
});

test("globale Suche: jede Teilabfrage trägt den Kundenkreis", () => {
  const src = read("routes/search.js");
  const fn = src.slice(src.indexOf("async function globalSearch("), src.indexOf("async function consoleMayViewAgents"));
  const queries = fn.split("pool.query(").slice(1);
  assert.ok(queries.length >= 4);
  for (const q of queries) assert.match(q.slice(0, 600), /inScope\(/, q.slice(0, 120));
  assert.match(fn, /searchDocuments\(pool, q, 10, scope\)/);
  assert.match(fn, /searchAssets\(pool, q, 10, scope\)/);
  assert.match(fn, /scope\.filterRows\(results/);
  assert.match(read("documents-routes.js"), /scope \? scope\.sql\("d\.customer_id"\)/);
  assert.match(read("assets-routes.js"), /scope \? scope\.sql\("a\.customer_id"\)/);
});

test("Favoriten/Zuletzt: Einträge zu fremden Kunden fallen weg", async () => {
  const scope = { all: false, has: (id) => Number(id) === 1 };
  const store = {
    findCustomers: async (ids) => ids.map((id) => ({ id, name: kit.marker(`kunde-${id}`), number: "" })),
    findGeneralDevices: async (ids) => ids.map((id) => ({ id, customer_id: id === 10 ? 1 : 2, name: kit.marker(`geraet-${id}`) })),
    findAgents: async () => [], findRackDevices: async () => [],
  };
  const rows = [{ kind: "customer", ref: "1" }, { kind: "customer", ref: "2" }, { kind: "device", ref: "1:10" }, { kind: "device", ref: "2:20" }];
  const items = await userNav.resolveItems(store, rows, { canRmm: false, scope });
  assert.deepEqual(items.map((i) => i.ref), ["1", "1:10"]);
  assert.equal((await userNav.resolveItems(store, rows, { canRmm: false })).length, 4, "ohne scope (System) unverändert");
});

// Probebetrieb 12-07: das Assistent-Widget bestätigt sich per OPTIONS (Express antwortet selbst mit
// Allow: POST). Vorher fiel die Nachfrage unter „/api/assistant/* nur für Unbeschränkte“ und der
// Knopf wäre für beschränkte Konten bei „on“ verschwunden, obwohl sie den Assistenten nutzen dürfen.
test("Assistent: OPTIONS-Nachfrage des Widgets ist eingeordnet, der Rest von /api/assistant/* bleibt zu", () => {
  const hit = classifyRoute(COMPILED, "OPTIONS", "/api/assistant/interpret");
  assert.ok(hit, "eingeordnet");
  assert.equal(hit.cls, "global");
  assert.equal(classifyRoute(COMPILED, "POST", "/api/assistant/interpret").cls, "liste");
  assert.equal(classifyRoute(COMPILED, "OPTIONS", "/api/assistant/etwas-neues").cls, "nur-unbeschraenkt");
  assert.equal(classifyRoute(COMPILED, "DELETE", "/api/assistant/interpret").cls, "nur-unbeschraenkt");
});
