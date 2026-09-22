// Versionsparameter für doku-Skripte (Erstaufruf-Fehler nach Deploy, Übersicht-Runde 2026-09-22).
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { computeAssetVersion, versionAssetUrls } = require("./asset-version");

test("versionAssetUrls: eigene Skripte und Stylesheets bekommen ?v=, /shared/ bleibt unberührt", () => {
  const html = [
    '<link rel="stylesheet" href="/shared/tokens.css">',
    '<link rel="stylesheet" href="/styles.css">',
    '<link rel="stylesheet" href="/redesign.css?v=20260922-1">',
    '<script src="/shared/app-shell.js"></script>',
    '<script src="/app.js"></script>',
    '<script src="/ip-plan-ui.js"></script>',
    '<a href="#/kunden">Kunden</a>',
    '<script src="https://example.test/fremd.js"></script>',
  ].join("\n");
  const out = versionAssetUrls(html, "abc123");
  assert.match(out, /href="\/shared\/tokens\.css"/);
  assert.match(out, /src="\/shared\/app-shell\.js"/);
  assert.match(out, /href="\/styles\.css\?v=abc123"/);
  // Ein von Hand gesetzter ?v= wird ersetzt, nicht verdoppelt.
  assert.match(out, /href="\/redesign\.css\?v=abc123"/);
  assert.doesNotMatch(out, /20260922-1/);
  assert.match(out, /src="\/app\.js\?v=abc123"/);
  assert.match(out, /src="\/ip-plan-ui\.js\?v=abc123"/);
  assert.match(out, /href="#\/kunden"/);
  assert.match(out, /src="https:\/\/example\.test\/fremd\.js"/);
});

test("versionAssetUrls: echte index.html — jedes eigene Skript trägt danach ?v=", () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "public", "index.html"), "utf8");
  const out = versionAssetUrls(html, "v1");
  const local = [...out.matchAll(/\b(?:src|href)="\/(?!shared\/)([^"#]+\.(?:js|css)[^"]*)"/g)].map((m) => m[1]);
  assert.ok(local.length >= 10, `zu wenige eigene Dateien gefunden: ${local.length}`);
  for (const url of local) assert.match(url, /\?v=v1$/, `ohne Version: ${url}`);
});

test("computeAssetVersion: stabil bei gleichem Inhalt, anders nach einer Änderung", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doku-asset-version-"));
  try {
    fs.writeFileSync(path.join(dir, "app.js"), "console.log(1);");
    fs.writeFileSync(path.join(dir, "styles.css"), "body{}");
    fs.writeFileSync(path.join(dir, "bild.png"), "egal");
    const a = computeAssetVersion(dir);
    assert.match(a, /^[0-9a-f]{10}$/);
    assert.equal(computeAssetVersion(dir), a);
    // Ein Bild zählt nicht mit (index.html bindet keins ein).
    fs.writeFileSync(path.join(dir, "bild.png"), "anders");
    assert.equal(computeAssetVersion(dir), a);
    fs.writeFileSync(path.join(dir, "app.js"), "console.log(2);");
    assert.notEqual(computeAssetVersion(dir), a);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
