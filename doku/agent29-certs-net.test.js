// Agent 2.9, Abgleich Nr. 15 (Zertifikate) und Nr. 17 (DNS/Traceroute): Katalog, Proben, Parität mit dem
// Agenten, ältere Agenten bekommen die neuen Proben nicht, Oberfläche. Ohne Datenbank.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const cs = require("./rmm/command-state");
const checks = require("./rmm/checks");
const agentExtras = require("./rmm/agent-extras");

const pub = (f) => fs.readFileSync(path.join(__dirname, "public", f), "utf8");
const ok = (type, params) => assert.equal(cs.validateParams(type, params), null, `${type} ${JSON.stringify(params)}`);
const bad = (type, params) => assert.notEqual(cs.validateParams(type, params), null, `${type} ${JSON.stringify(params)} müsste abgelehnt werden`);

// --- Nr. 15 Zertifikate ---------------------------------------------------------------------------

test("CERT_LIST: lesend, ab 2.9, ohne Signatur, nur die erlaubten Speicher", () => {
  const d = cs.commandDef("CERT_LIST");
  assert.equal(d.minAgent, "2.9.0");
  assert.equal(d.permission, "rmm.service.read");
  assert.equal(d.capability, "toolsEnabled");
  assert.equal(d.audit, "read");
  assert.equal(d.signed, false);
  assert.ok(!d.dedicatedRoute);
  for (const s of cs.CERT_STORES) ok("CERT_LIST", { store: s });
  for (const s of ["CurrentUser\\My", "LocalMachine\\Disallowed", "localmachine\\my", "My", "LocalMachine\\My;x"]) bad("CERT_LIST", { store: s });
  bad("CERT_LIST", {});
  bad("CERT_LIST", { store: "LocalMachine\\My", exportKey: true });
});

// Parität mit dem Agenten (Speicherliste, kein Schlüsselzugriff): scripts/test/agent29-certs-net-parity.test.js.

test("Probe local_cert_expiry: Prüfung, Schlüssel, Urteil", () => {
  const base = { type: "local_cert_expiry", name: "Zert", severity: "warning", failure_threshold: 1 };
  assert.equal(checks.validateCheck({ ...base, params: { store: "LocalMachine\\My", days: 21 } }), null);
  assert.equal(checks.validateCheck({ ...base, params: { store: "LocalMachine\\My", days: 21, subjectContains: "mail.firma" } }), null);
  assert.match(checks.validateCheck({ ...base, params: { store: "CurrentUser\\My", days: 21 } }), /Speicher/);
  assert.match(checks.validateCheck({ ...base, params: { store: "LocalMachine\\My", days: 0 } }), /Tage/);
  assert.match(checks.validateCheck({ ...base, params: { store: "LocalMachine\\My", days: 21, subjectContains: "x".repeat(101) } }), /Betreff/);
  assert.match(checks.validateCheck({ ...base, params: { store: "LocalMachine\\My", days: 21, subjectContains: "a\nb" } }), /Betreff/);
  assert.ok(checks.PROBE_TYPES.includes("local_cert_expiry"));
  // Schwelle gehört nicht zum Schlüssel, Filter schon.
  const k = (p) => checks.probeKey({ type: "local_cert_expiry", params: p });
  assert.equal(k({ store: "LocalMachine\\My", days: 21 }), k({ store: "LocalMachine\\My", days: 5 }));
  assert.notEqual(k({ store: "LocalMachine\\My", days: 21 }), k({ store: "LocalMachine\\My", days: 21, subjectContains: "x" }));
  assert.deepEqual(checks.probeParams({ type: "local_cert_expiry", params: { store: "LocalMachine\\My", days: 21, subjectContains: "" } }), { store: "LocalMachine\\My" });

  const ev = (params, r) => checks.evaluateCheck({ type: "local_cert_expiry", params }, { metrics: { watch: { probes: { [checks.probeKey({ type: "local_cert_expiry", params })]: r } } } });
  const p = { store: "LocalMachine\\My", days: 21 };
  assert.deepEqual(ev(p, undefined), { failed: false, value: "" });
  assert.equal(ev(p, { n: 3, daysLeft: 40.2, last: "mail.firma.de" }).failed, false);
  const soon = ev(p, { n: 3, daysLeft: 10.5, last: "mail.firma.de" });
  assert.equal(soon.failed, true);
  assert.match(soon.value, /^10 Tage \(mail\.firma\.de\), 3 geprüft$/);
  assert.match(ev(p, { n: 1, daysLeft: -2.5, last: "alt" }).value, /seit 3 Tagen abgelaufen/);
  assert.deepEqual(ev(p, { n: 0 }), { failed: false, value: "keine Zertifikate" });
  assert.deepEqual(ev({ ...p, subjectContains: "mail" }, { n: 0 }), { failed: true, value: "kein passendes Zertifikat" });
  assert.deepEqual(ev(p, { error: "Speicher LocalMachine\\WebHosting gibt es auf diesem Gerät nicht" }).failed, true);
  // Recht wie das Werkzeug.
  assert.match(fs.readFileSync(path.join(__dirname, "rmm", "rmm-routes.js"), "utf8"), /local_cert_expiry: "rmm\.service\.read"/);
});

