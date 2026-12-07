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

test("DNS: Typen und Eingaberegeln gleich (DnsWire.cs = command-state.js), ohne nslookup/tracert", () => {
  const wire = agentSrc("Core", "DnsWire.cs");
  const types = wire.match(/Types = \{([^}]*)\}/);
  assert.deepEqual([...types[1].matchAll(/"([A-Z]+)"/g)].map((x) => x[1]), cs.DNS_TYPES);
  const re = (name) => wire.match(new RegExp(`${name} = new[(]@"([^"]+)"`))[1];
  assert.equal(re("NameRe"), cs.DNS_NAME_RE.source);
  assert.equal(re("Ipv4Re"), cs.DNS_SERVER_RE.source);
  const net = agentSrc("Tools", "NetTools.cs");
  assert.doesNotMatch(net, /"(?:nslookup|tracert)|Process\.Start|PowerShellRunner/);
  const runner = agentSrc("CommandRunner.cs");
  assert.match(runner, /\["NET_NSLOOKUP"\] = new\("interactive", "toolsEnabled"/);
  assert.match(runner, /\["NET_TRACEROUTE"\] = new\("interactive", "toolsEnabled"/);
  assert.match(agentSrc("Tools", "ProbeTools.cs"), /"dns_resolve" => await NetTools\.DnsProbeAsync\(S\("name"\), S\("recordType"\)\)/);
});

test("Review Paket B Nr. 13: TASK_LIST prüft Programme der SYSTEM-Aufgaben erneut", () => {
  const tools = agentSrc("Tools", "TaskTools.cs");
  assert.match(tools, /TaskXml\.SystemExecutables\(json\.Value, Environment\.ExpandEnvironmentVariables\)/);
  assert.match(tools, /ProcessTools\.WritableByNonAdmins\(exe\)/);
  assert.match(tools, /writable = writable\.TryGetValue\(t\.Path, out var w\) \? w : null/);
});
