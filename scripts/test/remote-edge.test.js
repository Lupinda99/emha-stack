// Fernsteuerung (MeshCentral) an der Kante: die Oberfläche von remote.{$DOMAIN} liegt hinter SSO und
// dem Recht aus doku, öffentlich bleiben nur die Agent-Pfade (Paket remote-sicher, 2026-09-26;
// vorher hing der ganze Host samt Login-Formular des Admin-Dienstkontos ohne SSO im Netz).
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..", "..");
const caddyfile = fs.readFileSync(path.join(root, "caddy", "Caddyfile"), "utf8");

// Block eines Hosts bzw. Snippets: von der Kopfzeile bis zur schließenden Klammer auf Spalte 0.
function block(head) {
  const start = caddyfile.indexOf(`\n${head} {\n`);
  assert.ok(start >= 0, `${head} nicht gefunden`);
  const end = caddyfile.indexOf("\n}\n", start + 1);
  return caddyfile.slice(start, end + 3);
}

const remote = block("remote.{$DOMAIN}");

test("remote: keine nackte Direktive neben den handle-Blöcken (Bauregel 8)", () => {
  const top = remote.split("\n").filter((l) => /^\t\S/.test(l)).map((l) => l.trim().split(/\s+/)[0]);
  const allowed = new Set(["import", "handle", "@remote_agent", "@remote_agent_download", "}", "#"]);
  assert.deepEqual(top.filter((d) => !allowed.has(d)), []);
  assert.ok(!/^\timport (strip_client_identity|sso_app)/m.test(remote));
});

test("remote: Oberfläche nur nach SSO und Recht aus doku", () => {
  const fallback = remote.slice(remote.lastIndexOf("\thandle {"));
  const authentik = fallback.indexOf("forward_auth authentik-server:9000");
  const gate = fallback.indexOf("forward_auth doku:3000");
  const upstream = fallback.lastIndexOf("reverse_proxy remote:4430");
  assert.ok(authentik > 0 && gate > authentik && upstream > gate, "Reihenfolge: authentik → doku-Schranke → MeshCentral");
  assert.match(fallback, /route \{/);
  assert.match(fallback, /uri \/api\/remote\/gate/);
  assert.match(fallback, /header_up X-Internal-Auth \{env\.DOKU_INTERNAL_SECRET\}/);
});

test("remote: öffentlich nur die Agent-Pfade von MeshCentral", () => {
  const m = remote.match(/@remote_agent path ([^\n]+)/);
  assert.ok(m);
  assert.deepEqual(m[1].trim().split(/\s+/).sort(),
    ["/agent.ashx", "/agentdownload.ashx", "/agenttransfer.ashx", "/devicefile.ashx", "/meshrelay.ashx"]);
  assert.match(remote, /@remote_agent_download \{\n\t\tpath \/meshagents\n\t\tquery id=\*\n\t\}/);
  // Genau zwei öffentliche Zweige plus der geschützte Rest.
  assert.equal((remote.match(/\n\thandle /g) || []).length, 3);
  for (const pub of ["handle @remote_agent {", "handle @remote_agent_download {"]) {
    const body = remote.slice(remote.indexOf(pub), remote.indexOf("\n\t}\n", remote.indexOf(pub)));
    assert.doesNotMatch(body, /forward_auth/);
    assert.match(body, /import strip_client_identity/);
  }
});

test("Zugriffsprotokoll: Login-Token und Relay-Cookies werden ersetzt, auch im Referer", () => {
  const log = block("(accesslog)");
  for (const q of ["login", "auth", "rauth", "rd"]) assert.match(log, new RegExp(`replace ${q} REDACTED`));
  assert.match(log, /request>headers>Referer regexp/);
  assert.match(log, /resp_headers>Location regexp/);
});
