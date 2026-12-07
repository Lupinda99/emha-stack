// Kundenkreis (Spec 2026-12-07 „Rechte je Kunde", 4.5/5.4), Welle 2: die Dienstpfade der Console in
// status. Mit genanntem Benutzer (X-Console-Actor/-Groups/-Uid vom Kundenstamm) gilt sein Kundenkreis
// wie bei einer Browser-Anfrage; ohne Benutzer bleibt alles ungefiltert (verantwortlich ist dann die
// aufrufende Route). Echte App auf Port 0, settings über das Testkit (echter Weg stack-perms).
"use strict";
const saKit = require("@emha/stack-core/service-auth-testkit");
saKit.install("status", { off: ["doku", "emergency", "go", "know", "labels", "lookup", "pass", "portal", "profile", "runbooks", "share", "sites", "speak", "tickets"] });
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const kit = require("@emha/stack-core/scope-testkit");

process.env.STATUS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "status-scope-internal-"));
process.env.INTERNAL_SECRET = "app-secret";

const { getDb } = require("../lib/db");
const { createApp } = require("../server");

const db = getDb();
db.prepare("UPDATE monitors SET active = 0 WHERE locked = 1").run();
const markB = kit.marker("B");
const markG = kit.marker("G");
const now = Date.now();
const soon = new Date(now + 10 * 86400000).toISOString();
const ids = {};
const CA = "0000000a-0000-4000-8000-00000000000a";
const CB = "0000000b-0000-4000-8000-00000000000b";
let stub;
let server;
let base;

function customer(name, central) {
  return db.prepare("INSERT INTO customers (name, central_id, number, active, created_at) VALUES (?, ?, NULL, 1, ?)").run(name, central, now).lastInsertRowid;
}
function monitor(customerId, name, { kind = "domain", state = "down", dependsOn = null } = {}) {
  const info = db
    .prepare(
      `INSERT INTO monitors (kind, name, customer_id, target, config, interval_seconds, retries_before_down, active, locked, sort_order, depends_on_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, '{}', 300, 2, 1, 0, 0, ?, ?, ?)`
    )
    .run(kind, name, customerId, `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.test`, dependsOn, now, now);
  db.prepare("INSERT INTO monitor_state (monitor_id, state, last_change_at, last_check_at, last_detail, last_meta) VALUES (?, ?, ?, ?, ?, ?)")
    .run(info.lastInsertRowid, state, now - 60000, now - 1000, `Detail ${name}`, JSON.stringify({ expiresAt: soon }));
  return info.lastInsertRowid;
}

before(() => {
  ids.a = customer("Kunde Anton", CA);
  ids.b = customer(`Kunde ${markB}`, CB);
  ids.monB = monitor(ids.b, `Suchwort ${markB}`);
  ids.monA = monitor(ids.a, "Suchwort Anton", { dependsOn: ids.monB });
  ids.monG = monitor(null, `Suchwort ${markG}`);
  db.prepare("INSERT INTO manual_incidents (customer_id, title, status, created_at, updated_at) VALUES (?, ?, 'investigating', ?, ?)").run(ids.b, `Suchwort Meldung ${markB}`, now, now);
  stub = kit.settingsStub({ app: "status", centralA: CA });
  server = createApp().listen(0, "127.0.0.1");
  return new Promise((resolve) => server.once("listening", () => { base = `http://127.0.0.1:${server.address().port}`; resolve(); }));
});
after(() => {
  stub.restore();
  server.close();
  delete process.env.SCOPE_ENFORCE;
});

// Aufruf „vom Kundenstamm an status", wahlweise mit genanntem Benutzer.
async function call(p, account) {
  const headers = { ...saKit.headers("customers", "status") };
  if (account) {
    const a = kit.ACCOUNTS[account];
    headers["X-Console-Actor"] = a.username;
    headers["X-Console-Groups"] = a.groups.join("|");
    headers["X-Console-Uid"] = `uid-${a.username}`;
  }
  return kit.capture(await fetch(base + p, { headers }));
}
const jsonOf = (r) => JSON.parse(r.body.toString("utf8"));
const LISTS = ["/api/internal/attention", "/api/internal/search?q=suchwort&limit=20", "/api/internal/deadlines?days=90"];

