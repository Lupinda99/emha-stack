"use strict";
// Design-Welle 4, Nachzug shared: gesperrte Menüeinträge in jedem Menü gedämpft, Eingabefelder am Handy 44 px hoch.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const tokens = fs.readFileSync(path.join(__dirname, "..", "..", "shared", "tokens.css"), "utf8");

function mediaOf(css, needle) {
  const i = css.indexOf(needle);
  assert.ok(i > 0, `fehlt: ${needle}`);
  const start = css.lastIndexOf("\n@media", i);
  const end = css.indexOf("\n}", i);
  assert.ok(start > 0 && start < i && end > i, `nicht in @media: ${needle}`);
  return css.slice(start + 1, end + 2);
}

test("Gesperrter Menüeintrag: gedämpft in jedem Menü (nicht nur unter .row-menu), auch der rote, nach den Hover-Regeln", () => {
  assert.doesNotMatch(tokens, /\.row-menu \.menu-item:disabled/);
  const rule = ".menu-item:disabled,\n.menu-item.is-danger:disabled { color: var(--muted); cursor: not-allowed; background: none; }";
  const at = tokens.indexOf(rule);
  assert.ok(at > 0, "allgemeine Regel fehlt");
  // gleiches oder höheres Gewicht als Hover (0,2,0) bzw. is-danger:hover (0,3,0) UND weiter unten im Blatt
  for (const hover of [".menu-item:hover {", ".menu-item.is-danger:hover {"]) {
    const h = tokens.indexOf(hover);
    assert.ok(h > 0 && h < at, `${hover} muss vor der Sperr-Regel stehen`);
  }
});

test("Eingabefelder am Handy: Textfelder und Auswahlfelder mindestens 44 px hoch, mehrzeilige und Kästchen bleiben", () => {
  const rule = "  select { min-height: 44px !important; }";
  const block = mediaOf(tokens, rule);
  assert.match(block, /^@media \(max-width: 640px\) \{/);
  const at = block.indexOf(rule);
  const sel = block.slice(block.lastIndexOf("input:where(", at), at + rule.length);
  for (const t of ["text", "search", "password", "email", "number", "tel", "url", "date", "time", "datetime-local", "month", "week"]) {
    assert.ok(sel.includes(`[type="${t}"]`), `type=${t}`);
  }
  assert.ok(sel.includes(":not([type])"));
  for (const nicht of ["textarea", "checkbox", "radio", "range", "file", "color"]) assert.ok(!sel.includes(nicht), nicht);
});

test("Theme-Schalter: kein Markup trägt noch den alten Namen „Dark Mode umschalten“, der Name entspricht dem von theme.js", () => {
  const root = path.join(__dirname, "..", "..");
  const name = /setAttribute\("aria-label", "([^"]+)"\)/.exec(fs.readFileSync(path.join(root, "shared", "theme.js"), "utf8"));
  assert.equal(name && name[1], "Dunkles Design umschalten");
  const alt = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === "node_modules" || e.name === ".git" || (dir === root && ["docs", "scripts"].includes(e.name))) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.html$/.test(e.name) && /id="theme-toggle"[^>]*aria-label="[^"]*"|aria-label="[^"]*"[^>]*id="theme-toggle"/.test(fs.readFileSync(p, "utf8"))) {
        const m = /<[^>]*id="theme-toggle"[^>]*>/.exec(fs.readFileSync(p, "utf8"));
        if (m && !m[0].includes(`aria-label="${name[1]}"`)) alt.push(path.relative(root, p));
      }
    }
  };
  walk(root);
  assert.deepEqual(alt, []);
});
