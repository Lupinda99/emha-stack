"use strict";
require("@emha/stack-core/service-auth-testkit").install("settings"); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
// Ereignis-Rückgrat (2026-10-01), Seite settings: user.role_changed bei echter Rollenänderung,
// Karte „Ereignisse" (GET /api/events, POST /api/events/retry) über einen gefälschten Kundenstamm,
// Katalog der Benachrichtigungen kennt die zwei früheren Lücken.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const Database = require("better-sqlite3");
const H = require("./helper");

H.setup("settings-events-");
const { createApp } = require("../server");
const lib = require("@emha/stack-core/stack-events");
const settingsEvents = require("../lib/settings-events");
const { getEvent } = require("../lib/events");

const directory = H.fakeDirectory({
  users: {
    "a.schmidt": { username: "a.schmidt", name: "Anna Schmidt", email: "a.schmidt@example.test", isActive: true, isSuperuser: true },
    "b.keller": { username: "b.keller", name: "Ben Keller", email: "b.keller@example.test", isActive: true },
  },
});
const customerCalls = [];
let overviewReply = { status: 200, data: null };
const customersClient = {
  async eventsOverview() {
    customerCalls.push(["overview"]);
    return overviewReply;
  },
  async eventsRetry(app, actor) {
    customerCalls.push(["retry", app, actor]);
    return app === "pass" ? { status: 202, data: { app, mode: "queued" } } : { status: 200, data: { app, mode: "direct", revived: 3 } };
  },
};

let server;
let base;
let outboxDb;
const call = H.caller(() => base);
const quiet = { log() {}, warn() {}, error() {} };

