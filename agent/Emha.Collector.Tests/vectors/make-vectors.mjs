#!/usr/bin/env node
// Testvektoren für signierte Befehle (Signaturformat v1, Agent 2.8 / Server H2).
//
//   node make-vectors.mjs        schreibt canonical.json, trustlist.json, commands.json hierher
//
// Eine bewusst unabhängige Zweitimplementierung in JavaScript: kanonisches JSON wie der Server es
// rechnet (Schlüssel nach UTF-16-Codeeinheiten sortiert, JSON.stringify für Werte), WebAuthn-
// Strukturen (clientDataJSON, authenticatorData) von Hand gebaut, echte ECDSA-P-256-Schlüssel.
// Der C#-Verifier (Core/CommandSignature.cs) muss jede Datei mit dem erwarteten Ergebnis prüfen;
// der Server (doku/lib/webauthn-verify.js) kann dieselben Dateien lesen.
//
// Alle Schlüssel sind reine Testschlüssel, werden bei jedem Lauf neu erzeugt und nicht gespeichert.
// Domain: example.test (reserviert, RFC 2606). Neu erzeugen nur, wenn sich das Format ändert —
// danach die Tests laufen lassen und die drei JSON-Dateien zusammen einchecken.
import { createHash, generateKeyPairSync, sign, randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const RP = "example.test";
const ORIGIN = `https://doku.${RP}`;
const NOW = "2026-10-02T10:00:00.000Z";
const at = (minutes) => new Date(Date.parse(NOW) + minutes * 60000).toISOString();

// --- Kanonisches JSON (Format §1/§2) -----------------------------------------------------------
function canon(v) {
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canon).join(",")}]`;
  return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(",")}}`;
}
const sha256 = (buf) => createHash("sha256").update(buf).digest();
const sha256hex = (text) => createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");

// --- Schlüssel ----------------------------------------------------------------------------------
function key(label) {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  return {
    label, privateKey,
    kid: randomBytes(32).toString("base64url"),
    spki: publicKey.export({ type: "spki", format: "der" }).toString("base64"),
    pem: publicKey.export({ type: "spki", format: "pem" }),
  };
}
const release = key("Release (Test)");
const A = key("Techniker A");
const B = key("Techniker A, Zweitschlüssel");
const C = key("Techniker B, widerrufen");
const D = key("nicht in der Liste");

// --- Vertrauensliste (Format §1) ------------------------------------------------------------------
const trustlist = {
  v: 1,
  rp_id: RP,
  generated_at: "2026-10-01T08:00:00.000Z",
  keys: [
    { kid: A.kid, user: "techniker1", alg: "ES256", spki: A.spki, name: "Arbeitsplatz (Windows Hello)", created_at: "2026-09-30T09:00:00.000Z", revoked_at: null },
    { kid: B.kid, user: "techniker1", alg: "ES256", spki: B.spki, name: "Ersatzschlüssel im Tresor", created_at: "2026-09-30T09:05:00.000Z", revoked_at: null },
    { kid: C.kid, user: "techniker2", alg: "ES256", spki: C.spki, name: "Notebook (verloren)", created_at: "2026-09-20T09:00:00.000Z", revoked_at: "2026-09-30T12:00:00.000Z" },
  ],
};
const signList = (list, signer = release, encoding = "der") => ({
  trustlist: list,
  sig: sign("sha256", Buffer.from(canon(list), "utf8"), { key: signer.privateKey, dsaEncoding: encoding }).toString("base64"),
  signed_at: "2026-10-01T08:01:00.000Z",
});
const signedTrustlist = signList(trustlist);
const tampered = structuredClone(signedTrustlist);
tampered.trustlist.keys[2].revoked_at = null;   // widerrufenen Schlüssel wieder „aktiv“ machen
// Signierter Mindestmodus (Review M3, optionales Feld min_mode): gültig mit off|warn|enforce, fehlt = off.
const withMinMode = signList({ ...trustlist, min_mode: "enforce" });
const loweredMinMode = structuredClone(withMinMode);
loweredMinMode.trustlist.min_mode = "off";      // übernommener Server senkt den Mindestmodus

