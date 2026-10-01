"use strict";
// Objektreferenzen (Paket objektref, 2026-10-01): customers/client/object-ref.js ist kanonisch, jede
// App, die `GET /api/internal/related` beantwortet, hält eine BYTE-IDENTISCHE Kopie unter lib/,
// der Browser die Fassung unter shared/ (window.stackObjectRef). Liegt hier im Repo-Test, weil die
// App-Tests in ihrem Container nur die eigene App sehen (no-cross-app-reads.test.js).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..", "..");
const CANONICAL = path.join(ROOT, "customers", "client", "object-ref.js");
// Module mit der Fähigkeit `related` (customers/lib/console/modules.js) — jede braucht die Kopie.
const COPIES = ["doku", "tickets", "know", "runbooks", "share", "status", "emergency"].map((app) => `${app}/lib/object-ref.js`);
COPIES.push("shared/object-ref.js");

test("object-ref.js: alle Kopien sind byteweise identisch mit customers/client/", () => {
  const bytes = fs.readFileSync(CANONICAL);
  const bad = [];
  for (const rel of COPIES) {
    const file = path.join(ROOT, rel);
    if (!fs.existsSync(file)) bad.push(`${rel} fehlt`);
    else if (!bytes.equals(fs.readFileSync(file))) bad.push(`${rel} weicht ab`);
  }
  assert.deepEqual(bad, [], "Datei aus customers/client/object-ref.js erneut kopieren:\n" + bad.join("\n"));
});

test("Jedes Modul mit der Fähigkeit related hat eine Kopie (und umgekehrt)", () => {
  const { MODULES } = require(path.join(ROOT, "customers", "lib", "console", "modules.js"));
  const withRelated = MODULES.filter((m) => m.capabilities.includes("related")).map((m) => m.slug).sort();
  const copied = COPIES.filter((c) => !c.startsWith("shared/")).map((c) => c.split("/")[0]).sort();
  assert.deepEqual(withRelated, copied);
});

test("Die Browser-Fassung wird von jeder App mit Chip geladen, vor related-chip.js", () => {
  for (const app of ["doku", "tickets", "know", "labels"]) {
    const html = fs.readFileSync(path.join(ROOT, app, "public", "index.html"), "utf8");
    const a = html.indexOf('src="/shared/object-ref.js"');
    const b = html.indexOf('src="/shared/related-chip.js"');
    assert.ok(a > 0, `${app}: /shared/object-ref.js fehlt`);
    assert.ok(b > a, `${app}: /shared/related-chip.js fehlt oder steht vor object-ref.js`);
    assert.ok(b < html.indexOf('src="/shared/dialog.js"'), `${app}: Chip-Skripte gehören vor dialog.js (Kopf-Reihenfolge)`);
  }
});

test("Im Kundenportal und in customers gibt es keinen Chip (Spec P4, Punkte 4 und 5)", () => {
  for (const app of ["portal", "customers"]) {
    const dir = path.join(ROOT, app, "public");
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir).filter((n) => /\.(html|js)$/.test(n))) {
      const src = fs.readFileSync(path.join(dir, f), "utf8");
      assert.doesNotMatch(src, /related-chip/, `${app}/public/${f} bindet den Chip ein`);
    }
  }
});
