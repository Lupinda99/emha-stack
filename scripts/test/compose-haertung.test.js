// Container-Härtung (2026-12-02): JEDER Dienst in docker-compose.yml gibt alle Capabilities ab, darf
// keine Rechte hinzugewinnen und hat eine Prozess- und Speichergrenze. Zurück bekommt ein Dienst nur
// die Rechte aus der Liste unten — sie sind auf Wegwerf-Containern erprobt (docs/betrieb/ressourcen.md).
// Wer hier einen Eintrag ergänzt, begründet ihn dort.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..", "..");
const yaml = require(path.join(root, "scripts", "netze", "yaml.js"));
const doc = yaml.parse(fs.readFileSync(path.join(root, "docker-compose.yml"), "utf8"));

const CADDY = ["NET_BIND_SERVICE"];
const ERLAUBT = {
  caddy: CADDY,
  dashboard: CADDY,
  authbrand: CADDY,
  shared: CADDY,
  postgresql: ["CHOWN", "DAC_OVERRIDE", "FOWNER", "SETGID", "SETUID"],
};

for (const [name, svc] of Object.entries(doc.services)) {
  test(`${name}: cap_drop ALL, no-new-privileges, pids_limit, mem_limit`, () => {
    assert.deepEqual(svc.cap_drop, ["ALL"], "cap_drop muss genau [ALL] sein");
    assert.ok((svc.security_opt || []).includes("no-new-privileges:true"), "no-new-privileges fehlt");
    assert.ok(Number(svc.pids_limit) > 0, "pids_limit fehlt");
    assert.ok(svc.mem_limit, "mem_limit fehlt");
    assert.notEqual(svc.privileged, true, "privileged ist nie erlaubt");
  });
  test(`${name}: nur erprobte Capabilities zurück`, () => {
    assert.deepEqual([...(svc.cap_add || [])].sort(), [...(ERLAUBT[name] || [])].sort());
  });
  test(`${name}: kein Docker-Socket, kein Host-Netz`, () => {
    for (const v of svc.volumes || []) assert.ok(!String(v).includes("docker.sock"), `Docker-Socket gemountet: ${v}`);
    assert.notEqual(svc.network_mode, "host");
    assert.notEqual(svc.pid, "host");
  });
}
