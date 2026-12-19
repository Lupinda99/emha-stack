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
  // Die Inhaltsklassen kommen aus shared/tokens.css: kein eigenes Stylesheet, keine zusätzliche anonyme Auslieferung unter /s/.
  assert.doesNotMatch(server, /public-page\.css|express\.static\([^)]*"pages"/);
});

test("WZ-14: Entschlüsselung bleibt im Browser, die Seite kennt weiter nur Kennung, Passphrase-Feld und Fehlerzeile", () => {
  const page = server.slice(server.indexOf("function landingPage"), server.indexOf("const publicLimiter"));
  assert.match(page, /id="reveal-root" data-id=/);
  assert.match(page, /<label for="reveal-passphrase">Zusätzliche Passphrase<\/label>/);
  assert.match(page, /id="reveal-error" role="alert" hidden/);
});

test("TX-09: sichtbare Texte nennen das Objekt „Zugang“ und das Feld „Passwort“, nicht Zugangsdaten/Kennwort/Credential", () => {
  for (const f of ["public/handout.js", "public/app.js", "public/secret.js", "public/checker.js", "public/reveal.js", "lib/assistant-catalog.js"]) {
    const texts = read(f).split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join("\n");
    assert.doesNotMatch(texts, /Zugangsdaten|Zugangsinformation|Kennwort|Credential/i, f);
  }
  assert.match(read("public/handout.js"), /Druckbarer Zettel mit Zugang und Passwort/);
});

test("TX-09: die App heißt weiter „Passwörter“ (keine Umbenennung)", () => {
  assert.match(read("public/index.html"), /<title>Passwörter<\/title>/);
});
