// Papierkorb des Kundenstamms in go (Variante B): reine Logik ohne Postgres/Netz.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("go"); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const test = require("node:test");
const assert = require("node:assert/strict");
const { TRASH_MESSAGE, trashClause, hitsTrashClause, isTrashed, withoutTrashed, guardRow } = require("../../lib/customer-trash");
const { buildHitWhere } = require("../../lib/stats");
const { createCustomersProxy } = require("../../lib/customers");
const { buildAttention, buildSearch } = require("../../routes/internal");

test("trashClause: ohne Papierkorb-Kunden TRUE, sonst NULL-tolerant mit Array-Parameter", () => {
  assert.deepEqual(trashClause(new Set(), 3), { sql: "TRUE", params: [], next: 3 });
  const c = trashClause(new Set(["c1"]), 4, "c.customer_central_id");
  assert.equal(c.sql, "(c.customer_central_id IS NULL OR NOT (c.customer_central_id = ANY($4::text[])))");
  assert.deepEqual(c.params, [["c1"]]);
  assert.equal(c.next, 5);
});

test("hitsTrashClause: Treffer aller fünf Trägerarten eines Papierkorb-Kunden fallen weg", () => {
  assert.equal(hitsTrashClause(null, 1).sql, "TRUE");
  const h = hitsTrashClause(new Set(["c1", "c2"]), 2);
  for (const table of ["links", "pixels", "images", "files", "sites"]) assert.match(h.sql, new RegExp(`FROM ${table} WHERE customer_central_id = ANY\\(\\$2::text\\[\\]\\)`));
  assert.match(h.sql, /^\(carrier_type::text, carrier_id\) NOT IN \(/);
  assert.deepEqual(h.params, [["c1", "c2"]]);
  assert.equal(h.next, 3);
});

test("buildHitWhere hängt den Papierkorb-Filter an und zählt die Platzhalter weiter", () => {
  const w = buildHitWhere({ carrierType: "link", bots: false, trashed: new Set(["c1"]) }, 1);
  assert.match(w.clause, /carrier_type = \$1/);
  assert.match(w.clause, /ANY\(\$2::text\[\]\)/);
  assert.deepEqual(w.params, ["link", ["c1"]]);
  assert.equal(w.next, 3);
  const plain = buildHitWhere({ carrierType: "link", bots: false, trashed: new Set() }, 1);
  assert.doesNotMatch(plain.clause, /NOT IN/);
});

test("isTrashed/withoutTrashed/guardRow: nur verknüpfte Datensätze, 404 mit Hinweis", () => {
  const trashed = new Set(["c1"]);
  const rows = [{ id: 1, customer_central_id: "c1" }, { id: 2, customer_central_id: "c2" }, { id: 3, customer_central_id: null }];
  assert.deepEqual(withoutTrashed(rows, trashed).map((r) => r.id), [2, 3]);
  assert.equal(isTrashed(rows[2], trashed), false);
  const res = { code: 0, body: null, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  assert.equal(guardRow(rows[1], trashed, res), true);
  assert.equal(guardRow(rows[0], trashed, res), false);
  assert.equal(res.code, 404);
  assert.deepEqual(res.body, { error: TRASH_MESSAGE });
});

test("trashedIds(): Cache, Fehlschlag behält den bekannten Stand (auch gecacht), abgelaufen = alter Stand + Erneuerung", async () => {
  let t = 0;
  let mode = "ok";
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    if (mode === "down") throw new Error("ECONNREFUSED");
    return { ok: true, json: async () => ({ customers: [{ id: "c1", name: "A", deletedAt: 1 }, { id: "c2", name: "B" }, { id: "c3", name: "C", mergedInto: "c2" }] }) };
  };
  const proxy = createCustomersProxy({ baseUrl: "http://customers:3000", secret: "s", fetchImpl, now: () => t });
  assert.deepEqual([...(await proxy.trashedIds())], ["c1"]);
  t = 30000;
  await proxy.trashedIds();
  assert.equal(calls, 1, "innerhalb 60 s kein neuer Abruf");

  t = 61000;
  mode = "down";
  const stale = await proxy.trashedIds(); // sofort der alte Stand, Erneuerung läuft im Hintergrund
  assert.deepEqual([...stale], ["c1"]);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual([...(await proxy.trashedIds())], ["c1"], "Kundenstamm weg: letzter bekannter Stand bleibt");
  const before = calls;
  t = 90000;
  await proxy.trashedIds();
  assert.equal(calls, before, "auch der Fehlschlag gilt 60 s");

  const noSecret = createCustomersProxy({ fetchImpl });
  await require("@emha/stack-core/service-auth-testkit").without("go", async () => assert.equal((await noSecret.trashedIds()).size, 0));
});

test("buildAttention/buildSearch lassen Zeilen von Papierkorb-Kunden weg", async () => {
  const fakeDb = {
    async query(sql) {
      if (/FROM mailing_recipients/.test(sql)) return { rows: [{ id: 1, email: "a@x", mailing_id: 5, mailing_name: "M", customer_central_id: "c1", customer_name: "Weg" }] };
      if (/FROM links/.test(sql) && /expires_at < now/.test(sql)) return { rows: [{ id: 7, title: "L", short_code: "l", expires_at: "2026-01-01", customer_central_id: "c2", customer_name: "Da" }] };
      if (/FROM campaigns/.test(sql)) return { rows: [{ id: 1, name: "sommer weg", customer_central_id: "c1" }, { id: 2, name: "sommer da", customer_central_id: null }] };
      return { rows: [] };
    },
  };
  const trashed = new Set(["c1"]);
  const att = await buildAttention(fakeDb, "https://go.example.test", trashed);
  assert.deepEqual(att.items.map((i) => i.id), ["go:link-expired-7"]);
  const found = await buildSearch(fakeDb, "sommer", 20, "https://go.example.test", trashed);
  assert.deepEqual(found.results.map((r) => r.label), ["sommer da"]);
});

test("trashedIds(): nie geladen + Kundenstamm weg -> leere Menge; Zusammenführung ist kein Papierkorb", async () => {
  const down = createCustomersProxy({ secret: "s", fetchImpl: async () => { throw new Error("x"); } });
  assert.equal((await down.trashedIds()).size, 0);
  const { trashedIdsOf } = require("../../lib/customers");
  const ids = trashedIdsOf([
    { id: "A", deletedAt: 5, mergedInto: "B" },
    { id: "B" },
    { id: "C", deletedAt: 5, mergedInto: "D" },
    { id: "D", deletedAt: 9 },
  ]);
  assert.deepEqual([...ids].sort(), ["C", "D"]);
});

// Audit E6 (2026-12-02): öffentliche Pfade sperren kundenbezogene Träger, solange der Papierkorb
// seit dem Start nie geladen wurde (fail-closed); Listen bleiben bei der leeren Menge.
test("trashKnown(): erst nach einem gelungenen Abruf true; danach bleibt der Stand bekannt", async () => {
  let up = false;
  const proxy = createCustomersProxy({
    secret: "s",
    cacheMs: 0,
    fetchImpl: async () => {
      if (!up) throw new Error("weg");
      return { ok: true, status: 200, json: async () => ({ customers: [{ id: "c1", deletedAt: 1 }] }) };
    },
  });
  await proxy.trashedIds();
  assert.equal(proxy.trashKnown(), false);
  const settle = () => new Promise((r) => setTimeout(r, 20));
  up = true;
  await proxy.trashedIds(); // abgelaufen: Erneuerung läuft im Hintergrund
  await settle();
  assert.equal(proxy.trashKnown(), true);
  up = false;
  await proxy.trashedIds();
  await settle();
  assert.equal(proxy.trashKnown(), true);
  const src = require("fs").readFileSync(require("path").join(__dirname, "..", "..", "routes", "public.js"), "utf8");
  assert.match(src, /if \(typeof proxy\.trashKnown === "function" && !proxy\.trashKnown\(\)\) return true;/);
});