test("Neue Proben nur an Agenten, die sie kennen", async () => {
  assert.equal(checks.probeKnownBy("2.8.4", "local_cert_expiry"), false);
  assert.equal(checks.probeKnownBy("2.9.0", "local_cert_expiry"), true);
  assert.equal(checks.probeKnownBy("2.10.0", "local_cert_expiry"), true);
  assert.equal(checks.probeKnownBy(null, "local_cert_expiry"), false);
  assert.equal(checks.probeKnownBy("2.6.0", "ping_host"), true);
  const rows = [
    { type: "ping_host", params: { host: "srv01" } },
    { type: "local_cert_expiry", params: { store: "LocalMachine\\My", days: 21 } },
  ];
  agentExtras.invalidate();
  const pool = { query: async (sql) => ({ rows: /FROM rmm_checks/.test(sql) ? rows : [] }) };
  const old = await agentExtras.watchExtras(pool, { id: 1, customer_id: 77, agent_version: "2.8.4" });
  assert.deepEqual(old.probes.map((p) => p.type), ["ping_host"]);
  const neu = await agentExtras.watchExtras(pool, { id: 1, customer_id: 77, agent_version: "2.9.0" });
  assert.deepEqual(neu.probes.map((p) => p.type).sort(), ["local_cert_expiry", "ping_host"]);
  agentExtras.invalidate();
});

