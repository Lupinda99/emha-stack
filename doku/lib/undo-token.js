"use strict";
// Signierte Nachweise für „Rückgängig“: Was eine Änderung wieder aufhebt, bekommt der Browser als undurchsichtigen Text mit und schickt ihn
// zurück. Der Schlüssel entsteht beim Start; nach einem Neustart gelten alte Nachweise nicht mehr.
const crypto = require("crypto");

const KEY = crypto.randomBytes(32);
const mac = (data) => crypto.createHmac("sha256", KEY).update(data).digest("base64url");

function sign(payload) {
  const data = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${data}.${mac(data)}`;
}

// Inhalt eines gültigen Nachweises, sonst null.
function read(token) {
  const [data, got] = String(token || "").split(".").map((x) => x || "");
  if (!data || !got) return null;
  const [a, b] = [Buffer.from(mac(data)), Buffer.from(got)];
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    return JSON.parse(Buffer.from(data, "base64url").toString("utf8"));
  } catch {
    return null;
  }
}

// Fingerabdruck eines Zustands: Rückgängig gilt nur, solange niemand etwas daran geändert hat.
const fingerprint = (value) => crypto.createHash("sha256").update(JSON.stringify(value)).digest("base64url");

module.exports = { sign, read, fingerprint };
