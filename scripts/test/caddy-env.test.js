// Jede {env.X}, die das Caddyfile benutzt, muss der caddy-Dienst in docker-compose.yml auch
// bekommen — sonst setzt Caddy einen leeren Wert ein (z. B. X-Internal-Auth: "") und die App
// antwortet mit 403. Passiert am 2026-09-24 beim Kundenportal (PORTAL_INTERNAL_SECRET fehlte).
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..", "..");
const caddyfile = fs.readFileSync(path.join(root, "caddy", "Caddyfile"), "utf8");
const compose = fs.readFileSync(path.join(root, "docker-compose.yml"), "utf8");

function caddyServiceBlock(yml) {
  const lines = yml.split("\n");
  const start = lines.findIndex((l) => /^  caddy:\s*$/.test(l));
  assert.ok(start >= 0, "caddy-Dienst nicht gefunden");
  const out = [];
  for (let i = start + 1; i < lines.length; i++) {
    if (/^  \S/.test(lines[i])) break;
    out.push(lines[i]);
  }
  return out.join("\n");
}

test("alle {env.*}-Platzhalter im Caddyfile sind im caddy-Dienst gesetzt", () => {
  const used = new Set([...caddyfile.matchAll(/\{env\.([A-Z0-9_]+)\}/g)].map((m) => m[1]));
  const block = caddyServiceBlock(compose);
  const missing = [...used].filter((name) => !new RegExp(`^\\s+${name}:`, "m").test(block) && !/env_file:/.test(block));
  assert.deepEqual(missing, [], `fehlt im caddy-Dienst: ${missing.join(", ")}`);
});
