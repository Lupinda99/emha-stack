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

// --- Kontrast der Füllfarben (AX-13) -------------------------------------------------------------
function lum(hex) {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
const ratio = (a, b) => {
  const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
};

test("AX-13: Füllfarben (--ok/--warn/--danger/--off-fill) haben in beiden Themen mindestens 3:1 gegen Karte und Seite", () => {
  const css = read("shared", "tokens.css");
  const light = css.slice(0, css.indexOf(':root[data-theme="dark"]'));
  const darkStart = css.indexOf(':root[data-theme="dark"] {');
  const dark = css.slice(darkStart, css.indexOf("\n}", darkStart));
  const hex = (block, name) => {
    const m = new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`).exec(block);
    return m && m[1];
  };
  // Die Füllfarben stehen in eigenen :root-Blöcken weiter unten; dort lesen.
  const fillLight = /:root\s*\{[^}]*--warn-fill:[^}]*\}/.exec(css)[0];
  const fillDark = /:root\[data-theme="dark"\]\s*\{[^}]*--warn-fill:[^}]*\}/.exec(css)[0];
  const solid = { light: hex(light, "danger-solid"), dark: hex(dark, "danger-solid") };
  for (const [theme, block, base, fill] of [["hell", light, light, fillLight], ["dunkel", dark, dark, fillDark]]) {
    const card = hex(base, "card");
    const bg = hex(base, "bg");
    assert.ok(card && bg, `${theme}: --card/--bg gefunden`);
    const warn = hex(fill, "warn-fill");
    const off = hex(fill, "off-fill");
    const okFill = hex(fill, "ok-fill") || hex(base, "ok");
    const danger = hex(fill, "danger-fill") || solid[theme === "hell" ? "light" : "dark"];
    for (const [name, c] of [["warn-fill", warn], ["off-fill", off], ["ok-fill", okFill], ["danger-fill", danger]]) {
      assert.ok(c, `${theme}: ${name} gefunden`);
      assert.ok(ratio(c, card) >= 3, `${theme}: ${name} ${c} gegen Karte ${ratio(c, card).toFixed(2)}`);
      // Gegen die Seite genügt bei den hellen Füllungen ein Hauch weniger nicht — beide ≥ 3.
      assert.ok(ratio(c, bg) >= 3, `${theme}: ${name} ${c} gegen Seite ${ratio(c, bg).toFixed(2)}`);
    }
  }
});

// --- Identität „Präzision“ (ID-R2) ----------------------------------------------------------------
test("ID-R2: .ident ist Mono in --fs-sm ohne Laufweite, im Katalog beschrieben; Titelleiter 24/20/17/15/14", () => {
  const css = read("shared", "tokens.css");
  const m = /\n\.ident \{([^}]*)\}/.exec(css);
  assert.ok(m, ".ident fehlt in tokens.css");
  assert.match(m[1], /font-family: var\(--font-mono\)/);
  assert.match(m[1], /font-size: var\(--fs-sm\)/);
  assert.match(m[1], /letter-spacing: 0/);
  const katalog = read("shared", "design.html");
  assert.ok(katalog.includes('id="kennung"') && katalog.includes("<code>.ident</code>"));
  const px = (name) => {
    const v = new RegExp(`--fs-${name}:\\s*([0-9.]+)rem`).exec(css);
    return Math.round(parseFloat(v[1]) * 16);
  };
  assert.deepEqual(["xl", "lg", "md", "base", "sm"].map(px), [24, 20, 17, 15, 14].map((n) => n));
  assert.match(css, /\nh1 \{ font-size: var\(--fs-xl\)/);
  assert.match(css, /\nh2 \{ font-size: var\(--fs-lg\)/);
  assert.match(css, /\nh3 \{ font-size: var\(--fs-md\)/);
  assert.match(css, /\nh4 \{ font-size: var\(--fs-base\)/);
  // Startseite bleibt 32 px (Entscheidung Welle 3, Review Welle 5)
  assert.match(css, /\.view-header\.is-home h1 \{ font-size: var\(--fs-2xl\);/);
});

test("ID-R2: keine Laufweite unter -0.02em in irgendeiner CSS-Datei (der alte -0.04em-Titel kehrt nicht zurück)", () => {
  const bad = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === "node_modules" || e.name === ".git" || (dir === root && ["docs", "scripts"].includes(e.name))) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.css$/.test(e.name)) {
        for (const m of fs.readFileSync(p, "utf8").matchAll(/letter-spacing:\s*(-[0-9.]+)em/g)) if (parseFloat(m[1]) < -0.02) bad.push(`${path.relative(root, p)}: ${m[1]}em`);
      }
    }
  };
  walk(root);
  assert.deepEqual(bad, []);
});

// --- Arbeitsplatz (RA-05/ID-11, RA-07) ---------------------------------------------------------------
test("RA-05: Arbeitsplatz hat genau eine Hauptaktion „Ticket anlegen“ und den Hinweisknopf Strg+K, keinen Ghost-Link „Alle Probleme“", () => {
  const html = read("dashboard", "index.html");
  const head = /<div class="view-header is-home">[\s\S]*?<\/div>\s*<\/div>/.exec(html);
  assert.ok(head, "Kopf des Arbeitsplatzes");
  assert.equal((head[0].match(/btn-primary/g) || []).length, 1);
  assert.match(head[0], /id="dash-new-ticket"[^>]*#\/new/);
  assert.match(head[0], /id="dash-palette"[^>]*aria-keyshortcuts="Control\+K"/);
  assert.doesNotMatch(head[0], /Alle Probleme/);
  const app = read("dashboard", "app.js");
  assert.match(app, /dash-palette[\s\S]{0,120}shell-search/);
  assert.match(app, /dash-new-ticket"\)\.hidden = !navDone \|\| !moduleAllowed\("tickets"\)/);
});

test("RA-07: der Arbeitsplatz bindet kein totes Assistenten-Skript ein (kein Endpunkt, keine Meta-Angabe)", () => {
  const html = read("dashboard", "index.html");
  assert.doesNotMatch(html, /<script[^>]*assistant-widget\.js/);
  assert.doesNotMatch(html, /name="stack-assistant"/);
});

// --- Login (RA-08) -----------------------------------------------------------------------------------
test("RA-08: Anmeldung — jedes Passwortfeld hat das Auge (stackReveal), der Hinweis „Passwort vergessen?“ steht bei Passwort und Kennwortschritt", () => {
  const app = read("authbrand", "app.js");
  // Kein nacktes <input … type="password"> mehr außerhalb des Bausteins passwordField().
  const nackt = app.split("\n").filter((l) => /type="password"/.test(l) && !/function passwordField|<div class="input-with-actions">/.test(l));
  assert.deepEqual(nackt, []);
  assert.match(app, /window\.stackReveal\(btn, input\)/);
  assert.match(app, /Passwort vergessen\? Wende dich an deine Administration\./);
  assert.equal((app.match(/FORGOT_HINT/g) || []).length >= 3, true);
  assert.match(read("authbrand", "index.html"), /\/shared\/copy\.js/);
  assert.doesNotMatch(app, /recovery|Zurücksetzen/i, "kein Wiederherstellungsablauf (Entscheidung Welle 5)");
});

// --- Endkunden-Seiten (WZ-14, zentraler Teil) -------------------------------------------------------
test("WZ-14: Portal folgt dem System (data-theme-auto auf jeder Seite); .public-* im Katalog; Gerüst in stack-core", () => {
  const dir = path.join(root, "portal", "public");
  const ohne = fs.readdirSync(dir).filter((f) => f.endsWith(".html") && !/<html[^>]*data-theme-auto/.test(fs.readFileSync(path.join(dir, f), "utf8")));
  assert.deepEqual(ohne, []);
  const css = read("shared", "tokens.css");
  const katalog = read("shared", "design.html");
  for (const c of ["public-page", "public-brand", "public-card", "public-foot"]) {
    assert.ok(new RegExp(`\\.${c}\\b`).test(css), `.${c} in tokens.css`);
    assert.ok(katalog.includes(`.${c}`) || katalog.includes(`class="${c}`), `.${c} im Katalog`);
  }
  assert.match(read("packages", "stack-core", "public-page.js"), /data-theme-auto/);
});

test("WZ-14 Schluss: Karteninhalt der Endkunden-Seiten (.public-center …) steht einmal in tokens.css, nicht als Kopie in share/pass", () => {
  const css = read("shared", "tokens.css");
  const shared = ["public-center", "public-icon", "public-logo", "public-sub", "public-msg", "public-full", "public-link"];
  for (const c of shared) assert.match(css, new RegExp(`^\\.${c} \\{`, "m"), `.${c} in tokens.css`);
  const shareCss = read("share", "public", "pages", "public-page.css");
  for (const c of shared) assert.doesNotMatch(shareCss, new RegExp(`^\\.${c}\\b`, "m"), `share wiederholt .${c}`);
  assert.ok(!fs.existsSync(path.join(root, "pass", "public", "pages", "public-page.css")), "pass braucht kein eigenes Stylesheet mehr");
});

test("SY-13: zwei Abstandsstufen --space-0-5 (2 px) und --space-1-5 (6 px) liegen in der Leiter und im Katalog", () => {
  const css = read("shared", "tokens.css");
  assert.match(css, /--space-0-5: 2px;/);
  assert.match(css, /--space-1-5: 6px;/);
  const order = ["--space-0-5:", "--space-1:", "--space-1-5:", "--space-2:"].map((n) => css.indexOf(n));
  assert.deepEqual([...order].sort((a, b) => a - b), order, "aufsteigend notiert");
  assert.ok(read("shared", "design.html").includes("--space-1-5"));
});
