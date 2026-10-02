// Ereignisse aus doku (Ereignis-Rückgrat, 2026-10-01): Zuordnung Verlauf/Alarm/Herzschlag →
// Katalogtyp, mit zentraler Kunden-uuid und ref emha:doku:<typ>:<id>. Ohne Datenbank: Pool und
// Outbox sind Attrappen (läuft im nackten node-Image der CI). Gegen echtes Postgres:
// doku-events-db.test.js.
"use strict";
const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");

const lib = require("./stack-events");
const dokuEvents = require("./doku-events");

function memoryAdapter() {
  const rows = new Map();
  return {
    rows,
    init() {},
    enqueue(row) { if (!rows.has(row.event_id)) rows.set(row.event_id, { ...row, attempts: 0, dead_at: null }); return row; },
    due(now, limit) { return [...rows.values()].filter((r) => !r.dead_at && r.next_try_at <= now).slice(0, limit); },
    remove(ids) { for (const id of ids) rows.delete(id); },
    fail(ids, p) { for (const id of ids) Object.assign(rows.get(id), p); },
    counts() { const all = [...rows.values()]; return { pending: all.filter((r) => !r.dead_at).length, dead: all.filter((r) => r.dead_at).length }; },
    deadLetters() { return []; },
    revive() { return 0; },
  };
}

// Pool-Attrappe: beantwortet genau die Abfragen von lib/doku-events.js. connect() liefert einen
// Client derselben Attrappe (trackPresence schreibt je Wechsel in einer eigenen Transaktion).
function fakePool({ alerts = [], agents = [], presence = [] } = {}) {
  const calls = [];
  const pres = new Map(presence.map((p) => [p.agent_id, p.online]));
  async function query(sql, params = []) {
    calls.push(sql);
    if (/^(BEGIN|COMMIT|ROLLBACK)$/.test(sql)) return { rows: [], command: sql };
    if (/SELECT central_id FROM customers/.test(sql)) return { rows: [{ central_id: `central-${params[0]}` }] };
    if (/SELECT name FROM general_devices/.test(sql)) return { rows: [{ name: `PC-${params[0]}` }] };
    if (/FROM rmm_alerts al/.test(sql)) return { rows: alerts.filter((a) => params[0].includes(a.id)) };
    if (/FROM rmm_agents a JOIN general_devices/.test(sql)) return { rows: agents };
    if (/SELECT agent_id, online FROM rmm_agent_presence/.test(sql)) return { rows: [...pres.entries()].map(([agent_id, online]) => ({ agent_id, online })) };
    if (/INSERT INTO rmm_agent_presence/.test(sql)) { pres.set(params[0], params[1]); return { rows: [] }; }
    return { rows: [] };
  }
  return {
    calls,
    pres,
    query,
    async connect() { return { query, release() {} }; },
  };
}

let adapter;
let pool;
const outbox = () => [...adapter.rows.values()].map((r) => JSON.parse(r.payload_json));
const quiet = { log() {}, warn() {}, error() {} };

function setup(poolOpts) {
  adapter = memoryAdapter();
  pool = fakePool(poolOpts);
  const emitter = lib.createEventEmitter({ app: "doku", adapter, log: quiet, reportIntervalMs: 0, fetchImpl: async () => { throw new Error("kein Netz"); } });
  dokuEvents.useForTests({ emitter, pool, base: "https://doku.example.test" });
}
beforeEach(() => setup());

test("Verlauf: Gerät angelegt → device.created mit zentraler Kunden-uuid und ref", async () => {
  await dokuEvents.fromAudit({ customerId: 3, entityType: "general_device", entityName: "SRV-01", action: "created", actor: "a.schmidt", recordTable: "general_devices", recordId: 41 });
  const [e] = outbox();
  assert.equal(e.type, "device.created");
  assert.equal(e.customer_id, "central-3");
  assert.equal(e.subject.ref, "emha:doku:device:g41");
  assert.equal(e.subject.url, "https://doku.example.test/#/kunden/3/geraete/41");
  assert.deepEqual(e.actor, { kind: "user", name: "a.schmidt" });
  assert.equal(e.data.device, "SRV-01");
});

