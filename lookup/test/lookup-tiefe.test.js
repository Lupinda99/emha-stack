"use strict";
require("@emha/stack-core/service-auth-testkit").install("lookup"); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
// Tiefe-Paket lookup-go-tiefe: L-2 Verlauf in SQLite, L-3 Kundenkontext und Kundenakte,
// L-1 Stapelübernahme nach status.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const { createHistoryDb, MIGRATIONS } = require("../lib/history-db");
const { resolveCheckCustomer } = require("../lib/check-context");
const { buildCustomerSummary } = require("../lib/customer-summary");
const { createStatusLink, TRANSFER_TYPES } = require("../lib/status-link");

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "lookup-tiefe-"));
const DAY = 86400000;
const iso = (ms) => new Date(ms).toISOString();

// --- L-2 ------------------------------------------------------------------------------------

test("history-db: Altbestand genau einmal übernommen, Datei bleibt unverändert als Sicherung", () => {
  const dir = tmpDir();
  const legacy = path.join(dir, "history.json");
  const now = Date.parse("2026-09-26T10:00:00Z");
  fs.writeFileSync(
    legacy,
    JSON.stringify([
      { id: "a", type: "ssl", host: "a.org", user: "u", timestamp: iso(now - DAY), status: "ok", summary: "90 Tage gültig", result: { daysRemaining: 90 } },
      { id: "b", type: "full", host: "b.org", user: "u", timestamp: iso(now - 2 * DAY), status: "warn", summary: "1 Warnung(en)", result: { issues: [] } },
      { id: "kaputt" },
    ])
  );
  const file = path.join(dir, "lookup.db");
  const h = createHistoryDb({ file, legacyFile: legacy, now: () => now });
  const before = fs.readFileSync(legacy, "utf8");
  assert.deepEqual(h.importLegacy(), { imported: 2 });
  assert.equal(fs.readFileSync(legacy, "utf8"), before, "Rückfall aufs alte Image liest sie weiter");
  assert.equal(fs.existsSync(`${legacy}.imported`), false);
  assert.ok(h.db.prepare("SELECT value FROM meta WHERE key = 'legacy_history_imported'").get());
  // Zweiter Start: nichts doppelt, auch wenn die Datei sich inzwischen geändert hat.
  fs.writeFileSync(legacy, JSON.stringify([{ id: "c", type: "ssl", host: "c.org", timestamp: iso(now) }]));
  assert.deepEqual(h.importLegacy(), { imported: 0 });
  h.close();
  const again = createHistoryDb({ file, legacyFile: legacy, now: () => now });
  assert.deepEqual(again.importLegacy(), { imported: 0 });
  assert.equal(again.list().total, 2);
  assert.deepEqual(again.find("a").result, { daysRemaining: 90 });
  const applied = again.db.prepare("SELECT id FROM schema_migrations ORDER BY id").all().map((r) => r.id);
  assert.deepEqual(applied, MIGRATIONS.map((m) => m.id));
  again.close();
});

test("history-db: Filter, Seiten, Papierkorb ausgeblendet, 180 Tage Aufbewahrung", () => {
  const now = Date.parse("2026-09-26T10:00:00Z");
  const h = createHistoryDb({ file: ":memory:", now: () => now });
  const add = (id, over) => h.append({ id, type: "ssl", host: "a.org", user: "anna@x.de", timestamp: iso(now - 1000), status: "ok", summary: "", result: {}, ...over });
  add("1", { customerCentralId: "k1", customerName: "Kunde 1" });
  add("2", { customerCentralId: "k1", customerName: "Kunde 1", type: "blacklist", status: "fail", timestamp: iso(now - 2000) });
  add("3", { customerCentralId: "k2", customerName: "Kunde 2", host: "b.org", user: "bert@x.de", timestamp: iso(now - 3000) });
  add("4", { host: "c.org", timestamp: iso(now - 4000) });
  add("alt", { timestamp: iso(now - 181 * DAY) });

  assert.equal(h.list().total, 5);
  assert.deepEqual(h.list({ customer: "k1" }).entries.map((e) => e.id), ["1", "2"]);
  assert.deepEqual(h.list({ customer: "none" }).entries.map((e) => e.id), ["4", "alt"]);
  assert.deepEqual(h.list({ type: "blacklist" }).entries.map((e) => e.id), ["2"]);
  assert.deepEqual(h.list({ host: "b.org" }).entries.map((e) => e.id), ["3"]);
  assert.deepEqual(h.list({ user: "BERT" }).entries.map((e) => e.id), ["3"]);
  const p2 = h.list({ limit: 2, offset: 2 });
  assert.deepEqual([p2.total, p2.entries.map((e) => e.id)], [5, ["3", "4"]]);
  assert.deepEqual(h.list({ hiddenCustomers: new Set(["k1"]) }).entries.map((e) => e.id), ["3", "4", "alt"]);
  assert.equal(h.list().entries[0].result, undefined, "Liste ohne volles Ergebnis");

  const stats = h.customerStats("k1", now - 30 * DAY);
  assert.deepEqual([stats.checks, stats.findings, stats.last.id], [2, 1, "1"]);
  // Zusammengeführt: k2 ging in k1 auf — beide Kennungen zählen.
  const merged = h.customerStats(["k1", "k2"], now - 30 * DAY);
  assert.deepEqual([merged.checks, merged.last.id], [3, "1"]);

  assert.equal(h.prune(), 1);
  assert.equal(h.find("alt"), null);
  assert.equal(h.list().total, 4);
  h.close();
});

