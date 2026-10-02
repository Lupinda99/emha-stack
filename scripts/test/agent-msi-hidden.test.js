// Paket H1 „Härtung klein“, Punkt 6: der Enrollment-Token steht nicht im msiexec-Protokoll.
// Package.wxs trägt MsiHiddenProperties=ENROLLMENT_TOKEN als gewöhnliche Property-Zeile (wixl kennt
// kein Hidden-Attribut, schreibt aber jede Property mit Wert in die Property-Tabelle), und build.sh
// prüft nach jedem Bau, dass die Zeile im fertigen Paket steht. Gebaut wird nur auf dem VPS; hier
// werden Quelle und Prüfschritt gelesen.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..", "..");
const wxs = fs.readFileSync(path.join(root, "agent", "Installer", "Package.wxs"), "utf8");
const build = fs.readFileSync(path.join(root, "agent", "build.sh"), "utf8");

test("Package.wxs: MsiHiddenProperties nennt ENROLLMENT_TOKEN, als Property direkt im Product", () => {
  const props = [...wxs.matchAll(/<Property\s+Id="MsiHiddenProperties"\s+Value="([^"]*)"\s*\/>/g)];
  assert.equal(props.length, 1, "genau eine Zeile");
  assert.ok(props[0][1].split(";").includes("ENROLLMENT_TOKEN"));
  const product = wxs.slice(wxs.indexOf("<Product"), wxs.indexOf("</Product>"));
  assert.ok(product.includes(props[0][0]), "innerhalb von <Product>");
  const markup = wxs.replace(/<!--[\s\S]*?-->/g, "");
  assert.ok(!/Hidden="yes"/.test(markup), "kein Hidden-Attribut (wixl kennt es nicht)");
});

test("Package.wxs: Kommentare bleiben gültiges XML (kein „--“ in einem Kommentar)", () => {
  for (const m of wxs.matchAll(/<!--([\s\S]*?)-->/g)) assert.ok(!m[1].includes("--"), m[1].slice(0, 60));
});

test("Package.wxs: der Token wird weiter nur zur Installationszeit übergeben, nie voreingetragen", () => {
  assert.ok(!/<Property\s+Id="ENROLLMENT_TOKEN"/.test(wxs), "keine Voreintragung des Tokens");
  assert.match(wxs, /<RegistryValue Name="EnrollmentToken" Type="string" Value="\[ENROLLMENT_TOKEN\]" \/>/);
});

test("build.sh: prüft MsiHiddenProperties im fertigen Paket und bricht sonst ab", () => {
  assert.match(build, /msiinfo[\s\S]*export dist\/EmhaCollector\.msi Property/);
  assert.match(build, /\*";ENROLLMENT_TOKEN;"\*\)/);
  assert.match(build, /ENROLLMENT_TOKEN fehlt in MsiHiddenProperties[^\n]*exit 1/);
});
