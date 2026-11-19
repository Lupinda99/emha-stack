"use strict";
// Objektreferenzen (Paket objektref, 2026-10-01): packages/stack-core/object-ref.js ist die
// Server-Fassung (seit M1, 2026-11-19, @emha/stack-core statt einer Kopie je App); jede App, die
// `GET /api/internal/related` beantwortet, lädt sie von dort, der Browser die byteidentische Fassung
// unter shared/ (window.stackObjectRef). Liegt hier im Repo-Test, weil die App-Tests in ihrem
// Container nur die eigene App sehen (no-cross-app-reads.test.js).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { appsUsing, copiesOf } = require("./lib/stack-core");

const ROOT = path.join(__dirname, "..", "..");
const CANONICAL = path.join(ROOT, "packages", "stack-core", "object-ref.js");
// Module mit der Fähigkeit `related` (customers/lib/console/modules.js) — jede lädt die Bibliothek.
const RELATED_APPS = ["doku", "tickets", "know", "runbooks", "share", "status", "emergency"];
const COPIES = ["shared/object-ref.js"];

test("object-ref.js: die Browser-Fassung ist byteweise identisch, sonst gibt es keine Kopie", () => {
  assert.deepEqual(copiesOf("object-ref.js"), COPIES, "Server-Kopie gefunden — @emha/stack-core/object-ref benutzen");

  const bytes = fs.readFileSync(CANONICAL);
  const bad = [];
  for (const rel of COPIES) {
    const file = path.join(ROOT, rel);
    if (!fs.existsSync(file)) bad.push(`${rel} fehlt`);
    else if (!bytes.equals(fs.readFileSync(file))) bad.push(`${rel} weicht ab`);
  }
  assert.deepEqual(bad, [], "packages/stack-core/object-ref.js nach shared/ kopieren:\n" + bad.join("\n"));
});

test("Jedes Modul mit der Fähigkeit related lädt die Bibliothek (und umgekehrt, außer dem Kundenstamm)", () => {
  const { MODULES } = require(path.join(ROOT, "customers", "lib", "console", "modules.js"));
  const withRelated = MODULES.filter((m) => m.capabilities.includes("related")).map((m) => m.slug).sort();
  const users = appsUsing("object-ref").filter((a) => a !== "customers");
  assert.deepEqual(withRelated, users);
  assert.deepEqual(users, [...RELATED_APPS].sort());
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
