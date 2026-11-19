// Paket P13 on-offboarding: Der Exportvertrag customer-export-kit.js liegt seit M1 (2026-11-19)
// einmal in packages/stack-core; jede App, die GET /api/internal/export?customer= anbietet, lädt ihn
// von dort (@emha/stack-core/customer-export-kit), der Kundenstamm ebenso. Früher hielt jede App eine
// byteidentische Kopie — eine Kopie darf es nicht mehr geben, sonst können Kundenstamm und App den
// Umschlag wieder verschieden verstehen.
// Zusätzlich: jede dieser Apps registriert die Route wirklich, und der Kundenstamm fragt genau
// diese Apps ab (EXPORT_APPS in customers/lib/export-package.js).
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { appsUsing, copiesOf } = require("./lib/stack-core");

const root = path.join(__dirname, "..", "..");
const EXPORT_APPS = ["doku", "emergency", "know", "runbooks", "share", "status", "tickets"];

test("jede Export-App lädt den Exportvertrag aus @emha/stack-core, außer dem Kundenstamm keine andere", () => {
  const users = appsUsing("customer-export-kit");
  assert.ok(users.includes("customers"), "customers lädt den Exportvertrag nicht");
  assert.deepEqual(users.filter((a) => a !== "customers"), EXPORT_APPS);
  assert.deepEqual(copiesOf("customer-export-kit.js"), [], "Kopie gefunden — @emha/stack-core/customer-export-kit benutzen");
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
