// @emha/stack-core: gemeinsame Server-Bibliotheken aller Apps (Architektur-Review M1, 2026-11-19).
// Ersetzt die Kopie-/Drift-Tests von früher (customers/test/client-copies, settings/test/client-copies,
// customers/test/portal-context-copy, customers/test/assistant-handoff-copies,
// status/test/email-security-sync): Statt „jede Kopie ist byteidentisch" gilt jetzt
//   1. es gibt keine Kopien mehr (keine App hält eine Datei, die es hier schon gibt),
//   2. jede App, die eine Bibliothek braucht, lädt sie aus @emha/stack-core (angebunden),
//   3. jeder Verweis auf @emha/stack-core/<name> zeigt auf eine vorhandene Datei,
//   4. jede solche App bekommt das Paket ins Image (Dockerfile + Compose-Kontext „core"),
//   5. die vereinbarten Exporte sind da.
// Läuft in scripts/ci.sh im Schritt „Modulübergreifende Tests" (ganzes Repo sichtbar).
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { builtinModules } = require("node:module");

const CORE = path.join(__dirname, "..");
const REPO = path.join(CORE, "..", "..");
const CORE_FILES = fs.readdirSync(CORE).filter((f) => f.endsWith(".js")).sort();
const md5 = (p) => crypto.createHash("md5").update(fs.readFileSync(p)).digest("hex");

const SKIP_DIRS = new Set(["node_modules", ".git", ".claude", "public", "packages", "docs", "agent", "remote", "authentik", "caddy"]);
function jsFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isSymbolicLink()) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) jsFiles(p, out); continue; }
    if (/\.(c?js|mjs)$/.test(e.name)) out.push(p);
  }
  return out;
}
const apps = () => fs.readdirSync(REPO, { withFileTypes: true })
  .filter((e) => e.isDirectory() && fs.existsSync(path.join(REPO, e.name, "package.json")) && !["scripts", "packages"].includes(e.name))
  .map((e) => e.name);
const isTest = (p) => /\.test\.js$/.test(p) || /[\\/](test|tests)[\\/]/.test(p);
const REQ = /require(?:\.resolve)?\(\s*["']@emha\/stack-core\/([^"']+)["']\s*\)/g;

// Welche Bibliotheken lädt eine App im Laufzeitcode (ohne Tests)?
const usesCache = new Map();
function usesOf(app) {
  if (usesCache.has(app)) return usesCache.get(app);
  const set = new Set();
  for (const p of jsFiles(path.join(REPO, app))) {
    if (isTest(p)) continue;
    for (const m of fs.readFileSync(p, "utf8").matchAll(REQ)) set.add(m[1].replace(/\.js$/, ""));
  }
  usesCache.set(app, set);
  return set;
}

test("package.json: @emha/stack-core ohne eigene Abhängigkeiten", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(CORE, "package.json"), "utf8"));
  assert.equal(pkg.name, "@emha/stack-core");
  assert.deepEqual(Object.keys(pkg.dependencies || {}), []);
  assert.ok(CORE_FILES.length >= 20, "zu wenige Bibliotheken — falsches Verzeichnis?");
});

test("die Bibliotheken laden nur Node-Bordmittel und einander", () => {
  const builtin = new Set(builtinModules.flatMap((m) => [m, `node:${m}`]));
  for (const f of CORE_FILES) {
    const src = fs.readFileSync(path.join(CORE, f), "utf8").replace(/^\s*\/\/.*$/gm, "");
    for (const m of src.matchAll(/require\(\s*["']([^"']+)["']\s*\)/g)) {
      const spec = m[1];
      if (spec.startsWith("./")) {
        assert.ok(fs.existsSync(path.join(CORE, spec.endsWith(".js") ? spec : `${spec}.js`)), `${f}: ${spec} fehlt`);
      } else {
        assert.ok(builtin.has(spec), `${f}: lädt ${spec} — im Paket gibt es keine Fremdabhängigkeiten`);
      }
    }
  }
});

