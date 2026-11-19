// Paket secret-hygiene (2026-10-01): Log-Wächter packages/stack-core/log-scrub.js (seit M1,
// 2026-11-19, @emha/stack-core statt einer Kopie je App). Die Kette:
//   eine Datei im Paket, keine Kopie ⇔ Einbindung als ERSTE Zeile der server.js jeder App (vor jedem
//   anderen require) ⇔ das Paket im Docker-Image (COPY --from=core).
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..", "..");
const canonicalPath = path.join(root, "packages", "stack-core", "log-scrub.js");

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === ".git" || e.name === ".claude" || e.name === "packages") continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

// Jede App = Verzeichnis der obersten Ebene mit server.js.
const APPS = fs.readdirSync(root, { withFileTypes: true })
  .filter((e) => e.isDirectory() && !e.name.startsWith(".") && fs.existsSync(path.join(root, e.name, "server.js")))
  .map((e) => e.name)
  .sort();

test("Apps mit server.js gefunden (Plausibilität)", () => {
  for (const app of ["customers", "doku", "tickets", "settings", "portal", "sites", "convert"]) assert.ok(APPS.includes(app), app);
});

test("log-scrub.js gibt es genau einmal (packages/stack-core), keine App hält eine Kopie", () => {
  assert.ok(fs.existsSync(canonicalPath), "packages/stack-core/log-scrub.js fehlt");
  const copies = walk(root).filter((p) => path.basename(p) === "log-scrub.js");
  assert.deepEqual(copies.map((p) => path.relative(root, p)), [], 'Kopie gefunden — require("@emha/stack-core/log-scrub") benutzen');
});

const FIRST_LINE = /^(?:(["'])use strict\1;\s*)?require\((["'])@emha\/stack-core\/log-scrub\2\)\.install\(\);/;
const STRICT_DIRECTIVE = /^\s*(["'])use strict\1;?\s*(\/\/.*)?$/m;

test("server.js: erste Zeile installiert den Log-Wächter; vorhandenes \"use strict\" steht in derselben Zeile davor", () => {
  for (const app of APPS) {
    const src = fs.readFileSync(path.join(root, app, "server.js"), "utf8");
    const [first, ...rest] = src.split("\n");
    assert.match(first, FIRST_LINE, `${app}/server.js: Zeile 1 muss require("@emha/stack-core/log-scrub").install(); sein`);
    // Eine "use strict"-Direktive wirkt nur als erste Anweisung. Steht sie weiter unten, gilt sie
    // nach der Einbindung nicht mehr — dann muss Zeile 1 sie selbst tragen.
    if (STRICT_DIRECTIVE.test(rest.join("\n"))) assert.match(first, /^["']use strict["'];/, `${app}/server.js: "use strict" an den Anfang von Zeile 1`);
  }
});

test("Dockerfile jeder App kopiert @emha/stack-core ins Image", () => {
  for (const app of APPS) {
    const file = path.join(root, app, "Dockerfile");
    if (!fs.existsSync(file)) continue;
    assert.match(fs.readFileSync(file, "utf8"), /^COPY --from=core package\.json \*\.js \/app\/node_modules\/@emha\/stack-core\/$/m, `${app}: COPY --from=core fehlt — ohne das Paket startet server.js nicht`);
  }
});
