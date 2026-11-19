// Ereignisse aus doku (Ereignis-Rückgrat, 2026-10-01): Zuordnung Verlauf/Alarm/Herzschlag →
// Katalogtyp, mit zentraler Kunden-uuid und ref emha:doku:<typ>:<id>. Ohne Datenbank: Pool und
// Outbox sind Attrappen (läuft im nackten node-Image der CI). Gegen echtes Postgres:
// doku-events-db.test.js.
"use strict";
const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");

const lib = require("@emha/stack-core/stack-events");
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

test("Wartung (Paket G1): maintenance.started/-ended je Bereich mit Betreff, Ziel, Ende und Serie — ohne Freitext-Grund", async () => {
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
  assert.deepEqual(dev.data, { scope: "device", target: "SRV-FILE01", until: "2026-10-04T03:00:00.000Z" }, "der Grund „Patchtag“ steht nicht im Ereignis");
  assert.deepEqual(dev.actor, { kind: "system", name: "doku" }, "der Beginn passiert von selbst");
  assert.equal(loc.subject.type, "location");
  assert.equal(loc.subject.ref, "emha:doku:location:9");
  assert.deepEqual(loc.data, { scope: "location", target: "Zentrale Ulm", until: "2026-10-04T03:00:00.000Z", series: true, patches: true });
  assert.equal(cust.type, "maintenance.ended");
  assert.equal(cust.subject.type, "customer");
  assert.deepEqual(cust.data, { scope: "customer", target: "Muster GmbH", until: "2026-10-04T03:00:00.000Z" });
  assert.equal(early.data.early, true, "von Hand beendet");
  assert.deepEqual(early.actor, { kind: "user", name: "k.weber" });
  for (const e of [dev, loc, cust, early]) assert.equal(lib.validateEvent(e, { app: "doku" }).error, undefined, e.type);
  // Nachbesserung Welle G: nirgends im Ereignis taucht der Freitext auf — weder in data noch im Betreff.
  for (const e of [dev, loc, cust, early]) assert.ok(!JSON.stringify(e).includes("Patchtag"), `${e.type}: Grund im Ereignis`);
});

test("Wartung: auch ein langer oder heikler Grund erreicht das Ereignis nicht (Webhooks gehen nach außen)", async () => {
  const row = { id: 6, scope: "customer", customer_id: 3, customer_name: "Muster GmbH", starts_at: "2026-10-04T00:00:00Z", ends_at: "2026-10-04T03:00:00Z", ended_at: null, ended_by: "",
    reason: "Passwort des Domänenadmins wird getauscht — Herr Müller informieren " + "x".repeat(300), created_by: "a.schmidt", series_id: null, prefer_patching: false };
  await dokuEvents.maintenanceStarted(pool, row);
  const last = outbox().pop();
  assert.equal(last.type, "maintenance.started");
  assert.deepEqual(Object.keys(last.data).sort(), ["scope", "target", "until"]);
  assert.ok(!JSON.stringify(last).includes("Passwort"));
});

test("Wartung: ohne Emitter, ohne Zeile oder bei kaputter Datenbank still — nie ein Fehler nach außen", async () => {
  assert.equal(await dokuEvents.maintenanceStarted(pool, null), null);
  dokuEvents.useForTests({ emitter: null, pool });
  assert.equal(await dokuEvents.maintenanceEnded(pool, { id: 1, scope: "customer", customer_id: 3, customer_name: "X", ends_at: "2026-10-04T03:00:00Z" }), null);
});

test("command.finished (Paket api-rmm): Befehl von Hand/über die API mit Zustand und Exit-Code, nie Ausgabe; Automatik still", async () => {
  const agent = { id: 7, customer_id: 3, general_device_id: 41, hostname: "PC-07" };
  const base = { id: "0b0c3e1a-1111-4222-8333-444455556666", type: "REBOOT", status: "success", exit_code: 0, output: "geheime Ausgabe", created_by: "b.keller" };
  await dokuEvents.commandFinished(pool, agent, { ...base, source: "api" }, { def: { label: "Neustart" } });
  await dokuEvents.commandFinished(pool, agent, { ...base, source: "manual", status: "failed", exit_code: 5 }, { def: { label: "Neustart" } });
  await dokuEvents.commandFinished(pool, agent, { ...base, source: "job" }, { def: { label: "Neustart" } });
  await dokuEvents.commandFinished(pool, agent, { ...base, source: "check" }, {});
  // Lese-Werkzeug der Geräteansicht von Hand: still; dasselbe über die API: gemeldet.
  await dokuEvents.commandFinished(pool, agent, { ...base, type: "PROCESS_LIST", source: "manual" }, { def: { audit: "read" } });
  await dokuEvents.commandFinished(pool, agent, { ...base, type: "PROCESS_LIST", source: "api" }, { def: { audit: "read" } });
  await dokuEvents.commandFinished(pool, agent, { ...base, source: "api", status: "running" }, {});
  const events = outbox();
  assert.equal(events.length, 3);
  const [api, manual, read] = events;
  assert.equal(api.type, "command.finished");
  assert.deepEqual(api.data, { device: "PC-07", command: "REBOOT", status: "success", commandId: base.id, source: "api", label: "Neustart", exitCode: 0 });
  assert.equal(api.subject.ref, "emha:doku:device:g41");
  assert.deepEqual(api.actor, { kind: "user", name: "b.keller" });
  assert.equal(manual.data.status, "failed");
  assert.equal(manual.data.exitCode, 5);
  assert.equal(read.data.command, "PROCESS_LIST");
  assert.equal(JSON.stringify(events).includes("geheime Ausgabe"), false);
  assert.equal(lib.validateEvent(api, { app: "doku" }).error, undefined);
});

