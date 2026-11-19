// Paket P13 on-offboarding: Der Exportvertrag customers/client/customer-export-kit.js liegt
// BYTE-IDENTISCH in jeder App, die GET /api/internal/export?customer= anbietet. Driftet eine Kopie,
// verstehen Kundenstamm und App den Umschlag verschieden — dieser Wächter bricht dann die CI.
// Zusätzlich: jede dieser Apps registriert die Route wirklich, und der Kundenstamm fragt genau
// diese Apps ab (EXPORT_APPS in customers/lib/export-package.js).
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..", "..");
const EXPORT_APPS = ["doku", "emergency", "know", "runbooks", "share", "status", "tickets"];
const canonical = fs.readFileSync(path.join(root, "customers", "client", "customer-export-kit.js"));

test("jede Export-App hält eine byte-identische Kopie, keine andere App", () => {
  const withCopy = fs.readdirSync(root).filter((d) => fs.existsSync(path.join(root, d, "lib", "customer-export-kit.js"))).sort();
  assert.deepEqual(withCopy, EXPORT_APPS);
  for (const app of EXPORT_APPS) {
    const copy = fs.readFileSync(path.join(root, app, "lib", "customer-export-kit.js"));
    assert.ok(copy.equals(canonical), `${app}/lib/customer-export-kit.js weicht von customers/client/ ab — neu kopieren`);
  }
});

test("jede Export-App registriert GET /api/internal/export", () => {
  for (const app of EXPORT_APPS) {
    const dir = path.join(root, app);
    // routes/: doku hängt die internen Routen seit Welle 3 (M7) aus routes/internal.js ein.
    const subdirs = ["lib", "routes"].filter((d) => fs.existsSync(path.join(dir, d)));
    const sources = [path.join(dir, "server.js"), ...subdirs.flatMap((d) => fs.readdirSync(path.join(dir, d)).map((f) => path.join(dir, d, f)))]
      .filter((f) => f.endsWith(".js") && fs.existsSync(f));
    const found = sources.some((f) => /["'`]\/api\/internal\/export["'`]/.test(fs.readFileSync(f, "utf8")));
    assert.ok(found, `${app}: keine Route /api/internal/export gefunden`);
  }
});

test("der Kundenstamm fragt genau diese Apps ab", () => {
  const { EXPORT_APPS: asked } = require(path.join(root, "customers", "lib", "export-package.js"));
  assert.deepEqual([...asked.map((a) => a.slug)].sort(), EXPORT_APPS);
});
