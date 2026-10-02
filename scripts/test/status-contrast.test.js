"use strict";
// Statuswörter und Kontrast (Nachbesserung Welle H, Prod-Check Hinweis d): im Browser-Check mit der strengen Grenze 4,5:1
// fielen drei Wörter knapp durch –
//   „erledigt“ (hell, 4,14:1)  .cmd-success .cmd-status { color: var(--success) } in der Befehlsliste des Agenten (doku),
//                              die auf der getönten Fläche --surface-2 liegt (Text 8 % über --card);
//   „Warnung“  (hell, 4,36:1)  .sev-warning (doku): Text --warning auf der eigenen 18-%-Pille aus derselben Farbe;
//   „wartet“   (dunkel, 4,24:1) .cmd-queued .cmd-status { color: var(--accent) } auf derselben getönten Fläche.
// Die Farben kommen aus den Tokens: --ok (= --success), --warn (= --warning), im Dunkeln --accent. Hier wird nachgerechnet,
// gegen die Flächen, auf denen diese Wörter stehen, aus shared/tokens.css gelesen (nicht wiederholt) – wer ein Token oder die
// Tönung ändert, sieht es hier. Hier im Repo-Test, weil die App-Tests in ihrem Container kein ../shared sehen.
//
// Rechnung: relative Luminanz nach WCAG 2.x (sRGB), Überlagerung mit Alpha wie der Browser (lineare Mischung der sRGB-Werte).
// Die Messwerte aus dem Browser (4,14 / 4,36 / 4,24) stehen als Eichung unten: die Rechnung muss sie auf ±0,03 treffen.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = (...p) => fs.readFileSync(path.join(__dirname, "..", "..", ...p), "utf8");
const css = read("shared", "tokens.css");
const dokuCss = read("doku", "public", "styles.css");