test("keine App hält mehr eine Kopie einer Bibliothek aus @emha/stack-core", () => {
  const hashes = new Map(CORE_FILES.map((f) => [md5(path.join(CORE, f)), f]));
  const copies = [];
  for (const app of apps()) {
    for (const p of jsFiles(path.join(REPO, app))) {
      if (isTest(p)) continue;
      const hit = hashes.get(md5(p));
      if (hit) copies.push(`${path.relative(REPO, p)} (= ${hit})`);
    }
  }
  assert.deepEqual(copies, [], "Kopie gefunden — stattdessen require(\"@emha/stack-core/<name>\")");
});

// Gleichnamig, aber inhaltlich eigenständig (bewusst nicht im Paket): lookup prüft Ziele anders.
const SAME_NAME_OK = new Set(["lookup/lib/ssrf-guard.js"]);
test("keine App hat unter lib/ oder client/ eine gleichnamige Datei (auch keine veraltete Kopie)", () => {
  const found = [];
  for (const app of apps()) {
    for (const sub of ["lib", "client"]) {
      for (const f of CORE_FILES) {
        const rel = `${app}/${sub}/${f}`;
        if (fs.existsSync(path.join(REPO, rel)) && !SAME_NAME_OK.has(rel)) found.push(rel);
      }
    }
  }
  assert.deepEqual(found, []);
});

test("jeder Verweis auf @emha/stack-core/<name> zeigt auf eine vorhandene Datei", () => {
  const missing = [];
  for (const app of apps()) {
    for (const p of jsFiles(path.join(REPO, app))) {
      for (const m of fs.readFileSync(p, "utf8").matchAll(REQ)) {
        const name = m[1].endsWith(".js") ? m[1] : `${m[1]}.js`;
        if (!CORE_FILES.includes(name)) missing.push(`${path.relative(REPO, p)}: ${m[1]}`);
      }
    }
  }
  assert.deepEqual(missing, []);
});

test("jede App, die @emha/stack-core lädt, bekommt das Paket ins Image (Dockerfile + Compose)", () => {
  const compose = fs.readFileSync(path.join(REPO, "docker-compose.yml"), "utf8");
  const users = apps().filter((app) => usesOf(app).size > 0);
  assert.ok(users.length >= 15, `nur ${users.length} Apps nutzen das Paket?`);
  for (const app of users) {
    const df = fs.readFileSync(path.join(REPO, app, "Dockerfile"), "utf8");
    assert.match(df, /^COPY --from=core package\.json \*\.js \/app\/node_modules\/@emha\/stack-core\/$/m, `${app}/Dockerfile: COPY --from=core fehlt`);
    const block = new RegExp(`build:\\n\\s+context: \\./${app}\\n\\s+additional_contexts:\\n\\s+core: \\./packages/stack-core\\n`);
    assert.match(compose, block, `docker-compose.yml: ${app} ohne additional_contexts core`);
  }
});

// Wer muss angebunden sein? (früher: „jede dieser Apps hält eine Kopie")
const WIRED = {
  "stack-events": ["tickets", "status", "doku", "know", "share", "pass", "settings", "portal", "runbooks"],
  "customer-automation": ["doku", "status", "tickets"],
  "stack-mail": ["tickets", "status", "share", "doku", "go", "runbooks", "sites", "emergency"],
  "stack-branding": ["customers", "doku", "tickets", "know", "lookup", "status", "runbooks", "emergency", "portal", "go", "settings"],
  "stack-perms": ["tickets", "doku", "customers", "know", "runbooks", "emergency", "status", "lookup", "go", "share", "pass", "labels", "settings"],
  "audit-export": ["doku", "customers", "tickets", "runbooks", "know", "portal", "lookup", "status", "emergency", "settings"],
  "billing-formats": ["tickets", "settings"],
  "business-calendar": ["tickets", "doku", "settings"],
  "stack-company": ["tickets", "doku", "settings"],
  "customer-exit": ["share", "pass"],
  "public-page": ["share", "pass"],
  "portal-context": ["customers", "tickets", "know", "runbooks", "emergency", "status", "share"],
  "assistant-handoff": ["customers", "doku", "tickets"],
  "email-security": ["lookup", "status"],
  migrate: ["customers", "tickets", "portal", "settings", "emergency", "status", "runbooks", "pass", "speak", "lookup", "doku", "go", "know", "profile"],
};
for (const [lib, list] of Object.entries(WIRED)) {
  test(`${lib}: angebunden in ${list.join(", ")}`, () => {
    for (const app of list) assert.ok(usesOf(app).has(lib), `${app} lädt @emha/stack-core/${lib} nicht`);
  });
}