writeFileSync(join(here, "trustlist.json"), JSON.stringify({
  description: "Vertrauensliste v1: signiert mit einem TEST-Releaseschlüssel (release_public_key_pem). Erwartung je Fall: ok oder invalid; bei ok der Mindestmodus min_mode (fehlt das Feld: off).",
  release_public_key_pem: release.pem,
  cases: [
    { name: "gültig (DER-Signatur, Format §1)", signed: signedTrustlist, expect: "ok", min_mode: "off" },
    { name: "gültig (IEEE-P1363-Signatur, wie sign-release.mjs) – Agent nimmt hilfsweise an", signed: signList(trustlist, release, "ieee-p1363"), expect: "ok", agent_only: true, min_mode: "off" },
    { name: "manipuliert: widerrufener Schlüssel nachträglich aktiv", signed: tampered, expect: "invalid" },
    { name: "falscher Signierer (Technikerschlüssel statt Releaseschlüssel)", signed: signList(trustlist, A), expect: "invalid" },
    { name: "gültig mit signiertem Mindestmodus (min_mode enforce)", signed: withMinMode, expect: "ok", min_mode: "enforce" },
    { name: "manipuliert: Mindestmodus nachträglich auf off gesenkt", signed: loweredMinMode, expect: "invalid" },
    { name: "Mindestmodus mit unbekanntem Wert (min_mode strict) – ganze Liste ungültig", signed: signList({ ...trustlist, min_mode: "strict" }), expect: "invalid" },
  ],
}, null, 2) + "\n");

// --- WebAuthn-Assertion von Hand (Format §3/§4) -------------------------------------------------
function assertion(k, payload, o = {}) {
  const challenge = sha256(Buffer.from(o.challengeFor ?? payload, "utf8")).toString("base64url");
  const clientData = { type: o.type ?? "webauthn.get", challenge, origin: o.origin ?? ORIGIN, crossOrigin: o.crossOrigin ?? false };
  const clientDataJSON = Buffer.from(JSON.stringify(clientData), "utf8");
  const count = Buffer.alloc(4);
  count.writeUInt32BE(o.signCount ?? 7);
  const authData = Buffer.concat([sha256(Buffer.from(o.rpId ?? RP, "utf8")), Buffer.from([o.flags ?? 0x05]), count]);
  let signature = sign("sha256", Buffer.concat([authData, sha256(clientDataJSON)]), { key: (o.signer ?? k).privateKey, dsaEncoding: "der" });
  if (o.flipSignatureBit) { signature = Buffer.from(signature); signature[signature.length - 3] ^= 0x01; }
  return {
    v: 1, kid: (o.kidOf ?? k).kid, payload,
    client_data: clientDataJSON.toString("base64url"),
    authenticator_data: authData.toString("base64url"),
    signature: signature.toString("base64url"),
  };
}

// --- Nutzlasten (Format §2) -----------------------------------------------------------------------
const agent = { agent_id: 42, customer_id: 7, machine_guid: "6c1f2d4e-9a3b-4c5d-8e7f-0a1b2c3d4e5f", product_type: "ServerNT" };
function commandPayload(cmd, o = {}) {
  return canon({
    agent_id: o.agent_id ?? agent.agent_id,
    command_id: o.command_id ?? cmd.id,
    customer_id: o.customer_id ?? agent.customer_id,
    expires_at: o.expires_at ?? at(10),
    kind: o.kind ?? "command",
    machine_guid: o.machine_guid ?? agent.machine_guid,
    nonce: o.nonce ?? randomBytes(16).toString("base64url"),
    not_before: o.not_before ?? at(-1),
    params_sha256: sha256hex(canon(o.params ?? cmd.params ?? {})),
    script_sha256: cmd.script ? sha256hex(cmd.script.body) : null,
    secrets_sha256: (o.secrets ?? cmd.secrets) ? sha256hex(canon(o.secrets ?? cmd.secrets)) : null,
    type: o.type ?? cmd.type,
    v: 1,
  });
}
function scriptPayload(script, o = {}) {
  return canon({
    kind: o.kind ?? "script",
    name: o.name ?? "Datenträger prüfen",
    script_id: o.script_id ?? script.scriptId,
    sha256: sha256hex(o.body ?? script.body),
    v: 1,
    version: o.version ?? script.version,
  });
}

