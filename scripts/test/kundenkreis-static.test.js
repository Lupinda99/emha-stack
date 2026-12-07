// Kundenkreis („Rechte je Kunde", Spec 2026-12-07, Paket P8): repo-weite, statische Prüfungen. Sie finden
// Lücken, auch wenn kein Test den betroffenen Pfad durchläuft:
//   1. kein Aufruf der Kundenfilter (alive, aliveOrGlobal, activeCustomerSql, visibleCustomerSql,
//      guardCustomer) ohne Kundenkreis-Argument — Hintergrundläufe geben ausdrücklich SYSTEM;
//   2. jede App mit customerAware: true in der Console hat eine scope-map (zentraler Riegel) oder den
//      Sperrriegel scopeLock;
//   3. die Rechte-Antwort von settings enthält immer `scope`;
//   4. jede App mit scope-map hat einen scope-matrix.test.js, den die CI auch ausführt.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..", "..");
const SKIP_DIRS = new Set(["node_modules", ".git", "test", "tests", "public", "dev", "fixtures", "migrations"]);

// Kundenkreis an Position (0-basiert) — die Signaturen stehen in doku/lib/alive-customer.js,
// tickets/lib/visibility.js und status/lib/customer-visibility.js.
const FILTERS = { alive: 1, aliveOrGlobal: 1, activeCustomerSql: 1, visibleCustomerSql: 1, guardCustomer: 3 };

function serverFiles(dir = ROOT, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name) && !e.name.startsWith(".")) serverFiles(path.join(dir, e.name), out);
    } else if (e.name.endsWith(".js") && !e.name.endsWith(".test.js")) out.push(path.join(dir, e.name));
  }
  return out;
}

// Argumente eines Aufrufs ab der öffnenden Klammer, als Texte auf oberster Ebene (Klammern, Strings und
// Template-Literale werden übersprungen). null = Klammer nicht geschlossen.
function splitArgs(src, open) {
  let depth = 0;
  const args = [];
  let cur = "";
  for (let i = open; i < src.length; i++) {
    const ch = src[i];
    if (ch === '"' || ch === "'" || ch === "`") {
      const start = i;
      for (i++; i < src.length && src[i] !== ch; i++) if (src[i] === "\\") i++;
      if (depth >= 1) cur += src.slice(start, i + 1);
      continue;
    }
    if (ch === "(" || ch === "[" || ch === "{") { depth++; if (depth > 1) cur += ch; continue; }
    if (ch === ")" || ch === "]" || ch === "}") {
      depth--;
      if (depth === 0) {
        if (cur.trim() || args.length) args.push(cur.trim());
        return args;
      }
      cur += ch;
      continue;
    }
    if (depth === 1 && ch === ",") { args.push(cur.trim()); cur = ""; continue; }
    cur += ch;
  }
  return null;
}

function filterCalls(src) {
  const found = [];
  const re = new RegExp(`(?<![\\w$])(${Object.keys(FILTERS).join("|")})\\s*\\(`, "g");
  let m;
  while ((m = re.exec(src))) {
    if (/function\s*$/.test(src.slice(Math.max(0, m.index - 9), m.index))) continue; // Definition
    const line = src.slice(0, m.index).split("\n").length;
    found.push({ fn: m[1], line, args: splitArgs(src, m.index + m[0].length - 1) });
  }
  return found;
}

test("splitArgs zählt Argumente auf oberster Ebene", () => {
  const a = (s) => splitArgs(s, s.indexOf("("));
  assert.deepEqual(a('alive("a.customer_id")'), ['"a.customer_id"']);
  assert.deepEqual(a("alive(`${x}.customer_id`, scopeOf(req))"), ["`${x}.customer_id`", "scopeOf(req)"]);
  assert.deepEqual(a('alive("a, b")'), ['"a, b"']);
  assert.deepEqual(a("alive()"), []);
  assert.deepEqual(a("guardCustomer(db, id, res, { a: 1, b: 2 })"), ["db", "id", "res", "{ a: 1, b: 2 }"]);
});

test("Kundenfilter nie ohne Kundenkreis (auch nicht mit null/undefined)", () => {
  const bad = [];
  const seen = {};
  for (const file of serverFiles()) {
    const src = fs.readFileSync(file, "utf8");
    if (!Object.keys(FILTERS).some((fn) => src.includes(fn))) continue;
    for (const c of filterCalls(src)) {
      // Erwähnungen in Kommentaren zählen nicht.
      const lineText = src.split("\n")[c.line - 1].trim();
      if (lineText.startsWith("//") || lineText.startsWith("*")) continue;
      seen[c.fn] = (seen[c.fn] || 0) + 1;
      const pos = FILTERS[c.fn];
      const scopeArg = c.args && c.args[pos];
      if (!scopeArg || /^(null|undefined|void 0)$/.test(scopeArg)) {
        bad.push(`${path.relative(ROOT, file).replace(/\\/g, "/")}:${c.line} ${c.fn}() ohne Kundenkreis an Stelle ${pos + 1}`);
      }
    }
  }
  for (const fn of Object.keys(FILTERS)) assert.ok(seen[fn] > 0, `keine Aufrufe von ${fn}() gefunden — Suche kaputt?`);
  assert.deepEqual(bad, []);
});

