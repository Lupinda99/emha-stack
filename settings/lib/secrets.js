// Verschlüsselte Geheimnisse von settings — die gemeinsame Schnittstelle für jedes Modul, das
// etwas Geheimes ablegt (heute der Mail-Konnektor, künftig M365-Mandanten und Buchhaltungs-API).
//
//   seal(klartext, aad)   → "v2:<kid>:<iv hex>:<tag hex>:<ciphertext base64>"
//   open(gespeichert, aad) → Klartext; wirft bei falschem Schlüssel, falscher AAD, Manipulation
//   registerStore(name, store)  meldet eine Ablage an, damit Inventur, Selbsttest und
//                               Umschlüsselung ihre Werte finden (kvSecretStore() für kv-JSON)
//
// AES-256-GCM, je Wert ein zufälliges IV (12 Byte), Tag fest 16 Byte. Die AAD ist der Feldname
// (z. B. "smtp.password"): ein Chiffrat lässt sich nicht unbemerkt in ein anderes Feld kopieren.
//
// Schlüssel (Umgebung, je 64 Hex = 32 Byte):
//   SETTINGS_ENCRYPTION_KEY            der aktive Schlüssel — jeder neue Wert wird damit versiegelt
//   SETTINGS_ENCRYPTION_KEYS_RETIRED   frühere Schlüssel, nur noch zum Lesen; durch Komma getrennt,
//                                      je Eintrag "<hex>" oder "<beliebiges Etikett>:<hex>"
// Die Key-ID (kid) wird aus dem Schlüssel abgeleitet (die ersten 8 Hex von SHA-256 über ein festes
// Präfix und den Schlüssel), nicht im Code gepflegt: eine Rotation braucht keine Codeänderung.
// Acht Hex-Zeichen einer Hashfunktion über 256 zufällige Bit verraten über den Schlüssel nichts.
//
// Altformat "v1:<iv>:<tag>:<ct>" (bis 2026-09-26, ohne Key-ID) bleibt lesbar: es wird mit dem
// aktiven und danach mit jedem früheren Schlüssel probiert. Die Umschlüsselung (rekeyAll) hebt
// alte Werte auf v2 unter dem aktiven Schlüssel — idempotent und in EINER Transaktion.
"use strict";
const crypto = require("crypto");
const { kvGet, kvSet } = require("./db");

const HEX64 = /^[0-9a-fA-F]{64}$/;
const KID_SALT = "emha-settings-kid\0";

function parseKey(hex) {
  const s = String(hex || "").trim();
  return HEX64.test(s) ? Buffer.from(s, "hex") : null;
}

function kidOf(key) {
  return crypto.createHash("sha256").update(KID_SALT).update(key).digest("hex").slice(0, 8);
}

// Liest die Schlüssel jedes Mal frisch aus der Umgebung (billig; Tests wechseln sie).
// errors enthält nie Schlüsselmaterial, nur die Position des kaputten Eintrags.
function keyring(env = process.env) {
  const errors = [];
  const activeKey = parseKey(env.SETTINGS_ENCRYPTION_KEY);
  const active = activeKey ? { kid: kidOf(activeKey), key: activeKey } : null;
  if (!activeKey && String(env.SETTINGS_ENCRYPTION_KEY || "").trim()) {
    errors.push("SETTINGS_ENCRYPTION_KEY ist kein 64-stelliger Hex-Wert.");
  }
  const retired = [];
  const entries = String(env.SETTINGS_ENCRYPTION_KEYS_RETIRED || "").split(",").map((s) => s.trim()).filter(Boolean);
  entries.forEach((entry, i) => {
    const hex = entry.includes(":") ? entry.slice(entry.lastIndexOf(":") + 1) : entry;
    const key = parseKey(hex);
    if (!key) {
      errors.push(`SETTINGS_ENCRYPTION_KEYS_RETIRED: Eintrag ${i + 1} ist kein 64-stelliger Hex-Wert und wird ignoriert.`);
      return;
    }
    const kid = kidOf(key);
    if ((active && kid === active.kid) || retired.some((r) => r.kid === kid)) return;
    retired.push({ kid, key });
  });
  return { active, retired, errors };
}

function keyAvailable() {
  return keyring().active !== null;
}

