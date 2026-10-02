"use strict";
// Signierte RMM-Befehle (Paket H2): die reinen Teile von lib/signing.js — Entscheidung beim Anlegen,
// Nutzlasten, Server-Einordnung, Modi. Die Datenbank-Wege prüft signing-db.test.js.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const S = require("./signing");
const V = require("./webauthn-verify");

const AGENT = { id: 42, customer_id: 7, machine_guid: "{6C1F2D4E-9A3B-4C5D-8E7F-0A1B2C3D4E5F}", agent_version: "2.8.0", os: "Microsoft Windows 11 Pro" };

test("Einordnung als Server wie der Agent: im Zweifel Server", () => {
  assert.equal(S.serverClass({ os: "Microsoft Windows Server 2022 Standard" }), true);
  assert.equal(S.serverClass({ os: "Microsoft Windows 11 Pro" }), false);
  assert.equal(S.serverClass({ os: "" }), true, "unbekanntes Betriebssystem gilt als Server (Agent: ProductType unlesbar = Server)");
  assert.equal(S.serverClass({ os: "Microsoft Windows 11 Enterprise multi-session" }), true);
  assert.equal(S.serverClass({ os: "Microsoft Windows 10 Enterprise for Virtual Desktops" }), true);
  assert.equal(S.serverClass({ os: "Microsoft Windows 11 Pro", role: "domain-controller" }), true, "ausdrückliche Server-Rolle zählt");
  assert.equal(S.serverClass(null), true);
});

test("Modus aus der effektiven Richtlinie; Unbekanntes ist aus; strengster Modus über Ebenen", () => {
  assert.equal(S.modeOf({ values: { signedCommands: "enforce" } }), "enforce");
  assert.equal(S.modeOf({ values: { signedCommands: "quatsch" } }), "off");
  assert.equal(S.modeOf({}), "off");
  assert.equal(S.strictest(["off", "warn"]), "warn");
  assert.equal(S.strictest(["warn", "enforce", "off"]), "enforce");
  assert.equal(S.strictest([]), "off");
});

test("Entscheidung beim Anlegen (Befehlssignatur): signieren, unsigniert mit Hinweis oder ablehnen", () => {
  const d = (o) => S.decideCommand({ mode: "warn", agentVersion: "2.8.0", machineGuid: "g", human: true, capable: true, usableKeys: ["k1"], ...o });
  assert.equal(d({}).action, "await");
  assert.deepEqual(d({}).allow, ["k1"]);
  assert.equal(d({ mode: "enforce" }).action, "await");
  assert.equal(d({ mode: "off" }).action, "none");
  // ohne Schlüssel
  assert.equal(d({ usableKeys: [] }).action, "unsigned");
  assert.match(d({ usableKeys: [] }).notice, /Signierschlüssel/);
  assert.equal(d({ mode: "enforce", usableKeys: [] }).action, "refuse");
  assert.match(d({ mode: "enforce", usableKeys: [] }).reason, /Signierschlüssel/);
  // Weg ohne Signiermöglichkeit (Assistent, API)
  assert.equal(d({ capable: false }).action, "unsigned");
  assert.equal(d({ mode: "enforce", capable: false }).action, "refuse");
  assert.match(d({ mode: "enforce", capable: false }).reason, /signieren/);
  // Automatik (kein Mensch)
  assert.equal(d({ human: false }).action, "unsigned");
  assert.equal(d({ human: false }).notice, "");
  assert.equal(d({ mode: "enforce", human: false }).action, "refuse");
  assert.equal(d({ mode: "enforce", human: false }).block, true);
  // alter Agent: in warn sinnlos zu signieren, in enforce lehnt schon refusal() ab
  assert.equal(d({ agentVersion: "2.7.4" }).action, "unsigned");
  assert.match(d({ agentVersion: "2.7.4" }).notice, /2\.8/);
  assert.equal(d({ mode: "enforce", agentVersion: "2.7.4" }).action, "refuse");
  assert.match(d({ mode: "enforce", agentVersion: "2.7.4" }).reason, /zu alt für signierte Befehle/);
  // ohne MachineGuid prüft das Gerät nichts
  assert.equal(d({ machineGuid: "" }).action, "unsigned");
  assert.equal(d({ mode: "enforce", machineGuid: "" }).action, "refuse");
});

test("Tor in refusal(): Versionsmatrix und unsignierte Skriptversion nur in enforce", () => {
  const g = (o) => S.gateReason({ mode: "enforce", required: true, kind: "command", agentVersion: "2.8.0", versionSigned: false, ...o });
  assert.equal(g({}), null);
  assert.match(g({ agentVersion: "2.7.4" }), /Agent zu alt für signierte Befehle/);
  assert.match(g({ agentVersion: "" }), /Agent zu alt/);
  assert.equal(g({ mode: "warn", agentVersion: "2.7.4" }), null);
  assert.equal(g({ required: false, agentVersion: "2.7.4" }), null);
  assert.match(g({ kind: "script" }), /Skriptversion nicht signiert/);
  assert.equal(g({ kind: "script", versionSigned: true }), null);
  assert.equal(g({ kind: "script", mode: "warn" }), null);
});

