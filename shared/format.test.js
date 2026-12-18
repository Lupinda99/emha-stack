// Unit-Test für shared/format.js -- reines Browser-Skript (window.stackFormat), deshalb per vm mit
// einem Mini-`window` geladen statt es als Modul zu importieren (Bauauftrag Paket d1-apps).
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function loadStackFormat() {
  const src = fs.readFileSync(path.join(__dirname, "format.js"), "utf8");
  const sandbox = {};
  sandbox.window = sandbox;
  sandbox.Intl = Intl;
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox, { filename: "format.js" });
  assert.ok(sandbox.stackFormat, "shared/format.js muss window.stackFormat setzen");
  return sandbox.stackFormat;
}

const stackFormat = loadStackFormat();

test("date(): zweistellig genullter Tag/Monat, vierstelliges Jahr", () => {
  assert.equal(stackFormat.date(new Date(Date.UTC(2026, 8, 24, 10))), "24.09.2026");
  assert.equal(stackFormat.date(new Date(Date.UTC(2026, 0, 1, 10))), "01.01.2026");
});

test("date(): null/undefined/ungültig -> \"—\"", () => {
  assert.equal(stackFormat.date(null), "—");
  assert.equal(stackFormat.date(undefined), "—");
  assert.equal(stackFormat.date(""), "—");
  assert.equal(stackFormat.date("kein-datum"), "—");
});

// Eingaben als UTC-Zeitpunkt gebaut (Date.UTC) und auf die Berliner Sommerzeit (Ende September:
// UTC+2) umgerechnet -- so ist die Erwartung unabhängig von der Zeitzone des Testrunners
// (Docker-Container laufen meist auf UTC), format.js rechnet ja selbst per timeZone:"Europe/Berlin".
test("dateTime(): Datum + Uhrzeit ohne Sekunden, wie im Glossar (\"24.09.2026, 20:37\")", () => {
  assert.equal(stackFormat.dateTime(new Date(Date.UTC(2026, 8, 24, 18, 37, 59))), "24.09.2026, 20:37");
});

test("dateTime(): Regressionsfall tickets -- kein zweistelliges Jahr mehr (Bug \"26.09.26, 20:37\")", () => {
  const out = stackFormat.dateTime(new Date(Date.UTC(2026, 8, 26, 18, 37)));
  assert.equal(out, "26.09.2026, 20:37");
  assert.ok(!out.includes(", 26,"), "Jahr darf nicht auf zwei Stellen gekürzt sein");
});

test("dateTimeSeconds(): Regressionsfall status -- führende Nullen bei Tag/Monat (Bug \"28.9.2026, 00:19:27\")", () => {
  assert.equal(stackFormat.dateTimeSeconds(new Date(Date.UTC(2026, 8, 27, 22, 19, 27))), "28.09.2026, 00:19:27");
});

test("number(): deutsches Tausendertrennzeichen, Optionen werden durchgereicht", () => {
  assert.equal(stackFormat.number(1234), "1.234");
  assert.equal(stackFormat.number(1234.5, { maximumFractionDigits: 1 }), "1.234,5");
  assert.equal(stackFormat.number(null), "—");
  assert.equal(stackFormat.number(NaN), "—");
});

test("percent(): Komma statt Punkt, ein Nachkommazeichen per Default (Bug \"100.0 %\")", () => {
  assert.equal(stackFormat.percent(100), "100,0 %");
  assert.equal(stackFormat.percent(99.9), "99,9 %");
  assert.equal(stackFormat.percent(42, { digits: 0 }), "42 %");
  assert.equal(stackFormat.percent(null), "—");
});

test("relative(): grobe Angabe relativ zu einem festen Zeitpunkt", () => {
  const now = new Date(Date.UTC(2026, 8, 28, 12, 0, 0));
  assert.equal(stackFormat.relative(new Date(Date.UTC(2026, 8, 28, 12, 0, 10)), now), "gerade eben");
  assert.equal(stackFormat.relative(new Date(Date.UTC(2026, 8, 28, 11, 55, 0)), now), "vor 5 Minuten");
  assert.equal(stackFormat.relative(null, now), "—");
});

test("ident(): Kennung als Mono-Markup, maskiert; leer -> \"—\" (ID-R2)", () => {
  assert.equal(stackFormat.ident("T-1011"), '<span class="ident">T-1011</span>');
  assert.equal(stackFormat.ident(" K-1006 "), '<span class="ident">K-1006</span>');
  assert.equal(stackFormat.ident('<img src=x onerror="1">'), '<span class="ident">&lt;img src=x onerror=&quot;1&quot;&gt;</span>');
  assert.equal(stackFormat.ident(42), '<span class="ident">42</span>');
  for (const leer of [null, undefined, "", "  "]) assert.equal(stackFormat.ident(leer), "—");
});
