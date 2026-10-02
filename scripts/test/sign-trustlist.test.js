"use strict";
// Signierskript der Vertrauensliste (agent/release/sign-trustlist.mjs, Paket H2): signiert genau so,
// dass doku (lib/webauthn-verify.js verifyTrustlist — dieselbe Prüfung wie der Agent) die Liste annimmt;
// prüft die Liste vorher streng, gleicht den Schlüssel mit dem öffentlichen ab, fragt ohne Konsole nicht
// still durch und schreibt reines ASCII (eine PowerShell-Umleitung verändert sonst Umlaute).
// Liest agent/ und doku/ — deshalb hier und nicht in einer App (no-cross-app-reads).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { spawnSync } = require("child_process");

const ROOT = path.join(__dirname, "..", "..");
const SCRIPT = path.join(ROOT, "agent", "release", "sign-trustlist.mjs");
const V = require(path.join(ROOT, "doku", "lib", "webauthn-verify.js"));

function tmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "sign-trustlist-"));
}
function keys(dir) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  fs.writeFileSync(path.join(dir, "key.pem"), privateKey.export({ type: "pkcs8", format: "pem" }));
  fs.writeFileSync(path.join(dir, "pub.pem"), publicKey.export({ type: "spki", format: "pem" }));
  return publicKey.export({ type: "spki", format: "pem" });
}
const spki = () => crypto.generateKeyPairSync("ec", { namedCurve: "P-256" }).publicKey.export({ type: "spki", format: "der" }).toString("base64");
function list(over = {}) {
  return {
    v: 1, rp_id: "example.test", generated_at: new Date().toISOString(),
    keys: [
      { kid: crypto.randomBytes(32).toString("base64url"), user: "techniker1@example.test", alg: "ES256", spki: spki(), name: "Arbeitsplatz – Windows Hello", created_at: "2026-10-01T08:00:00.000Z", revoked_at: null },
      { kid: crypto.randomBytes(32).toString("base64url"), user: "techniker1@example.test", alg: "ES256", spki: spki(), name: "Ersatzschlüssel im Tresor", created_at: "2026-10-01T08:05:00.000Z", revoked_at: null },
    ],
    ...over,
  };
}
function run(dir, file, extra = []) {
  return spawnSync(process.execPath, [SCRIPT, file, "--key", path.join(dir, "key.pem"), "--pub", path.join(dir, "pub.pem"), ...extra], { encoding: "utf8", input: "" });
}

test("Signierte Liste besteht die Prüfung von doku (und damit des Agenten), Ausgabe nur ASCII", () => {
  const dir = tmp();
  const pem = keys(dir);
  const input = path.join(dir, "trustlist.json");
  const original = list();
  fs.writeFileSync(input, JSON.stringify(original, null, 2));
  const out = path.join(dir, "trustlist.signed.json");
  const r = run(dir, input, ["--yes", "--out", out]);
  assert.equal(r.status, 0, r.stderr);
  const text = fs.readFileSync(out, "utf8");
  assert.match(text, /^[\x00-\x7f]*$/, "nur ASCII");
  const signed = JSON.parse(text);
  assert.deepEqual(signed.trustlist, original, "Inhalt unverändert (Umlaute als \\u-Folge)");
  const v = V.verifyTrustlist(text, pem);
  assert.equal(v.ok, true, v.error);
  assert.equal(v.list.keys.filter((k) => k.active).length, 2);
  assert.match(r.stderr, /2 aktive, 0 widerrufene/);
  assert.match(r.stderr, /Ersatzschlüssel im Tresor/);
});

