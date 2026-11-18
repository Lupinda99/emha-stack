// Kante (Paket vf-w2-h, Architektur-Review S5 / Grundcheck Nr. 10): jeder reverse_proxy zu einem
// eigenen Dienst wartet beim Neustart des Containers (promote) statt sofort 502 zu zeigen, und
// remote.{$DOMAIN} bekommt HSTS + hardening (kein X-Powered-By mehr).
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const caddyfile = fs.readFileSync(path.join(__dirname, "..", "..", "caddy", "Caddyfile"), "utf8");

test("Snippet upstream_retry: 15 s warten, alle 250 ms neu versuchen", () => {
  const m = caddyfile.match(/\n\(upstream_retry\) \{\n([\s\S]*?)\n\}\n/);
  assert.ok(m, "Snippet upstream_retry fehlt");
  assert.match(m[1], /^\tlb_try_duration 15s$/m);
  assert.match(m[1], /^\tlb_try_interval 250ms$/m);
});

test("jeder reverse_proxy zu einem eigenen Dienst importiert upstream_retry", () => {
  const lines = caddyfile.split("\n");
  const missing = [];
  lines.forEach((line, i) => {
    const m = line.match(/^\t+reverse_proxy (\S+)/);
    if (!m || m[1].startsWith("/") || m[1].startsWith("authentik-server")) return;
    if (!/\{$/.test(line) || lines[i + 1].trim() !== "import upstream_retry") missing.push(`${i + 1}: ${line.trim()}`);
  });
  assert.deepEqual(missing, []);
});

test("remote: HSTS (ersetzt das von MeshCentral) und hardening, keine CSP der Apps", () => {
  const start = caddyfile.indexOf("\nremote.{$DOMAIN} {\n");
  const remote = caddyfile.slice(start, caddyfile.indexOf("\n}\n", start + 1));
  assert.match(remote, /^\timport security_headers_hsts_replace$/m);
  assert.match(remote, /^\timport hardening$/m);
  assert.doesNotMatch(remote, /import (security_headers|app_csp)$/m);
  const hardening = caddyfile.match(/\n\(hardening\) \{\n([\s\S]*?)\n\}\n/)[1];
  assert.match(hardening, /-X-Powered-By/);
  const hsts = caddyfile.match(/\n\(security_headers_hsts_replace\) \{\n([\s\S]*?)\n\}\n/)[1];
  assert.match(hsts, />Strict-Transport-Security "max-age=31536000; includeSubDomains"/);
});
