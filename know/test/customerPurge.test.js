// Audit E6 (2026-12-02): know löscht die Kundeneinträge endgültig gelöschter Kunden (purgedAt) samt
// Anhang-Dateien. Postgres wird durch einen Fake-Client ersetzt, der die Anfragen mitschreibt.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("know");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { purgeCustomerEntries, safeFileName, PURGE_ACTOR } = require("../lib/customerPurge");
const { createCustomersProxy } = require("../lib/customersProxy");

function fakePool(handler) {
  const calls = [];
  let connects = 0;
  let released = 0;
  const client = {
    async query(sql, params) {
      calls.push({ sql: String(sql).replace(/\s+/g, " ").trim(), params });
      const r = handler(String(sql).replace(/\s+/g, " ").trim(), params);
      if (r instanceof Error) throw r;
      return r || { rows: [], rowCount: 0 };
    },
    release() { released++; },
  };
  return { calls, get connects() { return connects; }, get released() { return released; }, async connect() { connects++; return client; } };
}
const quietLog = () => { const lines = []; return { lines, log: (m) => lines.push(String(m)), error: (m) => lines.push("ERR " + m) }; };

test("ohne endgültig gelöschte Kunden keine Datenbankverbindung", async () => {
  const pool = fakePool(() => new Error("darf nicht laufen"));
  const r = await purgeCustomerEntries({ pool, purged: new Set(), uploadDir: "/app/uploads", log: quietLog() });
  assert.equal(pool.connects, 0);
  assert.equal(r.entries, 0);
});

test("löscht nur Kundeneinträge (visibility 'kunde') des Kunden, Anhang-Dateien danach, Protokollzeile je Eintrag", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "know-purge-"));
  fs.writeFileSync(path.join(dir, "a1.pdf"), "x");
  fs.writeFileSync(path.join(dir, "a2.png"), "x");
  fs.writeFileSync(path.join(dir, "fremd.pdf"), "bleibt");
  const pool = fakePool((sql) => {
    if (sql.startsWith("SELECT id, customer_central_id FROM entries")) return { rows: [{ id: 10, customer_central_id: "gone" }, { id: 11, customer_central_id: "gone" }], rowCount: 2 };
    if (sql.startsWith("SELECT entry_id, filename FROM attachments")) return { rows: [{ entry_id: 10, filename: "a1.pdf" }, { entry_id: 10, filename: "a2.png" }, { entry_id: 11, filename: "../fremd.pdf" }], rowCount: 3 };
    if (sql.startsWith("DELETE FROM entries")) return { rows: [], rowCount: 2 };
    return { rows: [], rowCount: 1 };
  });
  const log = quietLog();
  const r = await purgeCustomerEntries({ pool, purged: new Set(["gone"]), uploadDir: dir, log });

  const sel = pool.calls.find((c) => c.sql.startsWith("SELECT id, customer_central_id FROM entries"));
  assert.match(sel.sql, /visibility = 'kunde' AND customer_central_id = ANY\(\$1::text\[\]\)/);
  assert.deepEqual(sel.params, [["gone"]]);
  const del = pool.calls.find((c) => c.sql.startsWith("DELETE FROM entries"));
  assert.match(del.sql, /visibility = 'kunde' AND customer_central_id = ANY\(\$2::text\[\]\)/, "DELETE prüft den Kundenbezug erneut");
  assert.deepEqual(del.params, [[10, 11], ["gone"]]);
  // Frühere Protokollzeilen der gelöschten Einträge werden geschwärzt (2026-12-03), vor den neuen Zeilen.
  const redact = pool.calls.find((c) => c.sql.startsWith("UPDATE entry_events"));
  assert.match(redact.sql, /SET entry_title = '', detail = '\{"redacted": true\}'::jsonb WHERE entry_id = ANY\(\$1::int\[\]\) AND action <> 'customer_purged'/);
  assert.deepEqual(redact.params, [[10, 11]]);
  const events = pool.calls.filter((c) => c.sql.startsWith("INSERT INTO entry_events"));
  assert.equal(events.length, 2);
  assert.deepEqual(events[0].params.slice(0, 3), [10, "", "customer_purged"]);
  assert.deepEqual(JSON.parse(events[0].params[3]), { customerCentralId: "gone", attachments: 2 });
  assert.equal(events[0].params[4], PURGE_ACTOR);
  const sqls = pool.calls.map((c) => c.sql);
  assert.equal(sqls[0], "BEGIN");
  assert.equal(sqls[sqls.length - 1], "COMMIT");

  assert.equal(fs.existsSync(path.join(dir, "a1.pdf")), false);
  assert.equal(fs.existsSync(path.join(dir, "a2.png")), false);
  assert.equal(fs.existsSync(path.join(dir, "fremd.pdf")), true, "Pfad statt Dateiname wird nie gelöscht");
  assert.deepEqual(r, { customers: 1, entries: 2, attachments: 3, files: 2 });
  assert.ok(log.lines.some((l) => l.includes("Kunden gone entfernt")));
  assert.equal(pool.released, 1);
});