// Review Welle H: ungebundene Argumente eines CMD-Skripts werden über %EMHA_NAME% Teil der Batch-Zeile.
test("CMD-Skript: Argumente/Geheimnisse mit & | < > ^ \" ( ) % ! oder Steuerzeichen sind ungebunden — wie im Agenten", () => {
  const u = S.unboundCmdArgument;
  for (const bad of ["a & calc", "a|b", "a>b", "a<b", "a^b", "\"x\"", "(x)", "%PATH%", "!x!", "a\r\nb", "tab\there"]) {
    assert.match(u("cmd", { Ziel: bad }, null), /Argument „Ziel“/, JSON.stringify(bad));
  }
  assert.match(u("cmd", { Ziel: "ok" }, { Kennwort: "x&y" }), /Geheimnis „Kennwort“/);
  assert.ok(!u("cmd", {}, { Kennwort: "geheim&" }).includes("geheim"), "nie der Wert in der Meldung");
  // unbedenklich: übliche Werte, Zahlen und Wahrheitswerte, PowerShell, fehlende Objekte
  assert.equal(u("cmd", { Ziel: "srv-01.example.test", Pfad: "C:\\Daten\\Export_2026", Port: 443, An: true }, { Kennwort: "Sommer2026-x" }), "");
  assert.equal(u("powershell", { Ziel: "a & calc" }, { Kennwort: "|" }), "");
  assert.equal(u("cmd", null, undefined), "");
  assert.equal(u("cmd", ["a&b"], null), "", "nur Objekte sind Argumente");
});

test("Befehls-Nutzlast (Format §2): kanonisch, Hashes wie der Agent, UUID als command_id, MachineGuid klein ohne Klammern", () => {
  const delivered = { id: "9B2F6A1C-0D3E-4F5A-8B6C-000000000001", type: "RUN_POWERSHELL", params: { timeoutSeconds: 300, command: "Grüße ✓" } };
  const nb = new Date("2026-10-02T10:00:00.000Z");
  const ex = new Date("2026-10-02T10:35:00.000Z");
  const text = S.commandPayload({ delivered, agent: AGENT, nonce: "AAAAAAAAAAAAAAAAAAAAAA", notBefore: nb, expiresAt: ex });
  assert.equal(V.isCanonical(text), true);
  const p = JSON.parse(text);
  assert.deepEqual(Object.keys(p), V.COMMAND_KEYS);
  assert.equal(p.command_id, delivered.id);
  assert.equal(p.machine_guid, "6c1f2d4e-9a3b-4c5d-8e7f-0a1b2c3d4e5f");
  assert.equal(p.agent_id, 42);
  assert.equal(p.customer_id, 7);
  assert.equal(p.kind, "command");
  assert.equal(p.v, 1);
  assert.equal(p.params_sha256, V.sha256Hex(V.canonicalize(delivered.params)));
  assert.equal(p.script_sha256, null);
  assert.equal(p.secrets_sha256, null);
  assert.equal(p.not_before, nb.toISOString());
  assert.equal(p.expires_at, ex.toISOString());
  // ohne params: Hash von {} (wie der Agent), mit Skript und Geheimnissen deren Hashes
  const s = JSON.parse(S.commandPayload({ delivered: { id: "x", type: "RUN_SCRIPT", script: { body: "a\r\nb" }, secrets: { B: 1, A: "x" } }, agent: AGENT, nonce: "n", notBefore: nb, expiresAt: ex }));
  assert.equal(s.params_sha256, V.sha256Hex("{}"));
  assert.equal(s.script_sha256, V.sha256Hex("a\r\nb"));
  assert.equal(s.secrets_sha256, V.sha256Hex('{"A":"x","B":1}'));
});

test("Skript-Nutzlast (Format §2): kind script, Name, Skript-ID, Hash des Texts, Versionsnummer", () => {
  const text = S.scriptPayload({ name: "Datenträger prüfen", scriptId: 12, body: "x\r\n", version: 3 });
  assert.equal(text, `{"kind":"script","name":"Datenträger prüfen","script_id":12,"sha256":"${V.sha256Hex("x\r\n")}","v":1,"version":3}`);
});

test("Nonce: 16 Byte base64url", () => {
  const n = S.newNonce();
  assert.match(n, /^[A-Za-z0-9_-]{22}$/);
  assert.equal(V.b64Decode(n).length, 16);
});

test("ETag der Vertrauensliste: stabil, in Anführungszeichen, 32 Hex", () => {
  const list = { v: 1, rp_id: "example.test", generated_at: "2026-10-01T08:00:00.000Z", keys: [] };
  const a = S.etagOf(list, "c2ln");
  assert.match(a, /^"[0-9a-f]{32}"$/);
  assert.equal(S.etagOf({ keys: [], generated_at: list.generated_at, rp_id: list.rp_id, v: 1 }, "c2ln"), a, "Schlüsselreihenfolge egal");
  assert.notEqual(S.etagOf(list, "YW5kZXJz"), a);
});

