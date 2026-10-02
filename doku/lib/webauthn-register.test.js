"use strict";
// Signierschlüssel registrieren (Paket H2): Attestation-Objekt (CBOR) lesen, COSE-EC2-Schlüssel nach
// SPKI-DER wandeln, clientDataJSON und authenticatorData streng prüfen. attestation "none": die
// Aussage des Authenticators über sich selbst wird nicht ausgewertet — vertraut wird der angemeldeten
// Sitzung bei der Registrierung und danach nur der offline signierten Vertrauensliste.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const R = require("./webauthn-register");

const RP = "example.test";
const ORIGIN = `https://doku.${RP}`;

// --- ein kleiner CBOR-Schreiber nur für die Tests (Authenticator spielen) -----------------------------
function head(major, n) {
  if (n < 24) return Buffer.from([(major << 5) | n]);
  if (n < 256) return Buffer.from([(major << 5) | 24, n]);
  if (n < 65536) { const b = Buffer.alloc(3); b[0] = (major << 5) | 25; b.writeUInt16BE(n, 1); return b; }
  const b = Buffer.alloc(5); b[0] = (major << 5) | 26; b.writeUInt32BE(n, 1); return b;
}
function cbor(v) {
  if (Buffer.isBuffer(v)) return Buffer.concat([head(2, v.length), v]);
  if (typeof v === "string") { const b = Buffer.from(v, "utf8"); return Buffer.concat([head(3, b.length), b]); }
  if (typeof v === "number") return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (typeof v === "boolean") return Buffer.from([v ? 0xf5 : 0xf4]);
  if (v === null) return Buffer.from([0xf6]);
  if (Array.isArray(v)) return Buffer.concat([head(4, v.length), ...v.map(cbor)]);
  if (v instanceof Map) return Buffer.concat([head(5, v.size), ...[...v].flatMap(([k, x]) => [cbor(k), cbor(x)])]);
  return Buffer.concat([head(5, Object.keys(v).length), ...Object.entries(v).flatMap(([k, x]) => [cbor(k), cbor(x)])]);
}

const sha = (b) => crypto.createHash("sha256").update(b).digest();

function authenticator({ curve = "P-256" } = {}) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: curve });
  const jwk = publicKey.export({ format: "jwk" });
  return { privateKey, publicKey, x: Buffer.from(jwk.x, "base64url"), y: Buffer.from(jwk.y, "base64url"), credId: crypto.randomBytes(32) };
}

function coseKey(a, o = {}) {
  return new Map([[1, o.kty ?? 2], [3, o.alg ?? -7], [-1, o.crv ?? 1], [-2, o.x ?? a.x], [-3, o.y ?? a.y]]);
}

function registration(a, o = {}) {
  const challenge = o.challenge ?? crypto.randomBytes(32);
  const clientData = Buffer.from(JSON.stringify({
    type: o.type ?? "webauthn.create", challenge: (o.challengeSent ?? challenge).toString("base64url"),
    origin: o.origin ?? ORIGIN, crossOrigin: o.crossOrigin ?? false,
  }), "utf8");
  const count = Buffer.alloc(4); count.writeUInt32BE(o.signCount ?? 3);
  const credLen = Buffer.alloc(2); credLen.writeUInt16BE((o.credId ?? a.credId).length);
  const aaguid = o.aaguid ?? Buffer.from("adce000235bcc60a648b0b25f1f05503", "hex");
  const authData = Buffer.concat([
    sha(Buffer.from(o.rpId ?? RP, "utf8")), Buffer.from([o.flags ?? 0x45]), count, aaguid, credLen, o.credId ?? a.credId,
    o.cose ?? cbor(coseKey(a)), o.trailing ?? Buffer.alloc(0),
  ]);
  const attestationObject = o.attestationObject ?? cbor(new Map([["fmt", o.fmt ?? "none"], ["attStmt", new Map()], ["authData", authData]]));
  return { clientDataJSON: clientData, attestationObject, challenge, rpId: RP, origin: ORIGIN, rawId: o.rawId ?? a.credId };
}

