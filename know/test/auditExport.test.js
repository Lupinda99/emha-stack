// Zentrales Protokoll (P12): GET /api/internal/audit-export in know (entry_events). Gemockter Pool:
// geprüft werden Abfrage-Parameter, Wartezeit, Feld-Allowlist und Aufrufer-Allowlist; die Route
// selbst hängt hinter der /api/internal-Sperre (CUSTOMERS_INTERNAL_SECRET) — Quelltext-Prüfung.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { auditSources, SETTLE_SECONDS } = require("../lib/audit-source");
const L = require("@emha/stack-core/audit-export");

const ROWS = [
  { id: 1, entry_id: 5, entry_title: "VPN einrichten", action: "visibility_changed", detail: { before: "intern", after: "kunde", token: "x" }, actor: "a.schmidt@example.test", at: new Date("2026-09-30T08:00:00Z"), customer_central_id: "kunde-zentral-4", settled: true },
  { id: 2, entry_id: null, entry_title: "Alt", action: "deleted", detail: { visibility: "intern", customer: "Musterbau", customerCentralId: "kunde-zentral-8", attachments: ["a.pdf", "b.pdf"], versions: 3 }, actor: "b.keller", at: new Date("2026-09-30T08:01:00Z"), customer_central_id: null, settled: true },
  { id: 3, entry_id: 6, entry_title: "Neu", action: "share_created", detail: {}, actor: "b.keller", at: new Date(), customer_central_id: null, settled: false },
];
function fakePool() {
  const calls = [];
  return {
    calls,
    async query(sql, params) {
      calls.push({ sql, params });
      return { rows: ROWS.filter((r) => r.id > params[0]).slice(0, params[2]) };
    },
  };
}
async function run(handler, query = {}, caller = "settings") {
  const out = { status: 200 };
  const res = { status(s) { out.status = s; return this; }, set() { return this; }, json(b) { out.body = b; return this; }, end() { return this; } };
  await handler({ query, get: (h) => (h === "X-Stack-Caller" ? caller : "") }, res, (err) => { throw err; });
  return out;
}

test("Normalform: Allowlist, Kunde aus Eintrag oder Ereignis, Anhänge nur gezählt, junge Zeile wartet", async () => {
  const pool = fakePool();
  const h = L.createExportHandler({ app: "know", sources: auditSources(() => pool) });
  const r = await run(h, { limit: "10" });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.entries.map((e) => e.sourceId), ["entry_events:1", "entry_events:2"]);
  const [vis, del] = r.body.entries;
  assert.deepEqual(vis.detail, { titel: "VPN einrichten", before: "intern", after: "kunde" });
  assert.equal(vis.customerCentralId, "kunde-zentral-4");
  assert.equal(del.customerCentralId, "kunde-zentral-8");
  assert.deepEqual(del.detail, { titel: "Alt", visibility: "intern", versions: 3, anhaenge: 2 });
  assert.ok(!JSON.stringify(r.body).includes("a.pdf"));
  assert.deepEqual(pool.calls[0].params, [0, SETTLE_SECONDS, 10]);
  assert.deepEqual(L.decodeCursor(r.body.cursor), { entry_events: 2 });
});

test("nur settings", async () => {
  const h = L.createExportHandler({ app: "know", sources: auditSources(() => fakePool()) });
  assert.equal((await run(h, {}, "tickets")).status, 403);
});

test("Verdrahtung: Route hinter der /api/internal-Sperre, neben /attention", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  // Welle C: die Sperre prüft seit P1 Dienst-Tokens mit Absender-Allowlist (internalCallersFor).
  const gate = src.indexOf('app.use("/api/internal", createInternalAuthMiddleware(CUSTOMERS_INTERNAL_SECRET, internalCallersFor));');
  const route = src.indexOf('app.get("/api/internal/audit-export", createAuditExport({ app: "know", sources: auditSources(() => pool) }));');
  const attention = src.indexOf('app.get("/api/internal/attention"');
  assert.ok(gate > 0 && route > gate, "hinter der Sperre");
  assert.ok(Math.abs(route - attention) < 1500, "neben /attention");
  const { internalCallersFor } = require("../lib/customersInternal");
  assert.deepEqual(internalCallersFor({ path: "/audit-export" }), ["settings"], "nur settings (Dienst-Token)");
});