let n = 0;
const uuid = () => `9b2f6a1c-0d3e-4f5a-8b6c-${String(++n).padStart(12, "0")}`;
const ps = (command) => ({ id: uuid(), type: "RUN_POWERSHELL", params: { command, timeoutSeconds: 300 }, expiresAt: at(30) });
const psText = "Get-Service | Where-Object { $_.Status -eq 'Running' } | Select-Object -First 5\r\nWrite-Output \"Grüße – fertig ✓\"";
const scriptBody = "# Datenträger prüfen\r\n$ErrorActionPreference = 'Stop'\r\nGet-Volume | Where-Object DriveLetter | Format-Table -AutoSize\r\nexit 0\r\n";
const runScript = () => ({
  id: uuid(), type: "RUN_SCRIPT",
  params: { versionId: 31, sha256: sha256hex(scriptBody), args: { Laufwerk: "C", Tief: true } },
  expiresAt: at(60),
  script: { language: "powershell", body: scriptBody, sha256: sha256hex(scriptBody), timeoutSeconds: 300, parameters: [{ name: "Laufwerk", type: "string" }, { name: "Tief", type: "boolean" }], scriptId: 12, version: 3 },
});

const cases = [];
function add(name, expect, command, extra = {}) { cases.push({ name, expect, ...extra, command }); }
function signed(cmd, k = A, o = {}, a = {}) { return { ...cmd, signature: assertion(k, commandPayload(cmd, o), a) }; }
function scriptSigned(cmd, k = A, o = {}, a = {}) { return { ...cmd, script_signature: assertion(k, scriptPayload(cmd.script, o), a) }; }

// gültig
add("gültig: RUN_POWERSHELL, Schlüssel A", "ok", signed(ps(psText)));
add("gültig: REBOOT auf einem Server, Zweitschlüssel B", "ok", signed({ id: uuid(), type: "REBOOT", params: {}, expiresAt: at(10) }, B));
add("gültig: TERMINAL_OPEN", "ok", signed({ id: uuid(), type: "TERMINAL_OPEN", params: { sessionId: "0b7c2f4e-5d6a-4b8c-9e0f-1a2b3c4d5e6f", shell: "powershell" }, expiresAt: at(2) }));
add("gültig: Origin ist die Domain selbst", "ok", signed(ps("hostname"), A, {}, { origin: `https://${RP}` }));
add("gültig: abgelaufen vor 4 min (innerhalb der Toleranz von 5 min)", "ok", signed(ps("hostname"), A, { not_before: at(-10), expires_at: at(-4) }));
add("gültig: RUN_SCRIPT nur mit Skriptsignatur (Stufe 1)", "ok", scriptSigned(runScript()));
{
  const cmd = { ...runScript(), secrets: { ApiSchluessel: "geheim-123", Pin: 4711 } };
  add("gültig: RUN_SCRIPT mit Skript- und Befehlssignatur samt Geheimnissen", "ok", signed(scriptSigned(cmd), B));
}
add("gültig: REG_SET_VALUE mit Unicode in params", "ok", signed({ id: uuid(), type: "REG_SET_VALUE", params: { hive: "HKLM", path: "SOFTWARE\\Beispiel\\Größe", name: "Wert ä", type: "REG_SZ", data: "Zeile1\nZeile2 \u2028 😀" }, expiresAt: at(10) }));