test("job.finished (Paket api-rmm): Zustand aus den Zählern, globaler Job ohne Kunde", async () => {
  await dokuEvents.jobFinished(pool, { id: 31, job_id: 8, job_name: "Temp leeren", customer_id: 3, trigger: "manual", started_by: "b.keller" }, { success: 4, failed: 1 });
  await dokuEvents.jobFinished(pool, { id: 32, job_id: null, job_name: "Massenaktion: Inventar", customer_id: null, trigger: "mass-action", started_by: "system" }, { success: 2 });
  const [a, b] = outbox();
  assert.equal(a.type, "job.finished");
  assert.deepEqual(a.data, { job: "Temp leeren", status: "failed", runId: 31, jobId: 8, trigger: "manual", counts: { success: 4, failed: 1 } });
  assert.equal(a.customer_id, "central-3");
  assert.equal(b.customer_id, null);
  assert.equal(b.data.status, "success");
  assert.equal(lib.validateEvent(a, { app: "doku" }).error, undefined);
  assert.equal(dokuEvents.runStatus({ cancelled_at: "x" }, { success: 1 }), "cancelled");
  assert.equal(dokuEvents.runStatus({}, { skipped: 2 }), "skipped");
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

test("Geräte-Ereignisse (P2 timeline): nur Neustart, Hardware, Programm installiert/entfernt nach außen; vollständige Programme; Agent ohne Gerät", async () => {
  require("./demo-customers").reset();
  const agent = { id: 7, customer_id: 3, general_device_id: 41, hostname: "PC-WEBER" };
  const events = [
    { kind: "device.rebooted", at: new Date("2026-10-02T06:00:00Z"), summary: "Neustart erkannt", detail: { uptimeSeconds: 120, previousUptimeSeconds: 86400 } },
    { kind: "hardware.changed", summary: "RAM", detail: { field: "memory", label: "Arbeitsspeicher", from: "8 GB", to: "16 GB" } },
    { kind: "software.installed", summary: "x", detail: { name: "7-Zip", version: "24.08", publisher: "Igor Pavlov" } },
    { kind: "software.removed", summary: "x", detail: { name: "TeamViewer", version: "15.1", publisher: "TeamViewer" } },
    { kind: "software.updated", summary: "x", detail: { name: "Chrome", version: "130", publisher: "Google", from: "129" } },
    { kind: "user.changed", summary: "x", detail: { from: "a", to: "b" } },
    { kind: "device.renamed", summary: "x", detail: { from: "A", to: "B" } },
  ];
  assert.equal(await dokuEvents.fromDeviceEvents(pool, agent, events), 4);
  const out = outbox();
  assert.deepEqual(out.map((e) => e.type), ["device.rebooted", "hardware.changed", "software.installed", "software.removed"]);
  for (const e of out) {
    assert.equal(lib.validateEvent(e, { app: "doku" }).error, undefined, e.type);
    assert.equal(e.subject.ref, "emha:doku:device:g41");
    assert.equal(e.customer_id, "central-3");
  }
  assert.deepEqual(out[0].data, { device: "PC-WEBER", bootedAt: "2026-10-02T06:00:00.000Z", uptimeBefore: 86400 });
  assert.deepEqual(out[1].data, { device: "PC-WEBER", field: "memory", from: "8 GB", to: "16 GB" });
  assert.deepEqual(out[2].data, { device: "PC-WEBER", name: "7-Zip", version: "24.08", publisher: "Igor Pavlov" });
  assert.ok(!JSON.stringify(out).includes("uptimeSeconds\":120,"), "nur die vereinbarten Felder");

  setup();
  await dokuEvents.fromDeviceEvents(pool, { id: 8, customer_id: 3, general_device_id: null, hostname: "NB-NEU" }, [events[0]]);
  assert.equal(outbox()[0].subject.type, "agent");
});

test("Geräte-Ereignisse: höchstens 25 Programme je Lauf nach außen, nie für Demo-Kunden, Fehler werfen nicht", async () => {
  require("./demo-customers").reset();
  const agent = { id: 7, customer_id: 3, general_device_id: 41, hostname: "PC-1" };
  const many = Array.from({ length: 40 }, (_, i) => ({ kind: "software.installed", summary: "x", detail: { name: `P${i}`, version: "1", publisher: "" } }));
  assert.equal(await dokuEvents.fromDeviceEvents(pool, agent, [...many, { kind: "device.rebooted", summary: "x", detail: {} }]), 26);

  setup();
  const demoPool = { ...pool, query: async (sql, p) => (/FROM audit_log/.test(sql) ? { rows: [{ customer_id: 5 }] } : pool.query(sql, p)) };
  dokuEvents.useForTests({ emitter: dokuEvents.emitter(), pool: demoPool, base: "https://doku.example.test" });
  assert.equal(await dokuEvents.fromDeviceEvents(demoPool, { ...agent, customer_id: 5 }, many), 0);
  assert.equal(outbox().length, 0, "Demo-Kunde: nichts nach außen");

  const broken = { query: async () => { throw new Error("weg"); } };
  dokuEvents.useForTests({ emitter: dokuEvents.emitter(), pool: broken, base: "" });
  require("./demo-customers").reset();
  assert.equal(await dokuEvents.fromDeviceEvents(broken, { ...agent, customer_id: 6 }, many), 0);
  assert.equal(await dokuEvents.fromDeviceEvents(pool, null, many), 0);
});

// --- Zuhörer im Prozess (Paket P5 automation) -------------------------------------------------------
const tick = () => new Promise((r) => setImmediate(r));

test("Zuhörer: bekommt die lokale Sicht (Kunde, Gerät, Daten), entkoppelt vom Aufrufer", async () => {
  const seen = [];
  const off = dokuEvents.subscribe((ev) => { seen.push(ev); });
  try {
    await dokuEvents.patchFailed(pool, { id: 5, customer_id: 3, general_device_id: 41, hostname: "pc41" }, [{ update_id: "u1", kb: "KB1" }]);
    assert.equal(seen.length, 0, "erst nach setImmediate — der Aufrufer wartet nie auf Zuhörer");
    await tick();
    assert.equal(seen.length, 1);
    const ev = seen[0];
    assert.equal(ev.type, "patch.failed");
    assert.equal(ev.customerId, 3);
    assert.equal(ev.deviceId, 41);
    assert.equal(ev.agentId, null);
    assert.deepEqual(ev.data, { count: 1, kbs: ["KB1"] });
    assert.equal(ev.source, "");
    assert.equal(ev.eventId, outbox()[0].event_id, "dieselbe Kennung wie in der Outbox");
  } finally {
    off();
  }
});

test("Zuhörer ohne Outbox: Ereignisse erreichen ihn trotzdem; ein werfender Zuhörer kippt nichts", async () => {
  dokuEvents.useForTests({ emitter: null, pool });
  const seen = [];
  const offA = dokuEvents.subscribe(() => { throw new Error("kaputt"); });
  const offB = dokuEvents.subscribe((ev) => { seen.push(ev.type); });
  const original = console.warn;
  console.warn = () => {};
  try {
    const out = await dokuEvents.avThreat(pool, { id: 7, customer_id: 3, hostname: "nb7" }, [{ name: "EICAR" }]);
    assert.equal(out, null, "ohne Outbox keine Kennung");
    await tick();
    assert.deepEqual(seen, ["av.threat"]);
  } finally {
    console.warn = original;
    offA();
    offB();
  }
});

test("Schleifenschutz: Ereignisse aus einer Automatik tragen source: automation (auch in der Outbox)", async () => {
  const seen = [];
  const off = dokuEvents.subscribe((ev) => { seen.push(ev); });
  try {
    assert.equal(dokuEvents.inAutomation(), false);
    await dokuEvents.asAutomation(async () => {
      assert.equal(dokuEvents.inAutomation(), true);
      await dokuEvents.patchFailed(pool, { id: 5, customer_id: 3, general_device_id: 41, hostname: "pc41" }, [{ update_id: "u1" }]);
    });
    await tick();
    assert.equal(seen[0].source, "automation");
    assert.equal(outbox()[0].data.source, "automation");
    assert.equal(lib.validateEvent(outbox()[0], { app: "doku" }).error, undefined);
  } finally {
    off();
  }
});

test("trackPresence: Zuhörer erst nach dem COMMIT, nie bei ROLLBACK", async () => {
  const now = Date.now();
  setup({
    agents: [{ id: 2, customer_id: 3, general_device_id: 41, hostname: "srv01", device_name: "SRV-01", last_seen_at: new Date(now - 3600_000).toISOString() }],
    presence: [{ agent_id: 2, online: true }],
  });
  const seen = [];
  const off = dokuEvents.subscribe((ev) => { seen.push(ev.type); });
  try {
    await dokuEvents.trackPresence(pool, { now });
    await tick();
    assert.deepEqual(seen, ["device.offline"]);
    // Zweiter Fall: COMMIT scheitert (meldet ROLLBACK) → kein Zuhörer.
    seen.length = 0;
    const failing = {
      ...pool,
      async connect() {
        return { release() {}, query: async (sql, params) => (sql === "COMMIT" ? { rows: [], command: "ROLLBACK" } : pool.query(sql, params)) };
      },
    };
    pool.pres.set(2, true);
    await dokuEvents.trackPresence(failing, { now });
    await tick();
    assert.deepEqual(seen, []);
  } finally {
    off();
  }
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