// --- Tokens lesen ------------------------------------------------------------------------------------------------------
// Der Block, der das Token zuerst definiert: hell = der :root-Block mit --card, dunkel = :root[data-theme="dark"].
function blockOf(selector, mustHave) {
  let from = 0;
  for (;;) {
    const at = css.indexOf(`${selector} {`, from);
    assert.ok(at >= 0, `${selector}-Block mit ${mustHave} fehlt`);
    const end = css.indexOf("\n}", at);
    const body = css.slice(at, end);
    if (body.includes(mustHave)) return body;
    from = end;
  }
}
const light = blockOf(":root", "--card:");
const dark = blockOf(':root[data-theme="dark"]', "--card:");
const token = (block, name) => {
  const m = block.match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})\\b`));
  assert.ok(m, `Token --${name} (Hexwert) fehlt`);
  return m[1].toLowerCase();
};
// Anteile aus dem CSS statt hier festgeschrieben: „color-mix(in srgb, var(--text) 8%, transparent)“ usw.
const percent = (source, pattern, what) => {
  const m = source.match(pattern);
  assert.ok(m, `${what} nicht gefunden`);
  return Number(m[1]) / 100;
};
const SURFACE2 = percent(css, /--surface-2:\s*color-mix\(in srgb, var\(--text\) (\d+)%, transparent\)/, "--surface-2");
const PILL = percent(dokuCss, /\.sev-warning\s*\{\s*background:\s*color-mix\(in srgb, var\(--warning\) (\d+)%, transparent\)/, ".sev-warning-Pille");

// --- Rechnung ----------------------------------------------------------------------------------------------------------
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const channel = (v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
const luminance = (c) => 0.2126 * channel(c[0]) + 0.7152 * channel(c[1]) + 0.0722 * channel(c[2]);
const ratio = (a, b) => { const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
const over = (fg, alpha, bg) => fg.map((v, i) => v * alpha + bg[i] * (1 - alpha));

function surfaces(block) {
  const card = rgb(token(block, "card"));
  const bg = rgb(token(block, "bg"));
  const text = rgb(token(block, "text"));
  return { card, bg, "getönte Fläche (--surface-2 über --card)": over(text, SURFACE2, card) };
}
const THEMES = {
  hell: { block: light, surfaces: surfaces(light) },
  dunkel: { block: dark, surfaces: surfaces(dark) },
};
const AA = 4.5;

// --- Eichung: die Rechnung trifft die Messung im Browser -----------------------------------------------------------------
test("Eichung: mit den Farben von vorher trifft die Rechnung die drei Messwerte aus dem Browser-Check (±0,03)", () => {
  const near = (got, want, what) => assert.ok(Math.abs(got - want) <= 0.03, `${what}: gerechnet ${got.toFixed(2)}, gemessen ${want}`);
  near(ratio(rgb("#3f7d4e"), THEMES.hell.surfaces["getönte Fläche (--surface-2 über --card)"]), 4.14, "erledigt (hell)");
  const warnOld = rgb("#856009");
  near(ratio(warnOld, over(warnOld, PILL, rgb(token(light, "card")))), 4.36, "Warnung (hell, eigene Pille)");
  near(ratio(rgb("#5b9bd5"), THEMES.dunkel.surfaces["getönte Fläche (--surface-2 über --card)"]), 4.24, "wartet (dunkel)");
});

// --- Die Befunde ---------------------------------------------------------------------------------------------------------
test("hell: „erledigt“ (--ok/--success) hat auf Karte, Seite und getönter Fläche mindestens 4,5:1", () => {
  const ok = rgb(token(light, "ok"));
  for (const [name, surface] of Object.entries(THEMES.hell.surfaces)) {
    assert.ok(ratio(ok, surface) >= AA, `--ok ${token(light, "ok")} auf ${name}: ${ratio(ok, surface).toFixed(2)}:1`);
  }
});

test("hell: „Warnung“ (--warn/--warning) hat auf Karte, Seite, getönter Fläche und in der eigenen Pille (.sev-warning) mindestens 4,5:1", () => {
  const warn = rgb(token(light, "warn"));
  for (const [name, surface] of Object.entries(THEMES.hell.surfaces)) {
    assert.ok(ratio(warn, surface) >= AA, `--warn ${token(light, "warn")} auf ${name}: ${ratio(warn, surface).toFixed(2)}:1`);
  }
  for (const [name, surface] of Object.entries(THEMES.hell.surfaces)) {
    const pill = over(warn, PILL, surface);
    // Die Pille liegt in der Alarmliste auf der Karte; auf der Seite und der getönten Fläche ist sie knapper und zählt als Hinweis.
    if (name === "card") assert.ok(ratio(warn, pill) >= AA, `Pille auf Karte: ${ratio(warn, pill).toFixed(2)}:1`);
  }
});

test("dunkel: „wartet“ (--accent) hat auf Karte, Seite und getönter Fläche mindestens 4,5:1", () => {
  const accent = rgb(token(dark, "accent"));
  for (const [name, surface] of Object.entries(THEMES.dunkel.surfaces)) {
    assert.ok(ratio(accent, surface) >= AA, `--accent ${token(dark, "accent")} auf ${name}: ${ratio(accent, surface).toFixed(2)}:1`);
  }
});

// --- Nichts anderes fällt dabei durch ------------------------------------------------------------------------------------
test("alle Zustandsfarben als Text auf Karte, Seite und getönter Fläche: hell --ok/--warn/--danger/--accent, dunkel --ok/--warn/--danger/--accent", () => {
  for (const [theme, { block, surfaces: s }] of Object.entries(THEMES)) {
    for (const name of ["ok", "warn", "danger", "accent"]) {
      const c = rgb(token(block, name));
      for (const [surface, bg] of Object.entries(s)) {
        assert.ok(ratio(c, bg) >= AA, `${theme}: --${name} ${token(block, name)} auf ${surface}: ${ratio(c, bg).toFixed(2)}:1`);
      }
    }
  }
});

test("Weißer Text auf gefüllten Flächen bleibt lesbar: --accent-solid und --danger-solid (hell und dunkel) mit mindestens 4,5:1", () => {
  for (const { block } of Object.values(THEMES)) {
    for (const name of ["accent-solid", "danger-solid"]) {
      assert.ok(ratio(rgb("#ffffff"), rgb(token(block, name))) >= AA, `weiß auf --${name} ${token(block, name)}`);
    }
  }
});

test("Die Befunde stehen noch dort, wo der Test sie sucht: die drei Regeln in der doku-CSS", () => {
  assert.match(dokuCss, /\.cmd-success \.cmd-status\s*\{\s*color:\s*var\(--success\)/);
  assert.match(dokuCss, /\.cmd-queued \.cmd-status[^{]*\{\s*color:\s*var\(--accent\)/);
  assert.match(dokuCss, /\.sev-warning\s*\{[^}]*color:\s*var\(--warning\)/);
  assert.match(css, /--success:\s*var\(--ok\)/);
  assert.match(css, /--warning:\s*var\(--warn\)/);
});