test("Verlauf: Agent verknüpft → device.linked; anderes bleibt still", async () => {
  await dokuEvents.fromAudit({ customerId: 3, entityType: "rmm_agents", entityName: "srv01", action: "linked", actor: "a.schmidt", deviceId: 41 });
  await dokuEvents.fromAudit({ customerId: 3, entityType: "rmm_agents", entityName: "srv01", action: "unlinked", actor: "a.schmidt" });
  await dokuEvents.fromAudit({ customerId: 3, entityType: "general_device", entityName: "SRV-01", action: "updated", actor: "a.schmidt", deviceId: 41 });
  const list = outbox();
  assert.equal(list.length, 1);
  assert.equal(list[0].type, "device.linked");
  assert.equal(list[0].data.device, "PC-41");
  assert.equal(list[0].subject.ref, "emha:doku:device:g41");
});

test("Verlauf: Kennwort aufgedeckt → credential.viewed nur mit Verweis, nie Inhalt", async () => {
  await dokuEvents.fromAudit({ customerId: 3, entityType: "access_credential", entityName: "Firewall Admin", action: "secret-revealed", actor: "a.schmidt", recordTable: "access_credentials", recordId: 9, detail: "Passwort (access_credentials.passwort) …" });
  const [e] = outbox();
  assert.equal(e.type, "credential.viewed");
  assert.equal(e.data.record, "access_credentials:9");
  assert.equal(e.data.purpose, "angezeigt");
  assert.equal(e.subject.ref, "emha:doku:credential:9");
  assert.equal(e.subject.label, "Firewall Admin");
  assert.ok(!JSON.stringify(e).includes("passwort"), "kein Feldname/Inhalt");
});

test("Alarme: alarm.raised/resolved, Backup als backup.failed/ok_again, Virenfund ohne zweites alarm.raised", async () => {
  setup({
    alerts: [
      { id: 1, customer_id: 3, general_device_id: 41, device_name: "SRV-01", title: "Platte voll", severity: "critical", kind: "", ticket_external_id: null, deleted_at: null },
      { id: 2, customer_id: 3, general_device_id: 41, device_name: "SRV-01", title: "Backup Veeam", severity: "warning", kind: "backup", ticket_external_id: "backup:job:5", deleted_at: null },
      { id: 3, customer_id: 3, general_device_id: 41, device_name: "SRV-01", title: "Bedrohung erkannt", severity: "critical", kind: "av", ticket_external_id: "av:threats:7", deleted_at: null },
      { id: 4, customer_id: 4, general_device_id: null, device_name: null, title: "Standort offline", severity: "warning", kind: "site", ticket_external_id: null, deleted_at: "2026-09-30" },
    ],
  });
  await dokuEvents.fromAlerts(pool, [
    { alertId: 1, state: "firing" }, { alertId: 1, state: "resolved" }, { alertId: 1, state: "stale" },
    { alertId: 2, state: "firing" }, { alertId: 2, state: "resolved" },
    { alertId: 3, state: "firing" }, { alertId: 3, state: "resolved" },
    { alertId: 4, state: "firing" },
  ]);
  const types = outbox().map((e) => e.type);
  assert.deepEqual(types, ["alarm.raised", "alarm.resolved", "alarm.resolved", "backup.failed", "backup.ok_again", "alarm.resolved"]);
  const raised = outbox()[0];
  assert.equal(raised.data.severity, "critical");
  assert.equal(raised.data.alarm, "Platte voll");
  assert.equal(raised.subject.ref, "emha:doku:device:g41");
  assert.equal(raised.subject.url, "https://doku.example.test/#/rmm/alarme?alarm=1");
  assert.equal(outbox()[2].data.reason, "Zustand unbekannt");
});

