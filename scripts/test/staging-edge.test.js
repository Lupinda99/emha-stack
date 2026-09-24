// Die Staging-Kante (caddy/extra/emha-staging-edge.Caddyfile) terminiert TLS für *.staging.<domain>
// und muss jeden Host kennen, den das Haupt-Caddyfile als `<name>.{$DOMAIN}` bedient — sonst
// scheitert auf Staging schon der TLS-Handshake (2026-09-24 beim Kundenportal passiert).
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..", "..");
const main = fs.readFileSync(path.join(root, "caddy", "Caddyfile"), "utf8");
const edge = fs.readFileSync(path.join(root, "caddy", "extra", "emha-staging-edge.Caddyfile"), "utf8");

test("jeder benannte App-Host des Caddyfiles steht in der Staging-Kante", () => {
  const hosts = new Set(
    [...main.matchAll(/^([a-z0-9-]+)\.\{\$DOMAIN\}[ ,{]/gm)].map((m) => m[1])
  );
  const missing = [...hosts].filter((h) => !edge.includes(`${h}.staging.emha.app`));
  assert.deepEqual(missing, [], `fehlt in der Staging-Kante: ${missing.join(", ")}`);
});
