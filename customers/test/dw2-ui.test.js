// Design-Welle 2 (customers): gemeinsame Bausteine statt eigener Kopien. Prüft den Quelltext der Oberfläche.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = (f) => fs.readFileSync(path.join(__dirname, "..", "public", f), "utf8");
const FILES = ["app.js", "akte.js", "groups.js", "lifecycle.js", "fristen.js"];

test("keine eigenen Dialog- und Formularfehler-Kopien mehr (AX-06, AX-05)", () => {
  for (const f of FILES) {
    const js = read(f);
    assert.doesNotMatch(js, /function (openDialog|confirmDialog|showFormError)\b/, `${f}: lokale Kopie`);
    assert.doesNotMatch(js, /\b(openDialog|confirmDialog|showFormError)\(/, `${f}: Aufruf der alten Kopie`);
    assert.doesNotMatch(js, /role="dialog"/, `${f}: eigenes role=dialog`);
  }
  assert.match(read("app.js"), /stackDialog\.open\(/);
  assert.match(read("app.js"), /stackDialog\.fieldError\(/);
});

test("Kopf lädt icons.js direkt vor dialog.js (SY-09)", () => {
  const html = read("index.html");
  const i = html.indexOf("/shared/icons.js");
  assert.ok(i > 0, "icons.js fehlt");
  assert.ok(i < html.indexOf("/shared/dialog.js"), "icons.js muss vor dialog.js stehen");
  assert.doesNotMatch(html, /stroke-width="(?!1\.5")/, "Strich 1.5");
});

test("api() und Hochladen laufen über friendlyFetchError (TX-03)", () => {
  const app = read("app.js");
  assert.match(app, /friendlyFetchError\.httpError\(res, data\)/);
  assert.match(app, /throw new Error\(friendlyFetchError\(e\)\)/);
  assert.doesNotMatch(app + read("akte.js"), /`Fehler \(\$\{res\.status\}\)`/);
});

test("CSV-Importe haben eine Ablage statt des rohen Dateifelds (TK-07)", () => {
  const app = read("app.js") + read("akte.js");
  assert.doesNotMatch(app, /<input id="(im|ci)-file" type="file"/);
  assert.match(app, /csvDropHtml\("im-file"\)/);
  assert.match(app, /csvDropHtml\("ci-file"\)/);
  assert.match(read("app.js"), /class="drop-zone drop-zone-sm" data-csv-drop/);
});

test("Zustände nutzen die Leiter .st-* (SY-04)", () => {
  const all = FILES.map(read).join("\n") + read("styles.css");
  assert.doesNotMatch(all, /badge-(ok|warn|danger)|status-(ok|warn|fail|unknown)|is-(critical|warning)\b/);
  assert.match(read("app.js"), /TONE_STATE = \{ danger: "st-crit"/);
});

test("Review-Nachzug: Import-Aktionszeile ist Flex, Diff-Werte in Textfarbe, Druck lässt Diffs stehen, Dateifeld wird markiert", () => {
  const css = read("styles.css");
  assert.match(css, /\.actions-start \{ display: flex; flex-wrap: wrap;[^}]*gap: var\(--space-2\)/);
  assert.match(css, /\.change-diff \.diff-table td \{ color: var\(--text\); \}/);
  assert.match(css, /\.fold:not\(\[open\]\):not\(\.change-diff\) \{ display: none; \}/);
  assert.match(read("app.js"), /fieldError\(form, "Bitte eine CSV-Datei wählen\.", "im-file"\)/);
  assert.match(read("app.js"), /fieldError\(form, "Die Datei ist größer als 2 MB\.", "im-file"\)/);
  assert.match(read("akte.js"), /fieldError\(form, "Bitte eine CSV-Datei wählen\.", "ci-file"\)/);
  assert.match(read("akte.js"), /fieldError\(form, "Die Datei ist größer als 2 MB\.", "ci-file"\)/);
});