test("Virenschutz und Patches: av.threat und patch.failed mit Zählern und kurzen Namen", async () => {
  const agent = { id: 7, customer_id: 3, general_device_id: 41, hostname: "srv01" };
  await dokuEvents.avThreat(pool, agent, [{ name: "Trojan:Win32/Test" }, { name: "Trojan:Win32/Test" }, { name: "EICAR" }]);
  await dokuEvents.patchFailed(pool, agent, [{ update_id: "a", kb: "KB5030211" }, { update_id: "b" }]);
  const [av, patch] = outbox();
  assert.equal(av.type, "av.threat");
  assert.equal(av.data.count, 3);
  assert.deepEqual(av.data.names, ["Trojan:Win32/Test", "EICAR"]);
  assert.equal(patch.type, "patch.failed");
  assert.equal(patch.data.count, 2);
  assert.deepEqual(patch.data.kbs, ["KB5030211"]);
  assert.equal(patch.customer_id, "central-3");
});

test("Gesundheitsscore: device.health_dropped mit Gerät, Wert, Vortag und Hauptgrund; Agent ohne Gerät als agent", async () => {
  const reasons = [{ key: "avThreat", points: 25, text: "1 Fund des Virenschutzes offen" }, { key: "alerts", points: 15, text: "1 offener Alarm (1 hoch)" }];
  await dokuEvents.healthDropped(pool, { agentId: 7, customerId: 3, deviceId: 41, name: "PC-KRANK", score: 40, previous: 72, reasons });
  await dokuEvents.healthDropped(pool, { agentId: 8, customerId: 3, deviceId: null, name: "nb-neu", score: 55, previous: null, reasons: [] });
  const [dev, ag] = outbox();
  assert.equal(dev.type, "device.health_dropped");
  assert.equal(dev.subject.ref, "emha:doku:device:g41");
  assert.deepEqual(dev.data, { device: "PC-KRANK", score: 40, previous: 72, reason: "−25 1 Fund des Virenschutzes offen" });
  assert.equal(dev.customer_id, "central-3");
  assert.equal(ag.subject.type, "agent");
  assert.deepEqual(ag.data, { device: "nb-neu", score: 55 });
  assert.equal(lib.validateEvent(dev, { app: "doku" }).error, undefined);
});

test("Grundschutz: policy.deviation mit Gerät, Regel, Schwere und Befund; Agent ohne Gerät als agent", async () => {
  await dokuEvents.policyDeviation(pool, { agentId: 7, customerId: 3, deviceId: 41, name: "PC-VOGEL", kind: "forbidden_software", rule: "Verbotene Software", severity: "high", detail: "Gefunden: AnyDesk 8.0.1" });
  await dokuEvents.policyDeviation(pool, { agentId: 8, customerId: 3, deviceId: null, name: "nb-neu", kind: "smb1_disabled", rule: "SMBv1 aus", severity: "high", detail: "x".repeat(400) });
  const [dev, ag] = outbox();
  assert.equal(dev.type, "policy.deviation");
  assert.equal(dev.subject.ref, "emha:doku:device:g41");
  assert.deepEqual(dev.data, { device: "PC-VOGEL", rule: "Verbotene Software", kind: "forbidden_software", severity: "high", detail: "Gefunden: AnyDesk 8.0.1" });
  assert.equal(dev.customer_id, "central-3");
  assert.equal(ag.subject.type, "agent");
  assert.equal(ag.data.detail.length, 200);
  assert.equal(lib.validateEvent(dev, { app: "doku" }).error, undefined);
});

