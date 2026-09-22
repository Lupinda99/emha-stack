// Verschlüsselung der Konnektor-Geheimnisse (SMTP-/IMAP-Passwort, Client-Secret).
//
// AES-256-GCM mit SETTINGS_ENCRYPTION_KEY (64 Hex = 32 Byte). Jeder Wert bekommt ein eigenes,
// zufälliges IV (12 Byte); als AAD dient der Feldname. Damit lässt sich ein verschlüsselter Wert
// nicht unbemerkt in ein anderes Feld umkopieren (z. B. das IMAP- ins SMTP-Passwort) — die
// Entschlüsselung schlägt dann fehl.
//
// Format eines gespeicherten Werts: "v1:<iv hex>:<tag hex>:<ciphertext base64>".
// Ohne gültigen Schlüssel ist keyAvailable() false: der Dienst läuft, speichert aber keine
// Geheimnisse (die Oberfläche sagt das ausdrücklich).
"use strict";
const crypto = require("crypto");

const PREFIX = "v1";

function parseKey(hex) {
  const s = String(hex || "").trim();
  if (!/^[0-9a-fA-F]{64}$/.test(s)) return null;
  return Buffer.from(s, "hex");
}

function currentKey() {
  return parseKey(process.env.SETTINGS_ENCRYPTION_KEY);
}

function keyAvailable() {
  return currentKey() !== null;
}

function encrypt(plaintext, field, key = currentKey()) {
  if (!key) throw new Error("SETTINGS_ENCRYPTION_KEY fehlt oder ist ungültig");
  if (!field) throw new Error("Feldname (AAD) fehlt");
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv, { authTagLength: 16 });
  cipher.setAAD(Buffer.from(String(field), "utf8"));
  const ct = Buffer.concat([cipher.update(String(plaintext), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${PREFIX}:${iv.toString("hex")}:${tag.toString("hex")}:${ct.toString("base64")}`;
}

// Wirft bei falschem Schlüssel, falschem Feld (AAD) oder manipuliertem Wert.
function decrypt(stored, field, key = currentKey()) {
  if (!key) throw new Error("SETTINGS_ENCRYPTION_KEY fehlt oder ist ungültig");
  const parts = String(stored || "").split(":");
  if (parts.length !== 4 || parts[0] !== PREFIX) throw new Error("Unbekanntes Format");
  const [, ivHex, tagHex, ctB64] = parts;
  // authTagLength fest auf 16: sonst nähme GCM auch einen gekürzten Tag an (Sicherheitsreview).
  if (!/^[0-9a-f]{24}$/.test(ivHex) || !/^[0-9a-f]{32}$/.test(tagHex)) throw new Error("Ungültiges IV oder Tag");
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(ivHex, "hex"), { authTagLength: 16 });
  decipher.setAAD(Buffer.from(String(field), "utf8"));
  decipher.setAuthTag(Buffer.from(tagHex, "hex"));
  return Buffer.concat([decipher.update(Buffer.from(ctB64, "base64")), decipher.final()]).toString("utf8");
}

module.exports = { encrypt, decrypt, keyAvailable, parseKey };
