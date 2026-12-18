"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { publicPageHtml } = require("../public-page");

test("publicPageHtml: Gerüst mit Wortmarke über der Karte, data-theme-auto, ohne Inline-Skript und Inline-Style", () => {
  const html = publicPageHtml({ title: "Link nicht mehr gültig", body: "<h1>Hallo</h1>", brandName: "Muster IT" });
  assert.match(html, /<html lang="de" data-formal data-no-title data-theme-auto>/);
  assert.match(html, /<title>Link nicht mehr gültig · Muster IT<\/title>/);
  assert.match(html, /<script src="\/shared\/theme\.js"><\/script>/);
  assert.ok(html.indexOf('class="public-brand"') < html.indexOf('class="public-card"'), "Marke steht über der Karte");
  assert.match(html, /<main class="public-card" id="main">\s*<h1>Hallo<\/h1>/);
  assert.doesNotMatch(html, /<style|style="|<script>(?!<\/script>)|onclick=/);
});

test("publicPageHtml: wide, Skripte nur als saubere relative Pfade, alles entschärft", () => {
  const html = publicPageHtml({
    title: '<b>"x"</b>',
    brandName: '<i>Muster</i> & Co',
    wide: true,
    scripts: ["/upload.js?v=1", "https://fremd.example/x.js", "/../etc.js", "//host/x.js", '/a"onload="x', "/ok.js"],
  });
  assert.match(html, /class="public-card is-wide"/);
  assert.match(html, /&lt;i&gt;Muster&lt;\/i&gt; &amp; Co/);
  assert.doesNotMatch(html, /<i>Muster/);
  assert.match(html, /<script src="\/upload\.js\?v=1"><\/script>/);
  assert.match(html, /<script src="\/ok\.js"><\/script>/);
  for (const bad of ["fremd.example", "etc.js", "//host", "onload"]) assert.ok(!html.includes(bad), bad);
});

test("publicPageHtml: ohne Marke keine leere Wortmarke; Marke aus der Umgebung als Rückfall", () => {
  const none = publicPageHtml({ title: "T", brandName: "" });
  assert.doesNotMatch(none, /public-brand|public-foot/);
  const old = process.env.BRAND_NAME;
  process.env.BRAND_NAME = "Aus Umgebung";
  try {
    assert.match(publicPageHtml({ title: "T" }), /<div class="public-brand">Aus Umgebung<\/div>/);
  } finally {
    if (old === undefined) delete process.env.BRAND_NAME; else process.env.BRAND_NAME = old;
  }
});

test("publicPageHtml: ungültige Sprache fällt auf de, kein Fehler bei leeren Optionen", () => {
  assert.match(publicPageHtml({ lang: '"><script>' }), /<html lang="de"/);
  assert.doesNotThrow(() => publicPageHtml());
});