test("Wartung (Paket G1): maintenance.started/-ended je Bereich mit Betreff, Ziel, Ende, Serie und Grund", async () => {
  const window = (over) => ({
    id: 5, scope: "device", customer_id: 3, location_id: null, general_device_id: 41, device_name: "SRV-FILE01", location_name: null, customer_name: "Muster GmbH",
    starts_at: "2026-10-04T00:00:00Z", ends_at: "2026-10-04T03:00:00Z", ended_at: null, ended_by: "", reason: "Patchtag", created_by: "a.schmidt",
    series_id: null, prefer_patching: false, ...over,
  });
  await dokuEvents.maintenanceStarted(pool, window());
  await dokuEvents.maintenanceStarted(pool, window({ scope: "location", general_device_id: null, device_name: null, location_id: 9, location_name: "Zentrale Ulm", series_id: "0b9c1c0e-0000-4000-8000-000000000001", prefer_patching: true }));
  await dokuEvents.maintenanceEnded(pool, window({ scope: "customer", general_device_id: null, device_name: null, reason: "" }));
  await dokuEvents.maintenanceEnded(pool, window({ ended_at: "2026-10-04T01:30:00Z", ended_by: "k.weber" }));
  const [dev, loc, cust, early] = outbox();
  assert.equal(dev.type, "maintenance.started");
  assert.equal(dev.customer_id, "central-3");
  assert.equal(dev.subject.ref, "emha:doku:device:g41");
  assert.deepEqual(dev.data, { scope: "device", target: "SRV-FILE01", until: "2026-10-04T03:00:00.000Z", reason: "Patchtag" });
  assert.deepEqual(dev.actor, { kind: "system", name: "doku" }, "der Beginn passiert von selbst");
  assert.equal(loc.subject.type, "location");
  assert.equal(loc.subject.ref, "emha:doku:location:9");
  assert.deepEqual(loc.data, { scope: "location", target: "Zentrale Ulm", until: "2026-10-04T03:00:00.000Z", reason: "Patchtag", series: true, patches: true });
  assert.equal(cust.type, "maintenance.ended");
  assert.equal(cust.subject.type, "customer");
  assert.deepEqual(cust.data, { scope: "customer", target: "Muster GmbH", until: "2026-10-04T03:00:00.000Z" });
  assert.equal(early.data.early, true, "von Hand beendet");
  assert.deepEqual(early.actor, { kind: "user", name: "k.weber" });
  for (const e of [dev, loc, cust, early]) assert.equal(lib.validateEvent(e, { app: "doku" }).error, undefined, e.type);
});

test("Wartung: ohne Emitter, ohne Zeile oder bei kaputter Datenbank still — nie ein Fehler nach außen", async () => {
  assert.equal(await dokuEvents.maintenanceStarted(pool, null), null);
  dokuEvents.useForTests({ emitter: null, pool });
  assert.equal(await dokuEvents.maintenanceEnded(pool, { id: 1, scope: "customer", customer_id: 3, customer_name: "X", ends_at: "2026-10-04T03:00:00Z" }), null);
});

test("Online-Zustand: nur Wechsel, erster Blick still, Eingangslage hält offline zurück", () => {
  const now = Date.parse("2026-10-01T12:00:00Z");
  const fresh = new Date(now - 60_000).toISOString();
  const old = new Date(now - 60 * 60_000).toISOString();
  const agents = [
    { id: 1, last_seen_at: fresh }, // neu → still übernehmen
    { id: 2, last_seen_at: old },   // war online → offline
    { id: 3, last_heartbeat_at: fresh, last_seen_at: old }, // war offline → online
    { id: 4, last_seen_at: old },   // war online, aber Eingangslage hält zurück
    { id: 5, last_seen_at: fresh }, // unverändert online
  ];
  const prev = new Map([[2, true], [3, false], [4, true], [5, true]]);
  const changes = dokuEvents.diffPresence(prev, agents, { now, guard: (a) => a.id === 4 });
  assert.deepEqual(changes.map((c) => [c.agent.id, c.online, c.emit]), [[1, true, false], [2, false, true], [3, true, true]]);
});

