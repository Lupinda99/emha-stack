"use strict";
// lib/secrets.js: Format v2 mit Key-ID, frühere Schlüssel, Altformat v1, Umschlüsselung, Selbsttest.
const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const H = require("./helper");

const dir = H.setup("settings-secrets-");
const { getDb, kvGet, kvSet } = require("../lib/db");
const S = require("../lib/secrets");
require("../lib/connector"); // meldet die Ablage "mail" an

const K1 = H.KEY;
const K2 = "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";
const K3 = "a".repeat(64);

function useKeys(active, retired = "") {
  process.env.SETTINGS_ENCRYPTION_KEY = active;
  process.env.SETTINGS_ENCRYPTION_KEYS_RETIRED = retired;
}

// Genau der Code von lib/crypto.js bis 2026-09-26 (Format v1, ohne Key-ID) — damit der Test echte
// Altwerte erzeugt, nicht eine Nachbildung des neuen Codes.
function legacyV1(plaintext, field, hex) {
  const key = Buffer.from(hex, "hex");
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv, { authTagLength: 16 });
  cipher.setAAD(Buffer.from(String(field), "utf8"));
  const ct = Buffer.concat([cipher.update(String(plaintext), "utf8"), cipher.final()]);
  return `v1:${iv.toString("hex")}:${cipher.getAuthTag().toString("hex")}:${ct.toString("base64")}`;
}

beforeEach(() => {
  useKeys(K1);
  getDb().prepare("DELETE FROM kv").run();
});

test("Rundlauf v2: Key-ID im Chiffrat, Umlaute, eigenes IV je Wert", () => {
  const enc = S.seal("geheim äöü €", "smtp.password");
  const kid = S.kidOf(Buffer.from(K1, "hex"));
  assert.match(enc, new RegExp(`^v2:${kid}:[0-9a-f]{24}:[0-9a-f]{32}:`));
  assert.equal(S.open(enc, "smtp.password"), "geheim äöü €");
  assert.notEqual(S.seal("x", "f"), S.seal("x", "f"));
  assert.equal(S.activeKid(), kid);
});

test("Falsches Feld, Manipulation, gekürzter Tag, unbekanntes Format: alles wirft", () => {
  const enc = S.seal("geheim", "imap.password");
  assert.throws(() => S.open(enc, "smtp.password"), { code: "DECRYPT_FAILED" });
  const parts = enc.split(":");
  const ct = Buffer.from(parts[4], "base64");
  ct[0] ^= 1;
  assert.throws(() => S.open([...parts.slice(0, 4), ct.toString("base64")].join(":"), "imap.password"));
  assert.throws(() => S.open([parts[0], parts[1], parts[2], parts[3].slice(0, 8), parts[4]].join(":"), "imap.password"), { code: "BAD_FORMAT" });
  assert.throws(() => S.open("klartext", "f"), { code: "BAD_FORMAT" });
});

test("Rotation: alter Schlüssel in _RETIRED liest weiter, ohne ihn UNKNOWN_KID", () => {
  const enc = S.seal("alt-geheim", "smtp.password");
  useKeys(K2, `alt:${K1}`);
  assert.equal(S.open(enc, "smtp.password"), "alt-geheim");
  assert.equal(S.needsRekey(enc), true);
  assert.equal(S.needsRekey(S.seal("neu", "f")), false);
  useKeys(K2);
  assert.throws(() => S.open(enc, "smtp.password"), { code: "UNKNOWN_KID" });
});

test("Altformat v1 (ohne Key-ID) bleibt lesbar — mit aktivem und mit früherem Schlüssel", () => {
  const v1 = legacyV1("vom-alten-code", "m365.clientSecret", K1);
  assert.equal(S.inspect(v1).format, "v1");
  assert.equal(S.open(v1, "m365.clientSecret"), "vom-alten-code");
  assert.equal(S.needsRekey(v1), true);
  useKeys(K2, K1); // Eintrag ohne Etikett
  assert.equal(S.open(v1, "m365.clientSecret"), "vom-alten-code");
  assert.throws(() => S.open(v1, "smtp.password"), { code: "DECRYPT_FAILED" });
  useKeys(K2);
  assert.throws(() => S.open(v1, "m365.clientSecret"), { code: "DECRYPT_FAILED" });
});

