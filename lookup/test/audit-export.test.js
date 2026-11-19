// Zentrales Protokoll (P12): GET /api/internal/audit-export liefert den Prüfverlauf (history) an
// settings. Cursor (ts, id), weil die Kennungen hier Text sind. server.js startet beim Laden einen
// Listener — die Route selbst wird deshalb über den Handler geprüft, die Verdrahtung im Quelltext.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createHistoryDb } = require("../lib/history-db");
const { auditSources } = require("../lib/audit-source");
const L = require("@emha/stack-core/audit-export");

function seeded() {
  const h = createHistoryDb({ file: ":memory:" });
  h.append({ id: "b", type: "dns", host: "kunde.example", user: "a.schmidt@example.test", timestamp: "2026-09-01T10:00:00.000Z", status: "ok", summary: "A-Record 192.0.2.44", result: { geheim: 1 }, customerCentralId: "kunde-zentral-9" });
  h.append({ id: "a", type: "whois", host: "kunde.example", user: "b.keller@example.test", timestamp: "2026-09-01T10:00:00.000Z", status: "warn", summary: "läuft ab" });
  h.append({ id: "c", type: "tls", host: "198.51.100.7", user: "a.schmidt@example.test", timestamp: "2026-09-02T08:00:00.000Z", status: "fail", summary: "abgelaufen" });
  return h;
}
async function run(handler, query = {}, headers = { "x-stack-caller": "settings" }) {
  const out = { status: 200, headers: {} };
  const res = {
    status(s) { out.status = s; return this; },
    set(k, v) { out.headers[k] = v; return this; },
    json(b) { out.body = b; return this; },
    end() { return this; },
  };
  await handler({ query, serviceCaller: headers["x-stack-caller"], get: (h) => headers[h.toLowerCase()] }, res, (err) => { throw err; });
  return out;
}

test("Normalform: Reihenfolge (ts, id), IP-Präfix, kein Ergebnis-Rohdatum, Kunde zentral", async () => {
  const h = seeded();
  const handler = L.createExportHandler({ app: "lookup", sources: () => auditSources(h) });
  const r = await run(handler);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.entries.map((e) => e.sourceId), ["history:a", "history:b", "history:c"]);
  const b = r.body.entries[1];
  assert.equal(b.actorRaw, "a.schmidt@example.test");
  assert.equal(b.customerCentralId, "kunde-zentral-9");
  assert.equal(b.entityType, "domain");
  assert.equal(b.action, "pruefung.dns");
  assert.deepEqual(b.detail, { art: "dns", host: "kunde.example", status: "ok", zusammenfassung: "A-Record 192.0.2.0/24" });
  assert.equal(r.body.entries[2].entityId, "198.51.100.0/24");
  assert.ok(!JSON.stringify(r.body).includes("geheim"));
});

test("Cursor (ts|id) und Seiten", async () => {
  const h = seeded();
  const handler = L.createExportHandler({ app: "lookup", sources: () => auditSources(h) });
  const p1 = await run(handler, { limit: "2" });
  assert.equal(p1.body.hasMore, true);
  assert.deepEqual(L.decodeCursor(p1.body.cursor), { history: "2026-09-01T10:00:00.000Z|b" });
  const p2 = await run(handler, { limit: "2", since: p1.body.cursor });
  assert.deepEqual(p2.body.entries.map((e) => e.sourceId), ["history:c"]);
  assert.equal(p2.body.hasMore, false);
  assert.equal((await run(handler, {}, { "x-stack-caller": "tickets" })).status, 403);
});

test("Verdrahtung: Route hinter der /api/internal-Sperre (CUSTOMERS_INTERNAL_SECRET), neben /attention", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  const gate = src.indexOf('app.use("/api/internal", (req, res, next) => {');
  const route = src.indexOf('app.get("/api/internal/audit-export", createAuditExport({ app: "lookup", sources: () => auditSources(historyDb) }))');
  const attention = src.indexOf('app.get("/api/internal/attention"');
  assert.ok(gate > 0 && route > gate, "Route liegt hinter der Sperre");
  assert.ok(Math.abs(route - attention) < 1500, "neben /attention");
});
