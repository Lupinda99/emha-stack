"use strict";
require("@emha/stack-core/service-auth-testkit").install("lookup"); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
// Feinschliff A (Tiefe-Audit T1): L-9 Abgleich mit status, L-10 Purge und Altdatei.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const { applyStatusStates, checkedByStatus, attentionItems } = require("../lib/status-reconcile");
const { createStatusLink } = require("../lib/status-link");
const { purgedIdsOf, createCustomersProxy } = require("../lib/customers-proxy");
const { createHistoryDb, LEGACY_BACKUP_DAYS } = require("../lib/history-db");
const { buildCustomerSummary } = require("../lib/customer-summary");

const DAY = 86400000;
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "lookup-fs-"));

// --- L-9 --------------------------------------------------------------------------------------

test("L-9: gelöschter Monitor gibt den Eintrag an lookup zurück, pausierter lässt mitprüfen", () => {
  const list = [
    { id: "a", host: "a.test", statusMonitorId: 1, statusTransferredAt: "2026-09-01T00:00:00Z" },
    { id: "b", host: "b.test", statusMonitorId: 2 },
    { id: "c", host: "c.test", statusMonitorId: 3, statusInactiveSince: "2026-09-20T00:00:00Z" },
    { id: "d", host: "d.test" },
  ];
  const states = new Map([
    [2, { active: false }],
    [3, { active: true }],
  ]);
  const out = applyStatusStates(list, states, "2026-09-26T10:00:00.000Z");
  assert.deepEqual(out, { lost: 1, paused: 1, resumed: 1 });
  assert.equal(list[0].statusMonitorId, undefined);
  assert.equal(list[0].statusTransferredAt, undefined);
  assert.deepEqual(list[0].statusLost, { at: "2026-09-26T10:00:00.000Z", reason: "deleted", monitorId: 1, transferredAt: "2026-09-01T00:00:00Z" });
  assert.equal(list[1].statusMonitorId, 2);
  assert.equal(list[1].statusInactiveSince, "2026-09-26T10:00:00.000Z");
  assert.equal(list[2].statusInactiveSince, undefined);
  assert.deepEqual(list[3], { id: "d", host: "d.test" }, "nicht übernommene Einträge bleiben unberührt");
  // Zweiter Lauf mit gleichem Stand: keine weiteren Änderungen (pausiert bleibt mit altem Datum).
  assert.deepEqual(applyStatusStates(list, states, "2026-09-27T10:00:00.000Z"), { lost: 0, paused: 0, resumed: 0 });
  assert.equal(list[1].statusInactiveSince, "2026-09-26T10:00:00.000Z");
  // Wer wird von status geprüft (Stundenlauf überspringt nur diese)?
  assert.deepEqual(list.map(checkedByStatus), [false, false, true, false]);
});

test("L-9: Heute-Einträge für gelöschte (Warnung) und pausierte (Info) Monitore, Papierkorb fällt weg", () => {
  const entries = [
    { id: "a", host: "a.test", type: "ssl", customerCentralId: "k1", customer: "Kunde 1", statusLost: { at: "2026-09-26T10:00:00Z", reason: "deleted" } },
    { id: "b", host: "b.test", type: "domain", statusMonitorId: 2, statusInactiveSince: "2026-09-25T10:00:00Z" },
    { id: "c", host: "c.test", statusMonitorId: 3 },
    { id: "t", host: "t.test", customerCentralId: "weg", statusLost: { at: "2026-09-26T10:00:00Z" } },
  ];
  const items = attentionItems(entries, { baseUrl: "https://lookup.example/", trashed: new Set(["weg"]) });
  assert.equal(items.length, 2);
  assert.equal(items[0].id, "lookup:status-lost-a");
  assert.equal(items[0].severity, "warning");
  assert.equal(items[0].object.url, "https://lookup.example/?customer=k1#watchlist");
  assert.deepEqual(items[0].customer, { id: "k1", name: "Kunde 1" });
  assert.match(items[0].problem, /gelöscht/);
  assert.equal(items[1].id, "lookup:status-paused-b");
  assert.equal(items[1].severity, "info");
  assert.equal(items[1].object.url, "https://lookup.example/#watchlist");
  assert.match(items[1].object.label, /Domain-Ablauf/);
});

