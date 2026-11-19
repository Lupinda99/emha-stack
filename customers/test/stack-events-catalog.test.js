// Ereignis-Rückgrat (Ausbau 2026-10-01): Katalogschema, schärfere Validierung (Erzeuger,
// Pflichtfelder, lange Texte, ref), Outbox-Meldung + Herzschlag, „Erneut zustellen", Datei-Outbox
// und die Express-Handler der internen Outbox-Routen.
require("@emha/stack-core/service-auth-testkit").install("customers", { off: ["settings"] }); // Dienst-Schlüssel (vf-w3b-auth); Kundenstamm/settings wie früher nur, wenn die Datei ihr Geheimnis setzte
require("@emha/stack-core/service-auth-testkit").keys("tickets", "doku", "pass", "portal", "share", "status"); // Bibliotheken sprechen hier als andere Apps
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const Database = require("better-sqlite3");

const lib = require("@emha/stack-core/stack-events");
const {
  createEventEmitter, sqliteOutbox, fileOutbox, validateEvent, outboxHandlers, catalogEntry,
  EVENT_CATALOG, EVENT_TYPES, PRODUCERS, SEVERITIES, PRODUCER_LABELS,
} = lib;

const QUIET = { log() {}, warn() {}, error() {} };
const SAMPLE = { string: "x", number: 1, boolean: true, array: ["a"] };
const sampleData = (type) => Object.fromEntries(Object.entries(catalogEntry(type).fields).map(([k, kind]) => [k, SAMPLE[kind]]));

function ev(type, extra = {}) {
  return { type, customer_id: "c-1", subject: { type: "x", id: "1", label: "L" }, data: sampleData(type), ...extra };
}

// --- Katalog --------------------------------------------------------------------------------------
test("Katalog: jeder Typ hat Titel, Erzeuger, Schwere und Felder — und kommt genau einmal vor", () => {
  assert.ok(EVENT_CATALOG.length >= 35, `nur ${EVENT_CATALOG.length} Typen`);
  assert.equal(new Set(EVENT_TYPES).size, EVENT_TYPES.length, "doppelter Typ");
  for (const e of EVENT_CATALOG) {
    assert.match(e.type, /^[a-z_]+(\.[a-z_]+)+$/, e.type);
    assert.ok(e.title && e.title.length <= 60, `${e.type}: Titel`);
    assert.ok(PRODUCERS.includes(e.producer), `${e.type}: Erzeuger`);
    assert.ok(PRODUCER_LABELS[e.producer], `${e.type}: Anzeigename des Erzeugers`);
    assert.ok(SEVERITIES.includes(e.severity), `${e.type}: Schwere`);
    assert.ok(e.fields && typeof e.fields === "object" && !Array.isArray(e.fields), `${e.type}: Felder`);
    for (const kind of Object.values(e.fields)) assert.ok(["string", "number", "boolean", "array"].includes(kind), `${e.type}: Feldtyp ${kind}`);
    for (const name of Object.keys(e.fields)) assert.doesNotMatch(name, lib.FORBIDDEN_KEY_RE, `${e.type}: Pflichtfeld ${name} wäre selbst verboten`);
    assert.ok(e.perm === null || typeof e.perm === "string", `${e.type}: perm`);
  }
});

test("Katalog: die bisherigen zwölf Typen und die neuen der Spec sind enthalten", () => {
  const must = [
    "customer.created", "customer.updated", "customer.merged", "customer.deleted", "customer.restored", "customer.purged",
    "ticket.created", "ticket.closed", "ticket.sla_at_risk", "monitor.failed", "monitor.recovered", "backup.heartbeat.missed",
    "device.offline", "device.online", "device.created", "device.linked", "alarm.raised", "alarm.resolved", "backup.failed",
    "backup.ok_again", "av.threat", "patch.failed", "credential.viewed", "knowledge.created", "knowledge.updated",
    "knowledge.review_due", "share.created", "share.downloaded", "secret.viewed", "user.role_changed", "portal.login",
    "portal.request", "runbook.started", "runbook.finished", "ticket.assigned", "ticket.commented", "ticket.csat_answered",
    "events.dead_letter", "ticket.recurrence_detected",
  ];
  for (const t of must) assert.ok(catalogEntry(t), t);
});