// fehlt
add("fehlt: RUN_CMD ohne Signatur", "missing", { ...ps("dir"), type: "RUN_CMD" });
add("fehlt: RUN_SCRIPT nur mit Befehlssignatur, ohne Skriptsignatur", "missing", signed(runScript()));

// ungültig
add("ungültig: Challenge gehört zu einer anderen Nutzlast", "invalid", signed(ps(psText), A, {}, { challengeFor: "{\"anders\":true}" }));
add("ungültig: rpId-Hash einer fremden Domain", "invalid", signed(ps(psText), A, {}, { rpId: "evil.test" }));
add("ungültig: Origin fremde Domain", "invalid", signed(ps(psText), A, {}, { origin: "https://example.test.evil.test" }));
add("ungültig: Origin ohne https", "invalid", signed(ps(psText), A, {}, { origin: `http://doku.${RP}` }));
add("ungültig: UV-Bit fehlt (nur Anwesenheit)", "invalid", signed(ps(psText), A, {}, { flags: 0x01 }));
add("ungültig: UP-Bit fehlt", "invalid", signed(ps(psText), A, {}, { flags: 0x04 }));
add("ungültig: clientData type webauthn.create", "invalid", signed(ps(psText), A, {}, { type: "webauthn.create" }));
add("ungültig: crossOrigin true", "invalid", signed(ps(psText), A, {}, { crossOrigin: true }));
add("ungültig: Signatur verfälscht", "invalid", signed(ps(psText), A, {}, { flipSignatureBit: true }));
add("ungültig: mit Schlüssel B signiert, kid von A", "invalid", signed(ps(psText), A, {}, { signer: B }));
{
  const cmd = ps(psText);
  const payload = commandPayload(cmd).replace("{", "{ ");   // nicht kanonisch, aber korrekt signiert
  add("ungültig: Nutzlast nicht kanonisch (Leerzeichen)", "invalid", { ...cmd, signature: assertion(A, payload) });
}
add("ungültig: Gültigkeitsfenster länger als 7 Tage (Replay-Schutz des Agenten)", "invalid",
  signed(ps(psText), A, { not_before: at(-1), expires_at: at(8 * 24 * 60) }), { agent_only: true });

// unbekannter Schlüssel
add("unbekannter Schlüssel: kid nicht in der Liste", "unknown_key", signed(ps(psText), D));
add("unbekannter Schlüssel: kid widerrufen", "unknown_key", signed(ps(psText), C));

// Zeitfenster
add("abgelaufen: expires_at vor 10 min", "expired", signed(ps(psText), A, { expires_at: at(-10), not_before: at(-20) }));
add("abgelaufen: not_before erst in 10 min", "expired", signed(ps(psText), A, { not_before: at(10), expires_at: at(20) }));

// Nutzlast passt nicht zum Befehl
{
  const cmd = signed(ps(psText));
  add("passt nicht: params nach dem Signieren geändert", "mismatch", { ...cmd, params: { ...cmd.params, command: "Remove-Item C:\\ -Recurse" } });
}
add("passt nicht: machine_guid eines anderen Geräts", "mismatch", signed(ps(psText), A, { machine_guid: "00000000-1111-2222-3333-444444444444" }));
add("passt nicht: agent_id", "mismatch", signed(ps(psText), A, { agent_id: 43 }));
add("passt nicht: customer_id", "mismatch", signed(ps(psText), A, { customer_id: 8 }));
add("passt nicht: type (signiert als RUN_CMD, geliefert RUN_POWERSHELL)", "mismatch", signed(ps(psText), A, { type: "RUN_CMD" }));
add("passt nicht: command_id", "mismatch", signed(ps(psText), A, { command_id: "9b2f6a1c-0d3e-4f5a-8b6c-ffffffffffff" }));
add("passt nicht: Skriptsignatur als Befehlssignatur (kind script)", "mismatch", { ...ps(psText), signature: assertion(A, scriptPayload(runScript().script)) });
{
  const cmd = scriptSigned(runScript());
  add("passt nicht: Skripttext nach dem Signieren geändert", "mismatch", { ...cmd, script: { ...cmd.script, body: cmd.script.body + "Remove-Item C:\\Daten -Recurse\r\n" } });
}
add("passt nicht: Skriptversion", "mismatch", scriptSigned(runScript(), A, { version: 4 }));
{
  const cmd = { ...runScript(), secrets: { ApiSchluessel: "geheim-123" } };
  const both = signed(scriptSigned(cmd));
  add("passt nicht: Geheimnisse nach dem Signieren geändert", "mismatch", { ...both, secrets: { ApiSchluessel: "anders" } });
}

