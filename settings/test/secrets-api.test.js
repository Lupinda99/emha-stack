"use strict";
// Schlüsselrotation über die Oberfläche/den Start, Sperre bei falschem Schlüssel, übersprungene
// Eingangsmails.
const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const fs = require("fs");
const H = require("./helper");

const dataDir = H.setup("settings-secrets-api-");
const { createApp, startupEncryption } = require("../server");
const { getDb, kvGet } = require("../lib/db");
const connector = require("../lib/connector");
const S = require("../lib/secrets");

const K1 = H.KEY;
const K2 = "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";
const K3 = "b".repeat(64);
const directory = H.fakeDirectory({
  users: {
    "a.schmidt": { username: "a.schmidt", name: "Anna Schmidt", email: "a.schmidt@example.test", isActive: true, isSuperuser: true },
    "b.keller": { username: "b.keller", name: "Ben Keller", email: "b.keller@example.test", isActive: true },
  },
});
let server;
let base;
const call = H.caller(() => base);

function useKeys(active, retired = "") {
  process.env.SETTINGS_ENCRYPTION_KEY = active;
  process.env.SETTINGS_ENCRYPTION_KEYS_RETIRED = retired;
}
const SMTP = (password) => ({ kind: "smtp", smtp: { host: "smtp.firma.de", port: 587, security: "starttls", user: "it@firma.de", password, from: "it@firma.de" } });

before(async () => {
  server = await H.listen(createApp({ directory, deps: { lookup: H.fakeLookup, nodemailer: H.fakeNodemailer() } }));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server && server.close());
beforeEach(() => {
  useKeys(K1);
  getDb().prepare("DELETE FROM kv").run();
  getDb().prepare("DELETE FROM inbound_failures").run();
});

test("Nur Admins: /api/secrets und Umschlüsseln", async () => {
  for (const [m, url] of [["GET", "/api/secrets"], ["POST", "/api/secrets/rekey"], ["POST", "/api/mail/inbound-skipped/retry"]]) {
    const r = await call(m, url, { headers: H.USER, body: m === "POST" ? {} : undefined });
    assert.equal(r.status, 403, `${m} ${url}`);
  }
});

test("Rotation über den Knopf: ausstehend → umgeschlüsselt, Konnektor bleibt eingerichtet, Protokoll", async () => {
  assert.equal((await call("PUT", "/api/mail", { body: SMTP("Pw-Alt-1") })).status, 200);
  useKeys(K2, `alt:${K1}`);
  let g = await call("GET", "/api/secrets");
  assert.equal(g.data.encryption.pending, 1);
  assert.equal(g.data.encryption.level, "warn");
  assert.equal(g.data.encryption.retiredKids.length, 1);
  assert.ok(!JSON.stringify(g.data).includes(K1) && !JSON.stringify(g.data).includes(K2), "nie Schlüsselmaterial");
  assert.equal(connector.status(getDb()).configured, true);

  const r = await call("POST", "/api/secrets/rekey", { body: {} });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.result.rekeyed, 1);
  assert.equal(r.data.encryption.pending, 0);
  assert.equal(r.data.encryption.level, "ok");
  useKeys(K2); // alter Schlüssel entfernt
  assert.equal(connector.status(getDb()).configured, true);
  const a = await call("GET", "/api/audit");
  assert.ok(a.data.entries.some((e) => e.action === "secrets.rekey"));
  // Die Mail-Ansicht trägt den Zustand mit.
  const m = await call("GET", "/api/mail");
  assert.equal(m.data.encryption.level, "ok");
});