test("nichts zu tun: ROLLBACK, keine Protokollzeile (idempotent)", async () => {
  const pool = fakePool(() => ({ rows: [], rowCount: 0 }));
  const log = quietLog();
  const r = await purgeCustomerEntries({ pool, purged: new Set(["gone"]), uploadDir: "/app/uploads", log });
  assert.equal(r.entries, 0);
  assert.deepEqual(pool.calls.map((c) => c.sql).filter((s) => /^(DELETE|INSERT)/.test(s)), []);
  assert.equal(log.lines.length, 0);
  assert.equal(pool.released, 1);
});

test("Fehler beim Löschen: ROLLBACK, Anhänge bleiben", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "know-purge-"));
  fs.writeFileSync(path.join(dir, "a1.pdf"), "x");
  const pool = fakePool((sql) => {
    if (sql.startsWith("SELECT id, customer_central_id FROM entries")) return { rows: [{ id: 10, customer_central_id: "gone" }], rowCount: 1 };
    if (sql.startsWith("SELECT entry_id, filename")) return { rows: [{ entry_id: 10, filename: "a1.pdf" }], rowCount: 1 };
    if (sql.startsWith("DELETE FROM entries")) return new Error("kaputt");
    return { rows: [], rowCount: 0 };
  });
  await assert.rejects(purgeCustomerEntries({ pool, purged: new Set(["gone"]), uploadDir: dir, log: quietLog() }), /kaputt/);
  assert.equal(pool.calls[pool.calls.length - 1].sql, "ROLLBACK");
  assert.equal(fs.existsSync(path.join(dir, "a1.pdf")), true);
});

test("safeFileName: nur reine Dateinamen", () => {
  assert.equal(safeFileName("abc.pdf"), "abc.pdf");
  for (const bad of ["", ".", "..", "../x", "a/b", "a\\b", null]) assert.equal(safeFileName(bad), null);
});

test("purgedIds(): leer ohne erfolgreichen Abruf, sonst gelöschte Kunden samt zusammengeführter Quellen", async () => {
  let mode = "down";
  const proxy = createCustomersProxy({
    baseUrl: "http://customers:3000",
    cacheMs: 0,
    fetchImpl: async () => {
      if (mode === "down") throw new Error("ECONNREFUSED");
      return { ok: true, json: async () => ({ customers: [{ id: "p", deletedAt: 1, purgedAt: 2 }, { id: "m", mergedInto: "p", deletedAt: 1 }, { id: "t", deletedAt: 1 }, { id: "a" }] }) };
    },
  });
  assert.equal((await proxy.purgedIds(1000)).size, 0);
  mode = "ok";
  assert.deepEqual([...(await proxy.purgedIds(5000))].sort(), ["m", "p"]);
});
