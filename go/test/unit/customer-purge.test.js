// Audit E6 (2026-12-02): go löscht die Daten endgültig gelöschter Kunden (purgedAt) samt Upload-
// Dateien. Postgres wird durch einen Fake-Client ersetzt, der die Anfragen mitschreibt.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("go");
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { purgeCustomerData, within } = require("../../lib/customer-purge");
const { createCustomersProxy } = require("../../lib/customers");

function fakePool(handler) {
  const calls = [];
  let connects = 0;
  let released = 0;
  const client = {
    async query(sql, params) {
      calls.push({ sql: String(sql).replace(/\s+/g, " ").trim(), params });
      const r = handler(String(sql), params);
      if (r instanceof Error) throw r;
      return r || { rows: [], rowCount: 0 };
    },
    release() { released++; },
  };
  return {
    calls,
    get connects() { return connects; },
    get released() { return released; },
    async connect() { connects++; return client; },
  };
}
const quietLog = () => { const lines = []; return { lines, log: (m) => lines.push(String(m)), error: (m) => lines.push("ERR " + m) }; };

test("ohne endgültig gelöschte Kunden keine Datenbankverbindung", async () => {
  const pool = fakePool(() => { throw new Error("darf nicht laufen"); });
  const r = await purgeCustomerData({ pool, purged: new Set(), uploadRoot: "/data/uploads", log: quietLog() });
  assert.equal(pool.connects, 0);
  assert.equal(r.carriers, 0);
});

test("löscht Träger, deren Treffer, Empfänger-Treffer, Mailings, freie Kampagnen und Upload-Dateien des Kunden", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "go-purge-"));
  const fileA = path.join(root, "files", "tok-a.pdf");
  const imgB = path.join(root, "images", "tok-b.png");
  fs.mkdirSync(path.dirname(fileA), { recursive: true });
  fs.mkdirSync(path.dirname(imgB), { recursive: true });
  fs.writeFileSync(fileA, "a");
  fs.writeFileSync(imgB, "b");
  const outside = path.join(os.tmpdir(), `go-purge-outside-${process.pid}.txt`);
  fs.writeFileSync(outside, "bleibt");

  const pool = fakePool((sql) => {
    if (/^DELETE FROM links /.test(sql)) return { rows: [{ id: 1, customer_central_id: "gone" }], rowCount: 1 };
    if (/^DELETE FROM files /.test(sql)) return { rows: [{ id: 2, customer_central_id: "gone", storage_path: fileA }, { id: 3, customer_central_id: "gone", storage_path: outside }], rowCount: 2 };
    if (/^DELETE FROM images /.test(sql)) return { rows: [{ id: 4, customer_central_id: "gone", storage_path: imgB }], rowCount: 1 };
    if (/^DELETE FROM hits WHERE carrier_type/.test(sql)) return { rows: [], rowCount: 5 };
    if (/^DELETE FROM hits WHERE recipient_id/.test(sql)) return { rows: [], rowCount: 2 };
    if (/^DELETE FROM mailings /.test(sql)) return { rows: [{ id: 9, customer_central_id: "gone" }], rowCount: 1 };
    if (/^DELETE FROM campaigns /.test(sql)) return { rows: [{ id: 7, customer_central_id: "gone" }], rowCount: 1 };
    if (/^SELECT COUNT\(\*\)::int AS n FROM campaigns/.test(sql)) return { rows: [{ n: 1 }], rowCount: 1 };
    return { rows: [], rowCount: 0 };
  });
  const log = quietLog();
  const r = await purgeCustomerData({ pool, purged: new Set(["gone"]), uploadRoot: root, log });

  const sqls = pool.calls.map((c) => c.sql);
  assert.equal(sqls[0], "BEGIN");
  assert.equal(sqls[sqls.length - 1], "COMMIT");
  for (const table of ["links", "pixels", "images", "files", "sites"]) {
    const del = pool.calls.find((c) => c.sql.startsWith(`DELETE FROM ${table} WHERE customer_central_id = ANY($1::text[])`));
    assert.ok(del, `${table} wird nach Kundenkennung gelöscht`);
    assert.deepEqual(del.params, [["gone"]]);
  }
  // Treffer je Trägerart nur mit den gerade gelöschten Kennungen
  const linkHits = pool.calls.find((c) => /DELETE FROM hits WHERE carrier_type/.test(c.sql) && c.params[0] === "link");
  assert.deepEqual(linkHits.params, ["link", [1]]);
  const fileHits = pool.calls.find((c) => /DELETE FROM hits WHERE carrier_type/.test(c.sql) && c.params[0] === "file");
  assert.deepEqual(fileHits.params, ["file", [2, 3]]);
  // Empfänger-Treffer VOR den Mailings (sonst setzt der Fremdschlüssel recipient_id nur auf NULL)
  const iRecipient = sqls.findIndex((s) => s.startsWith("DELETE FROM hits WHERE recipient_id"));
  const iMailings = sqls.findIndex((s) => s.startsWith("DELETE FROM mailings"));
  assert.ok(iRecipient > 0 && iRecipient < iMailings);
  // Kampagne nur, wenn nichts mehr daran hängt
  const camp = sqls.find((s) => s.startsWith("DELETE FROM campaigns"));
  for (const t of ["links", "pixels", "images", "files", "sites", "mailings"]) assert.match(camp, new RegExp(`NOT EXISTS \\(SELECT 1 FROM ${t} WHERE campaign_id = c.id\\)`));

  assert.equal(fs.existsSync(fileA), false, "Upload-Datei des Kunden ist weg");
  assert.equal(fs.existsSync(imgB), false, "Bild des Kunden ist weg");
  assert.equal(fs.existsSync(outside), true, "Pfad außerhalb von UPLOAD_ROOT bleibt");
  fs.unlinkSync(outside);
  assert.deepEqual(
    { carriers: r.carriers, hits: r.hits, mailings: r.mailings, campaigns: r.campaigns, campaignsKept: r.campaignsKept, files: r.files, customers: r.customers },
    { carriers: 4, hits: 5 * 3 + 2, mailings: 1, campaigns: 1, campaignsKept: 1, files: 2, customers: 1 }
  );
  assert.ok(log.lines.some((l) => l.includes("Kunden gone entfernt")), "Protokollzeile je Kunde");
  assert.ok(log.lines.some((l) => l.startsWith("ERR") && l.includes(outside)));
  assert.equal(pool.released, 1);
});

