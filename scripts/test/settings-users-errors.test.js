// Fehlermeldungen im Bereich Benutzer: lesbarer Servertext statt Fehlercode; Feldfehler „modules“ hat ein Ziel.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const { friendlyFetchError } = require("../../shared/dialog.js");
const src = fs.readFileSync(path.join(__dirname, "..", "..", "settings", "public", "users.js"), "utf8");
const win = {};
vm.runInNewContext(src, { window: win, friendlyFetchError, Error, Array, Object, String, Number, Date, console });
const { _httpFail: httpFail } = win.settingsUsers;

test("httpFail: message des Servers gewinnt vor dem Code (409 benutzername-vergeben)", () => {
  const e = httpFail({ status: 409 }, { error: "benutzername-vergeben", message: "Dieser Benutzername ist bereits vergeben." });
  assert.equal(e.message, "Dieser Benutzername ist bereits vergeben.");
  assert.equal(e.code, "benutzername-vergeben");
  assert.equal(e.status, 409);
});

test("httpFail: 503 und 502 zeigen den Servertext (Recht fehlt, nicht eingerichtet)", () => {
  assert.match(httpFail({ status: 503 }, { error: "authentik-nicht-eingerichtet", message: "Die Anbindung an Authentik ist nicht eingerichtet." }).message, /nicht eingerichtet/);
  assert.match(httpFail({ status: 502 }, { error: "authentik-recht-fehlt", message: "Dem Dienstkonto svc-settings fehlt in Authentik ein Recht (x)." }).message, /fehlt in Authentik ein Recht/);
});

test("httpFail: reiner Code mit Feldern (roles) zeigt nie den Code", () => {
  const e = httpFail({ status: 400 }, { error: "ungueltig", fields: { name: "Pflichtfeld" } });
  assert.equal(e.message, "Bitte die markierten Felder prüfen.");
  assert.deepEqual(e.fields, { name: "Pflichtfeld" });
});

test("httpFail: reiner Code ohne Text und Satz-Fehler bleiben sinnvoll", () => {
  assert.equal(httpFail({ status: 400 }, { error: "Nur für Administratoren" }).message, "Nur für Administratoren");
  assert.doesNotMatch(httpFail({ status: 409 }, { error: "irgendein-code" }).message, /irgendein-code/);
  assert.equal(httpFail({ status: 502 }, {}).message, friendlyFetchError.TEXT.restart);
});

test("Feldfehler modules: der App-Block trägt data-error-for=\"modules\"", () => {
  assert.match(src, /class="su-modules" data-error-for="modules"/);
});