test("Start: Altwert v1 bleibt ohne Rotation stehen (Rückschritt möglich), nach Rotation wird umgeschlüsselt", async () => {
  // Altwert wie vom Code vor 2026-09-26 geschrieben.
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", Buffer.from(K1, "hex"), iv, { authTagLength: 16 });
  c.setAAD(Buffer.from("smtp.password"));
  const ct = Buffer.concat([c.update("Pw-v1"), c.final()]);
  const v1 = `v1:${iv.toString("hex")}:${c.getAuthTag().toString("hex")}:${ct.toString("base64")}`;
  getDb().prepare("INSERT INTO kv (key, value, updated_at) VALUES ('mail', ?, 0)").run(
    JSON.stringify({ kind: "smtp", smtp: { host: "smtp.firma.de", from: "it@firma.de", user: "it", passwordEnc: v1 } })
  );
  assert.equal(connector.status(getDb()).configured, true, "v1 ist ohne Umschlüsselung lesbar");
  assert.equal(await startupEncryption(getDb()), null, "ohne Rotation: nichts anfassen");
  assert.equal(kvGet(getDb(), "mail").smtp.passwordEnc, v1);
  useKeys(K2, `alt:${K1}`);
  const r = await startupEncryption(getDb());
  assert.equal(r.rekeyed, 1);
  assert.match(kvGet(getDb(), "mail").smtp.passwordEnc, /^v2:/);
  assert.ok(r.backup && fs.existsSync(r.backup), "Kopie vor dem Lauf");
  assert.equal(await startupEncryption(getDb()), null, "zweiter Start: nichts zu tun");
});

test("Sperre bei falschem Schlüssel: 409, nichts gespeichert; nur mit Bestätigung verwerfen", async () => {
  assert.equal((await call("PUT", "/api/mail", { body: SMTP("Pw-Echt") })).status, 200);
  const before = kvGet(getDb(), "mail").smtp.passwordEnc;
  useKeys(K3); // .env aus falscher Sicherung
  assert.equal((await call("GET", "/api/mail")).data.encryption.locked, true);
  assert.equal(await startupEncryption(getDb()), null, "bei error keine Umschlüsselung");

  const r = await call("PUT", "/api/mail", { body: SMTP("Pw-Neu") });
  assert.equal(r.status, 409);
  assert.equal(r.data.code, "key-mismatch");
  assert.equal(kvGet(getDb(), "mail").smtp.passwordEnc, before, "unverändert");

  // Ohne neues Geheimnis bleibt Speichern möglich (z. B. Absender ändern).
  const plain = await call("PUT", "/api/mail", { body: SMTP("") });
  assert.equal(plain.status, 200, JSON.stringify(plain.data));
  assert.equal(kvGet(getDb(), "mail").smtp.passwordEnc, before);

  const copies = () => fs.readdirSync(dataDir).filter((f) => /^settings\.vor-verwerfen-/.test(f)).length;
  assert.equal(copies(), 0);
  const d = await call("PUT", "/api/mail", { body: { ...SMTP("Pw-Neu"), discardUnreadable: true } });
  assert.equal(d.status, 200, JSON.stringify(d.data));
  assert.equal(copies(), 1, "vor dem Verwerfen eine Kopie");
  assert.equal(d.data.encryption.locked, false);
  assert.equal(connector.status(getDb()).configured, true);
  const a = await call("GET", "/api/audit");
  assert.ok(a.data.entries.some((e) => e.action === "mail.update" && String(e.after_json || JSON.stringify(e.after || "")).includes("verworfeneUnlesbareGeheimnisse")));
});

test("Übersprungene Eingangsmails: in der Mail-Ansicht gelistet, erneut versuchen löscht den Zähler", async () => {
  const now = Date.now();
  getDb().prepare("INSERT INTO inbound_failures (key, attempts, last_error, first_at, last_at, skipped) VALUES (?, 3, ?, ?, ?, 1)").run("INBOX:42", "tickets: HTTP 500", now, now);
  getDb().prepare("INSERT INTO inbound_failures (key, attempts, last_error, first_at, last_at, skipped) VALUES (?, 1, ?, ?, ?, 0)").run("INBOX:43", "x", now, now);
  const m = await call("GET", "/api/mail");
  assert.deepEqual(m.data.inboundSkipped.map((s) => [s.key, s.attempts, s.lastError]), [["INBOX:42", 3, "tickets: HTTP 500"]]);
  const r = await call("POST", "/api/mail/inbound-skipped/retry", { body: { key: "INBOX:42" } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.inboundSkipped, []);
  assert.equal((await call("POST", "/api/mail/inbound-skipped/retry", { body: { key: "INBOX:43" } })).status, 404, "nicht übersprungen → 404");
  assert.equal((await call("POST", "/api/mail/inbound-skipped/retry", { body: {} })).status, 404);
  const a = await call("GET", "/api/audit");
  assert.ok(a.data.entries.some((e) => e.action === "mail.inbound.retry"));
});

test("Ablage-Schnittstelle: mail ist angemeldet", () => {
  assert.ok(S.storeNames().includes("mail"));
});
