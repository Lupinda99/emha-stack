"use strict";
// Signierte RMM-Befehle (Paket H2, Signaturformat v1, docs/rmm/signatur-format.md): reine Prüfung im
// Server — dieselben Schritte wie der Agent 2.8 (agent/Emha.Collector/Core/CommandSignature.cs,
// TrustList.cs, CanonicalJson.cs). Die Vektoren in test/vectors/ sind byte-gleiche Kopien von
// agent/Emha.Collector.Tests/vectors/ (erzeugt von make-vectors.mjs, einer unabhängigen
// JS-Umsetzung); scripts/test/signature-agent-parity.test.js hält die Kopien gleich.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const V = require("./webauthn-verify");

const VEC = path.join(__dirname, "..", "test", "vectors");
const load = (name) => JSON.parse(fs.readFileSync(path.join(VEC, name), "utf8"));
const canonical = load("canonical.json");
const trustlists = load("trustlist.json");
const commands = load("commands.json");

const RELEASE_PEM = trustlists.release_public_key_pem;
function trust() {
  const r = V.verifyTrustlist(trustlists.cases[0].signed, RELEASE_PEM);
  assert.equal(r.ok, true, r.error);
  return r.list;
}
const IDENTITY = { agentId: commands.agent.agent_id, customerId: commands.agent.customer_id, machineGuid: commands.agent.machine_guid };
const NOW = new Date(commands.now);
const caseOf = (name) => commands.cases.find((c) => c.name === name);
const clone = (o) => JSON.parse(JSON.stringify(o));

// --- Kanonisches JSON -----------------------------------------------------------------------------

for (const c of canonical.cases) {
  test(`Kanonisierung (Vektor): ${c.name}`, () => {
    const out = V.canonicalize(JSON.parse(c.input));
    assert.equal(out, c.canonical);
    assert.equal(V.sha256Hex(out), c.sha256);
    assert.equal(V.isCanonical(c.canonical), true);
  });
}

test("Kanonisierung: Schlüssel nach UTF-16-Codeeinheiten, nicht nach Kultur oder Codepunkt", () => {
  assert.equal(V.canonicalize({ b: 1, B: 2, a: 3, "ä": 4 }), '{"B":2,"a":3,"b":1,"ä":4}');
  // Emoji (Surrogat 0xD83D) sortiert vor U+FFFF — wie JS sort(), anders als nach Codepunkt.
  assert.equal(V.canonicalize({ "￿": 1, "😀": 2 }), '{"😀":2,"￿":1}');
  assert.equal(V.canonicalize({ z: { y: [3, { b: 1, a: 2 }] } }), '{"z":{"y":[3,{"a":2,"b":1}]}}');
});

test("Kanonisierung: Unicode bleibt roh, nur \" \\ und Steuerzeichen werden maskiert", () => {
  assert.equal(V.canonicalize({ s: "Grüße – ✓   😀 /" }), '{"s":"Grüße – ✓   😀 /"}');
  assert.equal(V.canonicalize({ s: "a\"b\\c\n\u0001" }), '{"s":"a\\"b\\\\c\\n\\u0001"}');
});

test("Kanonisierung lehnt Mehrdeutiges ab: einzelne Surrogate, nicht endliche Zahlen, fremde Typen", () => {
  assert.throws(() => V.canonicalize({ s: "\ud83d" }), /Surrogat/);
  assert.throws(() => V.canonicalize({ n: NaN }), /Zahl/);
  assert.throws(() => V.canonicalize({ n: Infinity }), /Zahl/);
  assert.throws(() => V.canonicalize({ f: () => 1 }), /Typ/);
  assert.throws(() => V.canonicalize({ u: undefined }), /Typ/);
});

test("isCanonical: Leerzeichen, falsche Reihenfolge, doppelte Schlüssel und kein JSON sind nicht kanonisch", () => {
  assert.equal(V.isCanonical('{"a":1,"b":2}'), true);
  assert.equal(V.isCanonical('{ "a":1,"b":2}'), false);
  assert.equal(V.isCanonical('{"b":2,"a":1}'), false);
  assert.equal(V.isCanonical('{"a":1,"a":1}'), false);
  assert.equal(V.isCanonical('{"a":1.0}'), false);
  assert.equal(V.isCanonical("kein json"), false);
  assert.equal(V.isCanonical(""), false);
});

// --- Base64 wie im Agenten (B64.Decode/NormalizeId) -------------------------------------------------

