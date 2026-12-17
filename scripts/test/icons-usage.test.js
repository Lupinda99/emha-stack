"use strict";
// Nachzug Welle 2 (SY-09/ID-08): Zeichen, die Apps früher selbst zeichneten, kommen aus dem gemeinsamen Satz
// (shared/icons.js). Hier im Repo-Test, weil App-Tests im Container kein ../shared sehen.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const stackIcon = require("../../shared/icons.js");
const W = require("../../shared/work-shell.js");

const read = (...p) => fs.readFileSync(path.join(__dirname, "..", "..", ...p), "utf8");

test("logout, qr, key: authbrand, pass, sites-admin und doku nutzen die Namen statt eigener Formen", () => {
  for (const name of ["logout", "qr", "key"]) assert.ok(stackIcon.has(name), name);
  const shapes = ["M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4", "M14 14h3v3h-3z", "M21 2l-9.6 9.6"];
  for (const p of [["authbrand", "app.js"], ["pass", "public", "app.js"], ["sites-admin", "public", "app.js"], ["doku", "public", "app.js"]]) {
    const src = read(...p);
    for (const shape of shapes) assert.ok(!src.includes(shape), `${p.join("/")}: eigene Form ${shape}`);
  }
  assert.match(read("authbrand", "app.js"), /stackIcon\("logout", 40\)/);
  assert.match(read("pass", "public", "app.js"), /stackIcon\("qr"\)/);
  assert.match(read("sites-admin", "public", "app.js"), /stackIcon\("key", 14\)/);
});

test("tickets: keine eigene Symboltabelle der Seitenleiste mehr, jeder Name kommt aus der Leiste oder dem Satz", () => {
  const ui = read("tickets", "public", "work-shell-ui.js");
  assert.doesNotMatch(ui, /const ICONS\b|\bicons:/);
  const names = [...(read("tickets", "public", "work-shell-map.js") + ui).matchAll(/icon: "([a-z-]+)"/g)].map((m) => m[1]);
  assert.ok(names.length >= 10);
  for (const n of names) assert.ok(n in W.ICONS || stackIcon.has(n), `tickets-Symbol ${n} fehlt im Satz`);
});
