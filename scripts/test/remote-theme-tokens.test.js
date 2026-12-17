"use strict";
// Design-Audit WZ-15: das Theme des Fernsteuerungs-Fensters (remote/theme/theme.css, MeshCentral lädt
// tokens.css nicht) führt eigene Kopien der Farben. Die Kopien waren veraltet (--emha-ok #3f7d4e statt
// #3b7549). Dieser Test hält jede Kopie neben ihrem Wert in shared/tokens.css; ändert jemand dort eine
// Farbe, wird er rot und der Wert muss in theme.css nachgezogen werden.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..", "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
const strip = (css) => css.replace(/\/\*[\s\S]*?\*\//g, "");
const norm = (v) => String(v).replace(/\s+/g, " ").replace(/\s*,\s*/g, ",").trim().toLowerCase();

/** Variablen des ersten Blocks, dessen Selektor `selector` (Text vor der Klammer) erfüllt. */
function block(css, selector) {
  const src = strip(css);
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(src))) {
    if (selector.test(m[1].trim())) {
      const vars = {};
      for (const d of m[2].matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) vars[d[1]] = norm(d[2]);
      return vars;
    }
  }
  throw new Error(`Block ${selector} nicht gefunden`);
}

const tokens = read("shared/tokens.css");
const theme = read("remote/theme/theme.css");
const T_LIGHT = block(tokens, /^:root$/);
const T_DARK = block(tokens, /^:root\[data-theme="dark"\]$/);
const R_LIGHT = block(theme, /^:root,\s*\[data-bs-theme="light"\]$/);
const R_DARK = block(theme, /^\[data-bs-theme="dark"\]$/);
const R_DEFAULTS = block(theme, /^:where\(:root\)$/);

// theme.css-Variable → tokens.css-Variable (je Thema derselbe Name)
const PAIRS = [
  ["--emha-bar", "--card"],
  ["--emha-bar-border", "--border"],
  ["--emha-text", "--text"],
  ["--emha-muted", "--muted"],
  ["--emha-field", "--bg"],
  ["--emha-ok", "--ok"],
  ["--emha-warn", "--warn"],
  ["--emha-danger", "--danger"],
];

for (const [name, remote, tok] of [["hell", R_LIGHT, T_LIGHT], ["dunkel", R_DARK, T_DARK]]) {
  test(`remote-Theme (${name}): Farben wie in tokens.css`, () => {
    for (const [rv, tv] of PAIRS) {
      assert.ok(tok[tv], `tokens.css (${name}) kennt ${tv}`);
      // Im dunklen Block erbt theme.css, was gleich bleibt, aus dem hellen — nur Abweichungen stehen dort.
      const have = remote[rv] || R_LIGHT[rv];
      assert.equal(have, tok[tv], `${rv} (${name}) = ${tv}`);
    }
  });
}

test("remote-Theme: Schatten und Dunkel-Link wie tokens.css", () => {
  assert.equal(R_LIGHT["--emha-shadow-lg"], T_LIGHT["--shadow-lg"]);
  assert.equal(R_DARK["--bs-link-color"], T_DARK["--accent"], "Link im dunklen Fenster = --accent dunkel");
});

test("remote-Theme: Akzent-Vorgaben = --accent-solid hell/dunkel und gehen emha-init.sh nicht vor", () => {
  assert.equal(R_DEFAULTS["--emha-accent"], T_LIGHT["--accent-solid"]);
  assert.equal(R_DEFAULTS["--emha-accent-dark"], T_DARK["--accent-solid"]);
  assert.equal(R_LIGHT["--emha-accent-solid"], "var(--emha-accent)");
  assert.equal(R_DARK["--emha-accent-solid"], "var(--emha-accent-dark)");
  // :where(:root) hat Gewichtung 0, das :root { … } aus emha-init.sh gewinnt auch vor theme.css.
  const init = read("remote/emha-init.sh");
  assert.match(init, /:root \{ --emha-accent: %s; --emha-accent-dark: %s; \}/);
  assert.match(init, /ACCENT:-#1f4e79/);
  assert.match(init, new RegExp(`ACCENT_DARK:-${T_DARK["--accent-solid"]}`), "Rückfall in emha-init.sh = --accent-solid dunkel");
});