before(async () => {
  outboxDb = new Database(":memory:");
  const adapter = lib.sqliteOutbox(outboxDb);
  adapter.init();
  settingsEvents.useForTests({ emitter: lib.createEventEmitter({ app: "settings", adapter, log: quiet, reportIntervalMs: 0 }), base: "https://settings.example.test" });
  server = await H.listen(createApp({ directory, customersClient, deps: { lookup: H.fakeLookup, nodemailer: H.fakeNodemailer() }, customersSecret: "kunden-test", permsReadSecret: "rechte-test" }));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server && server.close());

const outbox = () => outboxDb.prepare("SELECT payload_json FROM event_outbox ORDER BY created_at").all().map((r) => JSON.parse(r.payload_json));

test("Rollen geändert → user.role_changed mit vorher/nachher; unveränderte Zuordnung bleibt still", async () => {
  const roles = (await call("GET", "/api/roles")).data.roles.filter((r) => !r.isDefault);
  const one = roles[0];
  let r = await call("PUT", "/api/roles/user/b.keller", { body: { roleIds: [one.id] } });
  assert.equal(r.status, 200);
  r = await call("PUT", "/api/roles/user/b.keller", { body: { roleIds: [one.id] } });
  assert.equal(r.status, 200);
  const list = outbox().filter((e) => e.type === "user.role_changed");
  assert.equal(list.length, 1, "zweites Speichern ohne Änderung erzeugt nichts");
  const [e] = list;
  assert.equal(e.subject.id, "b.keller");
  assert.deepEqual(e.data, { before: [], after: [one.name] });
  assert.deepEqual(e.actor, { kind: "user", name: "a.schmidt" });
  assert.equal(e.customer_id, null);
});

test("Karte Ereignisse: Zustand aus dem Kundenstamm, settings selbst live; nur für Admins", async () => {
  overviewReply = {
    status: 200,
    data: {
      producers: [
        { app: "doku", label: "Dokumentation", source: "live", pending: 0, dead: 2, lastError: "HTTP 400", lastDeadAt: 5, at: 9 },
        { app: "settings", label: "Einstellungen", source: "report", pending: 9, dead: 9, at: 1, retryRequestedAt: null },
      ],
      subscriptions: [{ consumer: "tickets", path: "/api/internal/events/ingest", pending: 0, dead: 0 }],
      rejects: { last24h: 1, items: [{ app: "doku", type: "device.offline", reason: "Pflichtfeld fehlt", count: 1, at: 7 }] },
      generatedAt: 10,
    },
  };
  assert.equal((await call("GET", "/api/events", { headers: H.USER })).status, 403);
  const r = await call("GET", "/api/events");
  assert.equal(r.status, 200);
  assert.equal(r.data.ok, true);
  const by = Object.fromEntries(r.data.producers.map((p) => [p.app, p]));
  assert.equal(by.doku.dead, 2);
  assert.equal(by.settings.source, "live", "die eigene Outbox fragt settings selbst");
  assert.equal(by.settings.dead, 0);
  assert.equal(r.data.rejects.last24h, 1);
  assert.equal(r.data.rejects.items[0].type, "device.offline", "der Code bleibt als Zusatz");
  assert.ok(r.data.rejects.items[0].typeLabel && !/\./.test(r.data.rejects.items[0].typeLabel), "Titel aus dem Ereigniskatalog statt des Codes");

  overviewReply = { status: 502, data: { error: "Kundenstamm nicht erreichbar." } };
  const down = await call("GET", "/api/events");
  assert.equal(down.status, 200);
  assert.equal(down.data.ok, false);
  assert.match(down.data.error, /nicht erreichbar/);
  assert.equal(down.data.producers[0].app, "settings", "die eigene Zeile bleibt sichtbar");
});

test("Erneut zustellen: settings lokal, andere Apps über den Kundenstamm, mit Protokolleintrag", async () => {
  outboxDb.prepare("UPDATE event_outbox SET dead_at = 1, attempts = 8").run();
  let r = await call("POST", "/api/events/retry", { body: { app: "settings" } });
  assert.equal(r.status, 200);
  assert.equal(r.data.mode, "direct");
  assert.ok(r.data.revived >= 1);
  r = await call("POST", "/api/events/retry", { body: { app: "doku" } });
  assert.deepEqual([r.status, r.data.revived], [200, 3]);
  r = await call("POST", "/api/events/retry", { body: { app: "pass" } });
  assert.deepEqual([r.status, r.data.mode], [202, "queued"]);
  assert.deepEqual(customerCalls.filter((c) => c[0] === "retry").map((c) => [c[1], c[2]]), [["doku", "a.schmidt"], ["pass", "a.schmidt"]]);
  assert.equal((await call("POST", "/api/events/retry", { body: { app: "" } })).status, 400);
  assert.equal((await call("POST", "/api/events/retry", { headers: H.USER, body: { app: "doku" } })).status, 403);
  const audit = await call("GET", "/api/audit?limit=20&action=events");
  assert.ok(audit.data.entries.some((e) => e.action === "events.retry" && e.target === "Ereignisse doku"));
});

test("Benachrichtigungen: doku.deadline_reminder und go.links_weekly stehen im Katalog (Mail und Glocke an)", () => {
  for (const name of ["doku.deadline_reminder", "go.links_weekly"]) {
    const e = getEvent(name);
    assert.ok(e, name);
    assert.equal(e.mail, true);
    assert.equal(e.inapp, true);
  }
});

test("Karte Ereignisse: „Zustellung an …“ nennt den App-Namen aus der Namensliste, nicht den Slug", () => {
  const src = require("fs").readFileSync(require("path").join(__dirname, "..", "public", "app.js"), "utf8");
  assert.match(src, /"Zustellung an " \+ escapeHtml\(appDisplayName\(p\.consumer\)\)/);
  const fn = /function appDisplayName\(slug\) \{[\s\S]*?\n  \}/.exec(src);
  assert.ok(fn, "appDisplayName vorhanden");
  const window = { stack: { appName: (s) => ({ tickets: "Service Desk" })[s] || s } };
  const appDisplayName = new Function("window", `${fn[0]}; return appDisplayName;`)(window);
  assert.equal(appDisplayName("tickets"), "Service Desk");
  assert.equal(appDisplayName("unbekannt"), "unbekannt");
  assert.equal(new Function("window", `${fn[0]}; return appDisplayName;`)({})("tickets"), "tickets", "ohne links.js bleibt der Slug");
});
