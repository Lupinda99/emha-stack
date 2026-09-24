const test = require("node:test");
const assert = require("node:assert/strict");
const { headerUtf8, currentUser, isValidHttpsUrl } = require("../../lib/util");

// Node liefert Header-Bytes als latin1-String; Authentik schickt UTF-8. Ein Request-Double mit
// genau dem, was req.header() für einen UTF-8-Header liefern würde.
function fakeReq(headers) {
  const lower = {};
  for (const [k, v] of Object.entries(headers)) lower[k.toLowerCase()] = Buffer.from(v, "utf8").toString("latin1");
  return { header: (name) => lower[name.toLowerCase()] };
}

test("headerUtf8 decodes a latin1-delivered UTF-8 header (Umlaute)", () => {
  const req = fakeReq({ "X-Authentik-Name": "Moritz Häberle" });
  assert.equal(req.header("X-Authentik-Name"), "Moritz HÃ¤berle", "Vorbedingung: roh kommt Mojibake an");
  assert.equal(headerUtf8(req, "X-Authentik-Name"), "Moritz Häberle");
});

test("headerUtf8 returns empty string for a missing header", () => {
  assert.equal(headerUtf8(fakeReq({}), "X-Authentik-Name"), "");
});

test("currentUser prefers email, falls back to username, then 'unbekannt'", () => {
  assert.equal(currentUser(fakeReq({ "X-Authentik-Email": "jörg@example.test", "X-Authentik-Username": "joerg" })), "jörg@example.test");
  assert.equal(currentUser(fakeReq({ "X-Authentik-Username": "jürgen" })), "jürgen");
  assert.equal(currentUser(fakeReq({})), "unbekannt");
});

// OG-Vorschaubilder (Ausbau 2026-09-24 Paket H) müssen https sein — anders als die normale
// Ziel-URL-Prüfung, die auch http erlaubt.
test("isValidHttpsUrl accepts only https, rejects http/javascript/malformed", () => {
  assert.equal(isValidHttpsUrl("https://example.test/bild.png"), true);
  assert.equal(isValidHttpsUrl("http://example.test/bild.png"), false);
  assert.equal(isValidHttpsUrl("javascript:alert(1)"), false);
  assert.equal(isValidHttpsUrl("not a url"), false);
  assert.equal(isValidHttpsUrl(""), false);
  assert.equal(isValidHttpsUrl("https://" + "x".repeat(2050) + ".test"), false, "zu lang");
});
