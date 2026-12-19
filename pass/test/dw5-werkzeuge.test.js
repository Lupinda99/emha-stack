// Design-Welle 5, Paket werkzeuge: Empfängerseite über publicPageHtml (WZ-14), Sicherheitsverhalten unverändert.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const read = (...p) => fs.readFileSync(path.join(__dirname, "..", ...p), "utf8");
const server = read("server.js");

test("WZ-14: Gerüst aus stack-core, kein Inline-Style, Skripte nur relativ und weiter ohne Inline-Skript", () => {
  const page = server.slice(server.indexOf("function landingPage"), server.indexOf("const publicLimiter"));
  assert.match(page, /publicPageHtml\(\{ title: invalid/);
  assert.doesNotMatch(page, /<style|<script>/);
  assert.match(page, /"\/lib\/crypto-envelope\.js", "\/reveal\.js"/);
  assert.match(server, /app\.use\("\/s", express\.static\(path\.join\(__dirname, "public", "pages"\)/);
});

test("WZ-14: Entschlüsselung bleibt im Browser, die Seite kennt weiter nur Kennung, Passphrase-Feld und Fehlerzeile", () => {
  const page = server.slice(server.indexOf("function landingPage"), server.indexOf("const publicLimiter"));
  assert.match(page, /id="reveal-root" data-id=/);
  assert.match(page, /<label for="reveal-passphrase">Zusätzliche Passphrase<\/label>/);
  assert.match(page, /id="reveal-error" role="alert" hidden/);
});

test("WZ-14: Stylesheet nur mit Token", () => {
  const css = read("public", "pages", "public-page.css");
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b|rgba?\(/);
});
