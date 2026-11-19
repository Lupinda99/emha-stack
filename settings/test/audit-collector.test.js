// Sammler des zentralen Protokolls (P12): Cursor je App, Batches, Dedupe, Prüfschritt,
// Akteur-Normalisierung, Fehlerstand, Tagesjobs, settings' eigenes Protokoll als lokale Quelle.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { openDb, kvSet } = require("../lib/db");
const L = require("@emha/stack-core/audit-export");
const { createCollector, DEFAULT_SOURCES } = require("../lib/audit-collector");

const T0 = Date.parse("2026-09-15T08:00:00Z");
const ENV = { CUSTOMERS_INTERNAL_SECRET: "fanout-test", PORTAL_AUDIT_SECRET: "portal-audit-test" };
const users = {
  async listUsers() {
    return [{ username: "a.schmidt", email: "Anna.Schmidt@example.test", active: true }, { username: "b.keller", email: "", active: true }];
  },
};

function row(app, n, extra = {}) {
  return L.normalizeEntry({ sourceId: `x:${n}`, ts: T0 + n, actorRaw: "anna.schmidt@example.test", action: "status", detail: { n }, ...extra }, { app });
}

// Attrappe: je App eine Liste von Zeilen, ausgeliefert in Seiten zu `page` Zeilen; Cursor = Index.
function fakeApps(data, { page = 2, calls = [] } = {}) {
  return async (url, init) => {
    const u = new URL(url);
    const app = u.hostname;
    calls.push({ app, url, headers: init.headers });
    const list = data[app];
    if (list === "kaputt") return new Response("<html>", { status: 200, headers: { "content-type": "text/html" } });
    if (list === "fehler") return new Response("{}", { status: 500 });
    if (!list) throw new Error("ECONNREFUSED");
    const start = u.searchParams.get("since") ? L.decodeCursor(u.searchParams.get("since")).i : 0;
    const entries = list.slice(start, start + page);
    const body = { app, entries, cursor: L.encodeCursor({ i: start + entries.length }), hasMore: start + entries.length < list.length };
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  };
}

test("Standardquellen: alle Apps laut Spec, pass fehlt mangels Protokoll, portal mit eigenem Geheimnis", () => {
  const apps = DEFAULT_SOURCES.map((s) => s.app);
  assert.deepEqual(apps.sort(), ["customers", "doku", "emergency", "know", "lookup", "portal", "runbooks", "status", "tickets"]);
  assert.equal(DEFAULT_SOURCES.find((s) => s.app === "portal").secretEnv, "PORTAL_AUDIT_SECRET");
  assert.ok(DEFAULT_SOURCES.filter((s) => s.app !== "portal").every((s) => s.secretEnv === "CUSTOMERS_INTERNAL_SECRET"));
});

test("runOnce: holt alle Seiten, setzt Kopfzeilen, merkt den Cursor, normalisiert Akteure", async () => {
  const db = openDb(":memory:");
  const calls = [];
  const c = createCollector({
    db, env: ENV, usersDirectory: users, now: () => T0,
    sources: [{ app: "tickets", secretEnv: "CUSTOMERS_INTERNAL_SECRET" }],
    fetch: fakeApps({ tickets: [row("tickets", 1), row("tickets", 2), row("tickets", 3, { actorRaw: "b.keller" }), row("tickets", 4, { actorRaw: "fremd" })] }, { calls }),
  });
  const r = await c.runOnce();
  assert.equal(r.tickets.imported, 4);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].headers["X-Internal-Auth"], "fanout-test");
  assert.equal(calls[0].headers["X-Stack-Caller"], "settings");
  assert.match(calls[0].url, /^http:\/\/tickets:3000\/api\/internal\/audit-export\?limit=500$/);
  assert.match(calls[1].url, /since=/);
  const actors = db.prepare("SELECT actor_username FROM audit_central ORDER BY id").all().map((x) => x.actor_username);
  assert.deepEqual(actors, ["a.schmidt", "a.schmidt", "b.keller", null]);
  const cur = db.prepare("SELECT * FROM audit_cursors WHERE app = 'tickets'").get();
  assert.deepEqual(L.decodeCursor(cur.cursor), { i: 4 });
  assert.equal(cur.imported, 4);
  assert.equal(cur.last_error, null);
  // Zweiter Lauf: Cursor steht, nichts Neues.
  const again = await c.runOnce();
  assert.equal(again.tickets.imported, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_central").get().n, 4);
});

