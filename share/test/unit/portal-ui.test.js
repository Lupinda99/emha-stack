// P9 portal-eins: Oberfläche des Dateiversands -- Schalter beim Anlegen, Kennzeichnung in der Liste,
// Umschalten in der Detailansicht, Protokollwörter für Portal-Ereignisse.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const js = fs.readFileSync(path.join(__dirname, "..", "..", "public", "app.js"), "utf8");

test("Anlegen: zentraler Schalter „Im Kundenportal anzeigen“ nur bei „Datei(en) senden“", () => {
  assert.match(js, /<label class="switch-line"><input type="checkbox" role="switch" id="opt-portal"> Im Kundenportal anzeigen für den gewählten Kunden<\/label>/);
  assert.match(js, /portalVisible = document\.getElementById\("opt-portal"\)\?\.checked/);
  const panel = js.slice(js.indexOf("function renderCreatePanel"), js.indexOf("function renderList"));
  assert.match(panel, /isSend\s*\?\s*`<label class="switch-line"><input type="checkbox" role="switch" id="opt-portal">/);
});

test("Liste/Detail: Kennzeichnung mit Zeichen und Wort, Umschalten mit Rückfrage, Eingang ohne Link", () => {
  assert.match(js, /✓ Im Kundenportal/);
  assert.match(js, /Eingang Kundenportal/);
  assert.match(js, /data-portal-toggle="\$\{s\.id\}"/);
  assert.match(js, /body: JSON\.stringify\(\{ portalVisible: !s\.portalVisible \}\)/);
  assert.match(js, /s\.portalInbox\s*\?\s*`<p class="muted">Eingang aus dem Kundenportal/);
  assert.match(js, /"portal-download": "Im Kundenportal heruntergeladen"/);
  assert.match(js, /"portal-upload": "Über das Kundenportal eingegangen"/);
});
