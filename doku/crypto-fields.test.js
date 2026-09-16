// Tests zur Feldverschlüsselung — vor allem zum Sentinel aus Befund 7.
//
// Der Befund war: decryptField() gab bei jedem Fehlschlag den Klartextsatz "(nicht
// entschlüsselbar)" zurück, die Oberfläche setzte ihn als value in ein Passwortfeld, und der
// nächste Speichervorgang verschlüsselte diesen Satz als neues Passwort. Das echte Chiffrat war
// danach auch mit dem richtigen Schlüssel nicht mehr zu retten.
const { test } = require("node:test");
const assert = require("node:assert/strict");

const KEY_A = "a".repeat(64);
const KEY_B = "b".repeat(64);

function withKey(hex, retired, fn) {
  const prevKey = process.env.DOKU_ENCRYPTION_KEY;
  const prevRetired = process.env.DOKU_ENCRYPTION_KEYS_RETIRED;
  process.env.DOKU_ENCRYPTION_KEY = hex;
  if (retired === undefined) delete process.env.DOKU_ENCRYPTION_KEYS_RETIRED;
  else process.env.DOKU_ENCRYPTION_KEYS_RETIRED = retired;
  try {
    return fn();
  } finally {
    if (prevKey === undefined) delete process.env.DOKU_ENCRYPTION_KEY;
    else process.env.DOKU_ENCRYPTION_KEY = prevKey;
    if (prevRetired === undefined) delete process.env.DOKU_ENCRYPTION_KEYS_RETIRED;
    else process.env.DOKU_ENCRYPTION_KEYS_RETIRED = prevRetired;
  }
}

const crypto = require("./crypto-fields");

test("Hin und zurück mit AAD ergibt denselben Wert", () => {
  withKey(KEY_A, undefined, () => {
    const aad = crypto.fieldAad("general_devices", "passwort", 18);
    assert.equal(crypto.decryptField(crypto.encryptField("geheim123", aad), aad), "geheim123");
  });
});

test("ein leerer Wert bleibt leer und ist kein Fehlschlag", () => {
  withKey(KEY_A, undefined, () => {
    assert.equal(crypto.encryptField("", undefined), "");
    assert.equal(crypto.decryptField("", undefined), "");
    assert.equal(crypto.isDecryptFailure(""), false);
  });
});

test("der Rückfall ohne AAD bleibt erhalten (Altwerte)", () => {
  withKey(KEY_A, undefined, () => {
    const stored = crypto.encryptField("altwert", undefined); // vor der AAD-Bindung geschrieben
    const aad = crypto.fieldAad("wlans", "passwort", 3);
    assert.equal(crypto.decryptField(stored, aad), "altwert");
  });
});

test("falscher Schlüssel liefert den erkennbaren Sentinel, keinen Klartextsatz", () => {
  const aad = crypto.fieldAad("it_users", "passwort", 7);
  const stored = withKey(KEY_A, undefined, () => crypto.encryptField("echtes-passwort", aad));
  const out = withKey(KEY_B, undefined, () => crypto.decryptField(stored, aad));
  assert.equal(crypto.isDecryptFailure(out), true);
  assert.equal(out, crypto.DECRYPT_FAILED);
  // Der alte Rückgabewert sah aus wie ein Wert und war deshalb das eigentliche Problem.
  assert.notEqual(out, "(nicht entschlüsselbar)");
  assert.ok(out.includes("�"), "der Sentinel muss maschinell erkennbar markiert sein");
});

test("der Sentinel wird beim Verschlüsseln abgelehnt (409), statt das Chiffrat zu ersetzen", () => {
  withKey(KEY_A, undefined, () => {
    const aad = crypto.fieldAad("general_devices", "passwort", 18);
    assert.throws(
      () => crypto.encryptField(crypto.DECRYPT_FAILED, aad),
      (err) => err.status === 409 && err.expose === true && /entschl/i.test(err.message)
    );
    // Auch eingebettet, z. B. wenn jemand im Feld herumeditiert hat.
    assert.throws(() => crypto.encryptField(`x${crypto.DECRYPT_FAILED}y`, aad), (err) => err.status === 409);
  });
});

test("ein gewöhnliches Passwort wird nicht fälschlich als Sentinel erkannt", () => {
  for (const pw of ["(nicht entschluesselbar)", "P@ssw0rt!", "äöü ÄÖÜ ß", "12345678"]) {
    assert.equal(crypto.isDecryptFailure(pw), false, pw);
  }
});

test("ein zurückgezogener Schlüssel entschlüsselt weiter, ein unbekannter nicht", () => {
  const aad = crypto.fieldAad("providers", "passwort", 1);
  // Eine Rotation würde CURRENT_KEY_ID auf "v2" heben; hier wird stattdessen die Key-ID des
  // fertigen Blobs umgeschrieben — dasselbe Ergebnis, ohne das Modul anfassen zu müssen.
  const v1 = withKey(KEY_A, undefined, () => crypto.encryptField("rotiert", aad));
  const v0 = "v0:" + v1.slice(v1.indexOf(":") + 1);
  assert.equal(withKey(KEY_B, `v0:${KEY_A}`, () => crypto.decryptField(v0, aad)), "rotiert");
  assert.equal(crypto.isDecryptFailure(withKey(KEY_B, "", () => crypto.decryptField(v0, aad))), true);
});
