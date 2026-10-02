// Backup-Umfang ohne Docker (Paket H1 „Härtung klein“, Punkt 4): jedes benannte Volume aus
// docker-compose.yml steht in scripts/backup-scope.sh entweder unter BACKUP_VOLUMES oder begründet
// unter BACKUP_VOLUMES_SKIP — und umgekehrt sichert der Umfang kein Volume, das es nicht mehr gibt.
// Dieselbe Regel prüft scripts/backup-scope-check.sh gegen den laufenden Cluster; hier fällt ein neues
// Volume schon im Diff auf, bevor es live existiert. Dazu die Ablage der tickets-Monatsberichte
// (Volume tickets_reports unter /data/reports, im Abbild für USER node vorbereitet).
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..", "..");
const compose = fs.readFileSync(path.join(root, "docker-compose.yml"), "utf8");
const scope = fs.readFileSync(path.join(root, "scripts", "backup-scope.sh"), "utf8");

function composeVolumes() {
  const lines = compose.split(/\r?\n/);
  const start = lines.findIndex((l) => /^volumes:\s*$/.test(l));
  assert.ok(start >= 0, "Abschnitt volumes: in docker-compose.yml");
  const out = [];
  for (let i = start + 1; i < lines.length; i++) {
    const l = lines[i];
    if (/^\S/.test(l)) break; // nächster Abschnitt (services:)
    const m = /^ {2}([a-z0-9_]+):\s*(#.*)?$/.exec(l);
    if (m) out.push(m[1]);
  }
  return out;
}
const listOf = (name) => {
  const m = new RegExp(`^${name}="([^"]*)"`, "m").exec(scope);
  assert.ok(m, `${name} in backup-scope.sh`);
  return m[1].split(/\s+/).filter(Boolean);
};

test("jedes benannte Volume ist gesichert oder begründet ausgenommen", () => {
  const vols = composeVolumes();
  assert.ok(vols.length >= 20, `Volumes gefunden: ${vols.length}`);
  const backup = new Set(listOf("BACKUP_VOLUMES"));
  const skip = new Set(listOf("BACKUP_VOLUMES_SKIP"));
  const missing = vols.filter((v) => !backup.has(v) && !skip.has(v));
  assert.deepEqual(missing, [], "Volume ohne Eintrag in scripts/backup-scope.sh");
  const both = vols.filter((v) => backup.has(v) && skip.has(v));
  assert.deepEqual(both, [], "zugleich gesichert und ausgenommen");
  const stale = [...backup].filter((v) => !vols.includes(v));
  assert.deepEqual(stale, [], "gesichertes Volume gibt es in docker-compose.yml nicht");
});

test("tickets: Monatsberichte im eigenen Volume tickets_reports unter /data/reports, gesichert", () => {
  assert.ok(composeVolumes().includes("tickets_reports"));
  assert.ok(listOf("BACKUP_VOLUMES").includes("tickets_reports"));
  const start = compose.indexOf("\n  tickets:\n");
  const end = compose.indexOf("\n  runbooks:", start);
  const svc = compose.slice(start, end > start ? end : undefined);
  assert.match(svc, /\n\s+- tickets_data:\/data\n/);
  assert.match(svc, /\n\s+- tickets_reports:\/data\/reports\n/);
  assert.match(svc, /\n\s+TICKETS_REPORTS_DIR: \/data\/reports\n/);
  const dockerfile = fs.readFileSync(path.join(root, "tickets", "Dockerfile"), "utf8");
  assert.match(dockerfile, /mkdir -p [^\n]*\/data\/reports[^\n]*chown -R node:node \/data/, "Einhängepunkt im Abbild für USER node");
});