test("trackPresence: Wechsel landen als device.offline/device.online, Zustand wird gemerkt", async () => {
  const now = Date.now();
  setup({
    agents: [
      { id: 2, customer_id: 3, general_device_id: 41, hostname: "srv01", device_name: "SRV-01", last_seen_at: new Date(now - 3600_000).toISOString() },
      { id: 8, customer_id: 3, general_device_id: 42, hostname: "pc02", device_name: "PC-02", last_seen_at: new Date(now - 30_000).toISOString() },
      { id: 9, customer_id: 99, general_device_id: 50, hostname: "demo", device_name: "Demo", last_seen_at: new Date(now - 3600_000).toISOString() },
    ],
    presence: [{ agent_id: 2, online: true }, { agent_id: 8, online: false }, { agent_id: 9, online: true }],
  });
  const r = await dokuEvents.trackPresence(pool, { now, demoAmong: async () => new Set([99]) });
  assert.equal(r.emitted, 2);
  const by = Object.fromEntries(outbox().map((e) => [e.type, e]));
  assert.equal(by["device.offline"].subject.ref, "emha:doku:device:g41");
  assert.equal(by["device.offline"].data.device, "SRV-01");
  assert.equal(by["device.online"].subject.ref, "emha:doku:device:g42");
  assert.equal(pool.pres.get(2), false);
  assert.equal(pool.pres.get(9), true, "Demo-Kunden werden nie bewertet");
  const again = await dokuEvents.trackPresence(pool, { now, demoAmong: async () => new Set([99]) });
  assert.equal(again.emitted, 0, "je Wechsel einmal, nicht je Lauf");
});

test("Ohne Emitter (Ereignisse aus) ist alles ein No-op und wirft nie", async () => {
  dokuEvents.useForTests({ emitter: null, pool });
  assert.equal(await dokuEvents.fromAudit({ entityType: "general_device", action: "created", recordId: 1 }), null);
  assert.equal(await dokuEvents.fromAlerts(pool, [{ alertId: 1, state: "firing" }]), 0);
  assert.equal(await dokuEvents.avThreat(pool, { id: 1 }, [{ name: "x" }]), null);
  await assert.doesNotReject(() => dokuEvents.fromAudit(null));
});

test("Ein kaputter Pool kippt nie den Aufrufer", async () => {
  dokuEvents.useForTests({ emitter: lib.createEventEmitter({ app: "doku", adapter: memoryAdapter(), log: quiet, reportIntervalMs: 0 }), pool: { query: async () => { throw new Error("db weg"); } } });
  const original = console.warn;
  console.warn = () => {};
  try {
    assert.equal(await dokuEvents.fromAlerts(null, [{ alertId: 1, state: "firing" }]), 0);
    assert.deepEqual(await dokuEvents.trackPresence({ query: async () => { throw new Error("db weg"); } }), { changes: 0, emitted: 0 });
  } finally {
    console.warn = original;
  }
});

test("Outbox-Handler der Bibliothek sind verfügbar", () => {
  const h = dokuEvents.outboxHandlers();
  assert.equal(typeof h.status, "function");
  assert.equal(typeof h.retry, "function");
});

test("Signierte Befehle (Paket H2): rmm.signature_rejected mit Gerät, Klasse, Ablehnendem und Befehlstyp — nie Nutzlast", async () => {
  await dokuEvents.signatureRejected(pool, { id: 7, customer_id: 3, general_device_id: 41, hostname: "SRV-FILE01" }, { cls: "unknown_key", by: "server", type: "RUN_POWERSHELL" });
  await dokuEvents.signatureRejected(pool, { id: 8, customer_id: 3, general_device_id: null, hostname: "nb-neu" }, { cls: "missing", by: "agent" });
  const [dev, ag] = outbox();
  assert.equal(dev.type, "rmm.signature_rejected");
  assert.equal(dev.customer_id, "central-3");
  assert.equal(dev.subject.ref, "emha:doku:device:g41");
  assert.deepEqual(dev.data, { device: "SRV-FILE01", class: "unknown_key", by: "server", command: "RUN_POWERSHELL" });
  assert.equal(ag.subject.type, "agent");
  assert.deepEqual(ag.data, { device: "nb-neu", class: "missing", by: "agent" });
  assert.equal(lib.validateEvent(dev, { app: "doku" }).error, undefined);
});
