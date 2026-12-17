"use strict";
// friendlyPublicError (status/public/public.js) läuft im Browser; hier wird nur die Funktion aus dem Quelltext geladen.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const src = fs.readFileSync(path.join(__dirname, "..", "public", "public.js"), "utf8");
const m = src.match(/function friendlyPublicError\([^)]*\) \{[\s\S]*?\n\}\n/);
assert.ok(m, "friendlyPublicError nicht gefunden");
const friendlyPublicError = vm.runInNewContext(`(${m[0].trim()})`);

test("Serverfehler 500 verweist nicht auf die Verbindung", () => {
  const t = friendlyPublicError(null, 500);
  assert.match(t, /nicht verfügbar/);
  assert.doesNotMatch(t, /Verbindung/);
});

test("502-504 und 429 behalten ihre eigenen Texte", () => {
  assert.match(friendlyPublicError(null, 503), /kurz nicht erreichbar/);
  assert.match(friendlyPublicError(null, 429), /Zu viele Aufrufe/);
});

test("Netzfehler (kein Status) nennt die Verbindung", () => {
  assert.match(friendlyPublicError(new Error("x")), /Verbindung/);
});

test("anderer Clientfehler (400) beschuldigt nicht die Verbindung", () => {
  assert.doesNotMatch(friendlyPublicError(null, 400), /Verbindung/);
});