test("gültige Registrierung: kid = Credential-ID, SPKI = öffentlicher Schlüssel, Zähler, AAGUID", () => {
  const a = authenticator();
  const r = R.verifyRegistration(registration(a));
  assert.equal(r.ok, true, r.error);
  assert.equal(r.kid, a.credId.toString("base64url"));
  assert.equal(r.spki, a.publicKey.export({ type: "spki", format: "der" }).toString("base64"));
  assert.equal(r.signCount, 3);
  assert.equal(r.aaguid, "adce0002-35bc-c60a-648b-0b25f1f05503");
  assert.equal(r.fmt, "none");
  // Der gewandelte Schlüssel prüft echte Signaturen dieses Authenticators.
  const data = Buffer.from("probe");
  const sig = crypto.sign("sha256", data, { key: a.privateKey, dsaEncoding: "der" });
  assert.equal(crypto.verify("sha256", data, { key: crypto.createPublicKey({ key: Buffer.from(r.spki, "base64"), format: "der", type: "spki" }), dsaEncoding: "der" }, sig), true);
});

test("Attestation wird nicht ausgewertet (packed/tpm werden angenommen wie none)", () => {
  const a = authenticator();
  for (const fmt of ["packed", "tpm", "fido-u2f"]) assert.equal(R.verifyRegistration(registration(a, { fmt })).ok, true, fmt);
});

test("clientDataJSON streng: Typ, Challenge, Origin genau der doku-Host, kein crossOrigin", () => {
  const a = authenticator();
  const cases = [
    [{ type: "webauthn.get" }, /type/],
    [{ challengeSent: crypto.randomBytes(32) }, /Challenge/],
    [{ origin: `https://${RP}` }, /Origin/],
    [{ origin: `https://kunde.sites.${RP}` }, /Origin/],
    [{ origin: `http://doku.${RP}` }, /Origin/],
    [{ crossOrigin: true }, /crossOrigin/],
  ];
  for (const [o, re] of cases) {
    const r = R.verifyRegistration(registration(a, o));
    assert.equal(r.ok, false, JSON.stringify(o));
    assert.match(r.error, re);
  }
});

test("authenticatorData streng: rpId-Hash, UP, UV, Attested Credential Data, keine Reste", () => {
  const a = authenticator();
  const bad = (o) => R.verifyRegistration(registration(a, o));
  assert.match(bad({ rpId: "evil.test" }).error, /rpId/);
  assert.match(bad({ flags: 0x44 }).error, /UP/);
  assert.match(bad({ flags: 0x41 }).error, /UV/);
  assert.match(bad({ flags: 0x05 }).error, /Credential/);
  assert.match(bad({ trailing: Buffer.from([0x00]) }).error, /Reste/);
  // Erweiterungen (ED-Flag): ein CBOR-Objekt hinter dem Schlüssel ist dann erlaubt.
  assert.equal(bad({ flags: 0xc5, trailing: cbor(new Map([["credProtect", 1]])) }).ok, true);
  assert.match(bad({ credId: crypto.randomBytes(1100) }).error, /Credential-ID/);
  assert.match(bad({ credId: Buffer.alloc(0) }).error, /Credential-ID/);
  assert.match(bad({ rawId: crypto.randomBytes(32) }).error, /rawId/);
});

test("Nur ES256 auf P-256: anderes Verfahren, andere Kurve, falsche Länge, Punkt nicht auf der Kurve", () => {
  const a = authenticator();
  const bad = (o) => R.verifyRegistration(registration(a, { cose: cbor(coseKey(a, o)) }));
  assert.match(bad({ alg: -257 }).error, /ES256/);
  assert.match(bad({ kty: 3 }).error, /EC2/);
  assert.match(bad({ crv: 2 }).error, /P-256/);
  assert.match(bad({ x: a.x.subarray(0, 31) }).error, /Koordinate/);
  const offCurve = Buffer.from(a.y); offCurve[31] ^= 0x01;
  assert.match(bad({ y: offCurve }).error, /Kurve|Schlüssel/);
  const p384 = authenticator({ curve: "P-384" });
  assert.equal(R.verifyRegistration(registration(p384, { cose: cbor(coseKey(p384, { crv: 2 })) })).ok, false);
});

