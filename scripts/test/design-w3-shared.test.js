"use strict";
// Design-Welle 3, Paket shared: Prüfungen für Regeln und Bausteine, die sich ohne Browser belegen lassen.
// Die Begründungen stehen in docs/ui-playbook.md und im Katalog shared/design.html.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = (...p) => fs.readFileSync(path.join(__dirname, "..", "..", ...p), "utf8");
const playbook = read("docs", "ui-playbook.md");
const katalog = read("shared", "design.html");

// --- Punkt 13: Glossar (TX-02 Status-Verben, TX-11 Apps, TX-12 Papierkorb) ------------------------------------------
test("Glossar: Status-Verben, „Apps“ und Papierkorb-Wörter stehen im Playbook (1c) und im Katalog (#begriffe)", () => {
  const glossar = playbook.slice(playbook.indexOf("## 1c. Glossar"), playbook.indexOf("## 2. "));
  assert.match(glossar, /\| \*\*Lösen\*\* → Status \*\*Gelöst\*\*/);
  assert.match(glossar, /\| \*\*Schließen\*\* → Status \*\*Geschlossen\*\* \| Abschließen \|/);
  assert.match(glossar, /\| \*\*App\*\* \/ \*\*Apps\*\*[^|]*\| Modul, Module, Werkzeuge/);
  assert.match(glossar, /\*\*in den Papierkorb gelegt\*\* · \*\*wiederhergestellt\*\* · \*\*endgültig gelöscht\*\*/);
  assert.match(glossar, /„Abschließen“\n?\s*entfällt/);

  const begriffe = katalog.slice(katalog.indexOf('<section id="begriffe">'));
  for (const row of ["<td>Lösen → Gelöst</td><td>Abschließen</td>", "<td>Schließen → Geschlossen</td><td>Abschließen</td>", "in den Papierkorb gelegt · wiederhergestellt · endgültig gelöscht"]) {
    assert.ok(begriffe.includes(row), `Katalog #begriffe: ${row}`);
  }
  assert.match(begriffe, /<td>App, Apps[^<]*<\/td><td>Modul, Module, Werkzeuge/);
});

// --- Punkt 1: eine Titelgröße für App-Ansichten (ID-02) --------------------------------------------------------------
const tokens = read("shared", "tokens.css");
const rule = (sel) => {
  const re = new RegExp("(?:^|\\n)" + sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + " \\{([^}]*)\\}");
  const m = tokens.match(re);
  assert.ok(m, `Regel ${sel} fehlt`);
  return m[1];
};
test("Titel: .view-header h1 = --fs-xl ohne clamp/Sonder-Laufweite, nur .is-home --fs-2xl, page-head bleibt --fs-lg", () => {
  const h1 = rule(".view-header h1");
  assert.match(h1, /font-size: var\(--fs-xl\);/);
  assert.doesNotMatch(h1, /clamp\(|letter-spacing/);
  assert.match(rule(".view-header.is-home h1"), /font-size: var\(--fs-2xl\);/);
  assert.match(tokens, /\.view-header\.page-head h1 \{[^}]*font-size: var\(--fs-lg\)/);
  // keine App setzt die Titelgröße selbst
  const root = path.join(__dirname, "..", "..");
  const hits = [];
  for (const app of fs.readdirSync(root)) {
    const dir = path.join(root, app, "public");
    if (app === "shared" || !fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".css"))) {
      if (/\.view-header[^{,]*\bh1\b[^{]*\{[^}]*font-size/.test(fs.readFileSync(path.join(dir, f), "utf8"))) hits.push(`${app}/public/${f}`);
    }
  }
  assert.deepEqual(hits, []);
  assert.ok(katalog.includes('id="titelgroesse"') && katalog.includes(".view-header.is-home h1"), "Katalog #titelgroesse");
  assert.match(playbook, /\*\*Titelgröße\*\* \(seit Welle 3, ID-02\)/);
});
