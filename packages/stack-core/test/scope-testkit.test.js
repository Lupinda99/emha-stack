// scope-testkit: Routen auslesen, Vollständigkeit der scope-map, Markierungen, 404-Vergleich.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const zlib = require("node:zlib");
const kit = require("../scope-testkit");
const perms = require("../stack-perms");

// Nachbau der Struktur, die Express 4 (router/layer.js, path-to-regexp 0.1) aufbaut — der
// CI-Container hat kein express. Ein Test mit echtem express läuft zusätzlich, wenn es auflösbar ist.
function mountRe(path, keys = []) {
  if (path === "/") return Object.assign(/^\/?(?=\/|$)/i, { fast_slash: true });
  const src = path.replace(/\//g, "\\/").replace(/\\\/:(\w+)/g, "(?:\\/([^/]+?))");
  return new RegExp(`^${src}\\/?(?=\\/|$)`, "i");
}
const route = (path, methods) => ({ name: "bound dispatch", regexp: /x/, keys: [], route: { path, methods: Object.fromEntries(methods.map((m) => [m, true])) } });
const router = (path, stack, keys = []) => ({ name: "router", regexp: mountRe(path), keys, handle: Object.assign(() => {}, { stack }) });
const mw = (name) => ({ name, regexp: mountRe("/"), keys: [], handle: () => {} });

function fakeApp() {
  const rmm = router("/api/rmm", [
    route("/agents/:id", ["get", "delete"]),
    route("/", ["get"]),
    router("/jobs", [route("/:jid/runs", ["post"])]),
  ]);
  const perCustomer = router("/api/customers/:cid", [route("/devices", ["get"])], [{ name: "cid", optional: false }]);
  return {
    _router: {
      stack: [
        mw("query"), mw("expressInit"), mw("jsonParser"),
        route("/api/me", ["get"]),
        route(["/api/a", "/api/b"], ["post"]),
        route(/^\/re\/(\d+)$/, ["get"]),
        route("/api/all", ["_all"]),
        rmm, perCustomer,
        router("/", [route("/healthz", ["get"])]),
      ],
    },
  };
}

test("listRoutes: rekursiv, Mount-Pfade mit Parametern, Mehrfachpfade, .all, RegExp-Routen", () => {
  const routes = kit.listRoutes(fakeApp());
  const keys = routes.map((r) => r.key);
  assert.deepEqual(keys, [
    "GET /api/me", "POST /api/a", "POST /api/b", "GET /re/(\\d+)/",
    "GET /api/all", "POST /api/all", "PUT /api/all", "PATCH /api/all", "DELETE /api/all",
    "GET /api/rmm/agents/:id", "DELETE /api/rmm/agents/:id", "GET /api/rmm", "POST /api/rmm/jobs/:jid/runs",
    "GET /api/customers/:cid/devices", "GET /healthz",
  ].map((k) => (k.startsWith("GET /re/") ? `GET ${/^\/re\/(\d+)$/}` : k)));
  assert.equal(routes.find((r) => r.regexp).path, null);
  assert.deepEqual(routes.unresolved, []);
});

test("listRoutes: nicht auslesbare Einhängung wirft (strict), sonst in .unresolved", () => {
  const app = { _router: { stack: [{ name: "mounted_app", regexp: mountRe("/sub"), keys: [], handle: () => {} }, route("/x", ["get"])] } };
  assert.throws(() => kit.listRoutes(app), /eingehaengte Express-App/);
  const r = kit.listRoutes(app, { strict: false });
  assert.deepEqual(r.map((x) => x.key), ["GET /x"]);
  assert.equal(r.unresolved[0].mount, "/sub");
  assert.throws(() => kit.listRoutes({}), /Express/);
});

test("listRoutes: Middleware mit Mount-Pfad ohne Route → unresolved, außer per allowMiddleware (Review M2)", () => {
  const files = { name: "serveStatic", regexp: mountRe("/files"), keys: [], handle: () => {} };
  const nested = router("/api/x", [{ name: "proxy", regexp: mountRe("/relay"), keys: [], handle: () => {} }, route("/y", ["get"])]);
  const app = { _router: { stack: [mw("jsonParser"), files, nested, route("/z", ["get"])] } };
  assert.throws(() => kit.listRoutes(app), /Handler ohne Route/);
  const r = kit.listRoutes(app, { strict: false });
  assert.deepEqual(r.unresolved.map((u) => u.mount), ["/files", "/api/x/relay"]);
  assert.deepEqual(kit.listRoutes(app, { allowMiddleware: ["/files", /^\/api\/x\/relay$/] }).map((x) => x.key), ["GET /api/x/y", "GET /z"]);
  assert.throws(() => kit.listRoutes(app, { allowMiddleware: ["/fil"] }), /\/files/, "Präfix nur an Segmentgrenzen");
});

test("listRoutes: RegExp-Mount (Router oder Handler) → unresolved statt Literalpfad (Review N6)", () => {
  const reRouter = { name: "router", regexp: /^\/re/i, keys: [], handle: Object.assign(() => {}, { stack: [route("/x", ["get"])] }) };
  const reHandler = { name: "h", regexp: /^\/dl/i, keys: [], handle: () => {} };
  const r = kit.listRoutes({ _router: { stack: [reRouter, reHandler] } }, { strict: false });
  assert.equal(r.length, 0);
  assert.equal(r.unresolved.length, 2);
  assert.match(r.unresolved[0].reason, /nicht rueckfuehrbar/);
  assert.match(r.unresolved[1].reason, /RegExp-Mount/);
});

test("assertScopeMapComplete: noUnused ist Vorgabe; verdeckte kunde-Regel wird gemeldet (Review N7)", () => {
  const routes = [{ method: "GET", path: "/api/t/:id", key: "GET /api/t/:id" }, { method: "GET", path: "/api/t", key: "GET /api/t" }];
  const unusedMap = [{ path: "/api/t/*", class: "liste" }, { path: "/api/nie", class: "liste" }];
  assert.throws(() => kit.assertScopeMapComplete(routes, unusedMap), /keine Route/);
  assert.doesNotThrow(() => kit.assertScopeMapComplete(routes, unusedMap, { noUnused: false }));
  const warnings = [];
  const shadowMap = [{ method: "GET", path: "/api/t/*", class: "liste" }, { path: "/api/t/:id", class: "kunde", customer: "id" }];
  const res = kit.checkScopeMap(routes, shadowMap);
  assert.deepEqual(res.shadowed.map((s) => [s.rule, s.by]), [["* /api/t/:id", "GET /api/t/*"]]);
  kit.assertScopeMapComplete(routes, shadowMap, { noUnused: false, onWarn: (t) => warnings.push(t) });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /verdeckt von GET \/api\/t\/\*/);
  const clean = [{ path: "/api/t/:id", class: "kunde", customer: "id" }, { method: "GET", path: "/api/t/*", class: "liste" }];
  assert.deepEqual(kit.checkScopeMap(routes, clean).shadowed, []);
});

