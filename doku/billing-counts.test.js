// billing-counts.test.js — Zählbasis für die Pauschalen je Gerät/Benutzer in tickets (Welle 3,
// GET /api/internal/customers/:centralId/billing-counts). Reine Logik mit gemocktem Pool, ohne
// Datenbank (wie central-customers.test.js).
"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { buildBillingCounts } = require("./central-customers");

function fakePool(rowsByPattern) {
  const calls = [];
  return {
    calls,
    async query(sql, params) {
      calls.push({ sql, params });
      for (const [pattern, rows] of rowsByPattern) if (pattern.test(sql)) return { rows };
      throw new Error(`Kein Fixture für Abfrage: ${sql}`);
    },
  };
}

const BASE = [
  [/FROM customers WHERE central_id/, [{ id: 7 }]],
  [/FROM rmm_agents a/, [
    { id: 1, name: "SRV-DC01", role: "domain-controller", device_type: "server", os: "Windows Server 2022", general_device_id: 10 },
    { id: 2, name: "PC-01", role: "windows-workstation", device_type: "desktop", os: "Windows 11 Pro", general_device_id: null },
  ]],
  [/FROM general_devices gd/, [{ id: 10, name: "SRV-DC01", kind: "Server" }, { id: 11, name: "SW-Core", kind: "Switch" }]],
  [/FROM devices d JOIN racks/, [{ id: 3, name: "USV", kind: "USV" }]],
  [/FROM it_users/, [{ n: 9 }]],
  [/FROM m365_tenants WHERE/, [{ n: 1 }]],
  [/FROM m365_users u/, [{ n: 8 }]],
];

test("buildBillingCounts: Agenten, Geräte ohne Agent (nie doppelt), Benutzerzahlen", async () => {
  const pool = fakePool(BASE);
  const out = await buildBillingCounts(pool, "c-1", { isDemo: async () => false });
  assert.equal(out.demo, false);
  assert.deepEqual(out.agents.map((a) => a.name), ["SRV-DC01", "PC-01"]);
  assert.deepEqual(out.agents[0], { name: "SRV-DC01", role: "domain-controller", deviceType: "server", os: "Windows Server 2022" });
  // general_devices 10 hat einen aktiven Agenten und fällt deshalb aus der Geräteliste.
  assert.deepEqual(out.devices, [{ name: "SW-Core", kind: "Switch" }, { name: "USV", kind: "USV" }]);
  assert.deepEqual(out.users, { documented: 9, m365Licensed: 8 });
  // Nur aktive, freigegebene, nicht ausgemusterte Agenten.
  const agentSql = pool.calls.find((c) => /FROM rmm_agents a/.test(c.sql)).sql;
  assert.match(agentSql, /a\.status = 'active'/);
  assert.match(agentSql, /approval_pending_at IS NULL/);
  assert.match(agentSql, /retired_at IS NULL/);
  // Keine Geheimnisse, keine Hardware-Kennungen in den Abfragen.
  for (const c of pool.calls) assert.doesNotMatch(c.sql, /passwort|machine_guid|smbios_uuid|serial|ip_adresse/i);
});

test("buildBillingCounts: ohne verbundenen M365-Tenant ist die Lizenzzahl null", async () => {
  const pool = fakePool(BASE.map(([re, rows]) => [re, /m365_tenants WHERE/.test(re.source) ? [{ n: 0 }] : rows]));
  const out = await buildBillingCounts(pool, "c-1");
  assert.equal(out.users.m365Licensed, null);
});

test("buildBillingCounts: Demo-Kunde wird gemeldet, Fehler der Prüfung gilt als Demo", async () => {
  assert.equal((await buildBillingCounts(fakePool(BASE), "c-1", { isDemo: async (id) => id === 7 })).demo, true);
  assert.equal((await buildBillingCounts(fakePool(BASE), "c-1", { isDemo: async () => { throw new Error("db weg"); } })).demo, true);
});

test("buildBillingCounts: unbekannter oder gelöschter Kunde -> null (404)", async () => {
  assert.equal(await buildBillingCounts(fakePool([[/FROM customers WHERE central_id/, []]]), "c-weg"), null);
});