// --- L-3 ------------------------------------------------------------------------------------

function fakeProxy({ available = true, customers = [], trashed = [] } = {}) {
  return {
    list: async () => ({ available, customers }),
    trashedIds: async () => new Set(trashed),
  };
}

test("check-context: ohne Kunde null, bekannter Kunde mit aktuellem Namen, sonst ablehnen", async () => {
  const proxy = fakeProxy({ customers: [{ id: "k1", name: "Muster GmbH" }], trashed: ["k9"] });
  assert.deepEqual(await resolveCheckCustomer({}, proxy), { ok: true, customer: null });
  assert.deepEqual(await resolveCheckCustomer({ customerCentralId: " k1 ", customerName: "Alt" }, proxy), { ok: true, customer: { id: "k1", name: "Muster GmbH" } });
  assert.deepEqual(await resolveCheckCustomer({ customerCentralId: "k2" }, proxy), { ok: false, status: 400, error: "Unbekannter Kunde" });
  assert.deepEqual(await resolveCheckCustomer({ customerCentralId: "k9" }, proxy), { ok: false, status: 400, error: "Kunde im Papierkorb" });
});

test("check-context: Kundenstamm nicht erreichbar → mitgeschickter Name zählt", async () => {
  const proxy = fakeProxy({ available: false });
  assert.deepEqual(await resolveCheckCustomer({ customerCentralId: "k1", customerName: "  Muster  " }, proxy), { ok: true, customer: { id: "k1", name: "Muster" } });
});

test("customer-summary: Watchlist, Ablaufwarnung nur für selbst geprüfte, Verlauf mit letzter Prüfung", () => {
  const entries = [
    { id: "1", host: "a.org", ssl: { daysRemaining: 10 } },
    { id: "2", host: "b.org", ssl: { daysRemaining: 5 }, statusMonitorId: 4 },
    { id: "3", host: "c.org", domainExpiry: { daysRemaining: 200 } },
    { id: "4", host: "d.org", error: "Zeitüberschreitung" },
  ];
  const stats = { checks: 3, findings: 1, last: { host: "a.org", type: "ssl", summary: "10 Tage gültig", timestamp: "2026-09-25T08:00:00Z" } };
  const { items } = buildCustomerSummary({ centralId: "k 1", entries, stats, baseUrl: "https://lookup.example.test/" });
  assert.deepEqual(items[0], { kind: "count", label: "Watchlist-Einträge", value: 4, url: "https://lookup.example.test/?customer=k%201#watchlist", meta: { "in status": 1 } });
  assert.equal(items[1].value, 2, "a.org (10 Tage) und d.org (Fehler); b.org liegt in status");
  assert.equal(items[1].severity, "warning");
  assert.deepEqual([items[2].label, items[2].value, items[2].meta], ["Prüfungen (30 Tage)", 3, { "mit Befund": 1 }]);
  assert.equal(items[3].kind, "activity");
  assert.match(items[3].value, /^25\.9\.2026 · 10 Tage gültig$/);
  const empty = buildCustomerSummary({ centralId: "k", entries: [], stats: { checks: 0, findings: 0, last: null }, baseUrl: "https://l" });
  assert.deepEqual(empty.items.map((i) => i.label), ["Prüfungen (30 Tage)"]);
});

// --- L-1 ------------------------------------------------------------------------------------

test("status-link: Übernahmearten und Stapel nacheinander mit Einzelergebnis", async () => {
  assert.deepEqual(Object.keys(TRANSFER_TYPES), ["ssl", "domain", "blacklist", "emailsec", "dns"]);
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const b = JSON.parse(body);
      seen.push(b);
      if (b.host === "kaputt.org") {
        res.writeHead(400, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ error: "Ungültiger Host" }));
      }
      res.writeHead(201, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ monitor: { id: seen.length, name: `${b.type} ${b.host}` }, existing: false }));
    });
  });
  server.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  try {
    const link = createStatusLink({ baseUrl: `http://127.0.0.1:${server.address().port}`, secret: "s" });
    const out = await link.createMany([
      { host: "a.org", type: "blacklist", customerCentralId: "k1" },
      { host: "kaputt.org", type: "emailsec" },
      { host: "a.org", type: "dns", createTicket: true },
    ]);
    assert.deepEqual(out.map((r) => [r.host, r.type, r.ok]), [["a.org", "blacklist", true], ["kaputt.org", "emailsec", false], ["a.org", "dns", true]]);
    assert.equal(out[1].error, "Ungültiger Host");
    assert.deepEqual(seen.map((b) => b.createTicket), [false, false, true]);
  } finally {
    server.close();
  }
});

test("Oberfläche: Kundenkontext, Übernahme aus Ergebnisreitern, Angebot statt Automatik", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");
  assert.match(src, /customerCentralId: checkCustomer \? checkCustomer\.id : null/);
  assert.match(src, /new URLSearchParams\(location\.search\)\.get\("customer"\)/);
  assert.match(src, /\/api\/status-monitors/);
  assert.match(src, /\/api\/watchlist\/to-status/);
  // Die Massenübernahme startet nur nach Rückfrage.
  const offer = src.slice(src.indexOf("async function transferWatchlistEntries"), src.indexOf("function wireTransferOffer"));
  assert.match(offer, /stackDialog\.confirm\(/);
  const html = fs.readFileSync(path.join(__dirname, "..", "public", "index.html"), "utf8");
  assert.doesNotMatch(html, /data-shell-customer="off"/, "lookup kennt jetzt einen Kundenkontext");
});
