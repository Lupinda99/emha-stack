"use strict";

// Gesundheit der Geräte (lib/rmm-health.js) ohne Datenbank: Merker, Eimer, Zahlen je Bereich.
const test = require("node:test");
const assert = require("node:assert");
const fleet = require("./rmm-fleet");
const health = require("./rmm-health");
const map = require("../public/rmm-health-map");

const NOW = Date.parse("2026-09-30T12:00:00Z");
const ago = (min) => new Date(NOW - min * 60000).toISOString();
const ok = { seen: ago(1), open_alerts: 0, patches_open: 0, disks: [], cpu_percent: 5, mem_percent: 20, defender_ok: true, firewall_ok: true };

// Eine Lagebild-Zeile wie queryFleet sie liefert (Zustand aus classify).
function row(id, customerId, extra = {}, sql = {}) {
  const r = { ...ok, ...sql };
  const v = fleet.classify(r, NOW);
  return {
    id, name: `PC-${id}`, kind: "", os: "Windows 11", customerId, customerName: `K${customerId}`, agentId: 100 + id,
    patchesOpen: r.patches_open, pendingReboot: r.pending_reboot === true, inMaintenance: false,
    pendingApproval: false, quarantined: false, ...v, ...extra,
  };
}

test("deviceFlags: Zustand, online, Server offline, Updates, Neustart", () => {
  assert.deepStrictEqual(health.deviceFlags(row(1, 1)), ["gesund", "online"]);
  const off = row(2, 1, { kind: "Server" }, { seen: ago(300) });
  assert.deepStrictEqual(health.deviceFlags(off), ["offline", "server-offline"]);
  const nb = row(3, 1, {}, { seen: ago(300) });
  assert.deepStrictEqual(health.deviceFlags(nb), ["offline"], "ein Notebook ist kein Server");
  const upd = row(4, 1, {}, { patches_open: 3, pending_reboot: true });
  assert.deepStrictEqual(health.deviceFlags(upd), ["aufmerksamkeit", "online", "updates", "neustart"]);
  assert.ok(health.isServer({ os: "Windows Server 2022" }));
  assert.ok(health.isServer({ kind: "Server" }));
});

test("deviceFlags: Freigabe, Quarantäne, Wartung und die Überwachungen", () => {
  const i = row(1, 1, { pendingApproval: true, quarantined: true, inMaintenance: true });
  const f = health.deviceFlags(i, {
    wuFailed: 2,
    backup: { failed: 0, overdue: 1, warning: 1 },
    av: { noEffective: true, outdated: true, threatsOpen: 2 },
    sw: { open: 3, failed: 1 },
  });
  for (const k of ["freigabe", "quarantaene", "wartung", "wu-fehler", "backup", "backup-warnung", "av-fehlt", "av-veraltet", "av-bedrohung", "sw-updates", "sw-fehler"]) {
    assert.ok(f.includes(k), k);
  }
  // Nur eine Warnung der Sicherung: kein „fehlgeschlagen oder überfällig".
  const w = health.deviceFlags(row(2, 1), { backup: { failed: 0, overdue: 0, warning: 2 } });
  assert.ok(w.includes("backup-warnung") && !w.includes("backup"));
});

test("withFlags: ein Gerät mit zwei Agenten zählt einmal, mit dem schlechteren Zustand", () => {
  const good = row(1, 1);
  const bad = { ...row(1, 1, {}, { seen: ago(400) }), agentId: 999 };
  const out = health.withFlags([good, bad], {});
  assert.equal(out.length, 1);
  assert.equal(out[0].state, "offline");
  assert.ok(out[0].flags.includes("offline"));
  assert.ok(!out[0].flags.includes("gesund"), "der bessere Zustand des anderen Agenten fällt weg");
});

test("withFlags: Überwachungen hängen am Agenten", () => {
  const items = [row(1, 1), row(2, 1)];
  const out = health.withFlags(items, { av: new Map([[101, { noEffective: true, outdated: false, threatsOpen: 0 }]]), wuFailed: new Map([[102, 1]]) });
  assert.ok(out[0].flags.includes("av-fehlt") && !out[0].flags.includes("wu-fehler"));
  assert.ok(out[1].flags.includes("wu-fehler") && !out[1].flags.includes("av-fehlt"));
});

test("tally: Eimer und Zahl der Geräte je Merker", () => {
  const items = health.withFlags([
    row(1, 1), row(2, 1, {}, { patches_open: 2 }), row(3, 1, {}, { seen: ago(500) }), row(4, 1, {}, { firewall_ok: false }),
  ], {});
  const t = health.tally(items);
  assert.deepStrictEqual(t.buckets, { ok: 1, warning: 1, critical: 1, offline: 1 });
  assert.equal(t.devices, 4);
  assert.equal(t.counts.updates, 1);
  assert.equal(t.counts.gesund, 1);
  assert.equal(t.counts.kritisch, 1);
});