function activeKid() {
  const a = keyring().active;
  return a ? a.kid : null;
}

function fail(code, message) {
  return Object.assign(new Error(message), { code });
}

function gcmEncrypt(key, plaintext, aad) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv, { authTagLength: 16 });
  cipher.setAAD(Buffer.from(String(aad), "utf8"));
  const ct = Buffer.concat([cipher.update(String(plaintext), "utf8"), cipher.final()]);
  return { iv: iv.toString("hex"), tag: cipher.getAuthTag().toString("hex"), ct: ct.toString("base64") };
}

function gcmDecrypt(key, ivHex, tagHex, ctB64, aad) {
  // authTagLength fest auf 16: sonst nähme GCM auch einen gekürzten Tag an (Sicherheitsreview).
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(ivHex, "hex"), { authTagLength: 16 });
  decipher.setAAD(Buffer.from(String(aad), "utf8"));
  decipher.setAuthTag(Buffer.from(tagHex, "hex"));
  return Buffer.concat([decipher.update(Buffer.from(ctB64, "base64")), decipher.final()]).toString("utf8");
}

// Format erkennen, ohne zu entschlüsseln: { format: "v2"|"v1"|"unbekannt", kid, parts }.
function inspect(stored) {
  const parts = String(stored || "").split(":");
  const okIvTag = (iv, tag) => /^[0-9a-f]{24}$/.test(iv) && /^[0-9a-f]{32}$/.test(tag);
  if (parts.length === 5 && parts[0] === "v2" && /^[0-9a-f]{8}$/.test(parts[1]) && okIvTag(parts[2], parts[3])) {
    return { format: "v2", kid: parts[1], iv: parts[2], tag: parts[3], ct: parts[4] };
  }
  if (parts.length === 4 && parts[0] === "v1" && okIvTag(parts[1], parts[2])) {
    return { format: "v1", kid: null, iv: parts[1], tag: parts[2], ct: parts[3] };
  }
  return { format: "unbekannt", kid: null };
}

function seal(plaintext, aad, ring = keyring()) {
  if (!ring.active) throw fail("NO_KEY", "SETTINGS_ENCRYPTION_KEY fehlt oder ist ungültig");
  if (!aad) throw fail("NO_AAD", "Feldname (AAD) fehlt");
  const { iv, tag, ct } = gcmEncrypt(ring.active.key, plaintext, aad);
  return `v2:${ring.active.kid}:${iv}:${tag}:${ct}`;
}

// Liefert { plaintext, kid } — kid ist der Schlüssel, der tatsächlich gepasst hat.
function openWithKid(stored, aad, ring = keyring()) {
  const p = inspect(stored);
  if (p.format === "unbekannt") throw fail("BAD_FORMAT", "Unbekanntes Format");
  const all = [ring.active, ...ring.retired].filter(Boolean);
  if (!all.length) throw fail("NO_KEY", "SETTINGS_ENCRYPTION_KEY fehlt oder ist ungültig");
  if (p.format === "v2") {
    const k = all.find((x) => x.kid === p.kid);
    if (!k) throw fail("UNKNOWN_KID", `Unbekannte Key-ID ${p.kid} — Schlüssel fehlt in SETTINGS_ENCRYPTION_KEYS_RETIRED`);
    try {
      return { plaintext: gcmDecrypt(k.key, p.iv, p.tag, p.ct, aad), kid: k.kid };
    } catch {
      throw fail("DECRYPT_FAILED", "Entschlüsselung fehlgeschlagen (falsches Feld oder manipuliert)");
    }
  }
  // v1: keine Key-ID — der Reihe nach probieren, aktiver Schlüssel zuerst.
  for (const k of all) {
    try {
      return { plaintext: gcmDecrypt(k.key, p.iv, p.tag, p.ct, aad), kid: k.kid };
    } catch {
      /* nächster Schlüssel */
    }
  }
  throw fail("DECRYPT_FAILED", "Altwert (v1) passt zu keinem bekannten Schlüssel");
}

function open(stored, aad, ring) {
  return openWithKid(stored, aad, ring).plaintext;
}

// Braucht der Wert eine Umschlüsselung? (Altformat oder nicht unter dem aktiven Schlüssel.)
function needsRekey(stored, ring = keyring()) {
  const p = inspect(stored);
  return !ring.active || p.format !== "v2" || p.kid !== ring.active.kid;
}

