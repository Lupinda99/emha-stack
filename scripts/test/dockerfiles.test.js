// App-Dockerfiles: `COPY . .` + .dockerignore statt Dateilisten, Build-Kennung für ?v=
// (Architektur-Review S3/S4, 2026-11-18).
//
// Vorher stand jede Datei einzeln in einer COPY-Zeile; eine vergessene neue Datei ergab nach dem
// Deploy MODULE_NOT_FOUND (2026-09-24 zweimal in doku). Jetzt kopiert jedes Dockerfile den ganzen
// App-Ordner, und .dockerignore hält heraus, was nie ins Image darf. Diese Prüfung sorgt dafür, dass
//   1. jedes Node-App-Dockerfile genau so kopiert (keine Einzel-COPY-Zeilen mehr),
//   2. .dockerignore Secrets, Laufzeitdaten, Sicherungen, Protokolle und Tests ausschließt,
//   3. nichts, was die App zur Laufzeit lädt, versehentlich ausgeschlossen ist,
//   4. jedes Dockerfile mit public/ die Build-Kennung einsetzt und kein ?v= mehr von Hand gepflegt wird.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { ROOT, readIgnore, isIgnored, copiesWholeContext } = require("./lib/docker-context");

// Alle Ordner mit Dockerfile UND package.json (Node-Apps). remote/ (MeshCentral) hat kein package.json.
const APPS = fs
  .readdirSync(ROOT, { withFileTypes: true })
  .filter((e) => e.isDirectory() && fs.existsSync(path.join(ROOT, e.name, "Dockerfile")) && fs.existsSync(path.join(ROOT, e.name, "package.json")))
  .map((e) => e.name)
  .sort();

function walk(dir, base = dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === ".git") continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, base, out);
    else out.push(path.relative(base, full).split(path.sep).join("/"));
  }
  return out;
}

test("es gibt Node-Apps mit Dockerfile (sonst prüft diese Datei nichts)", () => {
  assert.ok(APPS.length >= 15, `nur ${APPS.length}: ${APPS.join(", ")}`);
});

test("jedes Node-App-Dockerfile kopiert mit COPY . . (außer package*.json vor npm ci) und hat eine .dockerignore", () => {
  for (const app of APPS) {
    const df = fs.readFileSync(path.join(ROOT, app, "Dockerfile"), "utf8");
    assert.ok(copiesWholeContext(app), `${app}/Dockerfile: COPY . . fehlt`);
    const others = df
      .split("\n")
      .filter((l) => /^COPY\s/.test(l) && !/^COPY\s+--from=/.test(l) && !/^COPY\s+\.\s+\.\/?\s*$/.test(l) && !/^COPY\s+package\.json package-lock\.json \.\/\s*$/.test(l));
    assert.deepEqual(others, [], `${app}/Dockerfile: Einzel-COPY-Zeilen sind überflüssig (COPY . . + .dockerignore)`);
    assert.ok(readIgnore(app), `${app}/.dockerignore fehlt — ohne sie kämen Tests, .env und Daten ins Image`);
  }
});

// Pfade, die es im Build-Kontext auf einem Server geben KANN (nicht versioniert) und die nie ins
// Image dürfen. Der Test fragt die Regeln, nicht das Dateisystem.
const MUST_EXCLUDE = [
  ".env", ".env.local", ".env.prod", "lib/.env", "config/.env.test",
  "node_modules/express/index.js", "lib/node_modules/x/index.js",
  "data.sqlite", "data/app.sqlite3", "x.db", "x.db-wal", "x.db-journal", "x.sqlite-shm",
  "uploads/a.pdf", "backups/2026-11-01.tar.gz", "server.js.bak", "server.js.bak-20261118", "dump.sql.gz", "a/b.tar.gz", "pg.dump",
  "server.log", "logs/app.log", "npm-debug.log",
  "test/unit/a.test.js", "tests/a.test.js", "lib/a.test.js", "public/a.test.js", "test-db.js", "dev/mock.js", "coverage/index.html",
  "tls.key", "certs/client.p12", "lib/signing-private.pem",
  "Dockerfile", ".dockerignore",
];

test(".dockerignore jeder App schließt Secrets, Laufzeitdaten, Sicherungen, Protokolle und Tests aus", () => {
  for (const app of APPS) {
    const rules = readIgnore(app);
    const leaks = MUST_EXCLUDE.filter((p) => !isIgnored(rules, p));
    assert.deepEqual(leaks, [], `${app}/.dockerignore lässt durch: ${leaks.join(", ")}`);
    // data/ ohne versionierte Inhalte wäre lokale Laufzeitdaten — nur mit Inhalt im Repo darf es mit.
    if (!fs.existsSync(path.join(ROOT, app, "data"))) assert.ok(isIgnored(rules, "data/x.json"), `${app}/.dockerignore: data fehlt`);
  }
});