test("Export der Vertrauensliste: v1, rp_id, alle Schlüssel samt widerrufenen, feste Reihenfolge", () => {
  const spki = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" }).publicKey.export({ type: "spki", format: "der" }).toString("base64");
  const rows = [
    { kid: "bbbb", username: "t2", spki, name: "Zwei", created_at: new Date("2026-09-30T09:05:00Z"), revoked_at: new Date("2026-10-01T12:00:00Z") },
    { kid: "aaaa", username: "t1", spki, name: "Eins", created_at: new Date("2026-09-30T09:00:00Z"), revoked_at: null },
  ];
  const list = S.buildTrustlist(rows, { rpId: "example.test", now: new Date("2026-10-02T10:00:00.000Z") });
  assert.deepEqual(Object.keys(list), ["v", "rp_id", "generated_at", "keys"]);
  assert.equal(list.v, 1);
  assert.equal(list.rp_id, "example.test");
  assert.equal(list.generated_at, "2026-10-02T10:00:00.000Z");
  assert.deepEqual(list.keys.map((k) => k.kid), ["aaaa", "bbbb"]);
  assert.deepEqual(Object.keys(list.keys[0]), ["kid", "user", "alg", "spki", "name", "created_at", "revoked_at"]);
  assert.equal(list.keys[0].alg, "ES256");
  assert.equal(list.keys[0].revoked_at, null);
  assert.equal(list.keys[1].revoked_at, "2026-10-01T12:00:00.000Z");
});

test("Anzeige: Klasse des Geräts als Wort (ab warnen), Signatur des Servers mit Name und Schlüssel", () => {
  const row = { signature_required: true, signature_mode: "warn", signature_state: "missing", signature_kid: null, signed_by: null };
  assert.deepEqual(S.displayOf(row, new Map()), { required: true, mode: "warn", state: "missing", stateWord: "fehlt", signed: false, signedBy: null, keyName: null, keyActive: null });
  const keys = new Map([["kid1", { name: "Arbeitsplatz", active: true }]]);
  const signed = S.displayOf({ ...row, signature_state: "ok", signature_kid: "kid1", signed_by: "t1@example.test" }, keys);
  assert.equal(signed.signed, true);
  assert.equal(signed.signedBy, "t1@example.test");
  assert.equal(signed.keyName, "Arbeitsplatz");
  assert.equal(signed.keyActive, true);
  assert.equal(signed.stateWord, "gültig");
  // im Modus aus wird das Ergebnisfeld gespeichert, aber nicht gezeigt (Festlegung §7.8)
  assert.equal(S.displayOf({ ...row, signature_mode: "off" }, keys).state, null);
});

// Nachbesserung Welle H (Browser-Check Staging, Befund 2): „1 unsignierte Befehl in 24 h“ — Singular braucht „unsignierter Befehl“.
test("Attention: Singular und Plural stimmen – „1 unsignierter Befehl“, „2 unsignierte Befehle“, „1 Skript unsigniert“", async () => {
  const since = new Date("2026-10-02T08:00:00Z");
  const db = (blocked, unsigned) => ({
    async query(sql) {
      if (/rmm_signature_blocks/.test(sql)) return { rows: blocked };
      if (/FROM rmm_commands/.test(sql)) return { rows: unsigned };
      return { rows: [] };
    },
  });
  const opts = { link: (id, hash) => `#/kunden/${id}${hash}`, customer: (id) => ({ id, name: `Kunde ${id}` }) };
  const problem = async (blocked, unsigned) => (await S.attentionItems(db(blocked, unsigned), opts)).map((i) => i.problem);

  assert.deepEqual(await problem([], [{ customer_id: 7, n: 1, since }]), ["1 unsignierter Befehl in 24 h"]);
  assert.deepEqual(await problem([], [{ customer_id: 7, n: 2, since }]), ["2 unsignierte Befehle in 24 h"]);
  assert.deepEqual(await problem([], [{ customer_id: 7, n: 12, since }]), ["12 unsignierte Befehle in 24 h"]);
  // Der andere Befund (erzwingen) war schon richtig und bleibt es.
  assert.deepEqual(await problem([{ customer_id: 7, scripts: 1, commands: 0, since }], []), ["1 Skript unsigniert – Automatik ausgesetzt"]);
  assert.deepEqual(await problem([{ customer_id: 7, scripts: 3, commands: 1, since }], []), ["3 Skripte unsigniert, 1 Befehlsart ohne Signatur – Automatik ausgesetzt"]);
  const [item] = await S.attentionItems(db([], [{ customer_id: 7, n: 1, since }]), opts);
  assert.equal(item.id, "doku:signature-unsigned:7");
  assert.equal(item.severity, "info");
});