// --- Ablagen ------------------------------------------------------------------------------------
// Eine Ablage liefert ihre Geheimnisse als [{ aad, value }] und schreibt geänderte zurück.
//   entries(db) → [{ aad, value }]          (value = gespeichertes Chiffrat, nie leer)
//   replace(db, { [aad]: neuerWert|null })  (null = entfernen; läuft in der Transaktion des Aufrufers)
const stores = new Map();

function registerStore(name, store) {
  if (!store || typeof store.entries !== "function" || typeof store.replace !== "function") {
    throw new Error(`Ablage ${name}: entries() und replace() nötig`);
  }
  stores.set(name, { label: store.label || name, ...store });
}

// Nur für Tests.
function unregisterStore(name) {
  stores.delete(name);
}

function storeNames() {
  return [...stores.keys()];
}

// Ablage in einem kv-JSON-Wert: fields = { aad: [abschnitt, schlüssel] }, z. B.
// { "smtp.password": ["smtp", "passwordEnc"] } für kv "mail".
function kvSecretStore(kvKey, fields, label) {
  return {
    label: label || kvKey,
    entries(db) {
      const cfg = kvGet(db, kvKey, null);
      if (!cfg) return [];
      const out = [];
      for (const [aad, [section, key]] of Object.entries(fields)) {
        const v = cfg[section] && cfg[section][key];
        if (v) out.push({ aad, value: v });
      }
      return out;
    },
    replace(db, changes, actor = "system") {
      const cfg = kvGet(db, kvKey, null);
      if (!cfg) return;
      for (const [aad, value] of Object.entries(changes)) {
        const [section, key] = fields[aad];
        if (!cfg[section]) continue;
        if (value === null) delete cfg[section][key];
        else cfg[section][key] = value;
      }
      kvSet(db, kvKey, cfg, actor);
    },
  };
}

// Bestandsaufnahme ohne Klartext nach draußen: je Ablage Zahlen, dazu die Summe.
function inventory(db, ring = keyring()) {
  // legacy = alle v1-Werte; legacyRetired = davon die, die nur ein früherer Schlüssel öffnet.
  const KEYS = ["total", "active", "retired", "legacy", "legacyRetired", "unreadable"];
  const sum = { total: 0, active: 0, retired: 0, legacy: 0, legacyRetired: 0, unreadable: 0, byKid: {} };
  const perStore = {};
  for (const [name, store] of stores) {
    const s = { label: store.label, total: 0, active: 0, retired: 0, legacy: 0, legacyRetired: 0, unreadable: 0, unreadableFields: [] };
    for (const { aad, value } of store.entries(db)) {
      s.total += 1;
      const p = inspect(value);
      try {
        const { kid } = openWithKid(value, aad, ring);
        const onActive = !!ring.active && kid === ring.active.kid;
        if (p.format === "v1") {
          s.legacy += 1;
          if (!onActive) s.legacyRetired += 1;
        } else if (onActive) s.active += 1;
        else s.retired += 1;
        if (p.format === "v2") sum.byKid[kid] = (sum.byKid[kid] || 0) + 1;
      } catch {
        s.unreadable += 1;
        s.unreadableFields.push(aad);
      }
    }
    perStore[name] = s;
    for (const k of KEYS) sum[k] += s[k];
  }
  // rotationPending: Werte, die nur ein früherer Schlüssel öffnet — erst DIE machen eine
  // Umschlüsselung beim Start nötig. v1-Werte unter dem aktiven Schlüssel bleiben bis zur nächsten
  // Rotation oder bis zum Knopf, damit ein Rückschritt auf den alten Code sie noch lesen kann.
  return { ...sum, rotationPending: sum.retired + sum.legacyRetired, stores: perStore };
}