test("Ohne --out und mit Umleitung: Ergebnis auf der Standardausgabe (Aufruf wie im Format)", () => {
  const dir = tmp();
  const pem = keys(dir);
  const input = path.join(dir, "trustlist.json");
  fs.writeFileSync(input, JSON.stringify(list()));
  const r = run(dir, input, ["--yes"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(V.verifyTrustlist(r.stdout, pem).ok, true);
  assert.equal(fs.existsSync(path.join(dir, "trustlist.signed.json")), false);
});

test("Ohne Konsole und ohne --yes wird nicht signiert", () => {
  const dir = tmp();
  keys(dir);
  const input = path.join(dir, "trustlist.json");
  fs.writeFileSync(input, JSON.stringify(list()));
  const r = run(dir, input, ["--out", path.join(dir, "x.json")]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /--yes/);
  assert.equal(fs.existsSync(path.join(dir, "x.json")), false);
});

test("Ungültige Listen werden abgelehnt: rp_id, doppelte kid, fremdes Verfahren, schon signiert", () => {
  const dir = tmp();
  keys(dir);
  const bad = (l, re) => {
    const input = path.join(dir, `in-${crypto.randomBytes(4).toString("hex")}.json`);
    fs.writeFileSync(input, JSON.stringify(l));
    const r = run(dir, input, ["--yes", "--out", path.join(dir, "out.json")]);
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, re);
  };
  bad(list({ rp_id: "https://example.test" }), /rp_id/);
  const dup = list();
  dup.keys.push({ ...dup.keys[0] });
  bad(dup, /doppelt/);
  const rsa = list();
  rsa.keys[0].alg = "RS256";
  bad(rsa, /ES256/);
  bad({ trustlist: list(), sig: "x" }, /schon eine signierte Liste/);
});

// Review M3/N4: signierter Mindestmodus und Stand in der Zukunft — die Uhr des Arbeitsplatzes ist die vertrauenswürdige.
test("Mindestmodus wird mitsigniert und angezeigt; unbekannter Wert, „erzwingen“ mit einem Schlüssel und Zukunft abgelehnt", () => {
  const dir = tmp();
  const pem = keys(dir);
  const input = path.join(dir, "trustlist.json");
  fs.writeFileSync(input, JSON.stringify(list({ min_mode: "enforce" })));
  const out = path.join(dir, "trustlist.signed.json");
  const r = run(dir, input, ["--yes", "--out", out]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /Mindestmodus: ERZWINGEN/);
  const v = V.verifyTrustlist(fs.readFileSync(out, "utf8"), pem);
  assert.equal(v.ok, true, v.error);
  assert.equal(v.list.minMode, "enforce");
  fs.writeFileSync(input, JSON.stringify(list()));
  assert.match(run(dir, input, ["--yes", "--out", out]).stderr, /Mindestmodus: aus/, "ohne Feld: aus");

  const bad = (l, re) => {
    const file = path.join(dir, `in-${crypto.randomBytes(4).toString("hex")}.json`);
    fs.writeFileSync(file, JSON.stringify(l));
    const x = run(dir, file, ["--yes", "--out", path.join(dir, "out.json")]);
    assert.equal(x.status, 2, x.stderr);
    assert.match(x.stderr, re);
  };
  bad(list({ min_mode: "strict" }), /min_mode/);
  bad(list({ min_mode: null }), /min_mode/);
  const single = list({ min_mode: "enforce" });
  single.keys[1].revoked_at = "2026-10-01T09:00:00.000Z";
  bad(single, /mindestens zwei aktive/);
  bad(list({ generated_at: new Date(Date.now() + 3600000).toISOString() }), /Zukunft/);
});

test("Privater Schlüssel passt nicht zum öffentlichen: abgelehnt (Agenten würden die Liste verwerfen)", () => {
  const dir = tmp();
  keys(dir);
  fs.writeFileSync(path.join(dir, "pub.pem"), crypto.generateKeyPairSync("ec", { namedCurve: "P-256" }).publicKey.export({ type: "spki", format: "pem" }));
  const input = path.join(dir, "trustlist.json");
  fs.writeFileSync(input, JSON.stringify(list()));
  const r = run(dir, input, ["--yes", "--out", path.join(dir, "out.json")]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /passt nicht/);
});

test("Standard-Gegenprüfung: doku/agent-update-public.pem liegt im Repo (dieselbe Quelle wie agent-releases.js)", () => {
  assert.ok(fs.existsSync(path.join(ROOT, "doku", "agent-update-public.pem")));
  assert.match(fs.readFileSync(SCRIPT, "utf8"), /"doku", "agent-update-public\.pem"/);
  assert.match(fs.readFileSync(SCRIPT, "utf8"), /agent-update-signing\.pem/);
});
