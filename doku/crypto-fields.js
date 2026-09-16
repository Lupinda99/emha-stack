// Field-level encryption for password columns (network_overview, general_devices, it_users,
// providers, access_credentials, licenses). Orthogonal to who can SEE a password in the app —
// that stays exactly as open as every other field in doku, per the user's explicit choice — this
// is defense-in-depth against the database or a backup leaking on its own: today's Excel-based
// documentation has neither problem solved, so at minimum a DB/backup compromise shouldn't hand
// over every customer's plaintext credentials directly.
const crypto = require("crypto");

// D3 (2026-09-11): every stored blob is now "<keyId>:<base64(iv||tag||ciphertext)>", so a future
// key rotation has somewhere to record which key a given value was encrypted with. Base64 never
// contains ":", so a blob with no colon at all is unambiguously a pre-versioning one — those were
// all migrated to carry an explicit "v1:" prefix by scripts/migrate-key-versioning.js at
// deploy time, but the no-colon fallback below stays as a defensive second layer, not the
// primary path, in case anything was missed.
const CURRENT_KEY_ID = "v1";

// A future rotation: generate a new key, move today's DOKU_ENCRYPTION_KEY value into
// DOKU_ENCRYPTION_KEYS_RETIRED as "v1:<old-hex-key>", set DOKU_ENCRYPTION_KEY to the new key, and
// bump CURRENT_KEY_ID to "v2" here. Every already-stored "v1:..." blob keeps decrypting via the
// retired-key lookup below; every new write gets encrypted under "v2" going forward. No DB
// migration needed at rotation time — the per-value keyId prefix is what makes that possible.
// A 64-char string can still contain non-hex characters (Buffer.from(..., "hex") silently stops
// decoding at the first invalid pair instead of throwing), which would produce a key shorter than
// 32 bytes without any error — reject anything that isn't strictly hex up front.
const HEX64_RE = /^[0-9a-fA-F]{64}$/;

function parseRetiredKeys() {
  const raw = process.env.DOKU_ENCRYPTION_KEYS_RETIRED || "";
  const map = new Map();
  for (const entry of raw.split(",").map((s) => s.trim()).filter(Boolean)) {
    const sep = entry.indexOf(":");
    if (sep === -1) continue;
    const id = entry.slice(0, sep);
    const hex = entry.slice(sep + 1);
    if (HEX64_RE.test(hex)) map.set(id, Buffer.from(hex, "hex"));
  }
  return map;
}

function currentKey() {
  const hex = process.env.DOKU_ENCRYPTION_KEY;
  if (!hex || !HEX64_RE.test(hex)) {
    throw new Error("DOKU_ENCRYPTION_KEY fehlt oder ist kein gültiger 64-stelliger Hex-String (32 Byte).");
  }
  return Buffer.from(hex, "hex");
}

// Binds a ciphertext to where it's supposed to live (table + column + customer) via AES-GCM's
// Additional Authenticated Data — a value copied into a different field/customer/table by anyone
// with raw DB write access (e.g. from a backup restore gone wrong, or a compromised DB role) then
// fails its auth-tag check on decrypt instead of silently decrypting as if it belonged there.
// Deliberately keyed by customer+table+field, not the row id: the row id doesn't exist yet at
// INSERT time (it's assigned by the DB), and row-level binding would need a two-phase
// insert-then-rebind-with-real-id for every write site. This still blocks the realistic threat
// (a ciphertext swapped between customers or between an unrelated field) — swapping two rows of
// the very same customer+table+field stays unblocked, a smaller residual gap accepted here.
function fieldAad(table, field, customerId) {
  return Buffer.from(`${table}:${field}:${customerId}`, "utf8");
}

function keyFor(keyId) {
  if (keyId === CURRENT_KEY_ID) return currentKey();
  const key = parseRetiredKeys().get(keyId);
  if (!key) throw new Error(`Unbekannte Key-ID "${keyId}" — Wert kann nicht entschlüsselt werden.`);
  return key;
}

// AES-256-GCM, one random 12-byte IV per value, auth tag appended — output is
// base64(iv || tag || ciphertext), self-contained so no separate IV column is needed.
// `aad` (see fieldAad above) is optional so this stays usable standalone/in scripts.
function encryptField(plaintext, aad) {
  const s = plaintext == null ? "" : String(plaintext);
  if (!s) return "";
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", currentKey(), iv);
  if (aad) cipher.setAAD(aad);
  const enc = Buffer.concat([cipher.update(s, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  const blob = Buffer.concat([iv, tag, enc]).toString("base64");
  return `${CURRENT_KEY_ID}:${blob}`;
}

function decryptOnce(stored, aad) {
  const sep = stored.indexOf(":");
  const keyId = sep === -1 ? CURRENT_KEY_ID : stored.slice(0, sep);
  const b64 = sep === -1 ? stored : stored.slice(sep + 1);
  const buf = Buffer.from(b64, "base64");
  const iv = buf.subarray(0, 12);
  const tag = buf.subarray(12, 28);
  const enc = buf.subarray(28);
  const decipher = crypto.createDecipheriv("aes-256-gcm", keyFor(keyId), iv);
  if (aad) decipher.setAAD(aad);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(enc), decipher.final()]).toString("utf8");
}

function decryptField(stored, aad) {
  if (!stored) return "";
  try {
    return decryptOnce(stored, aad);
  } catch (err) {
    // A value written before AAD binding existed (or by the one-off migration script, if it ever
    // missed a row) was encrypted with no AAD at all — retry unbound before giving up, so a
    // rollout of the AAD change here can't turn old data into "(nicht entschlüsselbar)" garbage.
    if (aad) {
      try {
        return decryptOnce(stored, undefined);
      } catch (err2) {
        return "(nicht entschlüsselbar)";
      }
    }
    // Wrong/rotated key or corrupted data shouldn't take down the whole customer page — surface
    // as an obviously-wrong placeholder instead of a 500.
    return "(nicht entschlüsselbar)";
  }
}

module.exports = { encryptField, decryptField, fieldAad };
