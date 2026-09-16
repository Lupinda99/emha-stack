const test = require("node:test");
const assert = require("node:assert/strict");
const { PIPER_VOICES, isPiperVoice } = require("../voices");

test("isPiperVoice erkennt die eingebauten Stimmen", () => {
  for (const id of Object.keys(PIPER_VOICES)) assert.equal(isPiperVoice(id), true);
});

test("isPiperVoice lehnt geerbte Object.prototype-Schlüssel ab", () => {
  // Ein nackter PIPER_VOICES[voice]-Zugriff liefert hier eine Funktion bzw. das Prototyp-Objekt
  // und galt damit als gültige Stimme — die Anfrage scheiterte erst später mit 500.
  for (const key of ["constructor", "__proto__", "toString", "hasOwnProperty", "valueOf"]) {
    assert.equal(isPiperVoice(key), false, `${key} darf keine gültige Stimme sein`);
  }
});

test("isPiperVoice lehnt fehlende und nicht-string Werte ab", () => {
  for (const v of [undefined, null, "", 1, {}, [], true]) assert.equal(isPiperVoice(v), false);
});