// Was ausgeschlossen sein darf: Tests, Entwicklungswerkzeuge, Build-Dateien selbst.
const NOT_RUNTIME = [/(^|\/)(test|tests|dev|coverage)\//, /\.test\.js$/, /^test-db\.js$/, /^Dockerfile$/, /^\.dockerignore$/, /^\.gitignore$/, /^agents\//];

test("nichts aus dem Repo, was zur Laufzeit gebraucht wird, ist ausgeschlossen", () => {
  for (const app of APPS) {
    const rules = readIgnore(app);
    const dropped = walk(path.join(ROOT, app)).filter((f) => isIgnored(rules, f) && !NOT_RUNTIME.some((re) => re.test(f)));
    assert.deepEqual(dropped, [], `${app}: diese Dateien fehlten im Image — .dockerignore enger fassen`);
  }
});

// Jede per require("./…") erreichbare Datei ab server.js/seed-demo.js/bin/* muss im Image sein.
function requireClosure(appDir, entries) {
  const seen = new Set();
  const resolve = (from, spec) => {
    const base = path.resolve(path.dirname(from), spec);
    for (const c of [base, `${base}.js`, `${base}.json`, path.join(base, "index.js")]) {
      if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
    }
    return null;
  };
  const visit = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    if (!file.endsWith(".js")) return;
    const src = fs.readFileSync(file, "utf8");
    for (const m of src.matchAll(/require\(\s*["'](\.{1,2}\/[^"']+)["']\s*\)/g)) {
      const hit = resolve(file, m[1]);
      if (hit && hit.startsWith(appDir + path.sep)) visit(hit);
    }
  };
  for (const e of entries) visit(e);
  return [...seen].map((f) => path.relative(appDir, f).split(path.sep).join("/"));
}

test("jede per require() geladene Datei (ab server.js, seed-demo.js, bin/) liegt im Image", () => {
  for (const app of APPS) {
    const dir = path.join(ROOT, app);
    const entries = ["server.js", "seed-demo.js", "seed-demo-rmm.js"].map((f) => path.join(dir, f)).filter((f) => fs.existsSync(f));
    if (fs.existsSync(path.join(dir, "bin"))) for (const f of fs.readdirSync(path.join(dir, "bin"))) entries.push(path.join(dir, "bin", f));
    const rules = readIgnore(app);
    const missing = requireClosure(dir, entries).filter((f) => isIgnored(rules, f));
    assert.deepEqual(missing, [], `${app}: geladen, aber per .dockerignore ausgeschlossen`);
  }
});

test("Dockerfiles mit public/ setzen die Build-Kennung ein (ARG BUILD_ID, __BUILD__ → Kennung)", () => {
  for (const app of APPS) {
    if (!fs.existsSync(path.join(ROOT, app, "public"))) continue;
    const df = fs.readFileSync(path.join(ROOT, app, "Dockerfile"), "utf8");
    assert.match(df, /^ARG BUILD_ID=\s*$/m, `${app}/Dockerfile: ARG BUILD_ID= fehlt`);
    assert.match(df, /sed -i "s\/__BUILD__\/\$id\/g"/, `${app}/Dockerfile: Ersetzung von __BUILD__ fehlt`);
    assert.match(df, /\*\[!A-Za-z0-9._-\]\*\) echo "BUILD_ID ungültig/, `${app}/Dockerfile: BUILD_ID wird nicht geprüft`);
    // Die Ersetzung muss NACH COPY . . und VOR USER node stehen (als root, auf den kopierten Dateien).
    const at = (re) => df.search(re);
    assert.ok(at(/^COPY \. \./m) < at(/^ARG BUILD_ID=/m) && at(/^ARG BUILD_ID=/m) < at(/^USER node/m), `${app}/Dockerfile: Reihenfolge COPY . . → ARG BUILD_ID → USER node`);
  }
});

// Statische Adressen unter public/ mit ?v=: nur noch ?v=__BUILD__. Dynamische Werte (?v=${…},
// ?v=' + x) sind keine Cache-Kennung einer Datei und bleiben erlaubt.
test("kein handgepflegtes ?v= mehr unter <app>/public (nur ?v=__BUILD__)", () => {
  const bad = [];
  for (const app of APPS) {
    const pub = path.join(ROOT, app, "public");
    if (!fs.existsSync(pub)) continue;
    for (const rel of walk(pub)) {
      if (!/\.(html|js|css)$/.test(rel) || /\.test\.js$/.test(rel)) continue;
      const src = fs.readFileSync(path.join(pub, rel), "utf8");
      for (const m of src.matchAll(/\.(?:js|css|svg|png|webp|woff2?|json|ico)\?v=([A-Za-z0-9._-]+)/g)) {
        if (m[1] !== "__BUILD__") bad.push(`${app}/public/${rel}: ${m[0]}`);
      }
    }
  }
  assert.deepEqual(bad, [], "statt einer Version von Hand ?v=__BUILD__ schreiben (das Image setzt die Build-Kennung ein)");
});

test("stack_aktualisieren übergibt die Git-Kennung als BUILD_ID an den Build", () => {
  const lib = fs.readFileSync(path.join(ROOT, "scripts", "install", "lib.sh"), "utf8");
  assert.match(lib, /compose build -q --build-arg "BUILD_ID=\$\(git rev-parse --short=12 "\$nachher"\)"/);
});

test("stack_aktualisieren erzeugt remote neu, wenn sich remote/ geändert hat (Design nur beim Start)", () => {
  const lib = fs.readFileSync(path.join(ROOT, "scripts", "install", "lib.sh"), "utf8");
  const fn = lib.slice(lib.indexOf("stack_aktualisieren() {"));
  assert.match(fn, /grep -qx 'remote'; then[\s\S]*?compose up -d --force-recreate remote/);
  const init = fs.readFileSync(path.join(ROOT, "remote", "emha-init.sh"), "utf8");
  assert.match(init, /\/emha-theme\/theme\.css/, "emha-init.sh liest das Design beim Start — sonst ist das Neuerzeugen überflüssig");
});