// --- 2. customerAware → Riegel -------------------------------------------------------------------
const { MODULES } = require(path.join(ROOT, "customers", "lib", "console", "modules.js"));
const hasScopeMap = (app) => fs.existsSync(path.join(ROOT, app, "lib", "scope-map.js"));
function serverSource(app) {
  const f = path.join(ROOT, app, "server.js");
  return fs.existsSync(f) ? fs.readFileSync(f, "utf8") : "";
}

test("jede App mit customerAware: true hat eine scope-map (im server.js eingehängt) oder den Sperrriegel", () => {
  const aware = MODULES.filter((m) => m.customerAware).map((m) => m.slug);
  assert.ok(aware.length >= 5, `zu wenige Module mit customerAware (${aware.length})`);
  const bad = [];
  for (const app of aware) {
    const src = serverSource(app);
    if (!src) { bad.push(`${app}: kein ${app}/server.js`); continue; }
    const map = hasScopeMap(app) && /require\(["']\.\/lib\/scope-map["']\)/.test(src) && /scopes\.guard\(/.test(src);
    const lock = /(?<![\w$])scopeLock\s*\(/.test(src);
    if (!map && !lock) bad.push(`${app}: weder scope-map mit scopes.guard noch scopeLock in server.js`);
  }
  assert.deepEqual(bad, []);
});

// --- 3. settings: Rechte-Antwort immer mit scope --------------------------------------------------
function routeBody(src, signature) {
  const at = src.indexOf(signature);
  assert.ok(at >= 0, `Route ${signature} nicht gefunden`);
  const open = src.indexOf("{", src.indexOf("=>", at));
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}" && --depth === 0) return src.slice(open, i + 1);
  }
  throw new Error("Route nicht geschlossen");
}

test("settings: jede erfolgreiche Antwort von GET /api/internal/permissions enthält scope", () => {
  const src = fs.readFileSync(path.join(ROOT, "settings", "server.js"), "utf8");
  const body = routeBody(src, 'app.get("/api/internal/permissions"');
  const answers = [...body.matchAll(/res(?:\.status\((\d+)\))?\.json\(/g)];
  const ok = answers.filter((m) => !m[1] || Number(m[1]) < 300);
  assert.ok(ok.length >= 1, "keine Erfolgsantwort gefunden — Suche kaputt?");
  for (const m of ok) {
    const args = splitArgs(body, m.index + m[0].length - 1);
    assert.ok(args && /(^|[\s{,])scope(\s*[:,}]|$)/.test(args[0]), `Antwort ohne scope: ${body.slice(m.index, m.index + 80)}`);
  }
  // Die Antwort ohne settings (Entwicklung/Ausfall) in stack-perms trägt ebenfalls immer einen Kreis.
  const perms = fs.readFileSync(path.join(ROOT, "packages", "stack-core", "stack-perms.js"), "utf8");
  const std = perms.slice(perms.indexOf("function standardAnswer"));
  assert.ok(/scope:\s*SCOPE_/.test(std.slice(0, std.indexOf("\n}"))), "standardAnswer ohne scope");
});

// --- 4. scope-map → scope-matrix.test.js in der CI -----------------------------------------------
// Testpfad der App in scripts/ci.sh: doku läuft mit `node --test` ohne Muster (alle *.test.js), die
// übrigen Apps über die Liste <App>:<Verzeichnis>:<Pfad>.
function ciTestRoots() {
  const ci = fs.readFileSync(path.join(ROOT, "scripts", "ci.sh"), "utf8");
  const roots = {};
  for (const m of ci.matchAll(/\b([a-z][a-z-]*):(test|tests):((?:test|tests)\/(?:unit\/)?)/g)) roots[m[1]] = m[3];
  if (/-w \/src stack-doku node --test\s*$/m.test(ci)) roots.doku = "";
  return roots;
}

function findFiles(dir, name, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) { if (e.name !== "node_modules" && !e.name.startsWith(".")) findFiles(path.join(dir, e.name), name, out); }
    else if (e.name === name) out.push(path.join(dir, e.name));
  }
  return out;
}

test("jede App mit scope-map hat einen scope-matrix.test.js, den die CI ausführt", () => {
  const apps = fs.readdirSync(ROOT, { withFileTypes: true }).filter((e) => e.isDirectory() && hasScopeMap(e.name)).map((e) => e.name);
  assert.ok(apps.length >= 3, `zu wenige Apps mit scope-map (${apps.length})`);
  const roots = ciTestRoots();
  const bad = [];
  for (const app of apps) {
    const matrices = findFiles(path.join(ROOT, app), "scope-matrix.test.js").map((f) => path.relative(path.join(ROOT, app), f).replace(/\\/g, "/"));
    if (!matrices.length) { bad.push(`${app}: kein scope-matrix.test.js`); continue; }
    if (!(app in roots)) { bad.push(`${app}: Tests laufen nicht in scripts/ci.sh`); continue; }
    if (!matrices.some((m) => m.startsWith(roots[app]))) bad.push(`${app}: ${matrices.join(", ")} liegt außerhalb des CI-Pfads „${roots[app] || "(alle)"}“`);
  }
  assert.deepEqual(bad, []);
});
