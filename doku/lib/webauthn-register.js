"use strict";
// Signierschlüssel registrieren (Paket H2, WebAuthn navigator.credentials.create) — rein, ohne Datenbank.
//
// Der Browser schickt clientDataJSON und attestationObject (CBOR). Geprüft wird streng und ohne
// Fremdbibliothek, damit der eine Weg, auf dem ein Schlüssel in doku kommt, klein und vollständig
// getestet bleibt:
//   clientDataJSON   type webauthn.create, Challenge = die ausgegebene, origin = genau der doku-Host,
//                    kein crossOrigin
//   authenticatorData  rpIdHash = SHA-256(rpId), UP und UV gesetzt, Attested Credential Data (AT),
//                    danach nichts außer (mit ED-Flag) einem Erweiterungsobjekt
//   Schlüssel        COSE EC2, alg −7 (ES256), crv 1 (P-256), x/y je 32 Byte, Punkt auf der Kurve
// attestation "none": was der Authenticator über sich selbst sagt (attStmt), wird nicht ausgewertet —
// bei der Registrierung zählt die angemeldete Sitzung, danach nur die offline signierte Vertrauensliste.
const crypto = require("crypto");
const verify = require("./webauthn-verify");

const MAX_DEPTH = 8;
const MAX_ITEMS = 256;
const MAX_CRED_ID = 1023;            // WebAuthn: Credential-ID höchstens 1023 Byte
// SubjectPublicKeyInfo für id-ecPublicKey/prime256v1 mit unkomprimiertem Punkt — nur x und y fehlen.
const P256_SPKI_PREFIX = Buffer.from("3059301306072a8648ce3d020106082a8648ce3d030107034200", "hex");