test("Base64: base64 und base64url, mit und ohne Auffüllung; Ungültiges ist null", () => {
  const raw = Buffer.from([0xfb, 0xff, 0xbf, 0x01]);
  assert.deepEqual(V.b64Decode("+/+/AQ=="), raw);
  assert.deepEqual(V.b64Decode("-_-_AQ"), raw);
  assert.equal(V.b64Decode(""), null);
  assert.equal(V.b64Decode("***"), null);
  assert.equal(V.b64Decode("A"), null);
  assert.equal(V.b64Decode("AA=A"), null);
  assert.equal(V.b64Decode("QUFB".repeat(40), 16), null, "zu lang für die Grenze");
  assert.equal(V.normalizeId("+/+/AQ=="), "-_-_AQ");
  assert.equal(V.normalizeId("***"), "");
});

// --- Vertrauensliste ---------------------------------------------------------------------------------

for (const c of trustlists.cases) {
  test(`Vertrauensliste (Vektor): ${c.name}`, () => {
    const r = V.verifyTrustlist(c.signed, RELEASE_PEM);
    assert.equal(r.ok ? "ok" : "invalid", c.expect, r.error);
    // Review M3: Mindestmodus wie im Agenten (fehlt das Feld: off)
    if (r.ok && c.min_mode) assert.equal(r.list.minMode, c.min_mode);
  });
}

test("Vertrauensliste: gelesen wie im Agenten (rp_id klein, widerrufen, Kurzform)", () => {
  const t = trust();
  assert.equal(t.rpId, "example.test");
  assert.equal(t.keys.length, 3);
  assert.equal(t.keys.filter((k) => k.active).length, 2);
  assert.equal(t.generatedAt.toISOString(), "2026-10-01T08:00:00.000Z");
  const revoked = t.keys.find((k) => !k.active);
  assert.equal(revoked.user, "techniker2");
  assert.ok(V.trustFind(t, revoked.kid));
  // Schreibweise der kid egal (base64 statt base64url, mit Auffüllung)
  const a = t.keys[0];
  const b64 = Buffer.from(V.b64Decode(a.kid)).toString("base64");
  assert.equal(V.trustFind(t, b64).kid, a.kid);
  assert.equal(V.trustFind(t, "***"), null);
  assert.equal(V.shortKid(a.kid), a.kid.slice(0, 8));
});

function resign(list) {
  // Neu signieren geht nur mit dem privaten Testschlüssel — den hat niemand. Darum: eigene Liste mit
  // eigenem Schlüssel, geprüft gegen dessen öffentlichen.
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  const sig = crypto.sign("sha256", Buffer.from(V.canonicalize(list), "utf8"), { key: privateKey, dsaEncoding: "der" }).toString("base64");
  return { signed: { trustlist: list, sig, signed_at: "2026-10-01T08:01:00.000Z" }, pem: publicKey.export({ type: "spki", format: "pem" }) };
}

test("Vertrauensliste: strenge Form (Version, rp_id, Zeit, doppelte kid, P-256, fremdes Verfahren)", () => {
  const base = trustlists.cases[0].signed.trustlist;
  const ok = resign(clone(base));
  assert.equal(V.verifyTrustlist(ok.signed, ok.pem).ok, true);
  assert.equal(V.verifyTrustlist(JSON.stringify(ok.signed), ok.pem).ok, true, "auch als Text");
  const variant = (change) => { const l = clone(base); change(l); const s = resign(l); return V.verifyTrustlist(s.signed, s.pem); };
  assert.match(variant((l) => { l.v = 2; }).error, /Version/);
  assert.match(variant((l) => { l.rp_id = "https://example.test"; }).error, /rp_id/);
  assert.match(variant((l) => { l.generated_at = "gestern"; }).error, /generated_at/);
  assert.match(variant((l) => { l.keys.push(clone(l.keys[0])); }).error, /doppelt/);
  assert.match(variant((l) => { l.keys[0].spki = crypto.generateKeyPairSync("ec", { namedCurve: "P-384" }).publicKey.export({ type: "spki", format: "der" }).toString("base64"); }).error, /P-256/);
  // Fremdes Verfahren: Eintrag zählt nicht (wie im Agenten), die Liste bleibt gültig.
  const other = variant((l) => { l.keys[0].alg = "RS256"; });
  assert.equal(other.ok, true);
  assert.equal(other.list.keys.length, 2);
  // revoked_at mit Unsinn: im Zweifel widerrufen, nie aktiv.
  const odd = variant((l) => { l.keys[0].revoked_at = "irgendwann"; });
  assert.equal(odd.list.keys[0].active, false);
  assert.match(V.verifyTrustlist({ trustlist: base }, RELEASE_PEM).error, /sig/);
  assert.match(V.verifyTrustlist("x".repeat(600 * 1024), RELEASE_PEM).error, /groß/);
  assert.match(V.verifyTrustlist("[]", RELEASE_PEM).error, /Objekt/);
});

