const test = require("node:test");
const assert = require("node:assert/strict");
const render = require("../../lib/render");

test("escapeHtml neutralizes markup", () => {
  assert.equal(render.escapeHtml(`<script>alert(1)</script>`), "&lt;script&gt;alert(1)&lt;/script&gt;");
});

test("formatSize scales units", () => {
  assert.equal(render.formatSize(500), "500 B");
  assert.equal(render.formatSize(2048), "2.0 KB");
  assert.equal(render.formatSize(1.5 * 1024 * 1024), "1.5 MB");
});

test("formatRelativeExpiry reports expired vs. hours vs. days", () => {
  const now = 1_000_000_000_000;
  assert.equal(render.formatRelativeExpiry(now - 1, now), "abgelaufen");
  assert.equal(render.formatRelativeExpiry(now + 3 * 3600e3, now), "läuft in 3 Std. ab");
  assert.equal(render.formatRelativeExpiry(now + 3 * 24 * 3600e3, now), "läuft in 3 Tagen ab");
});

test("invalidPage renders a self-contained page with the given reason", () => {
  const html = render.invalidPage({ reason: "Testgrund" });
  assert.match(html, /<!doctype html>/);
  assert.match(html, /Testgrund/);
});

test("downloadPage lists every file and shows a ZIP link only for multiple files", () => {
  const entry = { token: "tok", title: "Meine Freigabe", message: "", expiresAt: Date.now() + 3600e3, senderName: "", brandingLogoUrl: null };
  const single = render.downloadPage({ entry, files: [{ id: "f1", filename: "a.pdf", size: 100, previewable: false }] });
  assert.match(single, /a\.pdf/);
  assert.doesNotMatch(single, /Alle als ZIP/);

  const multi = render.downloadPage({ entry, files: [{ id: "f1", filename: "a.pdf", size: 100, previewable: false }, { id: "f2", filename: "b.pdf", size: 200, previewable: false }] });
  assert.match(multi, /a\.pdf/);
  assert.match(multi, /b\.pdf/);
  assert.match(multi, /Alle als ZIP/);
});

test("passwordPage escapes the title and flags a wrong password", () => {
  const html = render.passwordPage({ entry: { title: `<b>x</b>`, brandingLogoUrl: null }, action: "/d/tok/unlock", wrongPassword: true });
  assert.doesNotMatch(html, /<b>x<\/b>/);
  assert.match(html, /Falsches Passwort/);
});

test("requestPage done view thanks the sender without the upload form", () => {
  const html = render.requestPage({ entry: { token: "tok", title: "Anfrage" }, done: true });
  assert.match(html, /Danke/);
  assert.doesNotMatch(html, /request-form/);
});

test("pages fall back to DEFAULT_BRAND_NAME (from BRAND_NAME/DOMAIN env, no hardcoded brand)", () => {
  const html = render.invalidPage({ reason: "Testgrund" });
  assert.match(html, new RegExp(`<title>Link nicht mehr gültig · ${render.DEFAULT_BRAND_NAME}</title>`));
  assert.match(html, new RegExp(`<footer class="public-foot">${render.DEFAULT_BRAND_NAME}</footer>`));
});

test("a caller-supplied brandName overrides the default everywhere it is shown", () => {
  const entry = { token: "tok", title: "Anfrage", message: "" };
  const html = render.requestPage({ entry, brandName: "Kundenstack" });
  assert.match(html, /<title>Anfrage · Kundenstack<\/title>/);
  assert.match(html, /<footer class="public-foot">Kundenstack<\/footer>/);
  assert.match(html, /Datei-Anfrage von Kundenstack/);
});

test("no page loads shared assets from an absolute emha.app URL", () => {
  const html = render.downloadPage({ entry: { token: "tok", title: "x", message: "", expiresAt: Date.now() + 3600e3, senderName: "", brandingLogoUrl: null }, files: [] });
  assert.doesNotMatch(html, /https:\/\/auth\.emha\.app/);
  assert.match(html, /href="\/shared\/tokens\.css"/);
  assert.match(html, /href="\/shared\/branding\/favicon\.svg"/);
});

test("Zeichenknöpfe der Dateizeilen haben ein 44-px-Ziel und einen Rand (Download-Seite)", () => {
  const entry = { token: "tok", title: "x", message: "", expiresAt: Date.now() + 3600e3, senderName: "", brandingLogoUrl: null };
  const html = render.downloadPage({ entry, files: [{ id: "f1", filename: "a.pdf", size: 100, previewable: true }] });
  // Größe und Rand kommen aus tokens.css (.btn-icon.is-touch / .is-outlined, geprüft in
  // scripts/test/nachzug-kleinteile.test.js); hier nur, dass beide Knöpfe die Klassen tragen.
  assert.match(html, /<a class="btn-icon is-outlined is-touch" href="\/d\/tok\/preview\/f1"[^>]*aria-label="Vorschau von a\.pdf"/);
  assert.match(html, /<a class="btn-icon is-outlined is-touch" href="\/d\/tok\/files\/f1"[^>]*aria-label="a\.pdf herunterladen"/);
  assert.doesNotMatch(html, /\.file-row-actions \.btn-icon\s*\{/, "keine app-eigene Kopie der Knopfgröße mehr");
});