// --- CBOR (RFC 8949), nur was WebAuthn braucht ------------------------------------------------------
// Ganze Zahlen, Byte- und Textketten, Listen, Maps (Schlüssel Zahl oder Text), true/false/null. Keine
// Tags, keine Gleitkommazahlen, keine unbestimmten Längen, keine doppelten Map-Schlüssel, begrenzte Tiefe.
function decodeCbor(buf, { maxDepth = MAX_DEPTH } = {}) {
  if (!Buffer.isBuffer(buf)) throw new Error("CBOR: keine Bytes");
  let pos = 0;
  const need = (n) => {
    if (n < 0 || pos + n > buf.length) throw new Error("CBOR: Länge über das Ende hinaus");
  };
  const readLength = (ai) => {
    if (ai < 24) return ai;
    if (ai === 24) { need(1); return buf[pos++]; }
    if (ai === 25) { need(2); const v = buf.readUInt16BE(pos); pos += 2; return v; }
    if (ai === 26) { need(4); const v = buf.readUInt32BE(pos); pos += 4; return v; }
    if (ai === 27) {
      need(8);
      const v = buf.readBigUInt64BE(pos);
      pos += 8;
      if (v > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("CBOR: Zahl zu groß");
      return Number(v);
    }
    if (ai === 31) throw new Error("CBOR: unbestimmte Länge nicht erlaubt");
    throw new Error("CBOR: reservierter Wert");
  };
  const item = (depth) => {
    if (depth > maxDepth) throw new Error("CBOR: zu tief verschachtelt");
    need(1);
    const ib = buf[pos++];
    const major = ib >> 5;
    const ai = ib & 0x1f;
    switch (major) {
      case 0: return readLength(ai);
      case 1: return -1 - readLength(ai);
      case 2: { const n = readLength(ai); need(n); const out = Buffer.from(buf.subarray(pos, pos + n)); pos += n; return out; }
      case 3: {
        const n = readLength(ai);
        need(n);
        const raw = buf.subarray(pos, pos + n);
        pos += n;
        const text = raw.toString("utf8");
        if (!Buffer.from(text, "utf8").equals(raw)) throw new Error("CBOR: Text ist kein UTF-8");
        return text;
      }
      case 4: {
        const n = readLength(ai);
        if (n > MAX_ITEMS) throw new Error("CBOR: zu viele Einträge");
        const out = [];
        for (let i = 0; i < n; i++) out.push(item(depth + 1));
        return out;
      }
      case 5: {
        const n = readLength(ai);
        if (n > MAX_ITEMS) throw new Error("CBOR: zu viele Einträge");
        const out = new Map();
        for (let i = 0; i < n; i++) {
          const k = item(depth + 1);
          if (typeof k !== "number" && typeof k !== "string") throw new Error("CBOR: Map-Schlüssel muss Zahl oder Text sein");
          if (out.has(k)) throw new Error("CBOR: Map-Schlüssel doppelt");
          out.set(k, item(depth + 1));
        }
        return out;
      }
      case 6: throw new Error("CBOR: Tag nicht erlaubt");
      default: {
        if (ai === 20) return false;
        if (ai === 21) return true;
        if (ai === 22) return null;
        if (ai >= 25 && ai <= 27) throw new Error("CBOR: Gleitkommazahl nicht erlaubt");
        throw new Error("CBOR: einfacher Wert nicht erlaubt");
      }
    }
  };
  const value = item(0);
  return { value, length: pos };
}

// --- COSE → SPKI ---------------------------------------------------------------------------------
function coseToSpki(map) {
  if (!(map instanceof Map)) throw new Error("COSE-Schlüssel ist keine Map");
  if (map.get(1) !== 2) throw new Error("COSE-Schlüssel ist kein EC2-Schlüssel");
  if (map.get(3) !== -7) throw new Error("Nur ES256 (alg −7) wird angenommen");
  if (map.get(-1) !== 1) throw new Error("Nur die Kurve P-256 wird angenommen");
  const x = map.get(-2);
  const y = map.get(-3);
  if (!Buffer.isBuffer(x) || !Buffer.isBuffer(y) || x.length !== 32 || y.length !== 32) throw new Error("COSE-Schlüssel: Koordinate x oder y fehlt oder hat nicht 32 Byte");
  const spki = Buffer.concat([P256_SPKI_PREFIX, Buffer.from([0x04]), x, y]);
  // Der Import prüft, dass der Punkt auf der Kurve liegt; isP256 zusätzlich Kurve und genaue Form.
  if (!verify.isP256(spki)) throw new Error("COSE-Schlüssel: Punkt liegt nicht auf der Kurve P-256 (Schlüssel unbrauchbar)");
  return spki;
}

function sha256(buf) {
  return crypto.createHash("sha256").update(buf).digest();
}

function uuidOf(bytes) {
  const h = Buffer.from(bytes).toString("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

// --- authenticatorData mit Attested Credential Data (WebAuthn §6.1) ---------------------------------
function parseAuthData(authData) {
  if (!Buffer.isBuffer(authData) || authData.length < 37) throw new Error("authenticatorData zu kurz");
  const flags = authData[32];
  const out = { rpIdHash: authData.subarray(0, 32), flags, signCount: authData.readUInt32BE(33) };
  if ((flags & 0x40) === 0) return out;
  if (authData.length < 55) throw new Error("Attested Credential Data zu kurz");
  out.aaguid = authData.subarray(37, 53);
  const len = authData.readUInt16BE(53);
  if (len === 0 || len > MAX_CRED_ID) throw new Error("Credential-ID fehlt oder ist länger als 1023 Byte");
  if (55 + len > authData.length) throw new Error("Credential-ID über das Ende hinaus");
  out.credentialId = Buffer.from(authData.subarray(55, 55 + len));
  const rest = authData.subarray(55 + len);
  const key = decodeCbor(Buffer.from(rest));
  out.coseKey = key.value;
  let used = 55 + len + key.length;
  if (flags & 0x80) {
    const ext = decodeCbor(Buffer.from(authData.subarray(used)));
    if (!(ext.value instanceof Map)) throw new Error("Erweiterungen sind keine Map");
    used += ext.length;
  }
  if (used !== authData.length) throw new Error("authenticatorData hat Reste hinter dem Schlüssel");
  return out;
}

const fail = (error) => ({ ok: false, error });

// input: { clientDataJSON: Buffer, attestationObject: Buffer, challenge: Buffer (ausgegeben),
//          rpId, origin ("https://doku.<DOMAIN>"), rawId?: Buffer }
// Liefert { ok, error, kid, spki (base64 DER), aaguid, signCount, fmt }.
function verifyRegistration({ clientDataJSON, attestationObject, challenge, rpId, origin, rawId = null } = {}) {
  if (!Buffer.isBuffer(clientDataJSON) || !Buffer.isBuffer(attestationObject)) return fail("clientDataJSON oder attestationObject fehlt");
  if (clientDataJSON.length > 4096 || attestationObject.length > 8192) return fail("Antwort des Authenticators zu groß");
  // clientDataJSON: dieselbe Prüfung wie bei Signaturen, nur mit type webauthn.create und genau dem
  // doku-Host als Origin.
  let host = "";
  try {
    host = new URL(String(origin)).host;
  } catch {
    return fail("Origin des Servers unbekannt");
  }
  const cd = verify.checkClientData(clientDataJSON, challenge, rpId, host, "webauthn.create");
  if (cd) return fail(cd);

  let att;
  try {
    att = decodeCbor(attestationObject);
  } catch (err) {
    return fail(`attestationObject: ${err.message}`);
  }
  if (att.length !== attestationObject.length) return fail("attestationObject: CBOR mit Resten");
  const obj = att.value;
  if (!(obj instanceof Map)) return fail("attestationObject: CBOR ist keine Map");
  const fmt = obj.get("fmt");
  const authData = obj.get("authData");
  if (typeof fmt !== "string" || !fmt) return fail("attestationObject: fmt fehlt");
  if (!Buffer.isBuffer(authData)) return fail("attestationObject: authData fehlt");

  let ad;
  try {
    ad = parseAuthData(authData);
  } catch (err) {
    return fail(err.message);
  }
  if (!ad.rpIdHash.equals(sha256(Buffer.from(String(rpId), "utf8")))) return fail("rpId-Hash passt nicht zur Domain");
  if ((ad.flags & 0x01) === 0) return fail("Benutzeranwesenheit (UP) nicht bestätigt");
  if ((ad.flags & 0x04) === 0) return fail("Benutzerprüfung (UV) fehlt — PIN oder Biometrie am Authenticator einrichten");
  if (!ad.credentialId) return fail("Attested Credential Data fehlt (Credential-ID)");
  if (rawId && !Buffer.from(rawId).equals(ad.credentialId)) return fail("rawId passt nicht zur Credential-ID in authenticatorData");
  let spki;
  try {
    spki = coseToSpki(ad.coseKey);
  } catch (err) {
    return fail(err.message);
  }
  return {
    ok: true, error: "", fmt,
    kid: ad.credentialId.toString("base64url"),
    spki: spki.toString("base64"),
    aaguid: uuidOf(ad.aaguid),
    signCount: ad.signCount,
  };
}

// Optionen für navigator.credentials.create (Binärfelder base64url; der Browser wandelt sie).
// Spec H2: rp {id: DOMAIN, name: BRAND_NAME}, user.id = SHA-256(Benutzername), nur ES256,
// userVerification required, residentKey discouraged, attestation none.
function creationOptions({ rpId, rpName, username, displayName = "", challenge, exclude = [], timeout = 60000 }) {
  return {
    rp: { id: rpId, name: rpName || rpId },
    user: {
      id: sha256(Buffer.from(String(username), "utf8")).toString("base64url"),
      name: String(username),
      displayName: String(displayName || username),
    },
    challenge: Buffer.from(challenge).toString("base64url"),
    pubKeyCredParams: [{ type: "public-key", alg: -7 }],
    authenticatorSelection: { userVerification: "required", residentKey: "discouraged", requireResidentKey: false },
    attestation: "none",
    timeout,
    excludeCredentials: exclude.map((id) => ({ type: "public-key", id })),
  };
}

module.exports = { decodeCbor, coseToSpki, parseAuthData, verifyRegistration, creationOptions, P256_SPKI_PREFIX };