// Review M3: signierter Mindestmodus — fehlt das Feld, gilt off; jeder fremde Wert macht die Liste ungültig (wie TrustList.cs).
test("Vertrauensliste: min_mode streng gelesen (off|warn|enforce, fehlt = off)", () => {
  const base = trustlists.cases[0].signed.trustlist;
  const variant = (value, present = true) => {
    const l = clone(base);
    if (present) l.min_mode = value; else delete l.min_mode;
    const s = resign(l);
    return V.verifyTrustlist(s.signed, s.pem);
  };
  assert.equal(variant(undefined, false).list.minMode, "off");
  for (const m of ["off", "warn", "enforce"]) assert.equal(variant(m).list.minMode, m);
  for (const bad of ["Enforce", "strict", "", null, 2, true, ["enforce"]]) {
    assert.match(variant(bad).error, /min_mode/, JSON.stringify(bad));
  }
  assert.equal(V.withRevoked(variant("enforce").list, []).minMode, "enforce");
});

// --- Befehle (37 Vektoren) ---------------------------------------------------------------------------

for (const c of commands.cases) {
  test(`Befehl (Vektor): ${c.name}`, () => {
    const t = c.without_trustlist ? null : trust();
    const r = V.verifyCommand(c.command, IDENTITY, t, NOW);
    assert.equal(r.cls, c.expect, `${c.name}: erwartet ${c.expect}, erhalten ${r.cls} (${r.reason})`);
  });
}

test("Befehl: Origin muss der doku-Host sein, wenn er bekannt ist (strenger als Format §4.2)", () => {
  const t = trust();
  const viaDoku = caseOf("gültig: RUN_POWERSHELL, Schlüssel A").command;
  const viaApex = caseOf("gültig: Origin ist die Domain selbst").command;
  assert.equal(V.verifyCommand(viaDoku, IDENTITY, t, NOW, { originHost: "doku.example.test" }).cls, "ok");
  assert.equal(V.verifyCommand(viaDoku, IDENTITY, t, NOW, { originHost: "DOKU.example.test" }).cls, "ok");
  const apex = V.verifyCommand(viaApex, IDENTITY, t, NOW, { originHost: "doku.example.test" });
  assert.equal(apex.cls, "invalid");
  assert.match(apex.reason, /Server/);
  assert.equal(V.verifyCommand(viaDoku, IDENTITY, t, NOW, { originHost: "kunde.sites.example.test" }).cls, "invalid");
});

test("Befehl: Signaturobjekt als JSON-Zeichenkette wird ausgepackt, Unsinn bleibt ungültig", () => {
  const t = trust();
  const base = caseOf("gültig: RUN_POWERSHELL, Schlüssel A").command;
  const changed = (fn) => { const c = clone(base); fn(c); return V.verifyCommand(c, IDENTITY, t, NOW).cls; };
  assert.equal(changed((c) => { c.signature = JSON.stringify(c.signature); }), "ok");
  assert.equal(changed((c) => { c.signature = "kein json"; }), "invalid");
  assert.equal(changed((c) => { c.signature.v = 2; }), "invalid");
  assert.equal(changed((c) => { c.signature = null; }), "missing");
  assert.equal(changed((c) => { c.signature = ""; }), "missing");
  assert.equal(changed((c) => { c.signature.kid = "***"; }), "invalid");
  assert.equal(changed((c) => { c.signature.payload = "x".repeat(9000); }), "invalid");
  assert.equal(V.verifyCommand(null, IDENTITY, t, NOW).cls, "invalid");
  assert.equal(V.verifyCommand([], IDENTITY, t, NOW).cls, "invalid");
});

test("Befehl: Uhrtoleranz 5 Minuten auf beiden Seiten (not_before = jetzt − 1 min, expires_at = jetzt + 10 min)", () => {
  const t = trust();
  const cmd = caseOf("gültig: RUN_POWERSHELL, Schlüssel A").command;
  const at = (min) => new Date(NOW.getTime() + min * 60000);
  assert.equal(V.verifyCommand(cmd, IDENTITY, t, at(-5.9)).cls, "ok");
  assert.equal(V.verifyCommand(cmd, IDENTITY, t, at(-6.1)).cls, "expired");
  assert.equal(V.verifyCommand(cmd, IDENTITY, t, at(14.9)).cls, "ok");
  assert.equal(V.verifyCommand(cmd, IDENTITY, t, at(15.1)).cls, "expired");
});

