// Tests für remote-routes.js — Login-Token im Format von MeshCentral (encodeCookie) und die
// Zuordnung Richtlinie → Gerätegruppe.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");

const KEY = crypto.randomBytes(80).toString("hex");
process.env.REMOTE_LOGIN_KEY = KEY;
process.env.REMOTE_HOST = "remote.example.test";
process.env.REMOTE_MESH_UNATTENDED = "abc";
process.env.REMOTE_MESH_CONSENT = "def";
const r = require("./remote-routes");

// So entschlüsselt MeshCentral (decodeCookieAESGCM): @ → +, $ → /, IV 12, Tag 16, Rest Chiffrat.
function decode(token) {
  const buf = Buffer.from(token.replace(/@/g, "+").replace(/\$/g, "/"), "base64");
  const d = crypto.createDecipheriv("aes-256-gcm", Buffer.from(KEY, "hex").subarray(0, 32), buf.subarray(0, 12));
  d.setAuthTag(buf.subarray(12, 28));
  return JSON.parse(Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString("utf8"));
}

test("Login-Token: MeshCentral-Format, Benutzer, Art 3, aktuelle Zeit", () => {
  const t = r.loginToken();
  assert.doesNotMatch(t, /[+/]/);
  const o = decode(t);
  assert.equal(o.u, "user//emha");
  assert.equal(o.a, 3);
  assert.ok(Math.abs(o.time - Date.now() / 1000) < 5);
  assert.notEqual(r.loginToken(), t, "jedes Token hat einen eigenen IV");
});

test("Richtlinie → Gerätegruppe: nur 'ohne Rückfrage' landet in der Gruppe ohne Zustimmung", () => {
  assert.equal(r.groupFor("unattended"), "unattended");
  assert.equal(r.groupFor("user-consent"), "consent");
  assert.equal(r.groupFor("user-consent-if-logged-in"), "consent");
  assert.equal(r.configured(), true);
});