test("Oberfläche: Werkzeug „Zertifikate“", () => {
  const ui = pub("rmm-certs-ui.js");
  assert.match(ui, /RMM_TOOLS\.push\(\{ key: "zertifikate", label: "Zertifikate", group: "System", perm: "rmm\.service\.read"/);
  assert.match(ui, /rmmRun\(agent\.id, "CERT_LIST", \{ store: state\.store \}/);
  assert.match(ui, /Ab Agent 2\.9/);
  for (const s of cs.CERT_STORES) assert.ok(ui.includes(JSON.stringify(s)), s);
  assert.doesNotMatch(ui, /[>"]\s*\$\{c\.(?:subject|issuer|name|thumbprint|friendlyName)\}/);
  assert.match(pub("device-page-ui.js"), /\{ key: "zertifikate", label: "Zertifikate", group: "System" \}/);
  assert.match(pub("index.html"), /<script src="\/rmm-certs-ui\.js\?v=__BUILD__"><\/script>/);
});

// --- Nr. 17 DNS und Traceroute -------------------------------------------------------------------

// Dieselben Fälle wie DnsWireTests.Names/Servers.
test("NET_NSLOOKUP: Namen, Typen, Server streng; PTR auch mit IP", () => {
  const d = cs.commandDef("NET_NSLOOKUP");
  assert.equal(d.minAgent, "2.9.0");
  assert.equal(d.permission, "rmm.network.scan");
  assert.equal(d.capability, "toolsEnabled");
  assert.equal(d.signed, false);
  for (const name of ["firma.de", "mail.firma.de.", "_sip._tcp.firma.de", "srv-dc01", `${"a".repeat(63)}.de`]) ok("NET_NSLOOKUP", { name });
  for (const name of ["a..b", "-a.de", "a b.de", "a;calc.de", "a&b", `${"a".repeat(64)}.de`, Array(26).fill("abcdefghi").join(".")]) bad("NET_NSLOOKUP", { name });
  for (const type of cs.DNS_TYPES) ok("NET_NSLOOKUP", { name: "firma.de", type });
  bad("NET_NSLOOKUP", { name: "firma.de", type: "ANY" });
  for (const server of ["1.1.1.1", "192.168.178.1"]) ok("NET_NSLOOKUP", { name: "firma.de", server });
  for (const server of ["256.1.1.1", "1.1.1", "dns.google", "::1", "1.1.1.1 -x"]) bad("NET_NSLOOKUP", { name: "firma.de", server });
  ok("NET_NSLOOKUP", { name: "192.168.1.10", type: "PTR" });
  ok("NET_NSLOOKUP", { name: "2001:db8::1", type: "PTR" });
  bad("NET_NSLOOKUP", { name: "2001:db8::1", type: "A" });
  bad("NET_NSLOOKUP", { name: "192.168.1.10;x", type: "PTR" });
  bad("NET_NSLOOKUP", {});
});

test("NET_TRACEROUTE: Host wie die Proben, höchstens 30 Sprünge", () => {
  const d = cs.commandDef("NET_TRACEROUTE");
  assert.equal(d.minAgent, "2.9.0");
  assert.equal(d.permission, "rmm.network.scan");
  assert.equal(d.signed, false);
  ok("NET_TRACEROUTE", { host: "8.8.8.8" });
  ok("NET_TRACEROUTE", { host: "srv-dc01.firma.local", maxHops: 30 });
  for (const maxHops of [0, 31, 2.5, "10"]) bad("NET_TRACEROUTE", { host: "8.8.8.8", maxHops });
  for (const host of ["8.8.8.8 && calc", "-n 8.8.8.8", "a b", "", "x".repeat(254)]) bad("NET_TRACEROUTE", { host });
});

test("Probe dns_resolve: Prüfung, Schlüssel, Urteil", () => {
  const base = { type: "dns_resolve", name: "DC", severity: "warning", failure_threshold: 2 };
  assert.equal(checks.validateCheck({ ...base, params: { name: "_ldap._tcp.dc._msdcs.firma.local", recordType: "SRV" } }), null);
  assert.equal(checks.validateCheck({ ...base, params: { name: "srv-dc01.firma.local", expect: "192.168.1.10" } }), null);
  assert.equal(checks.validateCheck({ ...base, params: { name: "192.168.1.10", recordType: "PTR" } }), null);
  assert.match(checks.validateCheck({ ...base, params: { name: "192.168.1.10;x", recordType: "PTR" } }), /Name/);
  assert.match(checks.validateCheck({ ...base, params: { name: "a b" } }), /Name/);
  assert.match(checks.validateCheck({ ...base, params: { name: "firma.de", recordType: "ANY" } }), /Eintragstyp/);
  assert.match(checks.validateCheck({ ...base, params: { name: "firma.de", expect: "a,b" } }), /Erwarteter/);
  assert.ok(checks.PROBE_TYPES.includes("dns_resolve"));
  assert.equal(checks.CHECK_TYPES.dns_resolve.minAgent, "2.9.0");
  const k = (p) => checks.probeKey({ type: "dns_resolve", params: p });
  assert.equal(k({ name: "firma.de", expect: "1.2.3.4" }), k({ name: "firma.de" }));
  assert.notEqual(k({ name: "firma.de" }), k({ name: "firma.de", recordType: "MX" }));

  const ev = (params, r) => checks.evaluateCheck({ type: "dns_resolve", params }, { metrics: { watch: { probes: { [k(params)]: r } } } });
  assert.deepEqual(ev({ name: "firma.de" }, undefined), { failed: false, value: "" });
  assert.deepEqual(ev({ name: "firma.de" }, { ok: true, ms: 12, n: 1, last: "192.0.2.1" }), { failed: false, value: "192.0.2.1, 12 ms" });
  assert.equal(ev({ name: "firma.de" }, { ok: false, error: "Name existiert nicht (NXDOMAIN)" }).failed, true);
  assert.match(ev({ name: "firma.de" }, { ok: false, error: "Name existiert nicht (NXDOMAIN)" }).value, /NXDOMAIN/);
  assert.equal(ev({ name: "firma.de", expect: "192.0.2.1" }, { ok: true, ms: 3, last: "192.0.2.9, 192.0.2.1" }).failed, false);
  assert.equal(ev({ name: "firma.de", expect: "192.0.2.1" }, { ok: true, ms: 3, last: "192.0.2.11" }).failed, true);
  assert.equal(ev({ name: "firma.de", recordType: "MX", expect: "MAIL.firma.de" }, { ok: true, last: "10 mail.firma.de" }).failed, false);
  assert.match(fs.readFileSync(path.join(__dirname, "rmm", "rmm-routes.js"), "utf8"), /dns_resolve: "rmm\.network\.scan"/);
  assert.equal(checks.probeKnownBy("2.8.9", "dns_resolve"), false);
});

test("Oberfläche: Werkzeug „DNS & Traceroute“", () => {
  const ui = pub("rmm-netdiag-ui.js");
  assert.match(ui, /RMM_TOOLS\.push\(\{ key: "netzdiagnose", label: "DNS & Traceroute", group: "System", perm: "rmm\.network\.scan"/);
  assert.match(ui, /rmmRun\(agent\.id, type, params/);
  assert.match(ui, /"NET_NSLOOKUP"/);
  assert.match(ui, /"NET_TRACEROUTE"/);
  assert.match(ui, /Ab Agent 2\.9/);
  assert.doesNotMatch(ui, /(?<!\.)\b(?:alert|confirm|prompt)\(|onclick=/);
  assert.ok(ui.includes(`const NETDIAG_TYPES = ${JSON.stringify(cs.DNS_TYPES).split(",").join(", ")};`), "Typen gleich wie DNS_TYPES");
  // Werte vom Gerät/aus dem Netz laufen durch escapeHtml.
  assert.doesNotMatch(ui, /[>"]\s*\$\{(?:a|h|r)\.(?:name|value|address|server|host|error|status)\}/);
  assert.match(pub("device-page-ui.js"), /\{ key: "netzdiagnose", label: "DNS & Traceroute", group: "System" \}/);
  assert.match(pub("index.html"), /<script src="\/rmm-netdiag-ui\.js\?v=__BUILD__"><\/script>/);
});