function healthFixture() {
  const items = health.withFlags([
    row(1, 1), row(2, 1, {}, { seen: ago(500) }), row(3, 1, {}, { patches_open: 4 }),
    row(4, 2), row(5, 2),
    row(6, 3, {}, { firewall_ok: false }),
  ], {});
  return {
    generatedAt: "2026-09-30T12:00:00.000Z", items, available: { backup: false, av: true, sw: true },
    names: new Map([[1, "Alpha"], [2, "Beta"], [3, "Gamma"]]),
    agents: new Map([[1, { total: 4, online: 2, service: 4, unlinked: 1, pending: 1, quarantined: 0 }], [2, { total: 2, online: 2, service: 2, unlinked: 0, pending: 0, quarantined: 1 }], [3, { total: 1, online: 1, service: 0, unlinked: 0, pending: 0, quarantined: 0 }]]),
    alerts: new Map([[1, { critical: 2, warning: 1, info: 0 }], [3, { critical: 0, warning: 0, info: 5 }]]),
    docDevices: new Map([[1, 9], [2, 3], [3, 2]]),
    inventory: new Map([[2, 1]]),
    patchUnits: new Map([[1, 4], [3, 0]]),
    swUnits: new Map([[2, 3]]),
  };
}

test("summaryFor (alle Kunden): Summen, Werte je Zeile, Kundenliste dringendste zuerst", () => {
  const s = health.summaryFor(healthFixture());
  assert.equal(s.customerId, null);
  assert.equal(s.devices, 14);
  assert.equal(s.agentDevices, 6);
  assert.deepStrictEqual(s.agents, { total: 7, online: 5, service: 6, unlinked: 1, pending: 1, quarantined: 1 });
  assert.deepStrictEqual(s.alerts, { critical: 2, warning: 1, info: 5, total: 8 });
  assert.deepStrictEqual(s.buckets, { ok: 3, warning: 1, critical: 1, offline: 1 });
  assert.equal(s.values["alarme-kritisch"], 2);
  assert.equal(s.values.updates, 4, "Gerät × Update aus der Zählung des Lagebilds");
  assert.equal(s.values["sw-updates"], 3);
  assert.equal(s.counts.updates, 1, "die Liste zeigt ein Gerät");
  assert.equal(s.values.freigabe, 1);
  assert.equal(s.values["ohne-geraet"], 1);
  assert.equal(s.values.inventar, 1);
  assert.equal(s.values["server-offline"], 0, "Zeilen ohne Treffer stehen mit 0 da");
  assert.deepStrictEqual(s.customers.map((c) => c.name), ["Gamma", "Alpha", "Beta"], "kritisch (Gamma) vor Warnung und offline (Alpha)");
  assert.equal(s.customers[1].buckets.offline, 1);
  assert.equal(s.customers[1].devices, 9);
  assert.equal(s.available.backup, false);
});

test("summaryFor (ein Kunde): nur seine Geräte und Zahlen, keine Kundenliste", () => {
  const s = health.summaryFor(healthFixture(), 2);
  assert.equal(s.customerId, 2);
  assert.equal(s.customers, undefined);
  assert.equal(s.agentDevices, 2);
  assert.equal(s.devices, 3);
  assert.deepStrictEqual(s.agents, { total: 2, online: 2, service: 2, unlinked: 0, pending: 0, quarantined: 1 });
  assert.equal(s.values.quarantaene, 1);
  assert.equal(s.values["sw-updates"], 3);
  assert.equal(s.values.updates, 0);
  assert.equal(s.alerts.total, 0);
  // Kunde ohne Agent: alles 0, kein Fehler.
  const none = health.summaryFor(healthFixture(), 77);
  assert.equal(none.devices, 0);
  assert.equal(none.agents.total, 0);
  assert.equal(none.values.updates, 0);
});

test("Kundenliste: Dringlichkeit wie bei den Geräten — kritisch, Warnung, offline, dann Name", () => {
  const b = (offline, critical, warning) => ({ buckets: { offline, critical, warning, ok: 0 } });
  const list = [
    { name: "Z", ...b(0, 0, 0) }, { name: "A", ...b(0, 0, 0) }, { name: "K", ...b(0, 2, 0) },
    { name: "W", ...b(0, 0, 3) }, { name: "O", ...b(1, 0, 0) },
  ].sort(health.compareCustomers);
  assert.deepStrictEqual(list.map((c) => c.name), ["K", "W", "O", "A", "Z"]);
});

test("keysWithFlag: Schlüssel g<id> für die globale Liste", () => {
  const items = healthFixture().items;
  assert.deepStrictEqual(health.keysWithFlag(items, "updates"), ["g3"]);
  assert.deepStrictEqual(health.keysWithFlag(items, "gibt-es-nicht"), []);
});

test("healthBuckets und dedupeByDevice (rmm-fleet)", () => {
  const rows = [row(1, 1), row(2, 1, {}, { seen: ago(500) }), { ...row(1, 1, {}, { seen: ago(500) }), agentId: 5 }];
  assert.equal(fleet.dedupeByDevice(rows).length, 2);
  assert.deepStrictEqual(fleet.healthBuckets(rows), { ok: 0, warning: 0, critical: 0, offline: 2 });
});

