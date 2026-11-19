// Hilfen für Repo-Tests rund um @emha/stack-core (packages/stack-core, Architektur-Review M1).
// Früher hielt jede App eine Kopie unter lib/ — „hat eine Kopie" hieß „ist angebunden". Jetzt
// heißt angebunden: der Laufzeitcode der App (ohne Tests, ohne public/) lädt
// require("@emha/stack-core/<name>").
"use strict";
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..", "..", "..");
const CORE = path.join(ROOT, "packages", "stack-core");
const SKIP = new Set(["node_modules", ".git", ".claude", "public", "test", "tests"]);

function runtimeFiles(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name) || e.isSymbolicLink()) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) runtimeFiles(p, out);
    else if (/\.(c?js|mjs)$/.test(e.name) && !e.name.endsWith(".test.js")) out.push(p);
  }
  return out;
}

const cache = new Map();
// Namen (ohne .js) aller Bibliotheken aus @emha/stack-core, die eine App lädt.
function coreUses(app) {
  if (cache.has(app)) return cache.get(app);
  const set = new Set();
  const dir = path.join(ROOT, app);
  if (fs.existsSync(dir)) {
    for (const p of runtimeFiles(dir)) {
      for (const m of fs.readFileSync(p, "utf8").matchAll(/require\(\s*["']@emha\/stack-core\/([^"']+)["']\s*\)/g)) {
        set.add(m[1].replace(/\.js$/, ""));
      }
    }
  }
  cache.set(app, set);
  return set;
}

// Alle Apps (Verzeichnisse mit package.json), die <name> aus @emha/stack-core laden, sortiert.
function appsUsing(name) {
  return fs.readdirSync(ROOT, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !["scripts", "packages"].includes(e.name) && fs.existsSync(path.join(ROOT, e.name, "package.json")))
    .map((e) => e.name)
    .filter((app) => coreUses(app).has(name))
    .sort();
}

// Dateien namens <file> außerhalb von packages/stack-core (es soll keine Kopie mehr geben).
function copiesOf(file) {
  const out = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (["node_modules", ".git", ".claude", "packages"].includes(e.name) || e.isSymbolicLink()) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name === file) out.push(path.relative(ROOT, p).split(path.sep).join("/"));
    }
  };
  walk(ROOT);
  return out;
}

module.exports = { ROOT, CORE, coreUses, appsUsing, copiesOf };