test("Fehler in der Transaktion: ROLLBACK, keine Datei angefasst", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "go-purge-"));
  const f = path.join(root, "files", "x.bin");
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, "x");
  const pool = fakePool((sql) => {
    if (/^DELETE FROM files /.test(sql)) return { rows: [{ id: 2, customer_central_id: "gone", storage_path: f }], rowCount: 1 };
    if (/^DELETE FROM mailings /.test(sql)) return new Error("kaputt");
    return { rows: [], rowCount: 0 };
  });
  await assert.rejects(purgeCustomerData({ pool, purged: new Set(["gone"]), uploadRoot: root, log: quietLog() }), /kaputt/);
  const sqls = pool.calls.map((c) => c.sql);
  assert.equal(sqls[sqls.length - 1], "ROLLBACK");
  assert.equal(fs.existsSync(f), true);
  assert.equal(pool.released, 1);
});

test("zweiter Lauf ohne Befund: nichts gelöscht, keine Protokollzeile (idempotent)", async () => {
  const pool = fakePool((sql) => (/^SELECT COUNT/.test(sql) ? { rows: [{ n: 0 }], rowCount: 1 } : { rows: [], rowCount: 0 }));
  const log = quietLog();
  const r = await purgeCustomerData({ pool, purged: new Set(["gone"]), uploadRoot: "/data/uploads", log });
  assert.equal(r.carriers + r.hits + r.mailings + r.campaigns + r.files, 0);
  assert.equal(log.lines.length, 0);
});

test("within: nur echte Unterpfade von UPLOAD_ROOT", () => {
  assert.equal(within("/data/uploads", "/data/uploads/files/a"), true);
  assert.equal(within("/data/uploads", "/data/uploads"), false);
  assert.equal(within("/data/uploads", "/data/uploads-evil/a"), false);
  assert.equal(within("/data/uploads", "/data/uploads/../x"), false);
  assert.equal(within("/data/uploads", null), false);
});

test("purgedIds(): nur aus erfolgreichem Abruf, Ziel muss gelöscht sein", async () => {
  let mode = "down";
  const fetchImpl = async () => {
    if (mode === "down") throw new Error("ECONNREFUSED");
    return {
      ok: true,
      json: async () => ({
        customers: [
          { id: "p", name: "P", deletedAt: 1, purgedAt: 2 },
          { id: "t", name: "T", deletedAt: 1 },
          { id: "m", name: "M", deletedAt: 1, mergedInto: "p" },
          { id: "alive", name: "A" },
        ],
      }),
    };
  };
  let t = 0;
  const proxy = createCustomersProxy({ baseUrl: "http://customers:3000", fetchImpl, now: () => t });
  assert.equal((await proxy.purgedIds()).size, 0, "nie geladen = nichts löschen");
  mode = "ok";
  t = 120000;
  assert.deepEqual([...(await proxy.purgedIds())].sort(), ["m", "p"]);
});