test("Dedupe: dieselbe Zeile zweimal geliefert (Cursor verloren) landet einmal", async () => {
  const db = openDb(":memory:");
  const data = { doku: [row("doku", 1), row("doku", 2)] };
  const c = createCollector({ db, env: ENV, usersDirectory: users, now: () => T0, sources: [{ app: "doku", secretEnv: "CUSTOMERS_INTERNAL_SECRET" }], fetch: fakeApps(data, { page: 5 }) });
  await c.runOnce();
  db.prepare("UPDATE audit_cursors SET cursor = '' WHERE app = 'doku'").run();
  const r = await c.runOnce();
  assert.equal(r.doku.imported, 0);
  assert.equal(r.doku.skipped, 2);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_central").get().n, 2);
});

test("Prüfschritt: ungültige Zeilen werden abgelehnt und gezählt, fremde App-Kennung ebenso", async () => {
  const db = openDb(":memory:");
  const bad = { ...row("know", 2), ts: "gestern" };
  const foreign = row("doku", 3);
  const c = createCollector({ db, env: ENV, usersDirectory: users, now: () => T0, sources: [{ app: "know", secretEnv: "CUSTOMERS_INTERNAL_SECRET" }], fetch: fakeApps({ know: [row("know", 1), bad, foreign] }, { page: 5 }) });
  const r = await c.runOnce();
  assert.equal(r.know.imported, 1);
  assert.equal(r.know.rejected, 2);
  assert.equal(db.prepare("SELECT rejected FROM audit_cursors WHERE app = 'know'").get().rejected, 2);
});

test("Detail wird in settings noch einmal bereinigt (Geheimnisfeld, Muster)", async () => {
  const db = openDb(":memory:");
  const raw = { ...row("runbooks", 1), detail: { password: "x", note: "token=abc123" } };
  const c = createCollector({ db, env: ENV, usersDirectory: users, now: () => T0, sources: [{ app: "runbooks", secretEnv: "CUSTOMERS_INTERNAL_SECRET" }], fetch: fakeApps({ runbooks: [raw] }) });
  await c.runOnce();
  assert.deepEqual(JSON.parse(db.prepare("SELECT detail FROM audit_central").get().detail), { note: "token=[entfernt]" });
});

test("Fehlerstand: Geheimnis fehlt, nicht erreichbar, HTTP-Fehler, kaputte Antwort", async () => {
  const db = openDb(":memory:");
  const c = createCollector({
    db, env: { CUSTOMERS_INTERNAL_SECRET: "fanout-test" }, usersDirectory: users, now: () => T0,
    sources: [
      { app: "portal", secretEnv: "PORTAL_AUDIT_SECRET" },
      { app: "status", secretEnv: "CUSTOMERS_INTERNAL_SECRET" },
      { app: "lookup", secretEnv: "CUSTOMERS_INTERNAL_SECRET" },
      { app: "emergency", secretEnv: "CUSTOMERS_INTERNAL_SECRET" },
    ],
    fetch: fakeApps({ lookup: "fehler", emergency: "kaputt" }),
  });
  await c.runOnce();
  const st = Object.fromEntries(c.status().sources.map((s) => [s.app, s]));
  assert.equal(st.portal.configured, false);
  assert.match(st.portal.lastError, /nicht angebunden/);
  assert.match(st.status.lastError, /nicht erreichbar/);
  assert.match(st.lookup.lastError, /HTTP 500/);
  assert.match(st.emergency.lastError, /ungültig/);
});

test("URL-Override je App über <APP>_URL", async () => {
  const db = openDb(":memory:");
  const calls = [];
  const c = createCollector({ db, env: { ...ENV, STATUS_URL: "http://status-staging:3000/" }, usersDirectory: users, now: () => T0, sources: [{ app: "status", secretEnv: "CUSTOMERS_INTERNAL_SECRET" }], fetch: async (url, init) => {
    calls.push(url);
    return new Response(JSON.stringify({ app: "status", entries: [], cursor: "", hasMore: false }), { status: 200 });
  } });
  await c.runOnce();
  assert.match(calls[0], /^http:\/\/status-staging:3000\/api\/internal\/audit-export/);
});

test("settings' eigenes Protokoll kommt als lokale Quelle in die Kette — ohne Vorher/Nachher-Werte", async () => {
  const db = openDb(":memory:");
  db.prepare("INSERT INTO audit (ts, actor, action, target, before_json, after_json) VALUES (?, ?, ?, ?, ?, ?)").run(T0, "a.schmidt", "company.update", "Unternehmen", '{"name":"Alt GmbH"}', '{"name":"Neu GmbH","iban":"DE00"}');
  const c = createCollector({ db, env: ENV, usersDirectory: users, now: () => T0, sources: [], fetch: async () => { throw new Error("kein Netz"); } });
  const r = await c.runOnce();
  assert.equal(r.settings.imported, 1);
  const e = db.prepare("SELECT * FROM audit_central").get();
  assert.equal(e.app, "settings");
  assert.equal(e.actor_username, "a.schmidt");
  const detail = JSON.parse(e.detail);
  assert.deepEqual(detail.felder, ["iban", "name"]);
  assert.ok(!e.detail.includes("Neu GmbH"));
});

