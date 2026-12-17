// Design-Welle 2: Fehler beim Domain-Prüfen als Fehlermeldung; 404-Seite behält den App-Seitenabstand.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const pub = path.join(__dirname, "..", "..", "public");
const read = (f) => fs.readFileSync(path.join(pub, f), "utf8");

test("sites-admin: Domain-prüfen-Fehler geht über stackDialog.fieldError, nicht als grauer Hinweistext", () => {
  const js = read("app.js");
  const i = js.indexOf('scopeEl.querySelector(".domain-verify-btn")');
  const block = js.slice(i, js.indexOf('".domain-remove-btn"', i));
  assert.match(block, /stackDialog\.fieldError\(scopeEl, err\.message\)/);
  assert.doesNotMatch(block, /resultEl\.textContent = err\.message/);
});

test("sites-admin: Seitenabstand gilt für #view und die 404-Seite (#main)", () => {
  const css = read("styles.css");
  const m = css.match(/^([^\n{}]*)\{\s*padding:\s*var\(--space-5\) var\(--space-4\);?\s*\}/m);
  assert.ok(m, "Abstandsregel fehlt");
  const sel = m[1].split(",").map((x) => x.trim());
  assert.ok(sel.includes("#view") && sel.includes("#main"));
  assert.match(read("404.html"), /<main[^>]*id="main"/);
  assert.match(read("404.html"), /styles\.css/);
});