// Alle Geheimnisse unter den aktiven Schlüssel bringen. Idempotent (was schon v2 unter dem
// aktiven Schlüssel ist, bleibt unangetastet) und transaktional: entweder alle Änderungen oder
// keine. Nicht entschlüsselbare Werte bleiben unverändert stehen und werden gezählt — sie zu
// löschen wäre nicht umkehrbar, und mit dem richtigen alten Schlüssel lassen sie sich später
// noch retten.
function rekeyAll(db, { actor = "system", ring = keyring() } = {}) {
  if (!ring.active) throw fail("NO_KEY", "SETTINGS_ENCRYPTION_KEY fehlt oder ist ungültig");
  const result = { rekeyed: 0, unchanged: 0, failed: 0, failedFields: [], activeKid: ring.active.kid };
  db.transaction(() => {
    for (const [name, store] of stores) {
      const changes = {};
      for (const { aad, value } of store.entries(db)) {
        if (!needsRekey(value, ring)) {
          result.unchanged += 1;
          continue;
        }
        try {
          changes[aad] = seal(open(value, aad, ring), aad, ring);
          result.rekeyed += 1;
        } catch {
          result.failed += 1;
          result.failedFields.push(`${name}:${aad}`);
        }
      }
      if (Object.keys(changes).length) store.replace(db, changes, actor);
    }
  })();
  return result;
}

// Nicht entschlüsselbare Werte gezielt entfernen — nur auf ausdrückliche Bestätigung des Admins
// („Schlüssel verloren, Geheimnisse neu eingeben"). Liefert die entfernten Felder.
function dropUnreadable(db, { actor = "system", ring = keyring(), only = null } = {}) {
  const dropped = [];
  db.transaction(() => {
    for (const [name, store] of stores) {
      if (only && name !== only) continue;
      const changes = {};
      for (const { aad, value } of store.entries(db)) {
        try {
          open(value, aad, ring);
        } catch {
          changes[aad] = null;
          dropped.push(`${name}:${aad}`);
        }
      }
      if (Object.keys(changes).length) store.replace(db, changes, actor);
    }
  })();
  return dropped;
}

// Sicherungskopie der SQLite-Datei vor jedem Eingriff in Geheimnisse (Umschlüsseln, Verwerfen):
// settings.vor-<anlass>-<JJJJMMTT-HHMMSSmmm>.sqlite im Verzeichnis dir. Behalten werden die
// letzten BACKUP_KEEP Kopien (über alle Anlässe), ältere werden gelöscht.
const BACKUP_KEEP = 3;
const BACKUP_RE = /^settings\.vor-[a-z-]+-(\d{8}-\d{9})\.sqlite$/;