test("Tagesjobs: Anker nach dem Abholen, Aufbewahrung einmal je Tag — ausdrücklich aus zählt nur, die Vorgabe (an, H1) löscht mit Anker", async () => {
  const db = openDb(":memory:");
  kvSet(db, "audit_central_delete_enabled", false);
  let now = T0;
  const c = createCollector({ db, env: ENV, usersDirectory: users, now: () => now, sources: [{ app: "tickets", secretEnv: "CUSTOMERS_INTERNAL_SECRET" }], fetch: fakeApps({ tickets: [row("tickets", 1, { ts: T0 - 900 * 86400000 })] }) });
  await c.runOnce();
  await c.runOnce();
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_anchors").get().n, 1);
  const logs = db.prepare("SELECT * FROM audit_central_archive_log").all();
  assert.equal(logs.length, 1);
  assert.equal(logs[0].mode, "gezaehlt");
  assert.equal(logs[0].eligible, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_central").get().n, 1);
  // Paket H1: nicht gesetzt = Vorgabe = an. Der Schalter wird zurückgenommen, am nächsten Tag wird gelöscht.
  db.prepare("DELETE FROM kv WHERE key = 'audit_central_delete_enabled'").run();
  now = T0 + 86400000;
  await c.runOnce();
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_central").get().n, 0);
  assert.equal(db.prepare("SELECT mode FROM audit_central_archive_log ORDER BY id DESC").get().mode, "geloescht");
});

test("Überlappende Läufe werden übersprungen", async () => {
  const db = openDb(":memory:");
  let release;
  const gate = new Promise((r) => (release = r));
  const c = createCollector({ db, env: ENV, usersDirectory: users, now: () => T0, sources: [{ app: "tickets", secretEnv: "CUSTOMERS_INTERNAL_SECRET" }], fetch: async () => {
    await gate;
    return new Response(JSON.stringify({ app: "tickets", entries: [], cursor: "", hasMore: false }), { status: 200 });
  } });
  const first = c.runOnce();
  const second = await c.runOnce();
  assert.equal(second.skipped, true);
  release();
  await first;
});

test("settings (lokale Quelle) wird im selben Takt abgeholt wie die anderen — auch ohne neue Zeilen", async () => {
  const db = openDb(":memory:");
  db.prepare("INSERT INTO audit (ts, actor, action, target, before_json, after_json) VALUES (?, ?, ?, ?, ?, ?)").run(T0, "a.schmidt", "company.update", "Unternehmen", "{}", '{"name":"Neu GmbH"}');
  let t = T0;
  const c = createCollector({
    db, env: ENV, usersDirectory: users, now: () => t,
    sources: [{ app: "tickets", secretEnv: "CUSTOMERS_INTERNAL_SECRET" }],
    fetch: fakeApps({ tickets: [row("tickets", 1)] }),
  });
  await c.runOnce();
  const first = Object.fromEntries(c.status().sources.map((s) => [s.app, s]));
  assert.equal(first.settings.lastOkAt, T0);
  assert.equal(first.settings.imported, 1);
  // Eine Minute später: nichts Neues in `audit`. Der Zeitstempel „zuletzt abgeholt“ rückt trotzdem
  // mit (sonst stand settings bei 01:30, die anderen bei 01:33 — sah nach Ausfall aus).
  t = T0 + 60 * 1000;
  await c.runOnce();
  const second = Object.fromEntries(c.status().sources.map((s) => [s.app, s]));
  assert.equal(second.tickets.lastOkAt, t);
  assert.equal(second.settings.lastOkAt, t, "settings im selben Takt wie tickets");
  assert.equal(second.settings.lastRunAt, t);
  assert.equal(second.settings.imported, 1, "nichts doppelt übernommen");
  assert.equal(second.settings.lastError, null);
  // Der Cursor bleibt, neue Zeile wird danach genau einmal übernommen.
  db.prepare("INSERT INTO audit (ts, actor, action, target, before_json, after_json) VALUES (?, ?, ?, ?, ?, ?)").run(t, "a.schmidt", "company.update", "Unternehmen", "{}", '{"name":"Noch neuer"}');
  t += 60 * 1000;
  const r = await c.runOnce();
  assert.equal(r.settings.imported, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_central WHERE app = 'settings'").get().n, 2);
});