test("jede Zeile des Katalogs hat einen Wert in valuesOf, ausgenommen Konfiguration", () => {
  const v = health.summaryFor(healthFixture()).values;
  for (const r of map.ROWS.filter((x) => x.kind !== "config")) assert.ok(r.key in v, r.key);
});

// --- Review Welle 2: Richtlinien gesammelt (N1), frischer Aufbau (N5) ------------------------------------------------
test("bulkPolicyResolver: fünf Ebenen, Standort des Geräts geht vor, gleiches Ergebnis für gleiche Schlüssel", () => {
  const policies = require("../rmm/policies");
  const rows = [
    { scope: "global", role: null, customer_id: null, location_id: null, general_device_id: null, settings: { avMonitor: "on" } },
    { scope: "role", role: "windows-server", customer_id: null, location_id: null, general_device_id: null, settings: { backupMonitor: "off" } },
    { scope: "customer", role: null, customer_id: 7, location_id: null, general_device_id: null, settings: { avIntervalMinutes: 30 } },
    { scope: "location", role: null, customer_id: 7, location_id: 3, general_device_id: null, settings: { avMaxSignatureAgeDays: 9 } },
    { scope: "device", role: null, customer_id: 7, location_id: null, general_device_id: 42, settings: { avMonitor: "off" } },
  ];
  const effectiveOf = health.bulkPolicyResolver(rows);
  const agent = { customer_id: 7, general_device_id: 42, location_id: 0, device_location_id: 3, os: "Windows Server 2022", device_type: "Server" };
  const eff = effectiveOf(agent);
  const expected = policies.effectivePolicy(rows.map((p) => ({ scope: p.scope, label: "", settings: p.settings }))).values;
  assert.deepStrictEqual(eff.values, expected, "alle fünf Ebenen greifen (Rolle: Server)");
  assert.equal(eff.values.avMonitor, "off", "Gerät überschreibt global");
  // Der Standort des Geräts geht vor dem des Agenten; ohne Gerätestandort gilt der des Agenten.
  const other = effectiveOf({ ...agent, general_device_id: 43, device_location_id: null, location_id: 3 });
  assert.equal(other.values.avMaxSignatureAgeDays, 9);
  const none = effectiveOf({ ...agent, general_device_id: 43, device_location_id: null, location_id: 0 });
  assert.notEqual(none.values.avMaxSignatureAgeDays, 9, "anderer Standort: Ebene greift nicht");
  assert.strictEqual(effectiveOf(agent), eff, "gleicher Schlüssel: gleiche Antwort aus dem Speicher");
});

test("loadHealth: Zwischenspeicher, ?frisch umgeht ihn (gedrosselt)", async () => {
  const calls = [];
  const pool = { async query(sql) { calls.push(sql); return { rows: [] }; } };
  const rebuilds = () => calls.filter((s) => /GROUP BY a\.customer_id, c\.name/.test(s)).length;
  const quiet = { error() {} };
  health.resetHealthCache();
  await health.loadHealth(pool, { log: quiet });
  assert.equal(rebuilds(), 1);
  await health.loadHealth(pool, { log: quiet });
  assert.equal(rebuilds(), 1, "innerhalb von 30 s aus dem Speicher");
  await health.loadHealth(pool, { fresh: true, log: quiet });
  assert.equal(rebuilds(), 1, "frisch, aber der Stand ist keine 5 s alt: gedrosselt");
  await health.loadHealth(pool, { fresh: true, freshMinMs: 0, log: quiet });
  assert.equal(rebuilds(), 2, "frisch baut neu auf");
  await health.loadHealth(pool, { log: quiet });
  assert.equal(rebuilds(), 2, "und aktualisiert den Speicher");
  health.resetHealthCache();
});

test("Alarme zählen überall gleich: offen + bestätigt, unterdrückte ruhen (Abnahme M2)", () => {
  // Eine Definition für Zahl (Dashboard, Kunden-Tabelle), Reiter, Seitenleiste und die Liste dahinter (status=active). Steht
  // hier, weil die Stellen in fünf Dateien leben und eine einzelne Abweichung eine Zahl ≠ Zeilen der Liste ergibt.
  const fs = require("node:fs");
  const path = require("node:path");
  const read = (...p) => fs.readFileSync(path.join(__dirname, "..", ...p), "utf8");
  const two = /status IN \('open', ?'acknowledged'\)/;
  assert.match(read("lib", "rmm-health.js"), two, "Zahlen je Kunde (Gerätegesundheit)");
  assert.match(read("lib", "rmm-health-routes.js"), two, "Reiter Alarme (tab-counts)");
  assert.match(read("customer-tab-counts.js"), two, "Reiter Alarme beim Kunden");
  assert.match(read("rmm", "rmm-routes.js"), /active: "al\.status IN \('open','acknowledged'\)"/, "Liste: status=active");
  // Seitenleiste: zwei Abfragen, offen + bestätigt.
  const shell = read("public", "work-shell-ui.js");
  assert.match(shell, /status=open/);
  assert.match(shell, /status=acknowledged/);
  // Die Arbeitsliste öffnet mit status=active, nicht mit den unterdrückten.
  assert.match(read("public", "rmm-worklist-ui.js"), /\|\| "active"/);
});
