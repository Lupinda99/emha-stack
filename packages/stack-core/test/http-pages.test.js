// http.js, Endkunden-Seiten (Design-Welle 4): „gibt es nicht“ für öffentliche Pfade ohne gültiges Token
// (sendNotFoundPage) und das Titelschema „<Seitentitel> · <Marke>“ (pageTitle).
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { sendNotFoundPage, notFoundPageHtml, pageTitle, brandNameOf } = require("../http");

function fakeRes() {
  const r = { statusCode: 200, headers: {}, body: undefined, sent: 0 };
  r.status = (c) => { r.statusCode = c; return r; };
  r.set = (k, v) => { r.headers[k.toLowerCase()] = v; return r; };
  r.send = (b) => { r.body = b; r.sent++; return r; };
  return r;
}

test("pageTitle: „<Seitentitel> · <Marke>“, ohne Titel nur die Marke, ohne Marke nur der Titel", () => {
  assert.equal(pageTitle("Freigabe", "Muster IT"), "Freigabe · Muster IT");
  assert.equal(pageTitle("", "Muster IT"), "Muster IT");
  assert.equal(pageTitle(null, "Muster IT"), "Muster IT");
  assert.equal(pageTitle("Freigabe", ""), "Freigabe");
  assert.equal(pageTitle("  Freigabe \n Q3  ", " Muster  IT "), "Freigabe Q3 · Muster IT");
  assert.equal(pageTitle("Muster IT", "Muster IT"), "Muster IT", "nicht doppelt");
  assert.equal(pageTitle("Freigabe · Muster IT", "Muster IT"), "Freigabe · Muster IT", "Marke steht schon am Ende");
});

test("pageTitle: Vorgabe für die Marke kommt aus der Umgebung (BRAND_NAME, sonst DOMAIN)", () => {
  assert.equal(brandNameOf({ BRAND_NAME: "Muster IT", DOMAIN: "example.test" }), "Muster IT");
  assert.equal(brandNameOf({ DOMAIN: "example.test" }), "example.test");
  assert.equal(brandNameOf({}), "");
  const old = { ...process.env };
  process.env.BRAND_NAME = "Marke X";
  try { assert.equal(pageTitle("Status"), "Status · Marke X"); } finally { process.env.BRAND_NAME = old.BRAND_NAME; if (old.BRAND_NAME === undefined) delete process.env.BRAND_NAME; }
});

test("sendNotFoundPage: Status 404, HTML, nicht zwischenspeichern, nicht indexieren, genau einmal gesendet", () => {
  const res = fakeRes();
  sendNotFoundPage(res, { customer: true, brandName: "Muster IT" });
  assert.equal(res.statusCode, 404);
  assert.equal(res.headers["content-type"], "text/html; charset=utf-8");
  assert.equal(res.headers["cache-control"], "no-store");
  assert.equal(res.headers["x-robots-tag"], "noindex, nofollow");
  assert.equal(res.sent, 1);
  assert.match(res.body, /^<!doctype html>/);
});

test("sendNotFoundPage: Sie-Form für Endkunden, Titel „… · Marke“, Rahmen wie die übrigen Endkunden-Seiten", () => {
  const html = notFoundPageHtml({ customer: true, brandName: "Muster IT" });
  assert.match(html, /<html lang="de" data-formal data-theme-auto data-no-title>/);
  // Interne Fassung ohne data-formal (sonst bekämen gemeinsame Texte aus dialog.js die Sie-Form)
  assert.match(notFoundPageHtml({ brandName: "Muster IT" }), /<html lang="de" data-no-title>/);
  assert.match(html, /<title>Seite nicht gefunden · Muster IT<\/title>/);
  assert.match(html, /<div class="view-header">\s*<div>\s*<h1>Seite nicht gefunden<\/h1>\s*<p>[^<]*Bitte fragen Sie bei Ihrem Ansprechpartner nach einem neuen Link\.<\/p>/);
  assert.match(html, /<main id="main" class="page-narrow" tabindex="-1">/);
  assert.match(html, /<span class="brand" data-brand="name">Muster IT<\/span>/);
  assert.match(html, /<button id="theme-toggle" class="icon-btn" aria-label="Dunkles Design umschalten"><\/button>/);
  assert.doesNotMatch(html, /\bdu\b|\bdeine?\b/i, "Sie-Form, kein „du“");
  // Kein Konto: kein Kontomenü, kein Assistent, kein Weg in den Stack
  assert.doesNotMatch(html, /account-menu|assistant-widget|app-shell|data-link=|href="\/"/);
});

test("sendNotFoundPage: Reihenfolge der Köpfe wie Playbook, keine Inline-Skripte, -Styles oder Ereignis-Attribute", () => {
  const html = notFoundPageHtml({ brandName: "Muster IT" });
  let last = -1;
  for (const ref of ["/shared/tokens.css", "/shared/branding/brand.css", "/shared/branding/favicon.svg", "/shared/brand.js", "/shared/theme.js", "/shared/links.js", "/shared/icons.js"]) {
    const at = html.indexOf(ref);
    assert.ok(at > last, `${ref} in der richtigen Reihenfolge`);
    last = at;
  }
  assert.doesNotMatch(html, /<script>(?!<\/script>)|<script(?![^>]*\ssrc=)|\sstyle=|<style|\son[a-z]+=/);
  assert.match(html, /<meta name="robots" content="noindex, nofollow">/);
});

test("sendNotFoundPage: Du-Fassung für interne Pfade; eigene Überschrift und Satz möglich", () => {
  const staff = notFoundPageHtml({ brandName: "Muster IT" });
  assert.match(staff, /Diese Adresse gibt es nicht \(mehr\)/);
  const own = notFoundPageHtml({ customer: true, brandName: "Muster IT", title: "Meldeformular nicht gefunden", lead: "Dieses Formular gibt es nicht mehr." });
  assert.match(own, /<title>Meldeformular nicht gefunden · Muster IT<\/title>/);
  assert.match(own, /<h1>Meldeformular nicht gefunden<\/h1>/);
  assert.match(own, /<p>Dieses Formular gibt es nicht mehr\.<\/p>/);
});

test("sendNotFoundPage: Marke und Texte werden entschärft, kein Hostname und kein Markenname im Code", () => {
  const html = notFoundPageHtml({ customer: true, brandName: `<img src=x onerror=1> & "X"`, title: "<b>T</b>", lead: "<script>1</script>" });
  assert.doesNotMatch(html, /<img|<b>|<script>1/);
  assert.match(html, /&lt;img src=x onerror=1&gt; &amp; &quot;X&quot;/);
  const src = require("node:fs").readFileSync(require.resolve("../http"), "utf8");
  assert.doesNotMatch(src, /emha/i);
});

test("sendNotFoundPage: ohne Markenangabe aus der Umgebung, nie ein Fehler", () => {
  const old = { b: process.env.BRAND_NAME, d: process.env.DOMAIN };
  process.env.BRAND_NAME = "Aus Umgebung";
  try {
    const res = fakeRes();
    assert.doesNotThrow(() => sendNotFoundPage(res, { customer: true }));
    assert.match(res.body, /<title>Seite nicht gefunden · Aus Umgebung<\/title>/);
    const res2 = fakeRes();
    assert.doesNotThrow(() => sendNotFoundPage(res2));
    assert.equal(res2.statusCode, 404);
  } finally {
    for (const [k, v] of [["BRAND_NAME", old.b], ["DOMAIN", old.d]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});
