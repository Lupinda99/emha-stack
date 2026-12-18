// Design-Welle 5, Nachzug (share): die Liste behält nach dem Laden kein aria-busy. Quelltext-Prüfung, weil app.js
// Browser-Globals braucht.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const app = fs.readFileSync(path.join(__dirname, "..", "..", "public", "app.js"), "utf8");

test("renderList() nimmt dem Listenbereich aria-busy und role=status, auch im Leerzustand", () => {
  const body = app.slice(app.indexOf("function renderList()"), app.indexOf("function renderShareCard("));
  const busy = body.indexOf('el.removeAttribute("aria-busy")');
  assert.ok(busy > 0, "aria-busy wird entfernt");
  assert.ok(busy < body.indexOf("if (shares.length === 0)"), "noch vor der Fallunterscheidung Leerzustand/Liste");
  assert.match(body, /el\.removeAttribute\("role"\)/);
});

test("ein Ladefehler lässt den Bereich ebenfalls nicht dauerhaft beschäftigt", () => {
  assert.match(app, /list\.removeAttribute\("aria-busy"\);\s*list\.innerHTML = `<p class="field-error">/);
});
