// Field-level encryption for password columns (network_overview, wlans, general_devices, it_users,
// access_credentials, licenses, vlans.bemerkung, rmm_enrollment_profiles). Orthogonal to who can SEE it —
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

// --- Sentinel fuer einen fehlgeschlagenen Entschluesselungsversuch (Befund 7) --------------
//
// Hier stand frueher der Klartextsatz "(nicht entschluesselbar)". Der sah aus wie ein Wert:
// die Oberflaeche setzte ihn als value in ein ganz normales Passwortfeld, und beim naechsten
// Speichern irgendeines Feldes desselben Datensatzes wurde er als neues Passwort verschluesselt.
// Das echte Chiffrat war damit weg — auch mit dem richtigen Schluessel, und der Verlauf zeigte
// nur ein gewoehnliches "geaendert".
//
// Der Sentinel traegt deshalb U+FFFD (REPLACEMENT CHARACTER) als Markierung: das Zeichen
// bedeutet wortwoertlich "hier ist Text kaputtgegangen", steht in keinem getippten Passwort und
// laesst sich an jeder Stelle zuverlaessig wiedererkennen. encryptField() weist alles ab, was
// die Markierung enthaelt — damit ist jeder Schreibpfad gesperrt, auch kuenftige, ohne dass an
// jeder einzelnen Aufrufstelle daran gedacht werden muss.
const DECRYPT_FAILED_MARK = "\uFFFD";
const DECRYPT_FAILED = `${DECRYPT_FAILED_MARK} nicht entschlüsselbar ${DECRYPT_FAILED_MARK}`;
const DECRYPT_FAILED_MESSAGE =
  "Dieses Passwort lässt sich mit dem aktuellen Schlüssel nicht entschlüsseln. " +
  "Der Datensatz wurde NICHT gespeichert — sonst würde der gespeicherte Wert überschrieben und " +
  "wäre endgültig verloren. Bitte DOKU_ENCRYPTION_KEY prüfen (bzw. den alten Schlüssel in " +
  "DOKU_ENCRYPTION_KEYS_RETIRED eintragen).";

function isDecryptFailure(value) {
  return typeof value === "string" && value.includes(DECRYPT_FAILED_MARK);
}

// Beim allerersten Fehlschlag einmal laut werden (Befund 7c). Danach still: bei einem falschen
// Schluessel schlaegt JEDER Wert fehl, und eine Kundenliste wuerde sonst hunderte Zeilen
// erzeugen, in denen die eine wichtige Meldung untergeht.
let failureAnnounced = false;
function announceFailure(stored) {
  if (failureAnnounced) return;
  failureAnnounced = true;
  const sep = String(stored).indexOf(":");
  const keyId = sep === -1 ? "(ohne Key-ID)" : String(stored).slice(0, sep);
  console.error(
    `FELDVERSCHLUESSELUNG: ein gespeicherter Wert (Key-ID ${keyId}) liess sich nicht ` +
      "entschluesseln. Das deutet auf einen falschen oder fehlenden DOKU_ENCRYPTION_KEY hin " +
      "(.env aus einer alten Sicherung, Rotation ohne Eintrag in DOKU_ENCRYPTION_KEYS_RETIRED). " +
      "Speichern betroffener Datensaetze ist gesperrt, bis der Schluessel stimmt. " +
      "Diese Meldung erscheint einmal pro Prozess."
  );
}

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

// Die Umkehrung für die Reveal-Auditierung (AP-7, Sicherheitsbericht 2026-09-22): server.js'
// `decryptIfAllowed` bekommt nur die AAD in die Hand und muss daraus Entität, Feldname und Kunde
// für den Verlaufseintrag gewinnen — ohne den Wert je anzufassen. `key` ist zugleich der Merker,
// mit dem ein Aufruf entprellt wird: eine Listenansicht entschlüsselt dreißig Zeilen derselben
// Tabelle und soll dafür EINE Zeile im Verlauf erzeugen, nicht dreißig.
//
// Ein Tabellenname mit Doppelpunkt gibt es nicht (Postgres-Bezeichner aus unserem eigenen
// Registry-Code), der Kunde ist immer die letzte Komponente — deshalb wird von hinten getrennt,
// nicht von vorn: so bliebe selbst ein Feldname mit Doppelpunkt eindeutig zuzuordnen.
function aadParts(aad) {
  const key = Buffer.isBuffer(aad) ? aad.toString("utf8") : String(aad || "");
  if (!key) return null;
  const parts = key.split(":");
  if (parts.length < 3) return { key, table: key, field: "", customerId: null };
  const customerRaw = parts[parts.length - 1];
  const field = parts[parts.length - 2];
  const table = parts.slice(0, parts.length - 2).join(":");
  const customerId = Number.parseInt(customerRaw, 10);
  return { key, table, field, customerId: Number.isInteger(customerId) ? customerId : null };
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
  // Befund 7b: der Platzhalter eines fehlgeschlagenen Entschluesselungsversuchs darf NIE wieder
  // eingespeichert werden. Die Pruefung sitzt bewusst hier und nicht an den einzelnen Routen:
  // so ist jeder heutige und jeder kuenftige Schreibpfad eines verschluesselten Feldes gedeckt.
  if (isDecryptFailure(s)) {
    const err = new Error(DECRYPT_FAILED_MESSAGE);
    err.status = 409;
    err.expose = true;
    throw err;
  }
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
        announceFailure(stored);
        return DECRYPT_FAILED;
      }
    }
    // Wrong/rotated key or corrupted data shouldn't take down the whole customer page — surface
    // as an obviously-wrong placeholder instead of a 500.
    announceFailure(stored);
    return DECRYPT_FAILED;
  }
}

module.exports = {
  encryptField, decryptField, fieldAad, aadParts,
  isDecryptFailure, DECRYPT_FAILED, DECRYPT_FAILED_MESSAGE,
};
