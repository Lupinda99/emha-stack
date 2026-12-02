"use strict";
// Passwort-Hashing der Freigaben (scrypt, je Eintrag eigenes Salz). Aus server.js herausgezogen,
// damit die Typprüfung ohne laufenden Server testbar ist (test/unit/password.test.js).
const crypto = require("crypto");

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64);
  return { passwordHash: hash.toString("hex"), passwordSalt: salt.toString("hex") };
}

// Nur ein nicht leerer String zählt als Eingabe. Ein doppeltes Formularfeld (`password=a&password=b`)
// oder `password[x]=…` kommt als Array bzw. Objekt an — scryptSync warf dann, die Route endete im
// 500er, und beim No-JS-Upload blieben die schon geschriebenen Dateien in tmp/ liegen, ohne dass
// der Fehlversuch zählte (Audit 2026-12-02).
function verifyPassword(password, entry) {
  if (!entry.passwordHash) return true;
  if (typeof password !== "string" || !password) return false;
  const hash = crypto.scryptSync(password, Buffer.from(entry.passwordSalt, "hex"), 64);
  const stored = Buffer.from(entry.passwordHash, "hex");
  return hash.length === stored.length && crypto.timingSafeEqual(hash, stored);
}

module.exports = { hashPassword, verifyPassword };
