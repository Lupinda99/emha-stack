// Jede Express-App hängt den Pfad-Wächter aus @emha/stack-core/http direkt hinter express() —
// vor jeder Sperre, jedem Rollenlader und jeder Route (Audit-Nachprüfung 2026-12-02: /API/… und
// /api/x/%31 erreichten Handler an den Rechteprüfungen vorbei). Die Website-Auslieferung `sites`
// ist ausgenommen: sie liefert fremde statische Seiten aus und hat keine Rechte-Tabelle.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..", "..");
const AUSNAHMEN = new Set(["sites"]);

const apps = fs.readdirSync(root, { withFileTypes: true })
  .filter((d) => d.isDirectory() && !d.name.startsWith(".") && d.name !== "node_modules")
  .map((d) => d.name);

let gefunden = 0;
for (const app of apps) {
  for (const rel of ["server.js", path.join("lib", "app.js")]) {
    const file = path.join(root, app, rel);
    if (!fs.existsSync(file)) continue;
    const src = fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");
    const m = /^\s*const app = express\(\);\n/m.exec(src);
    if (!m) continue;
    gefunden += 1;
    if (AUSNAHMEN.has(app)) continue;
    test(`${app}/${rel.split(path.sep).join("/")}: apiPathGuard direkt nach express()`, () => {
      const danach = src.slice(m.index + m[0].length).split("\n").filter((l) => l.trim() && !l.trim().startsWith("//"))[0] || "";
      assert.match(danach, /app\.use\(require\(["']@emha\/stack-core\/http["']\)\.apiPathGuard\(\)\);/);
    });
  }
}

test("es wurden Express-Apps gefunden", () => {
  assert.ok(gefunden >= 18, `nur ${gefunden} Apps mit express() gefunden`);
});
