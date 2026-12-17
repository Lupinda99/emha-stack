// Design-Welle 2: Dialoge hängen am body (stackDialog.open) — der Router schließt sie bei jedem
// Adresswechsel, sonst läge „Link bearbeiten“ nach Zurück über der neuen Ansicht.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

test("go: route() schließt offene Dialoge vor dem Zeichnen der Ansicht", () => {
  const js = fs.readFileSync(path.join(__dirname, "..", "..", "public", "app.js"), "utf8");
  const start = js.indexOf("function route()");
  const body = js.slice(start, js.indexOf('const hash = window.location.hash', start));
  assert.match(body, /stackDialog\.closeAll\(\)/);
  assert.match(js, /addEventListener\("hashchange", route\)/);
});
