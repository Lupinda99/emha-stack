// Design-Welle 4, werkzeuge-b (pass): Ergebniskopf im Generator (WZ-12) und Ausweg auf der ungültigen
// Abrufseite (TX-10). Quelltext-Prüfungen, weil server.js beim Laden startet. Die Verschlüsselung in
// public/secret.js wird hier bewusst nicht berührt.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = (...p) => fs.readFileSync(path.join(__dirname, "..", ...p), "utf8");
const app = read("public", "app.js");
const server = read("server.js");

test("WZ-12: der Generator hat einen Ergebniskopf, keine Zwischenüberschrift und keinen Wiederholungssatz", () => {
  assert.match(app, /class="tool-result"/);
  assert.match(app, /class="tool-result-head"/);
  assert.match(app, /class="tool-result-actions" id="pass-actions"/);
  assert.doesNotMatch(app, /<h2[^>]*>Passwort-Generator<\/h2>/);
  // Kopieren ist der Hauptknopf, Neu erzeugen und QR sind Zeichenknöpfe mit Namen
  assert.match(app, /btn btn-primary" id="copy-btn"/);
  assert.match(app, /id="regen-btn"[^>]*aria-label="Neu erzeugen"/);
  assert.match(app, /id="qr-btn"[^>]*aria-label=/);
});

test("Titel je Reiter und Wortlaut des Theme-Knopfs", () => {
  assert.match(app, /data-view-title="\$\{TOOL_LABELS\[tool\]\}"/);
  assert.match(read("public", "index.html"), /aria-label="Dunkles Design umschalten"/);
});

test("TX-10: ungültiger Link zeigt den Ausweg, die Seite hängt nie am Abruf", () => {
  assert.match(server, /require\("@emha\/stack-core\/customer-exit"\)/);
  assert.match(server, /createCustomerExit\(\{ app: "pass" \}\)/);
  assert.match(server, /customerExit\.warm\(\)/);
  assert.match(server, /exitHtml/);
  // fail-soft: ein Fehler beim Abruf des Bausteins darf die Seite nicht verhindern
  const handler = server.slice(server.indexOf('app.get("/s/:id"'));
  assert.match(handler.slice(0, 900), /try\s*\{[\s\S]*customerExit\.html\(\)[\s\S]*\}\s*catch/);
});

test("Titel öffentlicher Seiten nach Schema, Abrufwortlaut mit nächstem Schritt", () => {
  assert.match(server, /pageTitle\(invalid \? "Link nicht mehr gültig" : "Geheimnis", BRAND_NAME\)/);
  assert.match(server, /data-no-title/);
  assert.match(read("public", "reveal.js"), /Bitten Sie den Absender um einen neuen Link\./);
});