test("Katalog: device.health_dropped (Gesundheitsscore, Paket D1) gehört doku, braucht Gerät und Wert, Recht rmm.view", () => {
  const e = catalogEntry("device.health_dropped");
  assert.ok(e);
  assert.equal(e.producer, "doku");
  assert.equal(e.severity, "warning");
  assert.deepEqual(e.fields, { device: "string", score: "number" });
  assert.equal(e.perm, "rmm.view");
  assert.equal(validateEvent(ev("device.health_dropped"), { app: "doku" }).error, undefined);
  assert.match(validateEvent(ev("device.health_dropped", { data: { device: "PC-1", score: "40" } })).error, /data.score muss vom Typ number/);
});

test("Katalog: policy.deviation (Grundschutz, Paket G2) gehört doku, braucht Gerät und Regel, Recht rmm.view", () => {
  const e = catalogEntry("policy.deviation");
  assert.ok(e);
  assert.equal(e.producer, "doku");
  assert.equal(e.severity, "warning");
  assert.deepEqual(e.fields, { device: "string", rule: "string" });
  assert.equal(e.perm, "rmm.view");
  assert.equal(validateEvent(ev("policy.deviation"), { app: "doku" }).error, undefined);
  assert.match(validateEvent(ev("policy.deviation", { data: { device: "PC-1" } })).error, /Pflichtfeld fehlt: data.rule/);
  assert.match(validateEvent(ev("policy.deviation"), { app: "tickets" }).error || "", /doku/);
});

test("Katalog: rmm.canary_triggered (Köderdateien, Paket H4) gehört doku, kritisch, braucht Gerät und Datei, Recht rmm.view", () => {
  const e = catalogEntry("rmm.canary_triggered");
  assert.ok(e);
  assert.equal(e.producer, "doku");
  assert.equal(e.severity, "critical");
  assert.deepEqual(e.fields, { device: "string", file: "string" });
  assert.equal(e.perm, "rmm.view");
  assert.equal(validateEvent(ev("rmm.canary_triggered"), { app: "doku" }).error, undefined);
  assert.equal(validateEvent(ev("rmm.canary_triggered", { data: { device: "PC-1", file: "!Archiv.xlsx", event: "modified", hits: 2, isolation: "waiting", process: "WINWORD.EXE" } }), { app: "doku" }).error, undefined);
  assert.match(validateEvent(ev("rmm.canary_triggered", { data: { device: "PC-1" } })).error, /Pflichtfeld fehlt: data.file/);
  assert.match(validateEvent(ev("rmm.canary_triggered"), { app: "status" }).error || "", /doku/);
});

test("Katalog: maintenance.started/-ended (Wartung-Delta, Paket G1) gehören doku, brauchen Bereich und Ziel, Recht rmm.view", () => {
  for (const [type, severity] of [["maintenance.started", "info"], ["maintenance.ended", "ok"]]) {
    const e = catalogEntry(type);
    assert.ok(e, type);
    assert.equal(e.producer, "doku");
    assert.equal(e.severity, severity);
    assert.deepEqual(e.fields, { scope: "string", target: "string" });
    assert.equal(e.perm, "rmm.view");
    assert.equal(validateEvent(ev(type), { app: "doku" }).error, undefined);
    assert.match(validateEvent(ev(type), { app: "tickets" }).error, /gehört zu doku/);
    assert.match(validateEvent(ev(type, { data: { scope: "device" } })).error, /Pflichtfeld fehlt: data.target/);
  }
});

test("Katalog: Geräte-Ereignisse (P2 timeline) gehören doku, Recht rmm.view; Programme mit Name und Version", () => {
  const want = {
    "device.rebooted": { device: "string" },
    "hardware.changed": { device: "string", field: "string" },
    "software.installed": { device: "string", name: "string", version: "string" },
    "software.removed": { device: "string", name: "string", version: "string" },
  };
  for (const [type, fields] of Object.entries(want)) {
    const e = catalogEntry(type);
    assert.ok(e, type);
    assert.equal(e.producer, "doku", type);
    assert.equal(e.perm, "rmm.view", type);
    assert.deepEqual(e.fields, fields, type);
    assert.equal(validateEvent(ev(type), { app: "doku" }).error, undefined, type);
    assert.match(validateEvent(ev(type), { app: "tickets" }).error, /gehört zu doku/, type);
  }
  const full = ev("software.installed", { data: { device: "PC-1", name: "7-Zip", version: "24.08", publisher: "Igor Pavlov" } });
  assert.equal(validateEvent(full, { app: "doku" }).error, undefined, "Hersteller als Zusatzfeld erlaubt");
  // Gerätelokale Arten bleiben draußen.
  for (const local of ["software.updated", "device.renamed", "device.ip_changed", "user.changed", "agent.updated"]) assert.equal(catalogEntry(local), null, local);
});