test("Jeder Erzeuger des Ereigniskatalogs ist angebunden (customers schreibt direkt)", () => {
  const { PRODUCERS } = require("../stack-events");
  assert.deepEqual([...PRODUCERS].filter((p) => p !== "customers").sort(), [...WIRED["stack-events"]].sort());
});

// ---- Exporte (aus den früheren Kopie-Tests übernommen) ------------------------------------------
const EXPORTS = {
  "customers-sync": ["createCustomerSync", "sqliteAdapter", "pgAdapter", "CustomersUnavailableError"],
  "stack-events": ["createEventEmitter", "sqliteOutbox", "pgOutbox", "validateEvent", "EVENT_TYPES"],
  "customer-automation": ["createCustomerAutomation", "decide", "normalizeTicketMode", "ticketModeFromLegacy", "TICKET_MODES"],
  "public-page": ["publicPageHtml"],
  "assistant-handoff": ["validateAction", "sanitizeCatalog", "promptSection", "validateParams", "buildUrl", "resolveHandoff", "isHandoffKey", "APP_SLUGS"],
};
for (const [lib, names] of Object.entries(EXPORTS)) {
  test(`${lib}.js exportiert die vereinbarten Namen`, () => {
    const mod = require(`../${lib}`);
    for (const name of names) assert.ok(mod[name], `Export ${name} fehlt`);
  });
}
const FUNCTIONS = {
  "stack-mail": ["mailStatus", "sendMail", "notify"],
  "stack-branding": ["createBranding", "drawLogos", "checkLogo"],
  "audit-export": ["createExportHandler", "normalizeEntry", "validateEntry", "cleanDetail", "scrubText", "maskIp", "encodeCursor", "decodeCursor", "pageSources"],
  "billing-formats": ["normalizeConfig", "document", "renderFile", "sampleSnapshot"],
  "business-calendar": ["fromCompany", "compileCalendar", "holidayList", "addBusinessMs"],
  "stack-company": ["createCompanySource", "renderSignature", "addressLine"],
  "customer-exit": ["createCustomerExit", "renderExit", "companyOf", "portalUrlOf"],
  "portal-context": ["sign", "verify", "hasSection"],
  http: ["headerUtf8", "appLock", "appLockHeaders", "apiPathGuard", "sendNotFoundPage", "pageTitle", "brandNameOf"],
  migrate: ["migrateSqlite", "migratePostgres", "listMigrations", "validateMigrations", "checksumOf"],
  "stack-scope": ["createScope", "scopeLock", "compileScopeMap", "classifyRoute", "scopeEnforce"],
  "stack-perms": ["permissionsFor", "createGuard", "scopeEnforce", "normalizeScope", "effectiveScope"],
  "scope-testkit": ["listRoutes", "assertScopeMapComplete", "checkScopeMap", "permissionsStub", "settingsStub", "headersFor", "marker", "assertNoMarker", "capture", "assertSame404", "runMiddleware"],
};
for (const [lib, names] of Object.entries(FUNCTIONS)) {
  test(`${lib}.js exportiert die vereinbarten Funktionen`, () => {
    const mod = require(`../${lib}`);
    for (const name of names) assert.equal(typeof mod[name], "function", name);
  });
}