test("on, genannter Benutzer beschränkt auf A: attention, search, deadlines ohne B und ohne Monitore ohne Kunde", async () => {
  process.env.SCOPE_ENFORCE = "on";
  for (const p of LISTS) {
    const r = await call(p, "nurA");
    assert.equal(r.status, 200, p);
    kit.assertNoMarker(r, [markB, markG]);
    const body = jsonOf(r);
    const list = body.items || body.results;
    assert.ok(list.length > 0, `${p}: A sichtbar`);
    assert.ok(list.every((e) => e.customer && e.customer.id === CA), `${p}: nur A`);
    const leer = jsonOf(await call(p, "leer"));
    assert.equal((leer.items || leer.results).length, 0, `${p}: „beschränkt, leer“ sieht nichts`);
  }
  // Fristen mit ausdrücklich genanntem fremdem Kunden: leer wie ein unbekannter.
  assert.deepEqual(jsonOf(await call(`/api/internal/deadlines?customer=${CB}&days=90`, "nurA")).items, []);
  assert.ok(stub.requests.some((r) => r.user === kit.ACCOUNTS.nurA.username && r.uid === `uid-${kit.ACCOUNTS.nurA.username}`), "Uid geht an settings");
});

test("on: Eltern-Monitor von B erscheint in der Lage von A nicht mit Namen", async () => {
  process.env.SCOPE_ENFORCE = "on";
  const r = await call(`/api/internal/customers/${CA}/summary`, "nurA");
  assert.equal(r.status, 200);
  kit.assertNoMarker(r, [markB]);
});

test("on: Kundenakte und „Verknüpft“ eines fremden Kunden = wie ein unbekannter", async () => {
  process.env.SCOPE_ENFORCE = "on";
  const fremd = await call(`/api/internal/customers/${CB}/summary`, "nurA");
  const unbekannt = await call("/api/internal/customers/0000000c-0000-4000-8000-00000000000c/summary", "nurA");
  kit.assertSame404(fremd, unbekannt);
  const rel = (c) => call(`/api/internal/related?ref=${encodeURIComponent(`emha:customers:customer:${c}`)}`, "nurA");
  assert.deepEqual(jsonOf(await rel(CB)), { groups: [] });
  assert.ok(jsonOf(await rel(CA)).groups.length > 0, "eigener Kunde: Monitore da");
});

test("ohne Benutzer, unbeschränkt, Superuser, off und log: ungefiltert wie vorher", async () => {
  for (const [mode, account] of [["on", null], ["on", "unbeschraenkt"], ["on", "superuser"], ["off", "nurA"], ["log", "nurA"]]) {
    process.env.SCOPE_ENFORCE = mode;
    const search = await call("/api/internal/search?q=suchwort&limit=20", account);
    assert.ok(search.body.toString().includes(markB) && search.body.toString().includes(markG), `${mode}/${account}: search ungefiltert`);
    assert.ok((await call("/api/internal/attention", account)).body.toString().includes(markB), `${mode}/${account}: attention`);
    assert.equal((await call(`/api/internal/customers/${CB}/summary`, account)).status, 200, `${mode}/${account}: summary`);
  }
});

// --- Review Welle 4: Monitore nach Ziel (Karte „Überwachung" der Geräteakte in doku) ------------
// Ein Ziel wie 192.168.178.1 gibt es bei vielen Kunden. doku nennt den Aufrufer; status zeigt ihm
// nur Monitore aus seinem Kreis. Steht am Ende der Datei, damit die zusätzlichen Monitore die
// Tests darüber nicht berühren.
test("by-target: genannter Benutzer sieht nur Monitore im eigenen Kreis, sonst unverändert", async () => {
  const sameTarget = (customerId, name) => {
    const id = monitor(customerId, name);
    db.prepare("UPDATE monitors SET target = ? WHERE id = ?").run("192.168.178.1", id);
    return Number(id);
  };
  const a = sameTarget(ids.a, "Router Anton");
  sameTarget(ids.b, `Router ${markB}`);
  sameTarget(null, `Router ${markG}`);
  const byTarget = async (account) => {
    const headers = { ...saKit.headers("doku", "status") };
    if (account) {
      const acc = kit.ACCOUNTS[account];
      headers["X-Console-Actor"] = acc.username;
      headers["X-Console-Groups"] = acc.groups.join("|");
      headers["X-Console-Uid"] = `uid-${acc.username}`;
    }
    return kit.capture(await fetch(`${base}/api/internal/monitors/by-target?targets=192.168.178.1`, { headers }));
  };
  process.env.SCOPE_ENFORCE = "on";
  const nurA = await byTarget("nurA");
  assert.equal(nurA.status, 200);
  kit.assertNoMarker(nurA, [markB, markG]);
  assert.deepEqual(jsonOf(nurA).items.map((m) => m.id), [a]);
  assert.deepEqual(jsonOf(await byTarget("leer")).items, []);
  for (const [mode, account] of [["on", null], ["on", "unbeschraenkt"], ["on", "superuser"], ["off", "nurA"], ["log", "nurA"]]) {
    process.env.SCOPE_ENFORCE = mode;
    assert.equal(jsonOf(await byTarget(account)).items.length, 3, `${mode}/${account}: ungefiltert`);
  }
});