test("_RETIRED: kaputte Einträge werden gemeldet (ohne Schlüsselmaterial), Dubletten ignoriert", () => {
  useKeys(K2, ` ${K1} , kaputt:1234, v1:${K1}, ${K2}`);
  const ring = S.keyring();
  assert.equal(ring.retired.length, 1);
  assert.equal(ring.errors.length, 1);
  assert.match(ring.errors[0], /Eintrag 2/);
  assert.ok(!ring.errors[0].includes("1234"));
  useKeys("abc");
  assert.equal(S.keyAvailable(), false);
  assert.throws(() => S.seal("x", "f"), { code: "NO_KEY" });
  assert.match(S.keyring().errors[0], /kein 64-stelliger/);
});

function mailWith(values) {
  kvSet(getDb(), "mail", {
    kind: "smtp",
    smtp: { host: "smtp.firma.de", user: "it", from: "it@firma.de", passwordEnc: values.smtp },
    imap: { enabled: true, host: "imap.firma.de", user: "it", passwordEnc: values.imap },
    m365: { tenantId: "t", clientSecretEnc: values.m365 },
  });
}

test("Umschlüsselung: Altformat + früherer Schlüssel → v2 aktiv, idempotent, Unlesbares bleibt stehen", () => {
  const unreadable = legacyV1("verloren", "m365.clientSecret", K3);
  mailWith({ smtp: legacyV1("smtp-pw", "smtp.password", K1), imap: S.seal("imap-pw", "imap.password"), m365: unreadable });
  useKeys(K2, K1);
  const inv = S.inventory(getDb());
  assert.deepEqual([inv.total, inv.active, inv.retired, inv.legacy, inv.unreadable], [3, 0, 1, 1, 1]);
  assert.deepEqual(inv.stores.mail.unreadableFields, ["m365.clientSecret"]);

  const r = S.rekeyAll(getDb(), { actor: "test" });
  assert.deepEqual([r.rekeyed, r.unchanged, r.failed], [2, 0, 1]);
  const cfg = kvGet(getDb(), "mail");
  const kid2 = S.kidOf(Buffer.from(K2, "hex"));
  assert.ok(cfg.smtp.passwordEnc.startsWith(`v2:${kid2}:`));
  assert.ok(cfg.imap.passwordEnc.startsWith(`v2:${kid2}:`));
  assert.equal(cfg.m365.clientSecretEnc, unreadable, "unlesbarer Wert unverändert");
  useKeys(K2); // alter Schlüssel weg: alles Umgeschlüsselte bleibt lesbar
  assert.equal(S.open(cfg.smtp.passwordEnc, "smtp.password"), "smtp-pw");
  assert.equal(S.open(cfg.imap.passwordEnc, "imap.password"), "imap-pw");

  const again = S.rekeyAll(getDb());
  assert.deepEqual([again.rekeyed, again.unchanged, again.failed], [0, 2, 1]);
  assert.equal(kvGet(getDb(), "mail").smtp.passwordEnc, cfg.smtp.passwordEnc, "zweiter Lauf ändert nichts");
});

test("Umschlüsselung ist transaktional: bricht eine Ablage ab, bleibt auch die andere unverändert", () => {
  const before = legacyV1("smtp-pw", "smtp.password", K1);
  mailWith({ smtp: before });
  S.registerStore("zz-kaputt", {
    entries: () => [{ aad: "x", value: legacyV1("y", "x", K1) }],
    replace: () => {
      throw new Error("Platte voll");
    },
  });
  try {
    assert.throws(() => S.rekeyAll(getDb()), /Platte voll/);
    assert.equal(kvGet(getDb(), "mail").smtp.passwordEnc, before);
  } finally {
    S.unregisterStore("zz-kaputt");
  }
});

