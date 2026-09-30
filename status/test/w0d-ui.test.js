// Durchklick-Rest 2026-09-30 (w0d): Reiter ohne Recht ausblenden, „Widerrufen“ mit Rückfrage.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { RULES } = require("../lib/permissions");

const js = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");

test("Reiter Alarme und Kunden-Seiten hängen an denselben Rechten wie ihre Server-Routen", () => {
  const m = js.match(/const TAB_PERMS = \{([^}]*)\}/);
  assert.ok(m, "TAB_PERMS vorhanden");
  const perms = Object.fromEntries([...m[1].matchAll(/(\w+): "([^"]+)"/g)].map((x) => [x[1], x[2]]));
  const ruleFor = (method, url) => RULES.find(([mre, pre]) => mre.test(method) && pre.test(url));
  assert.equal(ruleFor("GET", "/api/alert-rules")[2], perms.alerts);
  assert.equal(ruleFor("GET", "/api/public-pages")[2], perms.public);
});

test("Verbotene Reiter werden vor dem Verdrahten entfernt und nicht angesprungen", () => {
  assert.match(js, /function hideForbiddenTabs\(\)/);
  assert.match(js, /if \(!TABS\.includes\(tab\) \|\| !tabAllowed\(tab\)\) return;/);
  const boot = js.slice(js.indexOf("(async function init()"));
  assert.ok(boot.indexOf("hideForbiddenTabs()") < boot.indexOf("wireTabs()"));
  assert.ok(boot.indexOf('api("/api/me")') < boot.indexOf("hideForbiddenTabs()"));
});

test("„Widerrufen“ fragt nach und nennt die Folge; „Wieder freigeben“ nicht", () => {
  const i = js.indexOf("const revoking = btn.dataset.revoked");
  assert.ok(i !== -1);
  const block = js.slice(i, i + 900);
  assert.match(block, /revoking && !\(await stackDialog\.confirm\(/);
  assert.match(block, /Link ist sofort ungültig/);
});