// In der CI hat dieser Container kein express; dort läuft derselbe Abgleich mit echtem express in
// settings/test/scope-testkit-express.test.js (Image stack-settings, Review N6).
test("listRoutes mit echtem express (wenn auflösbar)", (t) => {
  let express;
  // eslint-disable-next-line n/no-missing-require -- express fehlt in diesem Container absichtlich (siehe oben)
  try { express = require("express"); } catch { t.skip("express nicht installiert — Gegenstück: settings/test/scope-testkit-express.test.js"); return; }
  const app = express();
  const r = express.Router();
  r.get("/agents/:id", () => {});
  r.post("/", () => {});
  app.use(express.json());
  app.use("/api/rmm", r);
  app.use("/api/c/:cid", express.Router({ mergeParams: true }).get("/d", () => {}));
  app.route("/api/m").get(() => {}).put(() => {});
  assert.deepEqual(kit.listRoutes(app).map((x) => x.key), ["GET /api/rmm/agents/:id", "POST /api/rmm", "GET /api/c/:cid/d", "GET /api/m", "PUT /api/m"]);
});

test("samplePath setzt Beispielwerte ein", () => {
  assert.equal(kit.samplePath("/api/x/:id/y/:uuid"), "/api/x/1/y/1");
  assert.equal(kit.samplePath("/api/x/:id(\\d+)/:uuid", { uuid: "a b" }), "/api/x/1/a%20b");
  assert.equal(kit.samplePath("/files/*"), "/files/x");
});

