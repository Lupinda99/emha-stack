"use strict";
// Aktionskatalog je App (Paket P5): jede App liefert lib/assistant-catalog.js mit { APP, ACTIONS }
// und die Route GET /api/internal/assistant-catalog. Hier (Repo-Wurzel, ganzes Repo sichtbar)
// wird jede Datei gegen das EINE Schema der Bibliothek customers/client/assistant-handoff.js
// geprüft — ein kaputter Eintrag würde sonst erst in der Console auffallen (und dort lautlos
// herausgefiltert werden).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..", "..");
const H = require(path.join(ROOT, "packages", "stack-core", "assistant-handoff.js"));
const PERMS = require(path.join(ROOT, "packages", "stack-core", "stack-perms.js"));

// Alle Apps mit Katalog. `fanout`: erreicht customers die Route? pass kennt kein Fan-out-Geheimnis
// (bewusst isoliert) — dort steht die Route nur hinter der eigenen App-Sperre.
const APPS = ["doku", "tickets", "know", "labels", "runbooks", "share", "status", "pass", "customers"];
const SECRET_LIKE = /(pass|passwort|secret|token|key|credential|geheim|schluessel)/i;

for (const app of APPS) {
  const file = path.join(ROOT, app, "lib", "assistant-catalog.js");

  test(`${app}: lib/assistant-catalog.js liefert { APP, ACTIONS } nach Schema`, () => {
    assert.ok(fs.existsSync(file), `${app}/lib/assistant-catalog.js fehlt`);
    const mod = require(file);
    assert.equal(mod.APP, app, "APP muss dem Verzeichnisnamen entsprechen");
    assert.ok(H.APP_SLUGS.includes(app), "App-Slug nicht in APP_SLUGS der Bibliothek");
    assert.ok(Array.isArray(mod.ACTIONS) && mod.ACTIONS.length > 0, "ACTIONS leer");
    assert.ok(mod.ACTIONS.length <= H.MAX_ACTIONS_PER_APP, "zu viele Aktionen");
    const names = new Set();
    for (const a of mod.ACTIONS) {
      const v = H.validateAction(a);
      assert.equal(v.ok, true, `${app}.${a && a.name}: ungültig (${v.error})`);
      assert.deepEqual(a, v.value, `${app}.${a.name}: Eintrag enthält Felder oder Schreibweisen, die das Schema verwirft/ändert`);
      assert.ok(!names.has(a.name), `${app}.${a.name}: doppelter Name`);
      names.add(a.name);
    }
  });

  test(`${app}: Rechte-Schlüssel stehen im Katalog der Rechte und gehören zur App; keine Geheimnis-Felder`, () => {
    const mod = require(file);
    for (const a of mod.ACTIONS) {
      if (a.permission !== null) {
        assert.ok(PERMS.ALL_KEYS.includes(a.permission), `${app}.${a.name}: Recht ${a.permission} gibt es nicht`);
        assert.ok(a.permission.startsWith(`${app}.`), `${app}.${a.name}: Recht ${a.permission} gehört zu einer anderen App`);
      }
      for (const p of Object.keys(a.params)) assert.doesNotMatch(p, SECRET_LIKE, `${app}.${a.name}: Parameter ${p} sieht nach Geheimnis aus`);
    }
  });

  test(`${app}: server.js hängt GET /api/internal/assistant-catalog ein`, () => {
    // customers hängt seine Route als Teil der Console-API ein (liefert den eigenen Katalog lokal).
    // doku: die internen Routen stehen seit Welle 3 (M7) in routes/internal.js (an derselben Stelle eingehängt).
    const serverFile = app === "customers" ? "console-api.js" : app === "doku" ? "routes/internal.js" : "server.js";
    const src = fs.readFileSync(path.join(ROOT, app, serverFile), "utf8");
    if (app === "customers") {
      // assert.ok statt assert.match: bei einem Fehlschlag gäbe match den ganzen Quelltext aus.
      assert.ok(/\/assistant-catalog/.test(src), "console-api.js führt die Route /assistant-catalog nicht");
      return;
    }
    assert.ok(/["'`]\/api\/internal\/assistant-catalog["'`]/.test(src), `${app}/server.js hat die Route nicht`);
    assert.ok(/require\(["']\.\.?\/lib\/assistant-catalog["']\)/.test(src), `${app}/${serverFile} bindet lib/assistant-catalog nicht ein`);
  });
}

test("Namen sind über alle Apps eindeutig lesbar: app.aktion ergibt jeweils genau einen Eintrag", () => {
  const keys = [];
  for (const app of APPS) for (const a of require(path.join(ROOT, app, "lib", "assistant-catalog.js")).ACTIONS) keys.push(H.actionKey(app, a.name));
  assert.equal(new Set(keys).size, keys.length);
  for (const k of keys) assert.equal(H.isHandoffKey(k), true, k);
});

test("Der Sammelkatalog aller Apps passt in den Prompt-Abschnitt (kein Ausreißer in der Länge)", () => {
  const entries = APPS.map((app) => ({ app, actions: require(path.join(ROOT, app, "lib", "assistant-catalog.js")).ACTIONS }));
  const text = H.promptSection(H.sanitizeCatalog(entries));
  assert.ok(text.length > 200);
  assert.ok(text.length < 6000, `Prompt-Abschnitt ${text.length} Zeichen — zu lang für jede Anfrage`);
});