test("Katalog: command.finished und job.finished (Paket api-rmm) gehören doku, ohne Ausgabe, Recht rmm.view", () => {
  const c = catalogEntry("command.finished");
  assert.ok(c);
  assert.equal(c.producer, "doku");
  assert.deepEqual(c.fields, { device: "string", command: "string", status: "string" });
  assert.equal(c.perm, "rmm.view");
  const j = catalogEntry("job.finished");
  assert.ok(j);
  assert.equal(j.producer, "doku");
  assert.deepEqual(j.fields, { job: "string", status: "string" });
  assert.equal(j.perm, "rmm.view");
  assert.equal(validateEvent(ev("command.finished"), { app: "doku" }).error, undefined);
  assert.equal(validateEvent(ev("job.finished"), { app: "doku" }).error, undefined);
  assert.match(validateEvent(ev("command.finished"), { app: "tickets" }).error, /gehört zu doku/);
});

// --- Validierung ----------------------------------------------------------------------------------
test("Erzeuger: eine App darf nur ihre eigenen Typen senden", () => {
  assert.equal(validateEvent(ev("device.offline"), { app: "doku" }).error, undefined);
  assert.match(validateEvent(ev("device.offline"), { app: "tickets" }).error, /gehört zu doku/);
  assert.match(validateEvent(ev("customer.purged"), { app: "status" }).error, /gehört zu customers/);
});

test("Pflichtfelder: fehlend oder falscher Typ wird abgewiesen", () => {
  assert.match(validateEvent(ev("device.offline", { data: {} })).error, /Pflichtfeld fehlt: data.device/);
  assert.match(validateEvent(ev("device.offline", { data: { device: "   " } })).error, /Pflichtfeld fehlt/);
  assert.match(validateEvent(ev("av.threat", { data: { count: "3" } })).error, /data.count muss vom Typ number/);
  assert.match(validateEvent(ev("ticket.commented", { data: { number: "T-1", internal: "ja" } })).error, /boolean/);
  assert.match(validateEvent(ev("user.role_changed", { data: { after: "Admin" } })).error, /array/);
});

test("Freie Texte über 500 Zeichen und verbotene Feldnamen werden abgewiesen", () => {
  assert.match(validateEvent(ev("knowledge.created", { data: { entry: "x".repeat(501) } })).error, /data.entry ist länger als 500/);
  assert.match(validateEvent(ev("alarm.raised", { data: { alarm: "A", severity: "warning", list: ["y".repeat(600)] } })).error, /data.list\[0\]/);
  assert.match(validateEvent(ev("credential.viewed", { data: { record: "r", password: "x" } })).error, /password/);
  assert.match(validateEvent(ev("secret.viewed", { data: { reads: 1, token: "abc" } })).error, /token/);
  assert.match(validateEvent(ev("device.created", { data: { device: "x", apiKey: "k" } })).error, /apiKey/);
});

test("subject.ref: gültige Kennung wird übernommen, alles andere abgewiesen", () => {
  const ok = validateEvent(ev("device.online", { subject: { type: "device", id: "7", label: "PC", ref: "emha:doku:device:g7" } }));
  assert.equal(ok.error, undefined);
  assert.equal(ok.value.subject.ref, "emha:doku:device:g7");
  assert.match(validateEvent(ev("device.online", { subject: { ref: "doku:device:7" } })).error, /subject.ref/);
  assert.match(validateEvent(ev("device.online", { subject: { ref: "emha:doku:device:g 7" } })).error, /subject.ref/);
  assert.equal(validateEvent(ev("device.online", { subject: { type: "device" } })).value.subject.ref, undefined);
});

// --- Emitter: Meldung, Herzschlag, Erneut zustellen -----------------------------------------------
function makeEmitter(fetchImpl, options = {}) {
  const db = new Database(":memory:");
  const adapter = sqliteOutbox(db);
  adapter.init();
  const emitter = createEventEmitter({ app: "doku", secret: "s", adapter, fetchImpl, log: QUIET, ...options });
  return { db, adapter, emitter };
}
const okJson = (body) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });

test("emit() verwirft fremde Typen schon beim Erzeuger", () => {
  const { emitter, adapter } = makeEmitter(async () => okJson({}));
  assert.equal(emitter.emit(ev("ticket.assigned")), null);
  assert.ok(emitter.emit(ev("device.offline")));
  assert.equal(adapter.counts().pending, 1);
});