test("L-9: monitorStates fragt status in Blöcken zu 200 ab; Fehler ändern nichts", async () => {
  const calls = [];
  const server = http.createServer((req, res) => {
    calls.push({ url: req.url, auth: req.headers["x-service-token"] });
    const ids = new URL(req.url, "http://x").searchParams.get("ids").split(",").map(Number);
    res.setHeader("content-type", "application/json");
    // Kennung 5 ist gelöscht (fehlt), 7 pausiert.
    res.end(JSON.stringify({ items: ids.filter((id) => id !== 5).map((id) => ({ id, name: `M${id}`, active: id !== 7 })) }));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    const link = createStatusLink({ baseUrl: `http://127.0.0.1:${server.address().port}`, secret: "s" });
    const ids = Array.from({ length: 250 }, (_, i) => i + 1);
    const r = await link.monitorStates([...ids, 7, "x"]);
    assert.equal(r.ok, true);
    assert.equal(calls.length, 2);
    assert.ok(calls.every((c) => /^v1\./.test(String(c.auth))));
    assert.ok(calls[0].url.startsWith("/api/internal/monitors/states?ids=1,2,3"));
    assert.equal(r.states.has(5), false);
    assert.equal(r.states.get(7).active, false);
    assert.equal(r.states.get(8).active, true);
    assert.equal(r.states.size, 249);
  } finally {
    server.close();
  }
  const noSecret = await require("@emha/stack-core/service-auth-testkit").without("lookup", () => createStatusLink({ baseUrl: "http://127.0.0.1:9" }).monitorStates([1]));
  assert.equal(noSecret.ok, false);
  const down = await createStatusLink({ baseUrl: "http://127.0.0.1:9", secret: "s", timeoutMs: 500 }).monitorStates([1]);
  assert.equal(down.ok, false, "status nicht erreichbar: kein Ergebnis, also auch keine Rücknahme");
});

test("L-9: Kundenakte zählt einen in status pausierten Monitor als eigene Prüfung", () => {
  const s = buildCustomerSummary({
    centralId: "k1",
    entries: [
      { id: "a", host: "a.test", statusMonitorId: 1 },
      { id: "b", host: "b.test", statusMonitorId: 2, statusInactiveSince: "2026-09-25T00:00:00Z" },
    ],
    stats: { checks: 0, findings: 0, last: null },
    baseUrl: "https://lookup.example",
  });
  const items = s.items || s;
  const row = items.find((i) => i.label === "Watchlist-Einträge");
  assert.equal(row.value, 2);
  assert.equal(row.meta["in status"], 1);
});

// --- L-10 -------------------------------------------------------------------------------------

test("L-10: purgedIdsOf — endgültig gelöschte Kunden samt der in sie zusammengeführten", () => {
  const rows = [
    { id: "p", name: "Weg", deletedAt: 1, purgedAt: 2 },
    { id: "m", name: "Alt", deletedAt: 1, mergedInto: "p" },
    { id: "t", name: "Papierkorb", deletedAt: 1 },
    { id: "a", name: "Aktiv" },
    { id: "m2", name: "In Aktiv", deletedAt: 1, mergedInto: "a" },
  ];
  assert.deepEqual([...purgedIdsOf(rows)].sort(), ["m", "p"]);
});

test("L-10: customersProxy.purgedIds() nur mit erreichbarem Kundenstamm", async () => {
  const ok = createCustomersProxy({
    app: "lookup",
    secret: "s",
    fetchImpl: async () => ({ ok: true, json: async () => ({ customers: [{ id: "p", name: "Weg", deletedAt: 1, purgedAt: 2 }, { id: "a", name: "A" }] }) }),
    log: { warn() {} },
  });
  assert.deepEqual([...(await ok.purgedIds())], ["p"]);
  const down = createCustomersProxy({ app: "lookup", secret: "s", fetchImpl: async () => { throw new Error("weg"); }, log: { warn() {} } });
  assert.equal((await down.purgedIds()).size, 0, "nicht erreichbar: nichts löschen");
  const none = createCustomersProxy({ app: "lookup" });
  await require("@emha/stack-core/service-auth-testkit").without("lookup", async () => assert.equal((await none.purgedIds()).size, 0));
});

test("L-10: Verlauf endgültig gelöschter Kunden wird entfernt, der Rest bleibt", () => {
  const dir = tmpDir();
  const now = Date.parse("2026-09-26T10:00:00Z");
  const h = createHistoryDb({ file: path.join(dir, "lookup.db"), now: () => now });
  const base = { type: "ssl", user: "u", status: "ok", summary: "", result: {} };
  h.append({ ...base, id: "1", host: "a.test", timestamp: new Date(now).toISOString(), customerCentralId: "p", customerName: "Weg" });
  h.append({ ...base, id: "2", host: "b.test", timestamp: new Date(now).toISOString(), customerCentralId: "m", customerName: "Alt" });
  h.append({ ...base, id: "3", host: "c.test", timestamp: new Date(now).toISOString(), customerCentralId: "a", customerName: "Aktiv" });
  h.append({ ...base, id: "4", host: "d.test", timestamp: new Date(now).toISOString() });
  assert.equal(h.purgeCustomers(new Set(["p", "m"])), 2);
  assert.deepEqual(h.list().entries.map((e) => e.id).sort(), ["3", "4"]);
  assert.equal(h.purgeCustomers(new Set()), 0);
  h.close();
});

test("L-10: history.json wird erst 30 Tage nach erfolgreicher Übernahme gelöscht", () => {
  const dir = tmpDir();
  const legacy = path.join(dir, "history.json");
  fs.writeFileSync(legacy, JSON.stringify([{ id: "a", type: "ssl", host: "a.org", user: "u", timestamp: "2026-09-01T00:00:00Z", status: "ok", summary: "", result: {} }]));
  let now = Date.parse("2026-09-01T12:00:00Z");
  const h = createHistoryDb({ file: path.join(dir, "lookup.db"), legacyFile: legacy, now: () => now });
  assert.deepEqual(h.removeLegacyBackup(), { removed: false }, "vor der Übernahme nie");
  h.importLegacy();
  now += (LEGACY_BACKUP_DAYS - 1) * DAY;
  assert.deepEqual(h.removeLegacyBackup(), { removed: false });
  assert.ok(fs.existsSync(legacy));
  now += 2 * DAY;
  assert.deepEqual(h.removeLegacyBackup(), { removed: true });
  assert.equal(fs.existsSync(legacy), false);
  assert.ok(h.db.prepare("SELECT value FROM meta WHERE key = 'legacy_history_removed'").get());
  assert.deepEqual(h.removeLegacyBackup(), { removed: false }, "zweiter Aufruf: nichts mehr zu tun");
  assert.equal(h.list().total, 1, "übernommener Verlauf bleibt");
  h.close();
});

test("L-9/L-10: server.js verdrahtet Abgleich, Purge, Heute und Hinweis-Route", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  assert.match(src, /app\.get\("\/api\/internal\/attention"/);
  assert.match(src, /app\.post\("\/api\/watchlist\/:id\/status-lost\/dismiss"/);
  assert.match(src, /statusReconcile\.checkedByStatus\(entry\)/);
  assert.match(src, /await purgeCustomerData\(\)/);
  assert.match(src, /await reconcileStatusMonitors\(\{ force: true \}\)/);
  assert.match(src, /historyDb\.removeLegacyBackup\(\)/);
  // Die Heute-Route liegt hinter der Kundenstamm-Sperre (vor der INTERNAL_SECRET-Sperre).
  assert.ok(src.indexOf('app.get("/api/internal/attention"') < src.indexOf("const INTERNAL_SECRET"));
});