test("checkScopeMap / assertScopeMapComplete: fehlende Routen und ungenutzte Regeln", () => {
  const routes = kit.listRoutes(fakeApp());
  const map = [
    { method: "GET", path: "/api/me", class: "global" },
    { path: "/api/rmm/agents/:id", class: "kunde", customer: () => 1 },
    { path: "/api/customers/:cid/*", class: "kunde", customer: "cid" },
    { path: "/api/rmm/jobs/*", class: "kunde", customer: () => 1 },
    { path: "/api/nie", class: "liste" },
  ];
  const res = kit.checkScopeMap(routes, map);
  assert.ok(res.missing.includes("POST /api/a"));
  assert.ok(res.missing.includes("GET /api/rmm"));
  assert.ok(res.missing.some((k) => k.startsWith("GET /^")), "RegExp-Route ohne Beispielpfad fehlt");
  assert.deepEqual(res.unused, ["* /api/nie"]);
  assert.throws(() => kit.assertScopeMapComplete(routes, map), /ohne Eintrag/);
  const full = [...map, { path: "/api/*", class: "nur-unbeschraenkt" }, { path: "/re/:n", class: "global" }, { path: "/healthz", class: "oeffentlich" }];
  const regexKey = routes.find((r) => r.regexp).key;
  assert.throws(() => kit.assertScopeMapComplete(routes, full, { paths: { [regexKey]: "/re/5" } }), /keine Route/, "noUnused ist Vorgabe");
  const classified = kit.assertScopeMapComplete(routes, full, { paths: { [regexKey]: "/re/5" }, noUnused: false });
  assert.equal(classified.find((c) => c.key === "GET /api/customers/:cid/devices").cls, "kunde");
  assert.throws(() => kit.assertScopeMapComplete(routes, full, { paths: { [regexKey]: "/re/5" }, noUnused: true }), /keine Route/);
});

test("Konten und Rechte-Ersatz: leer / nur A / unbeschränkt / Superuser", async () => {
  process.env.SCOPE_ENFORCE = "on";
  try {
    const pf = kit.permissionsStub("c-a");
    assert.deepEqual((await pf(kit.ACCOUNTS.nurA.username)).scope.customers, ["c-a"]);
    assert.deepEqual((await pf(kit.ACCOUNTS.leer.username)).scope, perms.SCOPE_EMPTY);
    assert.equal((await pf(kit.ACCOUNTS.unbeschraenkt.username)).scope.mode, "alle");
    assert.deepEqual((await pf("unbekannt")).scope, perms.SCOPE_EMPTY);
    assert.deepEqual(kit.headersFor("superuser"), { "X-Authentik-Username": "scope-admin", "X-Authentik-Groups": "admins|tool-test" });
    assert.throws(() => kit.headersFor("gibtsnicht"), /unbekanntes Konto/);
  } finally {
    delete process.env.SCOPE_ENFORCE;
  }
});