test("Jeder Versand meldet den Zustand der Outbox mit", async () => {
  const bodies = [];
  const { emitter } = makeEmitter(async (url, opts) => { bodies.push(JSON.parse(opts.body)); return okJson({ accepted: 1 }); });
  emitter.emit(ev("device.offline"));
  await emitter.flush();
  assert.equal(bodies.length, 1);
  assert.deepEqual(Object.keys(bodies[0].outbox).sort(), ["dead", "lastDeadAt", "lastError", "pending"]);
  assert.equal(bodies[0].outbox.pending, 1);
  assert.equal(bodies[0].outbox.dead, 0);
});

test("Herzschlag: ohne Ereignisse höchstens einmal je Intervall, sofort bei neuen Toten", async () => {
  let clock = 1_000_000;
  const bodies = [];
  let reject = false;
  const { emitter } = makeEmitter(async (url, opts) => {
    const body = JSON.parse(opts.body);
    bodies.push(body);
    if (reject && body.events.length) return okJson({ accepted: 0, rejected: 1, rejectedIds: [body.events[0].event_id], errors: ["nein"] });
    return okJson({ accepted: body.events.length });
  }, { now: () => clock, reportIntervalMs: 60_000 });

  await emitter.flush();                       // erster Lauf: Herzschlag
  assert.equal(bodies.length, 1);
  assert.equal(bodies[0].events.length, 0);
  clock += 10_000;
  await emitter.flush();                       // innerhalb des Intervalls: nichts
  assert.equal(bodies.length, 1);
  clock += 60_000;
  await emitter.flush();                       // Intervall um: wieder ein Herzschlag
  assert.equal(bodies.length, 2);

  reject = true;
  emitter.emit(ev("device.offline"));
  await emitter.flush();                       // abgewiesen → tot
  assert.equal(bodies.length, 3);
  clock += 1000;
  await emitter.flush();                       // Tote haben sich geändert → sofort melden
  assert.equal(bodies.length, 4);
  assert.equal(bodies[3].outbox.dead, 1);
  assert.equal(bodies[3].outbox.lastError, "nein");
});

test("reportIntervalMs: 0 schaltet den Herzschlag ab", async () => {
  let calls = 0;
  const { emitter } = makeEmitter(async () => { calls++; return okJson({}); }, { reportIntervalMs: 0 });
  await emitter.flush();
  assert.equal(calls, 0);
});

test("retryDead() macht tote Einträge wieder fällig; customers kann es per Antwort anstoßen", async () => {
  let clock = 5000;
  let mode = "reject";
  const { emitter, adapter } = makeEmitter(async (url, opts) => {
    const body = JSON.parse(opts.body);
    if (mode === "reject") return okJson({ rejected: 1, rejectedIds: body.events.map((e) => e.event_id), errors: ["kaputt"] });
    if (mode === "retry") return okJson({ accepted: 0, retryDead: true });
    return okJson({ accepted: body.events.length });
  }, { now: () => clock, reportIntervalMs: 1000 });
  emitter.emit(ev("device.offline"));
  await emitter.flush();
  assert.equal(adapter.counts().dead, 1);

  mode = "retry";
  clock += 2000;
  await emitter.flush();                       // Herzschlag, Antwort retryDead → wiederbelebt
  assert.equal(adapter.counts().dead, 0);
  assert.equal(adapter.counts().pending, 1);

  mode = "ok";
  await emitter.flush();
  assert.equal(adapter.counts().pending, 0);
  assert.equal(await emitter.retryDead(), 0);
});

test("outboxStatus(): offen, tot, letzter Fehler und Zeitpunkt des letzten Toten", async () => {
  let clock = 7000;
  const { emitter } = makeEmitter(async () => new Response("{}", { status: 400 }), { now: () => clock });
  emitter.emit(ev("device.offline"));
  emitter.emit(ev("device.online"));
  await emitter.flush();
  const s = await emitter.outboxStatus();
  assert.equal(s.app, "doku");
  assert.equal(s.enabled, true);
  assert.equal(s.pending, 0);
  assert.equal(s.dead, 2);
  assert.match(s.lastError, /HTTP 400/);
  assert.equal(s.lastDeadAt, 7000);
});

test("transport ersetzt fetch (portal: eigener Pfad über den vorhandenen Client)", async () => {
  const seen = [];
  const db = new Database(":memory:");
  const adapter = sqliteOutbox(db);
  adapter.init();
  const emitter = createEventEmitter({
    app: "portal", adapter, log: QUIET, reportIntervalMs: 0,
    transport: async (body) => { seen.push(body); return { ok: true, status: 200, body: { accepted: body.events.length } }; },
  });
  emitter.emit(ev("portal.login"));
  const r = await emitter.flush();
  assert.equal(r.sent, 1);
  assert.equal(seen[0].events[0].type, "portal.login");
  assert.equal(adapter.counts().pending, 0);
});

