"use strict";
// Design-Welle 3, Paket rahmen (dashboard, settings, profile): Festschreibung der Umbauten.
// Das Dashboard hat keinen eigenen Testordner (Caddy liefert ./dashboard statisch aus), daher hier.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..", "..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");

test("dashboard: 0 ist leise (is-quiet statt st-ok), kein doppelter Kopfknopf", () => {
  const js = read("dashboard/app.js");
  const html = read("dashboard/index.html");
  assert.match(js, /"is-quiet"/);
  assert.doesNotMatch(js, /attention-open/);
  assert.doesNotMatch(html, /id="attention-open"/);
  assert.match(html, /class="view-header is-home"/);
  assert.match(html, /SLA gefährdet oder gerissen/);
  assert.match(js, /SLA gefährdet oder gerissen/);
});

test("settings: Benutzer-Panel ist ein nicht-modales Seitenpanel über stackDialog", () => {
  const js = read("settings/public/users.js");
  assert.match(js, /stackDialog\.open\(html, \{\s*drawer: true/);
  assert.doesNotMatch(js, /role="dialog"|setAttribute\("role", "dialog"\)|aria-modal/);
  assert.doesNotMatch(js, /sidepanel-overlay/);
});

test("settings: Tags und Zusatzfelder öffnen ihre Aktionen im Zeilenmenü", () => {
  const js = read("settings/public/app.js");
  assert.match(js, /data-row-menu="" data-index/);
  assert.doesNotMatch(js, /btn-ghost btn-sm" data-(tag|field)-(edit|delete)/);
  assert.match(js, /class="btn btn-danger btn-sm" data-tag-delete/);
});

test("settings: Alle Apps als aufklappbare Liste, Leerzustände ohne zweiten Anlegen-Knopf", () => {
  assert.match(read("settings/public/app.js"), /function appFold\(/);
  assert.doesNotMatch(read("settings/public/chat.js"), /chat-new-empty/);
  assert.doesNotMatch(read("settings/public/billing.js"), /bt-new-empty/);
});

test("profile: Name und E-Mail als Anmeldedaten, kein eigener .readonly-value-Stil", () => {
  const html = read("profile/public/index.html");
  assert.match(html, /id="login-facts"/);
  assert.match(html, /aus der Anmeldung/);
  assert.doesNotMatch(read("profile/public/styles.css"), /\.readonly-value/);
});
