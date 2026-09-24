// Token-Erzeugung und -Prüfung (Spec §2.2, §2.4). Klartext verlässt dieses Modul nur für die Mail
// bzw. das Cookie -- gespeichert wird ausschließlich der Hash.
"use strict";
const crypto = require("crypto");

// 32 Byte (256 Bit) Zufall, base64url -- für Anmelde-Token UND Sitzungskennungen.
function randomToken() {
  return crypto.randomBytes(32).toString("base64url");
}

function sha256Hex(value) {
  return crypto.createHash("sha256").update(String(value), "utf8").digest("hex");
}

function normalizeEmail(email) {
  return String(email == null ? "" : email).trim().toLowerCase();
}

function emailHash(email) {
  return sha256Hex(normalizeEmail(email));
}

module.exports = { randomToken, sha256Hex, normalizeEmail, emailHash };