test("path: eigener Zielpfad statt /api/internal/events", async () => {
  let url = "";
  const { emitter } = makeEmitter(async (u) => { url = u; return okJson({}); }, { baseUrl: "http://customers:3000/", path: "/api/internal/portal/events", app: "portal" });
  emitter.emit(ev("portal.request"));
  await emitter.flush();
  assert.equal(url, "http://customers:3000/api/internal/portal/events");
});

// --- Datei-Outbox (share) -------------------------------------------------------------------------
test("fileOutbox: dieselben Zusagen wie die SQLite-Outbox", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stack-events-file-"));
  const file = path.join(dir, "sub", "event-outbox.json");
  const adapter = fileOutbox(file);
  adapter.init();
  let clock = 1000;
  let fail = true;
  const emitter = createEventEmitter({
    app: "share", adapter, log: QUIET, now: () => clock, reportIntervalMs: 0,
    fetchImpl: async () => (fail ? new Response("{}", { status: 400 }) : okJson({ accepted: 1 })),
  });
  const id = emitter.emit(ev("share.created"));
  emitter.emit({ ...ev("share.created"), event_id: id });           // doppelt → einmal
  assert.equal(adapter.counts().pending, 1);
  await emitter.flush();
  assert.equal(adapter.counts().dead, 1);
  assert.equal(adapter.deadLetters()[0].event_id, id);
  assert.equal(await emitter.retryDead(), 1);
  fail = false;
  await emitter.flush();
  assert.deepEqual(adapter.counts(), { pending: 0, dead: 0 });
  // Die Datei bleibt lesbares JSON (kein halbes Schreiben).
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), []);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("fileOutbox: maxRows begrenzt die Datei, tote Einträge bleiben am längsten", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stack-events-file-"));
  const adapter = fileOutbox(path.join(dir, "o.json"), { maxRows: 3 });
  adapter.init();
  adapter.enqueue({ event_id: "tot", payload_json: "{}", next_try_at: 0, created_at: 0 });
  adapter.fail(["tot"], { attempts: 8, next_try_at: 0, dead_at: 1, last_error: "x" });
  for (let i = 0; i < 4; i++) adapter.enqueue({ event_id: `e${i}`, payload_json: "{}", next_try_at: i, created_at: i + 1 });
  assert.deepEqual(adapter.counts(), { pending: 2, dead: 1 });
  fs.rmSync(dir, { recursive: true, force: true });
});

// --- Handler der internen Routen ------------------------------------------------------------------
function fakeRes() {
  return {
    code: 200, body: null,
    status(c) { this.code = c; return this; },
    json(b) { this.body = b; return this; },
  };
}

test("outboxHandlers: Zustand und Erneut zustellen; ohne Emitter enabled:false", async () => {
  const { emitter, adapter } = makeEmitter(async () => new Response("{}", { status: 400 }));
  emitter.emit(ev("device.offline"));
  await emitter.flush();
  const h = outboxHandlers({ app: "doku", getEmitter: () => emitter });
  const s = fakeRes();
  await h.status({}, s);
  assert.equal(s.body.dead, 1);
  const r = fakeRes();
  await h.retry({}, r);
  assert.equal(r.body.revived, 1);
  assert.equal(adapter.counts().dead + adapter.counts().pending, 1);

  const off = outboxHandlers({ app: "pass", getEmitter: () => null });
  const s2 = fakeRes();
  await off.status({}, s2);
  assert.deepEqual([s2.body.app, s2.body.enabled, s2.body.dead], ["pass", false, 0]);
  const r2 = fakeRes();
  await off.retry({}, r2);
  assert.equal(r2.body.revived, 0);
});

test("Katalog: rmm.signature_rejected (signierte Befehle, Paket H2) gehört doku, braucht Gerät und Klasse, Recht rmm.view", () => {
  const e = catalogEntry("rmm.signature_rejected");
  assert.ok(e);
  assert.equal(e.producer, "doku");
  assert.equal(e.severity, "warning");
  assert.deepEqual(e.fields, { device: "string", class: "string" });
  assert.equal(e.perm, "rmm.view");
  assert.equal(validateEvent(ev("rmm.signature_rejected"), { app: "doku" }).error, undefined);
  assert.match(validateEvent(ev("rmm.signature_rejected", { data: { device: "PC-1" } })).error, /Pflichtfeld fehlt: data.class/);
  assert.match(validateEvent(ev("rmm.signature_rejected"), { app: "tickets" }).error || "", /doku/);
});
