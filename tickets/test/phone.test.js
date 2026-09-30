// Rufnummern-Normalisierung und Abgleich (lib/phone.js) — deutsche Schreibweisen, Durchwahlen,
// gekürzte Ziffern von 3CX.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { normalizePhone, matchNumber, telHref } = require("../lib/phone");

const E = (raw) => normalizePhone(raw).e164;

test("Deutsche Schreibweisen ergeben dieselbe E.164-Nummer", () => {
  const same = [
    "0731 1234561", "0731/1234561", "0731-1234561", "(0731) 1234561", "07311234561",
    "+49 731 1234561", "+49731 1234561", "+497311234561", "0049 731 1234561", "004973 11234561",
    "+49 (0) 731 1234561", "0049 (0)731 1234561", "tel:+497311234561", "tel:0731 1234561",
    " 0731  1234561 ", "+49-731-1234561", "+49.731.1234561", "+490731 1234561",
  ];
  for (const raw of same) assert.equal(E(raw), "+497311234561", raw);
});

test("Mobilnummern und andere Ortsnetze", () => {
  assert.equal(E("0170 1234561"), "+491701234561");
  assert.equal(E("0151/12345678"), "+4915112345678");
  assert.equal(E("030 12345678"), "+493012345678");
  assert.equal(E("089 123456"), "+4989123456");
});

test("Auslandsnummern bleiben unverändert (nur führende Nullen/Formatierung weg)", () => {
  assert.equal(E("+43 1 5127373"), "+4315127373");
  assert.equal(E("0043 1 5127373"), "+4315127373");
  assert.equal(E("+41 44 668 18 00"), "+41446681800");
  assert.equal(E("+1 (415) 555-2671"), "+14155552671");
});

test("Durchwahl: mit Bindestrich zusammengezogen, mit ausdrücklichem Zusatz angehängt", () => {
  assert.equal(E("0731 1234-561"), "+497311234561");
  assert.equal(E("0731 12345 Durchwahl 61"), "+497311234561");
  assert.equal(E("0731 12345 DW 61"), "+497311234561");
  assert.equal(E("+49 731 12345 ext. 61"), "+497311234561");
  assert.equal(normalizePhone("0731 12345 Durchwahl 61").ext, "61");
});

test("Ungültiges wird abgelehnt", () => {
  for (const raw of ["", "  ", null, undefined, "abc", "Zentrale", "12", "105", "0", "+49", "+", "0000", "++", "1".repeat(40), "+" + "9".repeat(20)]) {
    assert.equal(normalizePhone(raw).valid, false, String(raw));
  }
});

test("Nackte Ziffern (von 3CX gekürzt oder ohne Plus) sind bare und haben keine E.164", () => {
  const n = normalizePhone("497311234561");
  assert.equal(n.bare, true);
  assert.equal(n.e164, null);
  assert.equal(n.digits, "497311234561");
  assert.equal(normalizePhone("1234561").valid, true);
  assert.equal(normalizePhone("34561").valid, false); // unter 6 Ziffern: Nebenstelle
});

test("Ein Plus, das der Browser als Leerzeichen dekodiert hat, ändert den Treffer nicht", () => {
  const cands = [{ ref: "petra", number: "0731 1234561" }];
  assert.deepEqual(matchNumber(" 497311234561", cands), [{ ref: "petra", quality: "exakt" }]);
});

test("matchNumber: exakter Treffer unabhängig von der Schreibweise", () => {
  const cands = [
    { ref: "a", number: "0731 1234561" },
    { ref: "b", number: "+49 170 1234561" },
    { ref: "c", number: "0821 9876540" },
  ];
  for (const q of ["+497311234561", "00497311234561", "0731 1234561", "0731/1234-561"]) {
    assert.deepEqual(matchNumber(q, cands), [{ ref: "a", quality: "exakt" }], q);
  }
  assert.deepEqual(matchNumber("0170-1234561", cands), [{ ref: "b", quality: "exakt" }]);
  assert.deepEqual(matchNumber("+49 821 9876540", cands), [{ ref: "c", quality: "exakt" }]);
  assert.deepEqual(matchNumber("+49 999 1111111", cands), []);
});

test("matchNumber: zwei Kontakte mit derselben Nummer liefern beide, je Kontakt einmal", () => {
  const cands = [
    { ref: "a", number: "0731 1234561" },
    { ref: "a", number: "+49 731 1234561" }, // Telefon und Mobil gleich
    { ref: "b", number: "0731 1234561" },
  ];
  assert.deepEqual(matchNumber("0731 1234561", cands).map((m) => m.ref), ["a", "b"]);
});

test("matchNumber: Nebenstelle der Zentrale (Anrufer hat 1–4 Ziffern mehr)", () => {
  const cands = [{ ref: "zentrale", number: "0731 12345" }];
  assert.deepEqual(matchNumber("+49 731 12345 61", cands), [{ ref: "zentrale", quality: "durchwahl" }]);
  assert.deepEqual(matchNumber("0731 123456", cands), [{ ref: "zentrale", quality: "durchwahl" }]);
  // mehr als 4 Ziffern Unterschied ist keine Durchwahl
  assert.deepEqual(matchNumber("+49 731 1234599999", cands), []);
  // Zentrale unter 8 Ziffern: zu unscharf
  assert.deepEqual(matchNumber("0731 123", [{ ref: "x", number: "0731 1" }]), []);
});

test("matchNumber: Kontakt hat die Durchwahl, Anrufer ist die Zentrale", () => {
  const cands = [{ ref: "durchwahl", number: "0731 1234561" }];
  assert.deepEqual(matchNumber("0731 123456", cands), [{ ref: "durchwahl", quality: "durchwahl" }]);
});

test("matchNumber: exakt verdrängt schwächere Treffer", () => {
  const cands = [{ ref: "zentrale", number: "0731 12345" }, { ref: "person", number: "0731 1234561" }];
  assert.deepEqual(matchNumber("0731 1234561", cands), [{ ref: "person", quality: "exakt" }]);
});

test("matchNumber: gekürzte Ziffern (MaxLength) treffen über die Endziffern", () => {
  const cands = [{ ref: "a", number: "0731 1234561" }, { ref: "b", number: "0821 9876540" }];
  assert.deepEqual(matchNumber("1234561", cands), [{ ref: "a", quality: "endziffern" }]);
  assert.deepEqual(matchNumber("9876540", cands), [{ ref: "b", quality: "endziffern" }]);
  assert.deepEqual(matchNumber("999999", cands), []);
  assert.deepEqual(matchNumber("34561", cands), []); // zu kurz
});

test("matchNumber: Kontaktnummern ohne gültige Form werden ignoriert", () => {
  assert.deepEqual(matchNumber("0731 1234561", [{ ref: "a", number: "Zentrale" }, { ref: "b", number: "" }, { ref: "c", number: null }]), []);
  assert.deepEqual(matchNumber("", [{ ref: "a", number: "0731 1234561" }]), []);
  assert.deepEqual(matchNumber("abc", [{ ref: "a", number: "0731 1234561" }]), []);
});

test("telHref", () => {
  assert.equal(telHref("0731 1234561"), "tel:+497311234561");
  assert.equal(telHref("+49 (0) 731 1234561"), "tel:+497311234561");
  assert.equal(telHref("105"), "tel:105"); // Nebenstelle: bereinigt, nicht normalisiert
  assert.equal(telHref(""), "");
});
