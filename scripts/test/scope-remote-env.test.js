// Fernsteuerung für Konten mit Kundenbeschränkung (Auftrag kke-fern): eigener Schalter SCOPE_REMOTE,
// nur doku wertet ihn aus (doku/lib/remote-scope.js). Vorgabe „off" steht in docker-compose.yml: ohne
// Eintrag in .env bleibt die Fernsteuerung für Beschränkte gesperrt wie bisher.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..", "..");
const compose = fs.readFileSync(path.join(root, "docker-compose.yml"), "utf8").replace(/\r\n/g, "\n");

function serviceBlock(name) {
  const lines = compose.split("\n");
  const start = lines.findIndex((l) => l === `  ${name}:`);
  if (start < 0) return null;
  const out = [];
  for (let i = start + 1; i < lines.length; i++) {
    if (/^  \S/.test(lines[i]) || /^\S/.test(lines[i])) break;
    out.push(lines[i]);
  }
  return out.join("\n");
}

test("doku bekommt SCOPE_REMOTE mit Vorgabe off", () => {
  const block = serviceBlock("doku");
  assert.ok(block, "Dienst doku");
  assert.ok(block.split("\n").some((l) => l.trim() === "SCOPE_REMOTE: ${SCOPE_REMOTE:-off}"), "erwartet „SCOPE_REMOTE: ${SCOPE_REMOTE:-off}“");
});

test("kein anderer Dienst bekommt SCOPE_REMOTE", () => {
  const extra = [];
  for (const m of compose.matchAll(/^  ([a-z0-9-]+):\n(?:(?!^  \S)[^\n]*\n)*?^\s+SCOPE_REMOTE:/gm)) {
    if (m[1] !== "doku") extra.push(m[1]);
  }
  assert.deepEqual(extra, []);
});

test("nur doku liest den Schalter", () => {
  const src = fs.readFileSync(path.join(root, "doku", "lib", "remote-scope.js"), "utf8");
  assert.match(src, /process\.env\.SCOPE_REMOTE/);
});

test(".env.example und beide Manifeste nennen den Schalter", () => {
  assert.match(fs.readFileSync(path.join(root, ".env.example"), "utf8"), /^SCOPE_REMOTE=$/m);
  for (const f of ["scripts/secrets/manifest.json", "settings/lib/secrets-manifest.json"]) {
    assert.match(fs.readFileSync(path.join(root, f), "utf8"), /"SCOPE_REMOTE": "/, f);
  }
});

// Review kke-fern, Befund 7: MeshCentral ohne Login-Token (createLoginToken). doku meldet über
// ?login=-Cookies an, die diese Einstellung nicht berührt. Steht im Domänenblock, den emha-init.sh baut.
test("MeshCentral-Konfiguration: Login-Token abgeschaltet (passwordRequirements.loginTokens false)", () => {
  const init = fs.readFileSync(path.join(root, "remote", "emha-init.sh"), "utf8").replace(/\r\n/g, "\n");
  const domains = init.slice(init.indexOf("domains: {"));
  assert.ok(domains.length > 10, "Domänenblock gefunden");
  assert.match(domains, /^\s+passwordRequirements: \{ loginTokens: false \},$/m);
});
