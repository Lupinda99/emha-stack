// Härtung 2026-09-26 (haert-secrets): eigenes Kundenstamm-Geheimnis je Dienst. Die Kette muss an
// allen Stellen zusammenpassen, sonst fällt ein Dienst nach dem Setzen der Geheimnisse mit 401 aus:
//   Allowlist (customers/lib/caller-auth.js) ⇔ @emha/stack-core/customers-caller + install() in server.js
//   ⇔ compose (CUSTOMERS_CALLER_SECRET beim Aufrufer, CUSTOMERS_SECRET_<APP> bei customers)
//   ⇔ scripts/secrets/add-customers-secrets.sh ⇔ Installer (scripts/install/lib.sh) ⇔ .env.example.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..", "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const compose = read("docker-compose.yml");
const { KNOWN_CALLERS } = require(path.join(root, "customers", "lib", "caller-auth.js"));
const upper = (a) => a.toUpperCase().replace(/-/g, "_");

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

// Seit M1 (2026-11-19) liegt customers-caller.js einmal in packages/stack-core; „angebunden" heißt,
// die App lädt @emha/stack-core/customers-caller (scripts/test/lib/stack-core.js).
const { appsUsing, copiesOf } = require("./lib/stack-core");
const withCopy = appsUsing("customers-caller");

test("jede App der Allowlist lädt den Wrapper, und nur diese", () => {
  assert.deepEqual(withCopy, [...KNOWN_CALLERS].sort());
});

test("customers-caller.js gibt es nur in packages/stack-core (keine Kopien)", () => {
  assert.deepEqual(copiesOf("customers-caller.js"), []);
});

test("server.js jeder App installiert den Wrapper mit dem eigenen Namen, vor express", () => {
  for (const app of withCopy) {
    const src = read(`${app}/server.js`);
    const at = src.indexOf(`require("@emha/stack-core/customers-caller").install({ app: "${app}" });`);
    assert.ok(at >= 0, `${app}: install fehlt`);
    const expressAt = src.indexOf('require("express")');
    assert.ok(expressAt < 0 || at < expressAt, `${app}: install muss vor den übrigen Modulen stehen`);
  }
});

test("compose: Aufrufer bekommt CUSTOMERS_CALLER_SECRET, customers alle CUSTOMERS_SECRET_<APP>", () => {
  const cust = serviceBlock("customers");
  for (const app of KNOWN_CALLERS) {
    const v = `CUSTOMERS_SECRET_${upper(app)}`;
    const block = serviceBlock(app);
    assert.ok(block, `${app}: kein Dienst`);
    assert.match(block, new RegExp(`^\\s+CUSTOMERS_CALLER_SECRET: \\$\\{${v}:-\\}\\s*$`, "m"), app);
    assert.match(cust, new RegExp(`^\\s+${v}: \\$\\{${v}:-\\}\\s*$`, "m"), `customers: ${v}`);
  }
});

test("Nachrüst-Skript, Installer und .env.example kennen jeden Schlüssel", () => {
  const script = read("scripts/secrets/add-customers-secrets.sh");
  const lib = read("scripts/install/lib.sh");
  const example = read(".env.example");
  const appsLine = /APPS="([^"]+)"/.exec(script)[1].split(/\s+/);
  for (const app of KNOWN_CALLERS) {
    const v = `CUSTOMERS_SECRET_${upper(app)}`;
    assert.ok(appsLine.includes(upper(app)), `Skript: ${app}`);
    assert.ok((lib.match(new RegExp(`\\b${v}\\b`, "g")) || []).length >= 2, `lib.sh (Pflicht + Hex): ${v}`);
    assert.match(example, new RegExp(`^${v}=$`, "m"), `.env.example: ${v}`);
  }
});

// Folgeauftrag: Oberflächen-Geheimnis des Kundenstamms. Kennt ein App-Container es, kann er mit
// gefälschten X-Authentik-Headern wieder Administrator in customers spielen.
test("CUSTOMERS_UI_SECRET: nur Caddy und customers, Caddy stempelt es für customers", () => {
  const services = compose.split("\n").map((l) => /^  ([a-z0-9-]+):\s*$/.exec(l)).filter(Boolean).map((m) => m[1]);
  const holders = services.filter((s) => /CUSTOMERS_UI_SECRET/.test(serviceBlock(s) || ""));
  assert.deepEqual(holders.sort(), ["caddy", "customers"]);
  assert.match(serviceBlock("customers"), /^\s+UI_SECRET: \$\{CUSTOMERS_UI_SECRET:-\}\s*$/m);
  assert.match(serviceBlock("caddy"), /^\s+CUSTOMERS_UI_SECRET: \$\{CUSTOMERS_UI_SECRET:-\$\{CUSTOMERS_INTERNAL_SECRET\}\}\s*$/m);
  assert.doesNotMatch(serviceBlock("caddy"), /CUSTOMERS_INTERNAL_SECRET: /, "Caddy braucht das gemeinsame Geheimnis nicht mehr");
  const caddyfile = read("caddy/Caddyfile");
  assert.doesNotMatch(caddyfile, /\{env\.CUSTOMERS_INTERNAL_SECRET\}/);
  assert.match(caddyfile, /import sso_app customers:3000 \{env\.CUSTOMERS_UI_SECRET\}/);
  assert.match(read("scripts/secrets/add-customers-secrets.sh"), /VARS="CUSTOMERS_UI_SECRET"/);
  assert.match(read(".env.example"), /^CUSTOMERS_UI_SECRET=$/m);
  assert.ok((read("scripts/install/lib.sh").match(/\bCUSTOMERS_UI_SECRET\b/g) || []).length >= 2);
});
