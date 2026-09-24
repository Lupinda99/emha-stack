// parseLinkExtras() ist der ablehnende Validierungsschritt vor dem Persistieren (Bauregel 16) für
// die neuen Link-Felder aus Paket H — hier ohne Datenbank/Express testbar, weil sie reine Werte
// entgegennimmt und { value } oder { error } zurückgibt.
const test = require("node:test");
const assert = require("node:assert/strict");
const { parseLinkExtras, decorate } = require("../../routes/carriers");
const { verifyPassword } = require("../../lib/link-security");

test("parseLinkExtras: leerer Body (POST) liefert lauter neutrale Vorgaben", () => {
  const { value, error } = parseLinkExtras({}, {});
  assert.equal(error, undefined);
  assert.equal(value.password_hash, null);
  assert.equal(value.click_limit, null);
  assert.equal(value.og_title, null);
  assert.equal(value.rules.length, 0);
  assert.equal(value.weekly_report, false);
});

test("parseLinkExtras: Passwort wird gehasht, nie im Klartext im Rückgabewert", () => {
  const { value } = parseLinkExtras({ password: "hunter2!" }, {});
  assert.notEqual(value.password_hash, "hunter2!");
  assert.equal(verifyPassword("hunter2!", value.password_hash), true);
});

test("parseLinkExtras: zu kurzes/langes Passwort lehnt ab", () => {
  assert.match(parseLinkExtras({ password: "abc" }, {}).error, /4–200 Zeichen/);
  assert.match(parseLinkExtras({ password: "x".repeat(201) }, {}).error, /4–200 Zeichen/);
});

test("parseLinkExtras: click_limit muss eine positive Zahl sein, leer/null löscht es wieder", () => {
  assert.equal(parseLinkExtras({ click_limit: 5 }, {}).value.click_limit, 5);
  assert.match(parseLinkExtras({ click_limit: 0 }, {}).error, /positive Zahl/);
  assert.match(parseLinkExtras({ click_limit: "abc" }, {}).error, /positive Zahl/);
  assert.equal(parseLinkExtras({ click_limit: "" }, { click_limit: 5 }).value.click_limit, null);
  assert.equal(parseLinkExtras({ click_limit: null }, { click_limit: 5 }).value.click_limit, null);
});

test("parseLinkExtras: og_image_url muss https sein", () => {
  assert.equal(parseLinkExtras({ og_image_url: "https://example.test/b.png" }, {}).value.og_image_url, "https://example.test/b.png");
  assert.match(parseLinkExtras({ og_image_url: "http://example.test/b.png" }, {}).error, /https/);
  assert.match(parseLinkExtras({ og_image_url: "javascript:alert(1)" }, {}).error, /https/);
});

test("parseLinkExtras: ungueltige Weiterleitungsregel lehnt den ganzen Aufruf ab", () => {
  assert.match(parseLinkExtras({ rules: [{ device: "mobile", target_url: "not-a-url" }] }, {}).error, /Ziel-URL/);
});

test("parseLinkExtras (PATCH): undefined-Felder behalten den alten Wert, explizites Feld überschreibt", () => {
  const old = { password_hash: "scrypt:aa:bb", click_limit: 3, og_title: "Alt", og_description: null, og_image_url: null, rules: [{ device: "mobile", country: null, target_url: "https://example.test/m" }], weekly_report: true };
  const { value } = parseLinkExtras({ og_title: "Neu" }, old);
  assert.equal(value.password_hash, old.password_hash, "Passwort unveraendert, wenn nicht mitgeschickt");
  assert.equal(value.click_limit, 3);
  assert.equal(value.og_title, "Neu");
  assert.deepEqual(value.rules, old.rules);
  assert.equal(value.weekly_report, true);
});

test("parseLinkExtras (PATCH): password: '' entfernt den Passwortschutz explizit", () => {
  const old = { password_hash: "scrypt:aa:bb" };
  const { value } = parseLinkExtras({ password: "" }, old);
  assert.equal(value.password_hash, null);
});

test("decorate('link', …): gibt nie password_hash zurück, nur password_set", () => {
  const row = { id: 1, short_code: "abc123", target_url: "https://example.test", password_hash: "scrypt:aa:bb" };
  const out = decorate("link", row);
  assert.equal(out.password_hash, undefined);
  assert.equal(out.password_set, true);
  assert.equal(out.short_url.endsWith("/abc123"), true);
});

test("decorate('link', …): kein Passwort gesetzt -> password_set false", () => {
  const out = decorate("link", { id: 1, short_code: "x", target_url: "https://example.test", password_hash: null });
  assert.equal(out.password_set, false);
});