test("Befehl: Befehlssignaturen tragen ihr Ende, reine Skriptsignaturen nicht", () => {
  const t = trust();
  const ps = V.verifyCommand(caseOf("gültig: RUN_POWERSHELL, Schlüssel A").command, IDENTITY, t, NOW);
  assert.equal(ps.expiresAt.toISOString(), new Date(NOW.getTime() + 10 * 60000).toISOString());
  assert.ok(ps.kid);
  const scriptOnly = V.verifyCommand(caseOf("gültig: RUN_SCRIPT nur mit Skriptsignatur (Stufe 1)").command, IDENTITY, t, NOW);
  assert.equal(scriptOnly.cls, "ok");
  assert.equal(scriptOnly.expiresAt, null);
  const both = V.verifyCommand(caseOf("gültig: RUN_SCRIPT mit Skript- und Befehlssignatur samt Geheimnissen").command, IDENTITY, t, NOW);
  assert.equal(both.cls, "ok");
  assert.ok(both.expiresAt);
});

test("Befehl: unbekannte Identität des Agenten geht nie durch; MachineGuid-Schreibweise egal", () => {
  const t = trust();
  const cmd = caseOf("gültig: RUN_POWERSHELL, Schlüssel A").command;
  assert.equal(V.verifyCommand(cmd, IDENTITY, t, NOW).cls, "ok");
  assert.equal(V.verifyCommand(cmd, { ...IDENTITY, agentId: null }, t, NOW).cls, "mismatch");
  assert.equal(V.verifyCommand(cmd, { ...IDENTITY, customerId: null }, t, NOW).cls, "mismatch");
  assert.equal(V.verifyCommand(cmd, { ...IDENTITY, machineGuid: "" }, t, NOW).cls, "mismatch");
  assert.equal(V.verifyCommand(cmd, { ...IDENTITY, machineGuid: `{${IDENTITY.machineGuid.toUpperCase()}}` }, t, NOW).cls, "ok");
});

test("Befehl: widerrufener Schlüssel im Server (Liste sagt aktiv) zählt als unbekannt", () => {
  const t = trust();
  const cmd = caseOf("gültig: RUN_POWERSHELL, Schlüssel A").command;
  const kid = cmd.signature.kid;
  const view = V.withRevoked(t, [kid]);
  assert.equal(V.verifyCommand(cmd, IDENTITY, view, NOW).cls, "unknown_key");
  assert.equal(V.verifyCommand(cmd, IDENTITY, t, NOW).cls, "ok", "die Liste selbst bleibt unverändert");
});

test("Klassen in Worten", () => {
  assert.deepEqual(V.CLASSES, ["ok", "missing", "invalid", "unknown_key", "expired", "mismatch", "no_trustlist"]);
  assert.equal(V.describe("ok"), "gültig");
  assert.equal(V.describe("unknown_key"), "unbekannter oder widerrufener Schlüssel");
  assert.equal(V.describe("no_trustlist"), "keine gültige Vertrauensliste");
});

// --- Signaturzähler (WebAuthn §6.1.1) -----------------------------------------------------------------

test("Signaturzähler: steigend in Ordnung, 0/0 in Ordnung (Authenticator ohne Zähler), Rückschritt ist Alarm", () => {
  assert.deepEqual(V.signCountCheck(0, 0), { ok: true, next: 0 });
  assert.deepEqual(V.signCountCheck(0, 5), { ok: true, next: 5 });
  assert.deepEqual(V.signCountCheck(5, 6), { ok: true, next: 6 });
  assert.equal(V.signCountCheck(6, 6).ok, false);
  assert.equal(V.signCountCheck(6, 3).regression, true);
  assert.equal(V.signCountCheck(5, 0).regression, true, "erst mit Zähler, dann ohne: Klon-Verdacht");
  assert.equal(V.signCountCheck(5, -1).ok, false);
  assert.equal(V.signCountCheck(5, 2 ** 32).ok, false);
});

test("authenticatorData lesen: Zähler aus den Bytes 33–36", () => {
  const ad = Buffer.concat([crypto.createHash("sha256").update("example.test").digest(), Buffer.from([0x05]), Buffer.from([0, 0, 1, 2])]);
  assert.equal(V.authCounter(ad), 258);
  assert.equal(V.authCounter(Buffer.alloc(10)), null);
});