test("stack-events: Schema-Kennung", () => {
  assert.equal(require("../stack-events").SCHEMA, "stack.event/1");
});
test("stack-branding: checkLogo lehnt GIF ab", () => {
  assert.ok(require("../stack-branding").checkLogo(Buffer.from("GIF89a")).error);
});
test("stack-perms: Katalog ohne doppelte Schlüssel, Standardrechte Teil des Katalogs", () => {
  const mod = require("../stack-perms");
  assert.equal(new Set(mod.ALL_KEYS).size, mod.ALL_KEYS.length, "doppelter Rechte-Schlüssel");
  for (const k of mod.STANDARD_KEYS) assert.ok(mod.ALL_KEYS.includes(k), k);
  assert.equal(typeof mod.permissionsFor, "function");
});
test("billing-formats: Formate datev_csv und lexoffice", () => {
  const mod = require("../billing-formats");
  assert.ok(mod.KINDS.datev_csv && mod.KINDS.lexoffice.push);
});

// ---- http.js -----------------------------------------------------------------------------------
const fakeReq = (headers) => ({ header: (n) => headers[n.toLowerCase()] });
function fakeRes() {
  const r = { statusCode: 200, body: undefined, ctype: "" };
  r.status = (c) => { r.statusCode = c; return r; };
  r.type = (t) => { r.ctype = t; return r; };
  r.send = (b) => { r.body = b; return r; };
  return r;
}

test("headerUtf8 dekodiert latin1-geliefertes UTF-8 (Umlaute), fehlend → leer", () => {
  const { headerUtf8 } = require("../http");
  const raw = Buffer.from("Moritz Häberle", "utf8").toString("latin1");
  assert.equal(headerUtf8(fakeReq({ "x-authentik-name": raw }), "X-Authentik-Name"), "Moritz Häberle");
  assert.equal(headerUtf8(fakeReq({}), "X-Authentik-Name"), "");
});

test("apiPathGuard: /API/ in anderer Schreibweise 404, kodierte Buchstaben/Ziffern 400, alles Übliche durch", () => {
  const { apiPathGuard } = require("../http");
  const run = (p) => {
    const res = fakeRes();
    res.json = (b) => { res.body = b; return res; };
    let passed = false;
    apiPathGuard()({ path: p }, res, () => { passed = true; });
    return passed ? "durch" : res.statusCode;
  };
  for (const p of ["/", "/api/racks/7", "/api/kunden/Mueller%20GmbH", "/d/AbC-_x9", "/api/files/a%2Fb.txt", "/apiary/x", "/API-doc", "/api/x/%C3%A4", "/h/tok~en.1"]) assert.equal(run(p), "durch", p);
  for (const p of ["/API/racks/7", "/Api/x", "/aPI", "/API/"]) assert.equal(run(p), 404, p);
  for (const p of ["/api/racks/%31", "/api/racks/1%32", "/%61pi/racks/1", "/api/%41bc", "/api/x%7a", "/api/x%5A", "/d/%4a"]) assert.equal(run(p), 400, p);
});

test("appLock: nur mit dem eigenen Geheimnis weiter, sonst 403 Forbidden; leeres Geheimnis sperrt alles", () => {
  const { appLock } = require("../http");
  const run = (secret, headers) => {
    const res = fakeRes();
    let passed = false;
    appLock(secret)({ headers, get: (n) => headers[n.toLowerCase()] }, res, () => { passed = true; });
    return { passed, res };
  };
  assert.equal(run("s3cret", { "x-internal-auth": "s3cret" }).passed, true);
  for (const [secret, headers] of [["s3cret", {}], ["s3cret", { "x-internal-auth": "falsch" }], ["", { "x-internal-auth": "" }], ["", {}]]) {
    const { passed, res } = run(secret, headers);
    assert.equal(passed, false);
    assert.equal(res.statusCode, 403);
    assert.equal(res.ctype, "text/plain");
    assert.equal(res.body, "Forbidden");
  }
});
