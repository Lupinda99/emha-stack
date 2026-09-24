const { test } = require("node:test");
const assert = require("node:assert/strict");
const { applyDictionary } = require("../lib/pronunciation");

test("ersetzt ein ganzes Wort case-insensitiv (Standardfall)", () => {
  const out = applyDictionary("Willkommen bei emha, wir sind für Sie da.", [
    { word: "emha", replacement: "Emm-Ha", caseSensitive: false },
  ]);
  assert.equal(out, "Willkommen bei Emm-Ha, wir sind für Sie da.");
});

test("case-insensitiv trifft unabhängig von der Schreibweise im Text", () => {
  const out = applyDictionary("EMHA und Emha und emha", [{ word: "emha", replacement: "X", caseSensitive: false }]);
  assert.equal(out, "X und X und X");
});

test("caseSensitive:true ersetzt nur die exakte Schreibweise", () => {
  const out = applyDictionary("GmbH und gmbh", [{ word: "GmbH", replacement: "G m b H", caseSensitive: true }]);
  assert.equal(out, "G m b H und gmbh");
});

test("Wortgrenzen: trifft nicht mitten in einem längeren Wort", () => {
  const out = applyDictionary("Die Emhalle steht neben emha.", [{ word: "emha", replacement: "Emm-Ha", caseSensitive: false }]);
  assert.equal(out, "Die Emhalle steht neben Emm-Ha.");
});

test("Wortgrenzen funktionieren auch bei Wörtern mit Umlauten/ß (kein \\b-Riss)", () => {
  const out = applyDictionary("Wir sind ein Störungsdienst für Würmer.", [
    { word: "Würmer", replacement: "Wuermer", caseSensitive: false },
  ]);
  assert.equal(out, "Wir sind ein Störungsdienst für Wuermer.");
  // Gegenprobe: "Störungsdienst" enthält kein eigenständiges Wortgrenzen-Wort "Störung" laut
  // Wörterbuch hier, aber ein Teilwort-Treffer innerhalb eines längeren Umlaut-Worts darf nicht
  // vorkommen.
  const out2 = applyDictionary("Störungsdienst und Störung.", [{ word: "Störung", replacement: "X", caseSensitive: false }]);
  assert.equal(out2, "Störungsdienst und X.");
});

test("mehrere Einträge gleichzeitig, längeres Wort hat Vorrang vor einem enthaltenen kürzeren", () => {
  const out = applyDictionary("Support-Team und Support", [
    { word: "Support", replacement: "Ssapport", caseSensitive: false },
    { word: "Support-Team", replacement: "Ssapport-Teem", caseSensitive: false },
  ]);
  assert.equal(out, "Ssapport-Teem und Ssapport");
});

test("Sonderzeichen im Wort werden literal behandelt (kein Regex-Fehler)", () => {
  const out = applyDictionary("Preis: 3.5x schneller.", [{ word: "3.5x", replacement: "dreieinhalbfach", caseSensitive: false }]);
  assert.equal(out, "Preis: dreieinhalbfach schneller.");
});

test("kein Eintrag oder leerer Text -> Text unverändert", () => {
  assert.equal(applyDictionary("Text ohne Treffer", []), "Text ohne Treffer");
  assert.equal(applyDictionary("", [{ word: "a", replacement: "b" }]), "");
  assert.equal(applyDictionary(null, [{ word: "a", replacement: "b" }]), "");
});

test("Eintrag ohne Treffer im Text ändert nichts", () => {
  assert.equal(applyDictionary("Guten Tag", [{ word: "emha", replacement: "Emm-Ha", caseSensitive: false }]), "Guten Tag");
});