// --- Markierungen in JSON, CSV, ZIP, PDF ---------------------------------------------------------
function zip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, content] of entries) {
    const data = Buffer.from(content);
    const comp = zlib.deflateRawSync(data);
    const n = Buffer.from(name);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(8, 8); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(n.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(8, 10); ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(n.length, 28); ch.writeUInt32LE(offset, 42);
    locals.push(lh, n, comp);
    centrals.push(ch, n);
    offset += 30 + n.length + comp.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

test("Markierungen: JSON, Text, ZIP (Name, Inhalt, verschachtelt), PDF (Hex- und Klammertext)", () => {
  const mk = kit.marker("Kunde B");
  assert.match(mk, /^SCOPEMARKKUNDEB[0-9A-F]{8}$/);
  assert.notEqual(mk, kit.marker("Kunde B"));
  assert.deepEqual(kit.markersIn({ rows: [{ name: `Server ${mk}` }] }, [mk]), [mk]);
  assert.deepEqual(kit.markersIn("a;b;c\n", [mk]), []);
  assert.deepEqual(kit.markersIn(zip([[`${mk}.txt`, "nichts"]]), [mk]), [mk], "Dateiname im Inhaltsverzeichnis");
  assert.deepEqual(kit.markersIn(zip([["a.csv", `x;${mk}`]]), [mk]), [mk], "entpackter Inhalt");
  assert.deepEqual(kit.markersIn(zip([["inner.zip", zip([["b.txt", mk]])]]), [mk]), [mk], "verschachtelt");
  const hex = Buffer.from(`Geraet ${mk}`, "latin1").toString("hex");
  const stream = zlib.deflateSync(Buffer.from(`BT /F1 12 Tf <${hex}> Tj ET`));
  const pdf = Buffer.concat([Buffer.from("%PDF-1.4\n1 0 obj << /Filter /FlateDecode >>\nstream\n"), stream, Buffer.from("\nendstream\nendobj\n%%EOF")]);
  assert.deepEqual(kit.markersIn(pdf, [mk]), [mk]);
  const pdf2 = Buffer.concat([Buffer.from("%PDF-1.4\nstream\n"), zlib.deflateSync(Buffer.from(`BT (Kunde ${mk}) Tj ET`)), Buffer.from("\nendstream\n")]);
  assert.deepEqual(kit.markersIn(pdf2, [mk]), [mk]);
  assert.throws(() => kit.assertNoMarker({ x: mk }, [mk]), /fremden Kunden/);
  assert.doesNotThrow(() => kit.assertNoMarker(zip([["a.txt", "sauber"]]), [mk]));
});

test("assertSame404 und capture", async () => {
  const a = await kit.capture(new Response('{"error":"Nicht gefunden"}', { status: 404, headers: { "content-type": "application/json", date: "x" } }));
  const b = { status: 404, headers: { "Content-Type": "application/json", date: "y" }, body: Buffer.from('{"error":"Nicht gefunden"}') };
  kit.assertSame404(a, b);
  assert.throws(() => kit.assertSame404(a, { ...b, body: Buffer.from('{"error":"Kein Zugriff"}') }), /Inhalt/);
  assert.throws(() => kit.assertSame404(a, { ...b, headers: { ...b.headers, "x-scope": "1" } }), /Kopfzeilen/);
  assert.throws(() => kit.assertSame404(a, { ...b, status: 403 }), /403/);
  kit.assertSame404(a, { ...b, headers: { ...b.headers, "x-request-id": "2" } }, { ignoreHeaders: ["X-Request-Id"] });
});

test("runMiddleware: durchgelassen, Antwort, geworfener Fehler", async () => {
  assert.equal((await kit.runMiddleware((q, s, n) => n())).next, true);
  const out = await kit.runMiddleware((q, s) => s.status(418).json({ a: q.get("X-Test") }), { headers: { "X-Test": "1" } });
  assert.equal(out.status, 418);
  assert.deepEqual(out.json, { a: "1" });
  const thrown = await kit.runMiddleware(() => { throw new Error("z"); });
  assert.equal(thrown.err.message, "z");
});
