"use strict";
// Endkundenseiten siezen (TX-03 Nachzug): friendlyFetchError (shared/dialog.js) nimmt die Sie-Fassung, sobald
// <html data-formal> gesetzt ist. Hier wird gesichert, dass jede Endkundenseite das Attribut trägt und keine App die
// gemeinsamen Texte mehr zur Laufzeit überschreibt (früher portal/public/header.js).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..", "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const htmlTag = (src) => (src.match(/<html\b[^>]*>/) || [""])[0];

const PAGES = [
  ...fs.readdirSync(path.join(ROOT, "portal", "public")).filter((f) => f.endsWith(".html")).map((f) => `portal/public/${f}`),
  "tickets/public/form.html",
  "tickets/public/status.html",
  "status/public/public.html",
  "share/lib/render.js", // öffentliche Download-/Upload-Seiten (pageShell)
  "pass/server.js", // Empfängerseite eines Geheimnisses
];

test("Endkundenseiten tragen <html data-formal> (Sie-Fassung der Fehlertexte)", () => {
  assert.ok(PAGES.length > 10);
  for (const p of PAGES) {
    const src = read(p);
    // Seiten aus dem gemeinsamen Gerüst (@emha/stack-core/public-page, WZ-14) erben <html> von dort: dann muss das
    // Gerüst das Attribut tragen, und die Seite darf kein eigenes <html> mehr bauen.
    const viaPublicPage = /require\(["']@emha\/stack-core\/public-page["']\)/.test(src) && /\bpublicPageHtml\(/.test(src) && !/<html\b/.test(src);
    const tag = viaPublicPage ? htmlTag(read("packages/stack-core/public-page.js")) : htmlTag(src);
    assert.match(tag, /\sdata-formal\b/, `${p}: <html> ohne data-formal`);
  }
});

test("Keine App überschreibt die gemeinsamen Fehlertexte zur Laufzeit", () => {
  const offenders = [];
  for (const app of fs.readdirSync(ROOT)) {
    const dir = path.join(ROOT, app, "public");
    if (app === "shared" || app === "node_modules" || !fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith(".js")) continue;
      if (/Object\.assign\([^)]*friendlyFetchError\.TEXT\b|friendlyFetchError\.TEXT(\.\w+|\[[^\]]+\])?\s*=[^=]/.test(fs.readFileSync(path.join(dir, f), "utf8"))) offenders.push(`${app}/public/${f}`);
    }
  }
  assert.deepEqual(offenders, []);
});
