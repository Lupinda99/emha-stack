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