// ohne Liste
add("ohne Vertrauensliste: gültig signiert, aber keine Liste", "no_trustlist", signed(ps(psText)), { without_trustlist: true });

writeFileSync(join(here, "commands.json"), JSON.stringify({
  description: "Signierte Befehle v1. Prüfen mit: Vertrauensliste aus trustlist.json (erster Fall, Releaseschlüssel dort), Agent-Identität 'agent', Zeit 'now'. Erwartung je Fall: ok | missing | invalid | unknown_key | expired | mismatch | no_trustlist.",
  rp_id: RP,
  now: NOW,
  tolerance_seconds: 300,
  agent,
  cases,
}, null, 2) + "\n");

// --- Kanonisierung ----------------------------------------------------------------------------------
const canonCases = [
  ["Schlüssel rekursiv sortiert", "{\"b\":1,\"a\":{\"d\":[3,{\"z\":1,\"y\":2}],\"c\":null}}"],
  ["Sortierung nach UTF-16-Codeeinheiten (Groß vor klein, Umlaut zuletzt)", "{\"b\":1,\"B\":2,\"\u00e4\":3,\"a\":4,\"Z\":5,\"_\":6,\"aa\":7,\"a b\":8}"],
  ["Surrogatpaar vor U+FFFF (UTF-16, nicht Codepunkt)", "{\"\\uffff\":1,\"\\ud83d\\ude00\":2}"],
  ["Escapes wie JSON.stringify", "{\"s\":\"Gr\u00fc\u00dfe \\\"\u00c4\\\" \\\\ \\/ \\u0001\\b\\f\\n\\r\\t\\u001f \\u007f \\u2028\\u2029 \\ud83d\\ude00\"}"],
  ["Zahlen wie JSON.stringify", "[0,-0,1.0,1e2,1E21,1e20,1e-7,0.000001,0.1,123456789012345678901,-1.5e-10,2.5e+3,9007199254740993]"],
  ["Leeres und Literale", "{\"o\":{},\"a\":[],\"s\":\"\",\"t\":true,\"f\":false,\"n\":null}"],
  ["Leerraum außerhalb von Zeichenketten fällt weg", "{ \"x\" : [ 1 , 2 ] ,\n\t\"y\" : \" a b \" }"],
  ["Parameter eines PowerShell-Befehls", JSON.stringify({ timeoutSeconds: 300, command: psText })],
];
writeFileSync(join(here, "canonical.json"), JSON.stringify({
  description: "Kanonisches JSON (Format §1): Schlüssel rekursiv nach UTF-16-Codeeinheiten sortiert (wie JS sort()), Werte wie JSON.stringify, keine Leerzeichen, UTF-8. sha256 = hex SHA-256 der UTF-8-Bytes von canonical.",
  cases: canonCases.map(([name, input]) => {
    const canonical = canon(JSON.parse(input));
    return { name, input, canonical, sha256: sha256hex(canonical) };
  }),
}, null, 2) + "\n");

console.log(`Vektoren geschrieben: ${cases.length} Befehle, ${canonCases.length} Kanonisierungsfälle, 7 Vertrauenslisten (davon 3 mit Mindestmodus).`);