test("Attestation-Objekt: Pflichtfelder, kaputtes CBOR", () => {
  const a = authenticator();
  assert.match(R.verifyRegistration(registration(a, { attestationObject: cbor(new Map([["fmt", "none"]])) })).error, /authData/);
  assert.match(R.verifyRegistration(registration(a, { attestationObject: Buffer.from([0xbf]) })).error, /CBOR/);
  assert.match(R.verifyRegistration({ ...registration(a), clientDataJSON: Buffer.from("kein json") }).error, /JSON/);
});

test("CBOR-Leser: nur das Nötige, alles Mehrdeutige wird abgelehnt", () => {
  assert.deepEqual(R.decodeCbor(cbor([1, -2, "a", Buffer.from([7]), true, null])).value, [1, -2, "a", Buffer.from([7]), true, null]);
  const m = R.decodeCbor(cbor(new Map([[1, 2], [-1, "x"]]))).value;
  assert.equal(m.get(1), 2);
  assert.equal(m.get(-1), "x");
  assert.throws(() => R.decodeCbor(Buffer.from([0x9f, 0x01, 0xff])), /unbestimmte Länge/);   // Liste ohne Länge
  assert.throws(() => R.decodeCbor(Buffer.from([0xc1, 0x00])), /Tag/);                       // Tag
  assert.throws(() => R.decodeCbor(Buffer.from([0xf9, 0x00, 0x00])), /Gleitkomma/);          // halbe Gleitkommazahl
  assert.throws(() => R.decodeCbor(Buffer.from([0x5a, 0xff, 0xff, 0xff, 0xff])), /Länge/);   // Bytes länger als der Rest
  assert.throws(() => R.decodeCbor(Buffer.from([0xa2, 0x01, 0x02, 0x01, 0x03])), /doppelt/); // doppelter Schlüssel
  let deep = cbor(1);
  for (let i = 0; i < 20; i++) deep = Buffer.concat([Buffer.from([0x81]), deep]);
  assert.throws(() => R.decodeCbor(deep), /tief/);
  assert.throws(() => R.decodeCbor(Buffer.from([0x63, 0xff, 0xfe, 0xfd])), /UTF-8/);
  // Bytes hinter dem Wert: decodeCbor sagt, wie viel es gelesen hat
  assert.equal(R.decodeCbor(Buffer.from([0x01, 0x02])).length, 1);
});

test("COSE nach SPKI: feste DER-Hülle für P-256 (91 Byte)", () => {
  const a = authenticator();
  const spki = R.coseToSpki(coseKey(a));
  assert.equal(spki.length, 91);
  assert.deepEqual(spki, a.publicKey.export({ type: "spki", format: "der" }));
});

test("Registrierungsoptionen: rp, Benutzer-ID aus SHA-256(Benutzername), nur ES256, UV Pflicht, kein residentKey", () => {
  const o = R.creationOptions({ rpId: RP, rpName: "Muster", username: "techniker1@example.test", displayName: "Techniker Eins",
    challenge: Buffer.alloc(32, 7), exclude: ["AAAA"] });
  assert.deepEqual(o.rp, { id: RP, name: "Muster" });
  assert.equal(o.user.id, sha(Buffer.from("techniker1@example.test", "utf8")).toString("base64url"));
  assert.equal(o.user.name, "techniker1@example.test");
  assert.equal(o.user.displayName, "Techniker Eins");
  assert.deepEqual(o.pubKeyCredParams, [{ type: "public-key", alg: -7 }]);
  assert.deepEqual(o.authenticatorSelection, { userVerification: "required", residentKey: "discouraged", requireResidentKey: false });
  assert.equal(o.attestation, "none");
  assert.equal(o.challenge, Buffer.alloc(32, 7).toString("base64url"));
  assert.deepEqual(o.excludeCredentials, [{ type: "public-key", id: "AAAA" }]);
  assert.equal(o.timeout, 60000);
});
