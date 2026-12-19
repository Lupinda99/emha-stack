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
// Eichung: die frühere doku-Pille .sev-warning (18 % Warnfarbe über der Karte) gibt es seit SY-04 nicht mehr (Schwere = .badge.st-warn).
const PILL = 0.18;

// Der Rumpf einer Regel aus tokens.css: vom Selektor am Zeilenanfang bis zur schließenden Klammer.
const ruleBody = (selector) => {
  const at = css.indexOf(`\n${selector} {`);
  assert.ok(at >= 0, `Regel ${selector} nicht gefunden`);
  return css.slice(at, css.indexOf("}", at));
};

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

test("hell: „Warnung“ (--warn/--warning) hat auf Karte, Seite, getönter Fläche mindestens 4,5:1", () => {
  const warn = rgb(token(light, "warn"));
  for (const [name, surface] of Object.entries(THEMES.hell.surfaces)) {
    assert.ok(ratio(warn, surface) >= AA, `--warn ${token(light, "warn")} auf ${name}: ${ratio(warn, surface).toFixed(2)}:1`);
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

// --- Etikett mit Stufe (.badge.st-warn / .badge.st-crit): Schrift auf der eigenen getönten Fläche über der Karte -----------
// Seit SY-04 trägt die Schwere in doku (früher Pille .sev-warning) und überall sonst die Etikett-Leiter. Gelesen wird aus der
// .badge-Regel in tokens.css: Fläche = --state mit n % über der Karte, Schrift hell = m % --state + Rest --text, dunkel = --state.
const badgeRule = ruleBody(".badge");
const BADGE_TINT = percent(badgeRule, /background:\s*color-mix\(in srgb, var\(--state\) (\d+)%, transparent\)/, ".badge-Fläche");
const BADGE_TEXT_LIGHT = percent(css, /\n\.badge \{ color: color-mix\(in srgb, var\(--state\) (\d+)%, var\(--text\)\); \}/, ".badge-Schrift (hell)");
function badgeOnCard(block, stateToken, theme) {
  const state = rgb(token(block, stateToken));
  const text = rgb(token(block, "text"));
  const card = rgb(token(block, "card"));
  const fg = theme === "hell" ? over(state, BADGE_TEXT_LIGHT, text) : state;
  return ratio(fg, over(state, BADGE_TINT, card));
}

test("Etikett .badge.st-warn und .badge.st-crit: Schrift auf der eigenen Tönung über der Karte mindestens 4,5:1, hell und dunkel", (t) => {
  assert.match(css, /\.badge\.st-warn[^{]*\{\s*--state:\s*var\(--warn\)/);
  assert.match(css, /\.badge\.st-crit[^{]*\{\s*--state:\s*var\(--danger\)/);
  assert.match(css, /:root\[data-theme="dark"\] \.badge \{ color: var\(--state\); \}/);
  for (const theme of ["hell", "dunkel"]) {
    for (const [cls, name] of [["st-warn", "warn"], ["st-crit", "danger"]]) {
      const r = badgeOnCard(THEMES[theme].block, name, theme);
      t.diagnostic(`${theme} .badge.${cls}: ${r.toFixed(2)}:1`);
      assert.ok(r >= AA, `${theme}: .badge.${cls} (--${name}) auf Karte: ${r.toFixed(2)}:1`);
    }
  }
});

test("Die Befunde stehen noch dort, wo der Test sie sucht: die Regeln in der doku-CSS", () => {
  assert.match(dokuCss, /\.cmd-success \.cmd-status\s*\{\s*color:\s*var\(--ok\)/);
  assert.match(dokuCss, /\.cmd-queued \.cmd-status[^{]*\{\s*color:\s*var\(--accent\)/);
  // Die Alias-Namen --success/--warning gibt es seit SY-11 nicht mehr: die doku-CSS liest --ok/--warn direkt.
  assert.doesNotMatch(css, /--success\s*:/);
  assert.doesNotMatch(css, /--warning\s*:/);
});

// ===========================================================================================================================
// Nachbesserung Welle J, Befund 6: zwei weitere Stellen knapp unter 4,5:1 (Browser-Check Welle I, streng gemessen)
//   RMM › Alarme, Zähler „11“ an der Seitenleiste (.work-nav-count.is-danger), hell:   4,42:1 – der Eintrag der Seite, auf der man
//     ist, liegt unter --accent-wash-strong; der durchsichtige 12-%-Grund der Zahl bekam diese Tönung mit und wurde dunkler.
//   go Startseite „30 Tage“ (.range-btn.active), dunkel/Handy:                          4,41:1 – --accent als Text auf
//     --accent-wash-strong über --card (dieselbe Paarung wie der aktive Eintrag der Seitenleiste).
// Behebung: der Grund der Zähler ist deckend über --card (in jedem Zustand gleich), und --accent ist im Dunkeln eine Spur heller.
// ===========================================================================================================================
const goCss = read("go", "public", "styles.css");

// rgba(r, g, b, a) eines Tokens (die Tönungen --accent-wash und --accent-wash-strong).
const washOf = (block, name) => {
  const m = block.match(new RegExp(`--${name}:\\s*rgba\\((\\d+),\\s*(\\d+),\\s*(\\d+),\\s*([0-9.]+)\\)`));
  assert.ok(m, `Token --${name} (rgba) fehlt`);
  return { rgb: [Number(m[1]), Number(m[2]), Number(m[3])], alpha: Number(m[4]) };
};

// Die Flächen, auf denen eine Zahl der Seitenleiste liegt: die Leiste (--card), der Eintrag unter dem Zeiger, der aktive Eintrag.
function navSurfaces(block) {
  const card = rgb(token(block, "card"));
  const wash = washOf(block, "accent-wash");
  const strong = washOf(block, "accent-wash-strong");
  return {
    "Leiste (--card)": card,
    "Eintrag unter dem Zeiger (--accent-wash)": over(wash.rgb, wash.alpha, card),
    "aktiver Eintrag (--accent-wash-strong)": over(strong.rgb, strong.alpha, card),
  };
}
// Grund + Schrift einer Zahl aus der Regel: „color-mix(in srgb, var(--danger) 12%, var(--card))“; `transparent` als Basis heißt,
// dass die Fläche darunter durchscheint (das war der Zustand vor Welle J).
function navChip(selector, block, surface) {
  const body = ruleBody(selector);
  const bg = body.match(/background:\s*color-mix\(in srgb, var\(--(\w+)\) (\d+)%, (transparent|var\(--(\w+)\))\)/);
  const color = body.match(/\n\s*color:\s*var\(--(\w+)\)/);
  assert.ok(bg && color, `${selector}: Grund oder Schrift nicht lesbar`);
  const base = bg[3] === "transparent" ? surface : rgb(token(block, bg[4]));
  return { text: rgb(token(block, color[1])), bg: over(rgb(token(block, bg[1])), Number(bg[2]) / 100, base), tint: bg[1], base: bg[3] };
}

test("Eichung Welle J: die Rechnung trifft die beiden Messwerte aus dem Browser-Check (±0,03)", () => {
  const near = (got, want, what) => assert.ok(Math.abs(got - want) <= 0.03, `${what}: gerechnet ${got.toFixed(2)}, gemessen ${want}`);
  // hell, Zähler der Alarme auf dem aktiven Eintrag mit dem alten, durchsichtigen 12-%-Grund: gemessen 4,42.
  const danger = rgb(token(light, "danger"));
  const active = navSurfaces(light)["aktiver Eintrag (--accent-wash-strong)"];
  near(ratio(danger, over(danger, 0.12, active)), 4.42, "Zähler „11“ (hell, alter Grund)");
  // dunkel, „30 Tage“: --accent vorher (#64a1d7) auf --accent-wash-strong über --card: gemessen 4,41.
  const strong = washOf(dark, "accent-wash-strong");
  near(ratio(rgb("#64a1d7"), over(strong.rgb, strong.alpha, rgb(token(dark, "card")))), 4.41, "„30 Tage“ (dunkel, alter Akzent)");
});

test("Zähler der Seitenleiste (.work-nav-count, .is-danger): in jedem Zustand und Thema mindestens 4,5:1", () => {
  for (const [theme, { block }] of Object.entries(THEMES)) {
    for (const [surface, color] of Object.entries(navSurfaces(block))) {
      for (const selector of [".work-nav-count", ".work-nav-count.is-danger"]) {
        const chip = navChip(selector, block, color);
        assert.ok(ratio(chip.text, chip.bg) >= AA, `${theme}, ${selector} auf ${surface}: ${ratio(chip.text, chip.bg).toFixed(2)}:1`);
      }
    }
  }
});

test("Der Grund der Zähler ist deckend über --card – die Tönung der Zeile darunter scheint nicht durch", () => {
  for (const selector of [".work-nav-count", ".work-nav-count.is-danger"]) {
    const chip = navChip(selector, light, [0, 0, 0]);
    assert.equal(chip.base, "var(--card)", `${selector}: Grund muss über var(--card) gemischt sein, nicht transparent`);
  }
  // Damit ist das Ergebnis auf jedem Zustand dasselbe (keine Abhängigkeit von der Fläche).
  for (const { block } of Object.values(THEMES)) {
    const results = Object.values(navSurfaces(block)).map((s) => navChip(".work-nav-count.is-danger", block, s).bg.map((v) => v.toFixed(2)).join());
    assert.equal(new Set(results).size, 1);
  }
});

test("--accent als Text auf --accent-wash-strong (aktiver Eintrag der Seitenleiste, go „30 Tage“): auf Karte und Seite mindestens 4,5:1, hell und dunkel", () => {
  for (const [theme, { block, surfaces: s }] of Object.entries(THEMES)) {
    const strong = washOf(block, "accent-wash-strong");
    const accent = rgb(token(block, "accent"));
    for (const base of ["card", "bg"]) {
      const surface = over(strong.rgb, strong.alpha, s[base]);
      assert.ok(ratio(accent, surface) >= AA, `${theme}: --accent ${token(block, "accent")} auf --accent-wash-strong über --${base}: ${ratio(accent, surface).toFixed(2)}:1`);
    }
    // Und die schwächere Tönung (Zeiger) ist nie schlechter.
    const soft = washOf(block, "accent-wash");
    assert.ok(ratio(accent, over(soft.rgb, soft.alpha, s.card)) >= AA, `${theme}: --accent auf --accent-wash über --card`);
  }
});

test("Die Stellen stehen noch dort, wo der Test sie sucht: go .range-btn.active und der aktive Eintrag der Seitenleiste nutzen genau diese Paarung", () => {
  assert.match(goCss, /\.range-btn\.active\s*\{[^}]*background:\s*var\(--accent-wash-strong\)[^}]*color:\s*var\(--accent\)/);
  assert.match(css, /\.work-nav-link\[aria-current\]\s*\{[^}]*background:\s*var\(--accent-wash-strong\)[^}]*color:\s*var\(--accent\)/);
  assert.match(css, /\.work-side\s*\{[^}]*background:\s*var\(--card\)/, "die Leiste liegt auf --card (Basis der Zähler)");
});

// ===========================================================================================================================
// Paket rp-stack (2026-10-05): Zähler des aktiven Eintrags der Seitenleiste (.side-nav-count in .side-nav-link[aria-current]),
// hell 4,45:1 mit --muted. Er liegt auf --surface-2 (8 % --text), beim Überfahren mit dem aktiven Eintrag darüber auf --accent-wash.
// Behebung: eine Stufe dunkler — 15 % --text in --muted gemischt (im Dunklen wird der Zähler dadurch heller).
// ===========================================================================================================================
function sideCountSurfaces(block, s) {
  const text = rgb(token(block, "text"));
  const wash = washOf(block, "accent-wash");
  const strong = washOf(block, "accent-wash-strong");
  const out = {};
  for (const base of ["card", "bg"]) {
    const s2 = over(text, SURFACE2, s[base]);
    out[`--${base}`] = s[base];
    out[`--surface-2 über --${base}`] = s2;
    out[`--accent-wash über --${base}`] = over(wash.rgb, wash.alpha, s[base]);
    out[`--accent-wash-strong über --${base}`] = over(strong.rgb, strong.alpha, s[base]);
    out[`--accent-wash über --surface-2 über --${base} (gestapelt)`] = over(wash.rgb, wash.alpha, s2);
  }
  return out;
}
function sideCountColor(block) {
  const m = css.match(/\.side-nav-link\[aria-current="page"\] \.side-nav-count\s*\{\s*color:\s*color-mix\(in srgb, var\(--muted\) (\d+)%, var\(--text\)\);\s*\}/);
  assert.ok(m, "Regel für den Zähler des aktiven Eintrags (color-mix aus --muted und --text) fehlt in tokens.css");
  const p = Number(m[1]) / 100;
  const muted = rgb(token(block, "muted"));
  const text = rgb(token(block, "text"));
  return muted.map((v, i) => v * p + text[i] * (1 - p));
}

test("Zähler des aktiven Eintrags der Seitenleiste (.side-nav-count): auf allen Flächen mindestens 4,5:1, hell und dunkel", () => {
  for (const [theme, { block, surfaces: s }] of Object.entries(THEMES)) {
    const color = sideCountColor(block);
    for (const [name, surface] of Object.entries(sideCountSurfaces(block, s))) {
      assert.ok(ratio(color, surface) >= AA, `${theme}: Zähler auf ${name}: ${ratio(color, surface).toFixed(2)}:1`);
    }
  }
});

test("Zähler der Seitenleiste: der Ausgangswert (--muted) lag hell auf der gestapelten Tönung unter 4,5:1 — die Rechnung zeigt den Befund (≈ 4,48)", () => {
  const { block, surfaces: s } = THEMES.hell;
  const stacked = sideCountSurfaces(block, s)["--accent-wash über --surface-2 über --card (gestapelt)"];
  const old = ratio(rgb(token(block, "muted")), stacked);
  assert.ok(old < AA && old > 4.3, `--muted auf der gestapelten Tönung: ${old.toFixed(2)}:1`);
});

test("Zähler der Seitenleiste: inaktive Einträge behalten --muted (nur der aktive wird dunkler), und --muted bleibt auf Karte und Seite lesbar", () => {
  assert.match(css, /\n\.side-nav-count\s*\{[^}]*color:\s*var\(--muted\)/);
  for (const { block, surfaces: s } of Object.values(THEMES)) {
    for (const base of ["card", "bg"]) assert.ok(ratio(rgb(token(block, "muted")), s[base]) >= AA);
  }
});

// ===========================================================================================================================
// Design-Audit 2026-12-16, AX-01: Feldrand (WCAG 1.4.11, Nicht-Text-Kontrast 3:1). Der Rand jedes Eingabefelds war --border
// (Haarlinie): 1,28:1 hell, 1,50:1 dunkel gegen die Feldfläche. Jetzt --control-border (dasselbe Token wie der Rand der
// Ankreuzfelder, kein zweiter Fast-Dubletten-Ton). Das Feld liegt auf einer Karte oder direkt auf der Seite; seine Fläche ist --bg.
// Gerechnet wird der Rand gegen beide Flächen, auf denen er steht: innen die Feldfläche (--bg), außen die Karte (--card).
// ===========================================================================================================================
const NON_TEXT = 3;
const ruleWith = (selectorStart) => {
  const at = css.indexOf(selectorStart);
  assert.ok(at >= 0, `Regel ${selectorStart.trim()} nicht gefunden`);
  return css.slice(at, css.indexOf("}", at));
};

test("AX-01: der Feldrand (--control-border) hat gegen Feldfläche (--bg) und Karte (--card) mindestens 3:1, hell und dunkel", () => {
  for (const [theme, { block, surfaces: s }] of Object.entries(THEMES)) {
    const edge = rgb(token(block, "control-border"));
    for (const base of ["bg", "card"]) {
      const r = ratio(edge, s[base]);
      assert.ok(r >= NON_TEXT, `${theme}: --control-border ${token(block, "control-border")} gegen --${base}: ${r.toFixed(2)}:1`);
    }
  }
});

test("AX-01: der alte Feldrand (--border) fiel durch — die Rechnung zeigt den Befund (unter 3:1 gegen Feldfläche und Karte)", () => {
  for (const [theme, { block, surfaces: s }] of Object.entries(THEMES)) {
    for (const base of ["bg", "card"]) {
      const r = ratio(rgb(token(block, "border")), s[base]);
      assert.ok(r < NON_TEXT, `${theme}: --border gegen --${base}: ${r.toFixed(2)}:1`);
    }
  }
});

test("AX-01: alle Feldarten tragen --control-border (Textfelder, Textbereich, Auswahl, Tag-Eingabe); Hover ist ein anderer Ton", () => {
  // Grundregel der Textfelder und des Textbereichs
  assert.match(ruleWith("input:where(\n    [type=\"text\"]"), /border:\s*1px solid var\(--control-border\)/);
  // <select>
  assert.match(ruleWith("\nselect {"), /border:\s*1px solid var\(--control-border\)/);
  // Tag-Eingabe (sieht aus wie ein Textfeld)
  assert.match(ruleWith("\n.taginput {"), /border:\s*1px solid var\(--control-border\)/);
  // Hover unterscheidet sich vom Ruhezustand (sonst verschwände der Zeigerhinweis der Auswahl)
  assert.match(css, /select:where\(:hover:not\(:disabled\)\)\s*\{\s*border-color:\s*var\(--muted\)/);
  assert.match(css, /textarea:where\(:hover:not\(:disabled\)\)\s*\{\s*border-color:\s*var\(--muted\)/);
  assert.match(css, /\.taginput:hover\s*\{\s*border-color:\s*var\(--muted\)/);
  // Fehler bleibt rot
  assert.match(css, /\.field select\[aria-invalid="true"\]\s*\{\s*border-color:\s*var\(--danger\)/);
  for (const [theme, { block, surfaces: s }] of Object.entries(THEMES)) {
    const hover = rgb(token(block, "muted"));
    const rest = rgb(token(block, "control-border"));
    assert.ok(ratio(hover, rest) >= 1.3, `${theme}: Hover-Rand (--muted) hebt sich vom Ruhe-Rand ab: ${ratio(hover, rest).toFixed(2)}:1`);
    assert.ok(ratio(hover, s.bg) >= NON_TEXT, `${theme}: Hover-Rand gegen Feldfläche`);
  }
});

// ===========================================================================================================================
// Design-Audit 2026-12-16, AX-02: Platzhalter. Im Dunklen war der Platzhalter --muted und lag nur 1,67:1 vom eingegebenen Text
// entfernt — ein leeres Feld sah aus wie ausgefüllt. Jetzt eigenes Token --placeholder (hell = --muted, dunkel eigener Ton).
// Er bleibt lesbar (4,5:1 auf der Feldfläche --bg) und hebt sich vom Text deutlich ab (mindestens 2,5:1).
// ===========================================================================================================================
const placeholderOf = (block) => {
  if (/--placeholder:\s*var\(--muted\)/.test(block)) return rgb(token(block, "muted"));
  return rgb(token(block, "placeholder"));
};

test("AX-02: Platzhalter auf der Feldfläche lesbar (≥ 4,5:1) und klar vom eingegebenen Text getrennt (≥ 2,5:1), hell und dunkel", () => {
  assert.match(css, /::placeholder\s*\{\s*color:\s*var\(--placeholder\)/);
  for (const [theme, { block, surfaces: s }] of Object.entries(THEMES)) {
    const ph = placeholderOf(block);
    const text = rgb(token(block, "text"));
    assert.ok(ratio(ph, s.bg) >= AA, `${theme}: Platzhalter auf --bg: ${ratio(ph, s.bg).toFixed(2)}:1`);
    assert.ok(ratio(ph, text) >= 2.5, `${theme}: Platzhalter gegen --text: ${ratio(ph, text).toFixed(2)}:1`);
  }
  // Der Befund: --muted lag im Dunklen unter dieser Grenze.
  assert.ok(ratio(rgb(token(dark, "muted")), rgb(token(dark, "text"))) < 2.5);
});

// ===========================================================================================================================
// Design-Audit 2026-12-16, AX-03 (mit RA-04): drei Stellen lagen im Dunklen unter 4,5:1, weil --accent-contrast und --on-accent
// vertauscht waren (--accent-contrast gehört auf --accent-solid, --on-accent auf --accent).
//   Glockenzähler   --bg auf --accent-solid 3,4:1   → jetzt neutral (--card auf --muted) bzw. rot (--card auf --danger)
//   go „proxied“    --bg auf --accent-solid 3,4:1   → --accent-contrast
//   tickets Monat   --accent-contrast auf --accent 2,96:1 (dazu outline:none) → --on-accent, Fokusrahmen bleibt
// ===========================================================================================================================
const shellCss = read("shared", "app-shell.css");
const ticketsCss = read("tickets", "public", "styles.css");
// Wert von --on-accent: der Block, der es setzt, sagt „#fff“ oder „var(--bg)“; --bg kommt aus dem Farbblock des Themas.
const onAccentOf = (varsBlock, colorBlock) => (/--on-accent:\s*var\(--bg\)/.test(varsBlock) ? rgb(token(colorBlock, "bg")) : rgb("#ffffff"));
const darkVars = blockOf(':root[data-theme="dark"]', "--on-accent:");

test("AX-03: Glockenzähler — Schrift --card auf neutralem Grau (--muted) und auf Rot (--danger) mindestens 4,5:1, hell und dunkel", () => {
  assert.match(shellCss, /\n\.shell-bell-count\s*\{[^}]*background:\s*var\(--muted\);[^}]*color:\s*var\(--card\)/);
  assert.match(shellCss, /\.shell-bell-count\.is-due\s*\{\s*background:\s*var\(--danger\)/);
  for (const [theme, { block }] of Object.entries(THEMES)) {
    const card = rgb(token(block, "card"));
    for (const fill of ["muted", "danger"]) {
      const r = ratio(card, rgb(token(block, fill)));
      assert.ok(r >= AA, `${theme}: --card auf --${fill}: ${r.toFixed(2)}:1`);
    }
  }
  // Der Befund: --bg auf --accent-solid im Dunklen.
  assert.ok(ratio(rgb(token(dark, "bg")), rgb(token(dark, "accent-solid"))) < AA);
});

test("AX-03: go „proxied“ — im Dunklen --accent-contrast (weiß) auf --accent-solid mindestens 4,5:1", () => {
  assert.match(goCss, /:root\[data-theme="dark"\] \.badge-proxied\s*\{\s*color:\s*var\(--accent-contrast\)/);
  assert.match(goCss, /\.badge-proxied\s*\{\s*--state:\s*var\(--accent-solid\)/);
  const r = ratio(rgb("#ffffff"), rgb(token(dark, "accent-solid")));
  assert.ok(r >= AA, `weiß auf --accent-solid (dunkel): ${r.toFixed(2)}:1`);
  assert.match(css, /--accent-contrast:\s*#fff;/);
});

test("AX-03: tickets Termin im Monatsplan — Hover/Fokus --on-accent auf --accent mindestens 4,5:1, Fokusrahmen nicht abgeschaltet", () => {
  const rule = ticketsCss.match(/\.plan-month-event:hover, \.plan-month-event:focus-visible\s*\{([^}]*)\}/);
  assert.ok(rule, "Regel für Hover/Fokus des Termins fehlt");
  assert.match(rule[1], /background:\s*var\(--accent\)/);
  assert.match(rule[1], /color:\s*var\(--on-accent\)/);
  assert.doesNotMatch(rule[1], /outline:\s*(none|0)/);
  const lightVars = blockOf(":root", "--on-accent:");
  for (const [theme, vars, colors] of [["hell", lightVars, light], ["dunkel", darkVars, dark]]) {
    const accent = rgb(token(colors, "accent"));
    const r = ratio(onAccentOf(vars, colors), accent);
    assert.ok(r >= AA, `${theme}: --on-accent auf --accent: ${r.toFixed(2)}:1`);
  }
});
