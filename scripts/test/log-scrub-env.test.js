// Paket secret-hygiene (2026-10-01): Log-Wächter customers/client/log-scrub.js. Die Kette:
//   kanonische Datei ⇔ byte-identische Kopie lib/log-scrub.js in jeder App mit server.js ⇔
//   Einbindung als ERSTE Zeile der server.js (vor jedem anderen require) ⇔ lib/ im Docker-Image.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..", "..");
const canonicalPath = path.join(root, "customers", "client", "log-scrub.js");
const canonical = fs.readFileSync(canonicalPath);

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === ".git" || e.name === ".claude") continue;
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

test("Kopien von log-scrub.js sind byteweise identisch, jede App hat eine", () => {
  const copies = walk(root).filter((p) => path.basename(p) === "log-scrub.js");
  for (const p of copies) assert.ok(fs.readFileSync(p).equals(canonical), `${path.relative(root, p)} weicht ab — aus customers/client/log-scrub.js kopieren`);
  for (const app of APPS) assert.ok(fs.existsSync(path.join(root, app, "lib", "log-scrub.js")), `${app}/lib/log-scrub.js fehlt`);
});

const FIRST_LINE = /^(?:(["'])use strict\1;\s*)?require\((["'])\.\/lib\/log-scrub\2\)\.install\(\);/;
const STRICT_DIRECTIVE = /^\s*(["'])use strict\1;?\s*(\/\/.*)?$/m;

test("server.js: erste Zeile installiert den Log-Wächter; vorhandenes \"use strict\" steht in derselben Zeile davor", () => {
  for (const app of APPS) {
    const src = fs.readFileSync(path.join(root, app, "server.js"), "utf8");
    const [first, ...rest] = src.split("\n");
    assert.match(first, FIRST_LINE, `${app}/server.js: Zeile 1 muss require("./lib/log-scrub").install(); sein`);
    // Eine "use strict"-Direktive wirkt nur als erste Anweisung. Steht sie weiter unten, gilt sie
    // nach der Einbindung nicht mehr — dann muss Zeile 1 sie selbst tragen.
    if (STRICT_DIRECTIVE.test(rest.join("\n"))) assert.match(first, /^["']use strict["'];/, `${app}/server.js: "use strict" an den Anfang von Zeile 1`);
  }
});

test("Dockerfile jeder App kopiert lib/ ins Image", () => {
  for (const app of APPS) {
    const file = path.join(root, app, "Dockerfile");
    if (!fs.existsSync(file)) continue;
    // COPY . . + .dockerignore (Architektur-Review S3): lib/log-scrub.js darf nicht ausgeschlossen sein.
    assert.ok(require("./lib/docker-context").inImage(app, "lib/log-scrub.js"), `${app}: lib/log-scrub.js fehlt im Image`);
  }
});
