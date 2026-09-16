const crypto = require("crypto");

// 24 zufällige Bytes als Hex (48 Zeichen) -- URL-sicher ohne Kodierung, genug Entropie für einen
// Token, der nach Ablauf/Widerruf ohnehin ungültig wird statt für immer geheim bleiben zu müssen.
function generateToken() {
  return crypto.randomBytes(24).toString("hex");
}

// Bewusst kein Freitext-Datum, sondern eine begrenzte Anzahl Tage ab jetzt (oder null = kein
// Ablauf) -- ein Kunden-Freigabelink soll nicht versehentlich jahrelang gültig bleiben, ohne dass
// das explizit gewählt wurde.
const MAX_EXPIRES_DAYS = 365;
function validateExpiresInDays(value) {
  if (value === null || value === undefined || value === "") return { ok: true, days: null };
  const days = Number(value);
  if (!Number.isInteger(days) || days < 1 || days > MAX_EXPIRES_DAYS) {
    return { error: `Ablauf muss zwischen 1 und ${MAX_EXPIRES_DAYS} Tagen liegen (oder leer für kein Ablaufdatum).` };
  }
  return { ok: true, days };
}

// Widerruf geht vor Ablauf: ein widerrufener, noch nicht abgelaufener Link ist trotzdem tot.
function shareLinkStatus(link, now) {
  const nowDate = now ? new Date(now) : new Date();
  if (link.revoked_at) return "widerrufen";
  if (link.expires_at && new Date(link.expires_at) <= nowDate) return "abgelaufen";
  return "aktiv";
}

module.exports = { generateToken, validateExpiresInDays, shareLinkStatus, MAX_EXPIRES_DAYS };
