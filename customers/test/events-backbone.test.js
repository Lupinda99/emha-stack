// Ereignis-Rückgrat (2026-10-01), zentrale Seite: ablehnender Ingest (Erzeuger, Pflichtfelder,
// Rate) mit Reject-Protokoll, Outbox-Meldung der Apps, Zustellung an Abonnenten (Dispatcher),
// Portal-Pfad, Übersicht/Erneut zustellen für settings, Attention und Timeline-Anzeige.
require("@emha/stack-core/service-auth-testkit").install("customers", { off: ["doku", "emergency", "go", "know", "labels", "lookup", "pass", "portal", "profile", "runbooks", "settings", "share", "sites", "speak", "status", "tickets"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { setup, caller, listen, AUTH } = require("./helper");

setup("customers-backbone-");
process.env.DOMAIN = "beispiel.test";
process.env.CONSOLE_PROXY_SECRET = "console-geheim";
const { createApp } = require("../server");
const { getDb } = require("../lib/db");
const events = require("../lib/console/events");
const dispatch = require("../lib/console/dispatch");
const { eventItems } = require("../lib/console/attention");
const { catalogEntry } = require("@emha/stack-core/stack-events");

const CONSOLE = { ...AUTH, "X-Console-Auth": "console-geheim" };
const app = (name) => ({ "X-Internal-Auth": "test", "X-Origin-App": name });
const SAMPLE = { string: "x", number: 1, boolean: true, array: ["a"] };

let server;
let base = "";
const call = caller(() => base);
let customerId = "";
let seq = 0;
// Antworten der Apps auf customers' Fan-out (Übersicht/Erneut zustellen) — je Test gesetzt.
let appReplies = {};
const fetchMock = async (url, init = {}) => {
  const u = new URL(url);
  const key = `${(init.method || "GET").toUpperCase()} ${u.hostname}${u.pathname}`;
  const reply = appReplies[key];
  if (!reply) return new Response("{}", { status: 404 });
  return new Response(JSON.stringify(reply), { headers: { "content-type": "application/json" } });
};

function ev(type, extra = {}) {
  const entry = catalogEntry(type);
  return {
    schema: "stack.event/1",
    event_id: `22222222-2222-2222-2222-${String(++seq).padStart(12, "0")}`,
    type,
    ts: new Date().toISOString(),
    customer_id: customerId,
    actor: { kind: "system", name: "test" },
    subject: { type: "x", id: String(seq), label: `L${seq}` },
    data: Object.fromEntries(Object.entries(entry.fields).map(([k, kind]) => [k, SAMPLE[kind]])),
    ...extra,
  };
}

before(async () => {
  server = await listen(createApp({ fetch: fetchMock }));
  base = `http://127.0.0.1:${server.address().port}`;
  const r = await call("POST", "/api/customers", { body: { name: "Rückgrat GmbH" } });
  customerId = r.data.customer.id;
});
after(() => server && server.close());

const rejects = () => getDb().prepare("SELECT * FROM event_rejects ORDER BY id").all();

test("Ingest: fremder Typ, fehlendes Pflichtfeld und langer Text werden abgewiesen und protokolliert", async () => {
  const before = rejects().length;
  const r = await call("POST", "/api/internal/events", {
    headers: app("tickets"),
    body: { events: [ev("device.offline"), ev("ticket.assigned", { data: { number: "T-1" } }), ev("ticket.assigned", { data: { number: "x".repeat(600), assignee: "a" } }), ev("ticket.assigned")] },
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.accepted, 1);
  assert.equal(r.data.rejected, 3);
  assert.equal(r.data.rejectedIds.length, 3);
  const rows = rejects().slice(before);
  assert.equal(rows.length, 3);
  assert.match(rows[0].reason, /gehört zu doku/);
  assert.equal(rows[0].app, "tickets");
  assert.equal(rows[0].type, "device.offline");
  assert.match(rows[1].reason, /Pflichtfeld fehlt: data.assignee/);
  assert.match(rows[2].reason, /länger als 500/);
});

test("Ingest: Herkunft muss ein Erzeuger des Katalogs sein; portal nur über seinen eigenen Pfad", async () => {
  // Seit vf-w3b-auth: Herkunft = Token-Aussteller; Nicht-Erzeuger weist schon die Allowlist ab (403).
  const lookup = await call("POST", "/api/internal/events", { headers: app("lookup"), body: { events: [] } });
  assert.equal(lookup.status, 403);
  const portal = await call("POST", "/api/internal/events", { headers: app("portal"), body: { events: [ev("portal.login")] } });
  assert.equal(portal.status, 403);

  const wrong = await call("POST", "/api/internal/portal/events", { headers: require("@emha/stack-core/service-auth-testkit").headers("tickets", "customers"), body: { events: [ev("portal.login")] } });
  assert.equal(wrong.status, 404, "Token eines anderen Dienstes öffnet den Portal-Pfad nicht");
  const ok = await call("POST", "/api/internal/portal/events", {
    headers: require("@emha/stack-core/service-auth-testkit").headers("portal", "customers"),
    body: { events: [ev("portal.login"), ev("ticket.created")] },
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.accepted, 1);
  assert.equal(ok.data.rejected, 1, "das Portal darf keine Ticket-Ereignisse senden");
  const row = getDb().prepare("SELECT app FROM events WHERE type = 'portal.login'").get();
  assert.equal(row.app, "portal");
});

test("Ratenbegrenzung: über der Grenze 429 für den ganzen Batch, ein Reject-Eintrag je Minute", () => {
  const db = getDb();
  const limiter = events.createIngestLimiter({ limit: 3 });
  const t = 1_000_000;
  const before = rejects().length;
  assert.equal(events.ingest(db, { events: [ev("device.online"), ev("device.online")] }, { app: "doku", limiter, now: t }).value.accepted, 2);
  const over = events.ingest(db, { events: [ev("device.online"), ev("device.online")] }, { app: "doku", limiter, now: t + 1 });
  assert.equal(over.status, 429);
  assert.equal(events.ingest(db, { events: [ev("device.online"), ev("device.online")] }, { app: "doku", limiter, now: t + 2 }).status, 429);
  const rows = rejects().slice(before);
  assert.equal(rows.length, 1);
  assert.match(rows[0].reason, /Ratenbegrenzung/);
  // Neues Fenster: wieder frei. Andere App: eigener Zähler.
  assert.equal(events.ingest(db, { events: [ev("device.online")] }, { app: "doku", limiter, now: t + 61_000 }).value.accepted, 1);
  assert.equal(events.ingest(db, { events: [ev("monitor.failed")] }, { app: "status", limiter, now: t + 2 }).value.accepted, 1);
});

test("Outbox-Meldung: Zustand je App, events.dead_letter beim ersten Toten, Wiederholung reist mit der Antwort", async () => {
  const db = getDb();
  const send = (outbox) => call("POST", "/api/internal/events", { headers: app("know"), body: { events: [], outbox } });
  let r = await send({ pending: 2, dead: 0, lastError: null, lastDeadAt: null });
  assert.equal(r.status, 200);
  assert.equal(db.prepare("SELECT pending FROM event_producers WHERE app = 'know'").get().pending, 2);

  r = await send({ pending: 0, dead: 3, lastError: "HTTP 400", lastDeadAt: 5 });
  await send({ pending: 0, dead: 4, lastError: "HTTP 400", lastDeadAt: 6 });
  const dl = db.prepare("SELECT * FROM events WHERE type = 'events.dead_letter' AND subject_id = 'know'").all();
  assert.equal(dl.length, 1, "nur beim Sprung von 0 auf > 0");
  assert.deepEqual(JSON.parse(dl[0].data_json), { app: "know", count: 3 });

  // Kaputte Meldung wird ignoriert, die Annahme selbst bleibt 200.
  r = await send({ pending: "viele" });
  assert.equal(r.status, 200);
  assert.equal(db.prepare("SELECT dead FROM event_producers WHERE app = 'know'").get().dead, 4);

  // settings fordert für eine App ohne Direktweg eine Wiederholung an → nächste Antwort trägt sie.
  const req = await call("POST", "/api/internal/events/outbox-retry", { headers: app("settings"), body: { app: "know" } });
  assert.equal(req.status, 202, "know antwortet im Test nicht direkt → vorgemerkt");
  assert.equal(req.data.mode, "queued");
  r = await send({ pending: 0, dead: 4, lastError: "HTTP 400", lastDeadAt: 6 });
  assert.equal(r.data.retryDead, true);
  r = await send({ pending: 4, dead: 0 });
  assert.equal(r.data.retryDead, undefined, "einmal zugestellt, dann erledigt");
});

test("Abonnenten: neues Ereignis bekommt eine Zustellung, Doppel nicht", async () => {
  const db = getDb();
  const sub = db.prepare("SELECT * FROM event_subscriptions WHERE consumer_app = 'tickets'").get();
  assert.ok(sub, "tickets-Abonnement gesät");
  assert.equal(sub.path, "/api/internal/events/ingest");
  const e = ev("device.offline");
  await call("POST", "/api/internal/events", { headers: app("doku"), body: { events: [e] } });
  await call("POST", "/api/internal/events", { headers: app("doku"), body: { events: [e] } });
  const rows = db.prepare("SELECT * FROM event_deliveries WHERE event_id = ?").all(e.event_id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].subscription_id, sub.id);
});

test("Dispatcher: Batch ≤ 50, zugestellt, Backoff, nach 8 Versuchen tot, rejectedIds sofort tot, Erneut zustellen", async () => {
  const db = getDb();
  db.prepare("UPDATE event_deliveries SET delivered_at = 1").run(); // Altlast aus anderen Tests
  const list = Array.from({ length: 55 }, () => ev("alarm.raised"));
  await call("POST", "/api/internal/events", { headers: app("doku"), body: { events: list.slice(0, 55 > 100 ? 100 : 55) } });
  let clock = Date.now() + 1000;
  const seen = [];
  let mode = "ok";
  const post = async (consumer, path, body) => {
    seen.push({ consumer, path, n: body.events.length, body });
    if (mode === "down") return { ok: false, reason: "error", status: 503 };
    if (mode === "reject") return { ok: true, data: { rejectedIds: [body.events[0].event_id] } };
    return { ok: true, data: { accepted: body.events.length } };
  };
  const d = dispatch.createDispatcher({ db, secret: "s", post, now: () => clock, log: { warn() {}, error() {} } });
  let r = await d.tick();
  assert.equal(seen[0].consumer, "tickets");
  assert.equal(seen[0].path, "/api/internal/events/ingest");
  assert.equal(seen[0].n, 50);
  assert.equal(r.delivered, 50);
  assert.equal(seen[0].body.events[0].schema, "stack.event/1");
  assert.equal(seen[0].body.events[0].app, undefined, "nur Schema-Felder reisen mit");

  mode = "down";
  r = await d.tick();
  assert.equal(r.failed, 5);
  const due = () => db.prepare("SELECT attempts, next_at, dead_at FROM event_deliveries WHERE delivered_at IS NULL").all();
  assert.equal(due()[0].attempts, 1);
  assert.equal(due()[0].next_at, clock + 15000);
  r = await d.tick();                             // Backoff läuft noch → nichts
  assert.equal(r.failed, 0);
  for (let i = 0; i < 7; i++) { clock += 3600_000; await d.tick(); }
  assert.ok(due().every((x) => x.dead_at), "nach 8 Versuchen tot");
  const status = dispatch.subscriptionStatus(db).find((s) => s.consumer === "tickets");
  assert.equal(status.dead, 5);
  assert.match(status.lastError, /HTTP 503/);

  assert.equal(dispatch.reviveDeliveries(db, { now: clock }), 5);
  mode = "reject";
  r = await d.tick();
  assert.equal(r.dead, 1);
  assert.equal(r.delivered, 4);
});

test("settings: Übersicht je Erzeuger (live oder Bericht), Abonnenten, Abweisungen; Erneut zustellen direkt", async () => {
  appReplies = {
    "GET doku/api/internal/events/outbox-status": { app: "doku", enabled: true, pending: 1, dead: 2, lastError: "HTTP 400", lastDeadAt: 9 },
    "GET status/api/internal/events/outbox-status": { app: "status", enabled: false },
    "POST doku/api/internal/events/outbox-retry": { app: "doku", enabled: true, revived: 2 },
  };
  // Früher genügte das gemeinsame Geheimnis für alle Live-Abfragen; jetzt braucht customers die Schlüssel.
  const kit = require("@emha/stack-core/service-auth-testkit");
  kit.on("customers", ...require("../lib/console/event-overview").LIVE_APPS);
  const r = await call("GET", "/api/internal/events/overview", { headers: app("settings") });
  assert.equal(r.status, 200);
  const by = Object.fromEntries(r.data.producers.map((p) => [p.app, p]));
  assert.equal(by.doku.source, "live");
  assert.equal(by.doku.dead, 2);
  assert.equal(by.status.source, "off");
  assert.equal(by.know.source, "report", "know antwortet nicht → letzter Bericht");
  assert.equal(by.pass.source, "none", "pass hat sich nie gemeldet");
  assert.equal(by.portal.source, "none", "das Portal hat noch keinen Zustand gemeldet");
  assert.ok(!by.customers, "customers selbst steht bei den Abonnenten");
  assert.ok(r.data.subscriptions.find((s) => s.consumer === "tickets"));
  assert.ok(r.data.rejects.last24h >= 3);

  const direct = await call("POST", "/api/internal/events/outbox-retry", { headers: app("settings"), body: { app: "doku" } });
  assert.equal(direct.status, 200);
  assert.deepEqual([direct.data.mode, direct.data.revived], ["direct", 2]);
  const subs = await call("POST", "/api/internal/events/outbox-retry", { headers: app("settings"), body: { app: "customers" } });
  assert.equal(subs.data.mode, "direct");
  const never = await call("POST", "/api/internal/events/outbox-retry", { headers: app("settings"), body: { app: "pass" } });
  assert.equal(never.status, 409);
  const bad = await call("POST", "/api/internal/events/outbox-retry", { headers: app("settings"), body: { app: "quatsch" } });
  assert.equal(bad.status, 400);
  appReplies = {};
  kit.off("customers", ...require("../lib/console/event-overview").LIVE_APPS);
});

test("Attention: „Ereignisse nicht zugestellt: n“ nur für admins, Kennung mit Tagesanteil", () => {
  const db = getDb();
  db.prepare("UPDATE event_producers SET dead = 3, dead_since = 4 WHERE app = 'know'").run();
  db.prepare("UPDATE event_deliveries SET dead_at = 5, last_error = 'HTTP 503' WHERE rowid IN (SELECT rowid FROM event_deliveries LIMIT 2)").run();
  const now = Date.parse("2026-10-01T10:00:00Z");
  assert.deepEqual(eventItems(db, { groups: ["tool-customers"], now }), []);
  const items = eventItems(db, { groups: ["admins"], now });
  const know = items.find((i) => i.id.startsWith("customers:events-dead:know:"));
  assert.ok(know, "Erzeuger know mit Toten");
  assert.equal(know.id, "customers:events-dead:know:2026-10-01");
  assert.match(know.problem, /^Ereignisse nicht zugestellt: \d+$/);
  assert.equal(know.severity, "warning");
  assert.match(know.action.url, /^https:\/\/settings\.beispiel\.test\/#\/protokoll$/);
  assert.ok(items.find((i) => i.id.startsWith("customers:events-dead:zu-tickets:")));
});

test("Timeline: Titel und Schwere aus dem Katalog, Filter nach App, Portal über Kunden sichtbar, Betrieb nur für admins", async () => {
  await call("POST", "/api/internal/events", { headers: app("doku"), body: { events: [ev("backup.failed", { subject: { type: "device", id: "7", label: "SRV-01", ref: "emha:doku:device:g7" } })] } });
  let r = await call("GET", `/api/console/timeline?customer=${customerId}&limit=200`, { headers: CONSOLE });
  const failed = r.data.events.find((e) => e.type === "backup.failed");
  assert.equal(failed.title, "Datensicherung fehlgeschlagen");
  assert.equal(failed.severity, "critical");
  assert.equal(failed.appLabel, "Dokumentation");
  assert.equal(failed.subject.ref, "emha:doku:device:g7");
  r = await call("GET", `/api/console/timeline?customer=${customerId}&app=doku&limit=200`, { headers: CONSOLE });
  assert.ok(r.data.events.length > 0);
  assert.ok(r.data.events.every((e) => e.app === "doku"));
  r = await call("GET", `/api/console/timeline?customer=${customerId}&app=quatsch!`, { headers: CONSOLE });
  assert.ok(r.data.events.length > 0, "ungültiger Filter wird ignoriert, nicht 500");

  const staff = { ...CONSOLE, "X-Authentik-Username": "b.keller", "X-Authentik-Groups": "tool-customers" };
  r = await call("GET", "/api/console/timeline?limit=200", { headers: staff });
  assert.ok(r.data.events.some((e) => e.type === "portal.login"), "Portal-Anmeldungen sieht, wer Kunden sieht");
  assert.ok(!r.data.events.some((e) => e.type === "events.dead_letter"), "Betriebs-Ereignisse nur für admins");
  assert.ok(!r.data.events.some((e) => e.app === "doku"), "ohne tool-doku keine doku-Ereignisse");
  r = await call("GET", "/api/console/timeline?limit=200", { headers: CONSOLE });
  assert.ok(r.data.events.some((e) => e.type === "events.dead_letter"));
});

test("Timeline: Typen mit eigenem Recht im Katalog (Zugangsdaten, Einmal-Geheimnis) nur mit diesem Recht", async () => {
  await call("POST", "/api/internal/events", { headers: app("doku"), body: { events: [ev("credential.viewed"), ev("backup.failed")] } });
  await call("POST", "/api/internal/events", { headers: app("pass"), body: { events: [ev("secret.viewed", { customer_id: null })] } });
  let perms = new Set(["rmm.view"]);
  const restricted = await listen(createApp({ fetch: fetchMock, permissionsFor: async () => ({ source: "rollen", roles: [], permissions: perms }) }));
  try {
    const callR = caller(() => `http://127.0.0.1:${restricted.address().port}`);
    const staff = { ...CONSOLE, "X-Authentik-Username": "b.keller", "X-Authentik-Groups": "tool-customers|tool-doku|tool-pass" };
    let types = (await callR("GET", "/api/console/timeline?limit=200", { headers: staff })).data.events.map((e) => e.type);
    assert.ok(types.includes("backup.failed"), "rmm.view vorhanden → Alarme sichtbar");
    assert.ok(!types.includes("credential.viewed"), "ohne doku.secrets keine Zugangsdaten-Ereignisse");
    assert.ok(!types.includes("secret.viewed"), "ohne pass.alle-sehen keine Einmal-Geheimnisse anderer");
    assert.ok(types.includes("portal.login"), "Portal bleibt über die Kundenpflege sichtbar");
    types = (await callR("GET", `/api/console/timeline?customer=${customerId}&limit=200`, { headers: staff })).data.events.map((e) => e.type);
    assert.ok(!types.includes("credential.viewed"), "auch nicht in der Kundenakte");
    perms = new Set(["rmm.view", "doku.secrets", "pass.alle-sehen"]);
    types = (await callR("GET", "/api/console/timeline?limit=200", { headers: staff })).data.events.map((e) => e.type);
    assert.ok(types.includes("credential.viewed") && types.includes("secret.viewed"), "mit Recht sichtbar");
    // Rechteauskunft wirft → gesperrt (fail-closed), Typen ohne Recht bleiben.
    perms = null;
    const broken = await listen(createApp({ fetch: fetchMock, permissionsFor: async () => { throw new Error("settings weg"); } }));
    try {
      const callB = caller(() => `http://127.0.0.1:${broken.address().port}`);
      types = (await callB("GET", "/api/console/timeline?limit=200", { headers: staff })).data.events.map((e) => e.type);
      assert.ok(!types.includes("credential.viewed") && !types.includes("backup.failed"));
      assert.ok(types.includes("portal.login"));
    } finally {
      broken.close();
    }
  } finally {
    restricted.close();
  }
  const admin = (await call("GET", "/api/console/timeline?limit=200", { headers: CONSOLE })).data.events.map((e) => e.type);
  assert.ok(admin.includes("credential.viewed") && admin.includes("secret.viewed"), "admins sehen alles");
});

test("Aufbewahrung: Abweisungen nach 30 Tagen, verwaiste Zustellungen mit ihrem Ereignis", () => {
  const db = getDb();
  const now = Date.now();
  db.prepare("INSERT INTO event_rejects (app, reason, received_at) VALUES ('doku', 'alt', ?)").run(now - 31 * 86400000);
  const r = events.purgeOldEvents(db, { now });
  assert.ok(r.rejects >= 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM event_rejects WHERE reason = 'alt'").get().n, 0);
  db.prepare("INSERT INTO event_deliveries (event_id, subscription_id, next_at, created_at) VALUES ('weg', 1, 0, 0)").run();
  events.purgeOldEvents(db, { now });
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM event_deliveries WHERE event_id = 'weg'").get().n, 0);
});

test("Ingest: Ereignisse eines endgültig gelöschten Kunden werden als ignored verworfen (Audit E2)", () => {
  const db = getDb();
  const gone = (require("../lib/db").newId)();
  const t = Date.now();
  db.prepare(
    `INSERT INTO customers (id, number, name, name_norm, status, country, tags_json, custom_json, created_at, updated_at, deleted_at, purged_at, version)
     VALUES (?, ?, 'Gelöscht E2', 'geloescht e2', 'inaktiv', 'DE', '[]', '{}', ?, ?, ?, ?, ?)`
  ).run(gone, `K-E2-${t}`, t, t, t, t, require("../lib/db").nextVersion(db));
  const late = ev("device.online", { customer_id: gone });
  const live = ev("device.online");
  const r = events.ingest(db, { events: [late, live] }, { app: "doku", now: t, limiter: events.createIngestLimiter({ limit: 100 }) });
  assert.equal(r.value.accepted, 1);
  assert.equal(r.value.ignored, 1);
  assert.equal(r.value.rejected, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM events WHERE customer_id = ?").get(gone).n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM events WHERE event_id = ?").get(live.event_id).n, 1);
});
