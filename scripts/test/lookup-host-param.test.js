"use strict";
// Unit-Test für den ?host=-Adressparameter in lookup/public/app.js (Design-Runde 4, Paket d4-rest):
// public/app.js ist ein klassisches Browser-Skript ohne Exporte, deshalb wird nur der Ausschnitt
// mit der reinen Prüf-Funktion per vm geladen — wie shared/format.test.js und
// scripts/test/app-shell-palette.test.js es für ihre Browser-Dateien schon tun. Dieselbe Prüfung
// (als hostLikeQuery) steckt auch in shared/app-shell.js für die Palettenaktion „Domain prüfen:
// <Eingabe>" — beide Regex bewusst identisch, dieser Test sichert nur die lookup-eigene Kopie ab.
// Liegt hier statt in lookup/test/, weil es eine Datei eines ANDEREN Verzeichnisses (public/) liest
// — genau wofür dieser Ordner in der CI mit Sicht aufs ganze Repo läuft (scripts/ci.sh).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function loadValidHostParam() {
  const src = fs.readFileSync(path.join(__dirname, "..", "..", "lookup", "public", "app.js"), "utf8");
  const start = src.indexOf("const HOST_PARAM_RE");
  assert.ok(start >= 0, "HOST_PARAM_RE nicht gefunden");
  const fnStart = src.indexOf("function validHostParam");
  const fnEnd = src.indexOf("\n}", fnStart) + 2;
  const snippet = src.slice(start, src.indexOf(";", start) + 1) + "\n" + src.slice(fnStart, fnEnd);
  const sandbox = {};
  vm.createContext(sandbox);
  vm.runInContext(snippet + "\nthis.__out = { validHostParam };", sandbox, { filename: "app.js" });
  assert.equal(typeof sandbox.__out.validHostParam, "function", "validHostParam nicht extrahiert");
  return sandbox.__out.validHostParam;
}

const validHostParam = loadValidHostParam();

test("validHostParam: akzeptiert Domains und trimmt Leerraum", () => {
  assert.equal(validHostParam("example.com"), "example.com");
  assert.equal(validHostParam("  example.com  "), "example.com");
  assert.equal(validHostParam("mail.sub.example.co.uk"), "mail.sub.example.co.uk");
  assert.equal(validHostParam("EXAMPLE.COM"), "EXAMPLE.COM");
});

test("validHostParam: akzeptiert IPv4-Adressen", () => {
  assert.equal(validHostParam("192.168.1.10"), "192.168.1.10");
  assert.equal(validHostParam("8.8.8.8"), "8.8.8.8");
});

test("validHostParam: lehnt Leerzeichen, Protokoll/Pfad und leeren Wert ab", () => {
  assert.equal(validHostParam(""), "");
  assert.equal(validHostParam(null), "");
  assert.equal(validHostParam(undefined), "");
  assert.equal(validHostParam("example.com/pfad"), "");
  assert.equal(validHostParam("https://example.com"), "");
  assert.equal(validHostParam("nicht ein host"), "");
  assert.equal(validHostParam("ticket anlegen"), "");
});

test("validHostParam: lehnt Skript-/Injection-artige Werte ab (kein Auto-Start bei Unsinn)", () => {
  assert.equal(validHostParam("<script>alert(1)</script>"), "");
  assert.equal(validHostParam("javascript:alert(1)"), "");
  assert.equal(validHostParam("' OR 1=1--"), "");
});

test("validHostParam: lehnt überlange Werte ab (>253 Zeichen)", () => {
  const long = "a".repeat(250) + ".com";
  assert.equal(validHostParam(long), "");
});
