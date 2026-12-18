// Design-Welle 5, Paket zentral: Nachweise für die zentralen Bausteine (statisch, ohne Browser).
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..", "..");
const read = (...p) => fs.readFileSync(path.join(root, ...p), "utf8");

function htmlFiles() {
  const out = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === "node_modules" || e.name === ".git" || (dir === root && ["docs", "scripts"].includes(e.name))) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.html$/.test(e.name)) out.push(p);
    }
  };
  walk(root);
  return out;
}

test("RA-14: Seiten mit Kontomenü tragen keinen eigenen Hell/Dunkel-Knopf mehr; theme.js stellt window.stackTheme bereit", () => {
  const doppelt = htmlFiles()
    .filter((p) => {
      const s = fs.readFileSync(p, "utf8");
      return /id="account-btn"/.test(s) && /id="theme-toggle"/.test(s);
    })
    .map((p) => path.relative(root, p));
  assert.deepEqual(doppelt, []);
  assert.match(read("shared", "theme.js"), /window\.stackTheme\s*=/);
  const menu = read("shared", "account-menu.js");
  assert.match(menu, /account-theme/);
  assert.match(menu, /stackTheme/);
  assert.doesNotMatch(read("shared", "app-shell.js"), /sheet-theme/, "das Menü am Handy führt den Schalter nicht mehr doppelt");
});
