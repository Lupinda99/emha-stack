"use strict";
// Signierte RMM-Befehle (Paket H2): Server (doku) und Agent 2.8 müssen dieselbe Liste
// signaturpflichtiger Typen führen und dieselben Testvektoren prüfen — sonst blockiert „erzwingen“
// Befehle, die der Server unsigniert schickt, oder der Server nimmt Signaturen an, die das Gerät ablehnt.
//   1. doku/test/vectors/*.json sind byte-gleiche Kopien von agent/Emha.Collector.Tests/vectors/
//   2. command-state.js signed (true | "server") == SignaturePolicy.cs Always / OnServers
//   3. der Richtlinienschlüssel heißt auf beiden Seiten signedCommands, Vorgabe off
// Liest agent/ und doku/ — deshalb hier. Solange der Agent 2.8 (Branch feat/vb-agent-28) noch nicht im
// Baum liegt, überspringen sich die Vergleiche mit Grund; danach laufen sie bei jeder CI.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..");
const AGENT_VECTORS = path.join(ROOT, "agent", "Emha.Collector.Tests", "vectors");
const DOKU_VECTORS = path.join(ROOT, "doku", "test", "vectors");
const POLICY_CS = path.join(ROOT, "agent", "Emha.Collector", "Core", "SignaturePolicy.cs");
const AGENT_POLICY_CS = path.join(ROOT, "agent", "Emha.Collector", "Policy.cs");
const commandState = require(path.join(ROOT, "doku", "command-state.js"));
const policies = require(path.join(ROOT, "doku", "policies.js"));

const FILES = ["canonical.json", "trustlist.json", "commands.json"];

test("doku hat die drei Vektordateien", () => {
  for (const f of FILES) assert.ok(fs.existsSync(path.join(DOKU_VECTORS, f)), f);
});

test("Vektoren in doku sind byte-gleich mit denen des Agenten", { skip: !fs.existsSync(AGENT_VECTORS) && "Agent 2.8 (feat/vb-agent-28) noch nicht im Baum" }, () => {
  for (const f of FILES) {
    const a = fs.readFileSync(path.join(AGENT_VECTORS, f));
    const d = fs.readFileSync(path.join(DOKU_VECTORS, f));
    assert.ok(a.equals(d), `${f} weicht ab — nach make-vectors.mjs beide Kopien neu einchecken (cp agent/Emha.Collector.Tests/vectors/${f} doku/test/vectors/)`);
  }
});

// Die Typnamen aus einer HashSet-Initialisierung `NAME = new(...) { "A", "B", … };` lesen.
function csSet(source, name) {
  const m = new RegExp(`${name}\\s*=\\s*new\\([^)]*\\)\\s*\\{([\\s\\S]*?)\\};`).exec(source);
  assert.ok(m, `Menge ${name} nicht gefunden`);
  const body = m[1].replace(/\/\/[^\n]*/g, "");
  return [...body.matchAll(/"([A-Z_]+)"/g)].map((x) => x[1]).sort();
}

test("Signaturpflichtige Typen: doku-Katalog == SignaturePolicy.cs des Agenten", { skip: !fs.existsSync(POLICY_CS) && "Agent 2.8 (feat/vb-agent-28) noch nicht im Baum" }, () => {
  const src = fs.readFileSync(POLICY_CS, "utf8");
  const types = commandState.COMMAND_TYPES;
  const always = Object.keys(types).filter((t) => types[t].signed === true).sort();
  const servers = Object.keys(types).filter((t) => types[t].signed === "server").sort();
  assert.deepEqual(always, csSet(src, "Always"), "immer signaturpflichtig");
  assert.deepEqual(servers, csSet(src, "OnServers"), "nur auf Servern signaturpflichtig");
});

test("Richtlinienschlüssel signedCommands mit Vorgabe off auf beiden Seiten", { skip: !fs.existsSync(AGENT_POLICY_CS) && "Agent nicht im Baum" }, () => {
  assert.equal(policies.SETTINGS.signedCommands.default, "off");
  assert.equal(policies.SETTINGS.signedCommands.agent, true);
  const src = fs.readFileSync(AGENT_POLICY_CS, "utf8");
  if (!/signedCommands/.test(src)) return; // Agent vor 2.8: kennt den Schlüssel noch nicht
  assert.match(src, /\["signedCommands"\]\s*=\s*"off"/);
});
