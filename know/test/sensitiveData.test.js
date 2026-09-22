const test = require("node:test");
const assert = require("node:assert/strict");
const { scanText, maskText } = require("../public/sensitiveData");

test("scanText findet nichts in unauffälligem Text", () => {
  assert.deepEqual(scanText("Der Drucker meldet einen Papierstau im Fach 2."), []);
});

test("scanText erkennt ein Passwort-Muster (deutsch und englisch)", () => {
  const hits = scanText("Login: admin, Passwort: geheim123, danach pwd=xyz");
  const types = hits.map((h) => h.type);
  assert.ok(types.includes("Passwort"));
  assert.equal(hits.filter((h) => h.type === "Passwort").length, 2);
});

test("scanText erkennt eine IPv4-Adresse", () => {
  const hits = scanText("Der Router hängt an 192.168.1.1 im internen Netz.");
  assert.deepEqual(hits, [{ type: "IP-Adresse", match: "192.168.1.1" }]);
});

test("scanText erkennt ein API-Key-artiges langes Token", () => {
  const hits = scanText("Anthropic-Key: sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789");
  assert.ok(hits.some((h) => h.type === "Token/Schlüssel"));
});

test("scanText liefert leer für leeren/fehlenden Text", () => {
  assert.deepEqual(scanText(""), []);
  assert.deepEqual(scanText(undefined), []);
});

test("maskText ersetzt alle Treffer durch [MASKIERT] und lässt den Rest unverändert", () => {
  // Kurze Sätze statt eines Kommas direkt nach dem Passwortwert: \S+ ist bewusst gierig und würde
  // ein nachfolgendes Satzzeichen mit maskieren -- für eine Warnfunktion unkritisch, hier aber
  // bewusst vermieden, damit der Test die Ersetzung selbst prüft statt Regex-Feinheiten.
  const masked = maskText("Kunde X. IP 10.0.0.5 im Netz. Passwort: abc123 wurde gesetzt.");
  assert.equal(masked, "Kunde X. IP [MASKIERT] im Netz. [MASKIERT] wurde gesetzt.");
});

test("maskText an unauffälligem Text ist ein No-Op", () => {
  const text = "Ganz normaler Störungstext ohne irgendwas Sensibles.";
  assert.equal(maskText(text), text);
});