test("Selbsttest: in Ordnung, ausstehend, falscher Schlüssel (gesperrt), fehlender Schlüssel", () => {
  assert.equal(S.selfTest(getDb()).level, "ok");
  // v1 unter dem aktiven Schlüssel: kein Warngrund, keine Rotation nötig, aber per Knopf hebbar.
  mailWith({ smtp: legacyV1("a", "smtp.password", K1) });
  let v1 = S.selfTest(getDb());
  assert.deepEqual([v1.level, v1.rotationPending, v1.pending], ["ok", 0, 1]);
  assert.match(v1.messages.join(" "), /Altformat v1/);
  useKeys(K2, K1); // v1 unter einem früheren Schlüssel: Rotation ausstehend
  v1 = S.selfTest(getDb());
  assert.deepEqual([v1.level, v1.rotationPending], ["warn", 1]);
  useKeys(K1);
  mailWith({ smtp: S.seal("a", "smtp.password") });
  assert.equal(S.selfTest(getDb()).level, "ok");

  useKeys(K2, K1);
  let t = S.selfTest(getDb());
  assert.equal(t.level, "warn");
  assert.equal(t.pending, 1);
  assert.equal(t.locked, false);

  useKeys(K3); // .env aus falscher Sicherung
  t = S.selfTest(getDb());
  assert.equal(t.level, "error");
  assert.equal(t.locked, true);
  assert.match(t.messages.join(" "), /falsche/);

  useKeys("");
  t = S.selfTest(getDb());
  assert.equal(t.level, "error");
  assert.equal(t.keyAvailable, false);
});

test("rekeyWithBackup: Kopie mit Zeitstempel vor dem Lauf, Ergebnis unter secrets.rekey; nichts zu tun → keine Kopie", async () => {
  const bdir = fs.mkdtempSync(path.join(dir, "bk-"));
  const copies = () => fs.readdirSync(bdir).filter((f) => /^settings\.vor-umschluesselung-\d{8}-\d{9}\.sqlite$/.test(f));
  mailWith({ smtp: legacyV1("smtp-pw", "smtp.password", K1) });
  const r = await S.rekeyWithBackup(getDb(), { actor: "system:start", backupDir: bdir });
  assert.equal(r.rekeyed, 1);
  assert.equal(copies().length, 1);
  assert.equal(r.backup, path.join(bdir, copies()[0]));
  const last = S.lastRekey(getDb());
  assert.equal(last.actor, "system:start");
  assert.equal(last.rekeyed, 1);
  const r2 = await S.rekeyWithBackup(getDb(), { backupDir: bdir });
  assert.equal(r2.rekeyed, 0);
  assert.equal(copies().length, 1, "nichts zu tun → keine weitere Kopie");
});

test("backupDb: nur die letzten drei Kopien bleiben (über alle Anlässe), fremde Dateien bleiben", async () => {
  const bdir = fs.mkdtempSync(path.join(dir, "bk-"));
  fs.writeFileSync(path.join(bdir, "settings.sqlite"), "");
  fs.writeFileSync(path.join(bdir, "settings.vor-umschluesselung-20200101-000000000.sqlite"), "alt");
  const made = [];
  for (const reason of ["umschluesselung", "verwerfen", "umschluesselung", "verwerfen"]) made.push(path.basename(await S.backupDb(getDb(), bdir, reason)));
  const left = fs.readdirSync(bdir).filter((f) => f.startsWith("settings.vor-")).sort();
  assert.equal(left.length, S.BACKUP_KEEP);
  assert.deepEqual(left, made.slice(-3).sort());
  assert.ok(fs.existsSync(path.join(bdir, "settings.sqlite")));
});

test("dropUnreadable entfernt nur Unlesbares der genannten Ablage", () => {
  mailWith({ smtp: S.seal("ok", "smtp.password"), imap: legacyV1("weg", "imap.password", K3) });
  assert.deepEqual(S.dropUnreadable(getDb(), { only: "mail" }), ["mail:imap.password"]);
  const cfg = kvGet(getDb(), "mail");
  assert.equal(cfg.imap.passwordEnc, undefined);
  assert.ok(cfg.smtp.passwordEnc);
});