function stamp(d = new Date()) {
  const p = (n, w = 2) => String(n).padStart(w, "0");
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}${p(d.getUTCMilliseconds(), 3)}`;
}

async function backupDb(db, dir, reason) {
  const fs = require("fs");
  const path = require("path");
  let file = path.join(dir, `settings.vor-${reason}-${stamp()}.sqlite`);
  for (let i = 1; fs.existsSync(file); i += 1) file = path.join(dir, `settings.vor-${reason}-${stamp(new Date(Date.now() + i))}.sqlite`);
  await db.backup(file);
  const all = fs
    .readdirSync(dir)
    .map((f) => ({ f, m: BACKUP_RE.exec(f) }))
    .filter((x) => x.m)
    .sort((a, b) => (a.m[1] < b.m[1] ? 1 : a.m[1] > b.m[1] ? -1 : 0));
  for (const { f } of all.slice(BACKUP_KEEP)) {
    try {
      fs.unlinkSync(path.join(dir, f));
    } catch {
      /* eine liegengebliebene Kopie ist kein Grund, den Eingriff abzubrechen */
    }
  }
  return file;
}

// Umschlüsselung mit Vorlauf: nur wenn etwas ansteht, vorher eine Kopie (backupDir, siehe
// backupDb), danach das Ergebnis unter kv "secrets.rekey" für die Oberfläche. Aufgerufen beim
// Start (nur bei rotationPending) und vom Admin-Knopf (alles Ausstehende, auch v1 → v2).
async function rekeyWithBackup(db, { actor = "system", backupDir = null, ring = keyring() } = {}) {
  if (!ring.active) throw fail("NO_KEY", "SETTINGS_ENCRYPTION_KEY fehlt oder ist ungültig");
  const inv = inventory(db, ring);
  const pending = inv.retired + inv.legacy;
  let backup = null;
  if (pending > 0 && backupDir) backup = await backupDb(db, backupDir, "umschluesselung");
  const result = pending > 0 ? rekeyAll(db, { actor, ring }) : { rekeyed: 0, unchanged: inv.total - inv.unreadable, failed: inv.unreadable, failedFields: [], activeKid: ring.active.kid };
  const record = { at: Date.now(), actor, rekeyed: result.rekeyed, unchanged: result.unchanged, failed: result.failed, activeKid: result.activeKid, backup: !!backup };
  kvSet(db, "secrets.rekey", record, actor);
  return { ...result, backup };
}

function lastRekey(db) {
  return kvGet(db, "secrets.rekey", null);
}

// Selbsttest (Start und Statusanzeige). level: "ok" | "warn" | "error".
//   error  kein gültiger Schlüssel, Rundlauf scheitert, oder KEIN gespeicherter Wert ist lesbar
//          (fast sicher der falsche Schlüssel — dann ist das Speichern neuer Geheimnisse gesperrt)
//   warn   einzelne Werte unlesbar, kaputte Einträge in _RETIRED, Umschlüsselung ausstehend
function selfTest(db, ring = keyring()) {
  const messages = [...ring.errors];
  let level = ring.errors.length ? "warn" : "ok";
  const raise = (l) => {
    if (l === "error" || (l === "warn" && level === "ok")) level = l;
  };
  if (!ring.active) {
    messages.unshift("SETTINGS_ENCRYPTION_KEY fehlt oder ist ungültig — Geheimnisse können weder gelesen noch gespeichert werden.");
    raise("error");
  } else {
    try {
      const probe = "settings-selbsttest";
      if (open(seal(probe, "selftest", ring), "selftest", ring) !== probe) throw new Error("Rundlauf lieferte anderen Wert");
    } catch (err) {
      messages.push(`Schlüssel unbrauchbar (${err.message}).`);
      raise("error");
    }
  }
  const inv = inventory(db, ring);
  const readable = inv.total - inv.unreadable;
  if (inv.total > 0 && readable === 0) {
    messages.push(
      `Keiner der ${inv.total} gespeicherten Geheimniswerte lässt sich entschlüsseln — sehr wahrscheinlich der falsche ` +
        "SETTINGS_ENCRYPTION_KEY (.env aus einer alten Sicherung, Rotation ohne Eintrag in SETTINGS_ENCRYPTION_KEYS_RETIRED). " +
        "Speichern neuer Geheimnisse ist gesperrt, bis der Schlüssel stimmt."
    );
    raise("error");
  } else if (inv.unreadable > 0) {
    messages.push(`${inv.unreadable} von ${inv.total} Geheimniswerten sind nicht entschlüsselbar (Schlüssel fehlt oder Wert beschädigt).`);
    raise("warn");
  }
  const pending = inv.retired + inv.legacy;
  if (ring.active && inv.rotationPending > 0) {
    messages.push(`${inv.rotationPending} Geheimniswert(e) liegen noch unter einem früheren Schlüssel — Umschlüsselung ausstehend.`);
    raise("warn");
  }
  const legacyActive = inv.legacy - inv.legacyRetired;
  if (ring.active && legacyActive > 0) {
    // Kein Warngrund: lesbar, nur ohne Key-ID. Absichtlich nicht automatisch gehoben (Rückschritt
    // auf den alten Code bliebe sonst ohne Konnektor), siehe docs/betrieb/schluesselrotation.md.
    messages.push(`${legacyActive} Geheimniswert(e) im Altformat v1 (ohne Key-ID) — werden bei der nächsten Rotation oder per „Jetzt umschlüsseln“ auf v2 gehoben.`);
  }
  return {
    level,
    ok: level !== "error",
    // Gesperrt: es gibt gespeicherte Werte, und mindestens einer passt zu keinem Schlüssel.
    locked: inv.unreadable > 0,
    keyAvailable: !!ring.active,
    activeKid: ring.active ? ring.active.kid : null,
    retiredKids: ring.retired.map((r) => r.kid),
    pending,
    rotationPending: inv.rotationPending,
    inventory: inv,
    messages,
  };
}

module.exports = {
  seal, open, openWithKid, inspect, needsRekey, keyAvailable, activeKid, keyring, kidOf, parseKey,
  registerStore, unregisterStore, storeNames, kvSecretStore, inventory, rekeyAll, rekeyWithBackup, backupDb, BACKUP_KEEP, lastRekey, dropUnreadable, selfTest,
};
