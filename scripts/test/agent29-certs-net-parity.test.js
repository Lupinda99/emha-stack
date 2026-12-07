// Agent 2.9, Abgleich Nr. 15/17: Agent (C#) und doku (command-state.js) kennen dieselben Werte — Zertifikats-
// speicher, Befehle mit Richtlinie, Proben. Der Agent fasst private Schlüssel nicht an.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..", "..");
const agentSrc = (...p) => fs.readFileSync(path.join(root, "agent", "Emha.Collector", ...p), "utf8");
const cs = require(path.join(root, "doku", "rmm", "command-state"));

test("Zertifikatsspeicher: CertRules.cs = CERT_STORES", () => {
  const m = agentSrc("Core", "CertRules.cs").match(/Stores = \{([^}]*)\}/);
  assert.ok(m);
  assert.deepEqual([...m[1].matchAll(/@"([^"]+)"/g)].map((x) => x[1]), cs.CERT_STORES);
});

test("CertTools: nur lesend geöffnet, kein Zugriff auf private Schlüssel", () => {
  const tools = agentSrc("Tools", "CertTools.cs");
  assert.match(tools, /OpenFlags\.ReadOnly \| OpenFlags\.OpenExistingOnly/);
  assert.doesNotMatch(tools, /\.Export\(|Get\w*PrivateKey|\.PrivateKey\b|OpenFlags\.ReadWrite/);
});

test("Befehle und Proben im Agenten verdrahtet", () => {
  const runner = agentSrc("CommandRunner.cs");
  assert.match(runner, /\["CERT_LIST"\] = new\("interactive", "toolsEnabled"/);
  assert.match(runner, /case "CERT_LIST":/);
  assert.match(agentSrc("Tools", "ProbeTools.cs"), /"local_cert_expiry" => CertTools\.Probe\(S\("store"\), S\("subjectContains"\)\)/);
});
