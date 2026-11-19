// Re-Audit R2, Paket R-S2: stack-perms ist in Produktion auch ohne Geheimnis fail-closed. Damit
// das nicht jede Rolle sperrt, muss JEDE App, die stack-perms lädt (@emha/stack-core, seit M1), in
// docker-compose.yml ein Geheimnis für die Rollenabfrage bekommen (SETTINGS_INTERNAL_SECRET oder
// SETTINGS_PERMS_SECRET) und über den Anker branding-env STACK_ENV=production. Fehlt eines, bricht
// die CI — statt dass nach dem Deploy alle Nutzer ohne Admin-Gruppe gesperrt sind.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..", "..");
const compose = fs.readFileSync(path.join(root, "docker-compose.yml"), "utf8");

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

// settings selbst steht unten ohnehin in der Liste (Katalog-Eigentümer).
const apps = require("./lib/stack-core").appsUsing("stack-perms").filter((a) => a !== "settings");

test("es gibt Apps mit stack-perms (sonst prüft dieser Test nichts)", () => {
  assert.ok(apps.length >= 10, apps.join(", "));
});

test("jede App mit stack-perms hat Dienst-Schlüssel für die Rollenabfrage und STACK_ENV", () => {
  const missing = [];
  for (const app of [...apps, "settings"]) {
    const block = serviceBlock(app);
    if (!block) { missing.push(`${app}: kein Dienst in docker-compose.yml`); continue; }
    const key = `SERVICE_KEY_${(app === "sites" ? "sites" : app).toUpperCase().replace(/-/g, "_")}`;
    if (!new RegExp(`^\\s+${key}:\\s*\\$\\{${key}`, "m").test(block) || !/^\s+SERVICE_PUBKEYS:\s*\$\{/m.test(block)) missing.push(`${app}: ${key}/SERVICE_PUBKEYS fehlt (Rollenabfrage per Dienst-Token)`);
    if (!/<<:\s*\*branding-env/.test(block)) missing.push(`${app}: <<: *branding-env (STACK_ENV) fehlt`);
  }
  assert.deepEqual(missing, []);
});

test("der Anker branding-env setzt STACK_ENV=production", () => {
  const anchor = compose.slice(compose.indexOf("x-branding-env: &branding-env"), compose.indexOf("\nnetworks:"));
  assert.match(anchor, /^\s+STACK_ENV:\s*production\s*$/m);
});
