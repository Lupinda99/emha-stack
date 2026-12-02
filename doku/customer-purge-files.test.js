// Audit E1: Purgt der Kundenstamm einen Kunden endgültig (purgedAt), ruft customers-sync den
// Adapter auf. Vorher löschte der nur Zeilen (DELETE FROM customers, CASCADE) — Anhänge haben keinen
// Fremdschlüssel, Zeilen und Dateien blieben im Volume. Jetzt räumt der Adapter erst die Dateien
// (purgeCustomerFiles, derselbe Teil wie der eigene 30-Tage-Lauf) und dann die Zeile.
// Ohne Datenbank: echte routes/customers.js mit Stub-Pool, dazu ein Quelltext-Test der Verdrahtung.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const express = require("express");

test("purgeCustomerFiles: Anhänge aller Datensätze und Papierkorb-Dateien des Kunden sind weg", async () => {
  const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), "e1-"));
  fs.writeFileSync(path.join(uploadDir, "papierkorb.bin"), "x");
  fs.writeFileSync(path.join(uploadDir, "rackgeraet.bin"), "x");
  fs.writeFileSync(path.join(uploadDir, "fremd.bin"), "x");
  const deleted = [];
  const pool = {
    async query(sql, params) {
      assert.ok(!/FROM record_trash/.test(sql) || params[0] === 42, "nur der eigene Kunde");
      if (/FROM racks WHERE customer_id/.test(sql)) return { rows: [{ id: 1 }] };
      if (/FROM devices WHERE rack_id/.test(sql)) return { rows: [{ id: 2 }] };
      if (/FROM access_credentials WHERE customer_id/.test(sql)) return { rows: [{ id: 3 }] };
      if (/FROM documents WHERE customer_id/.test(sql)) return { rows: [{ id: 4 }] };
      if (/FROM assets WHERE customer_id/.test(sql)) return { rows: [] };
      if (/FROM record_trash WHERE customer_id/.test(sql)) {
        return { rows: [{ payload: { attachments: [{ filename: "papierkorb.bin" }], children: { devices: [{ attachments: [{ filename: "rackgeraet.bin" }] }] } } }] };
      }
      return { rows: [] };
    },
  };
  const { purgeCustomerFiles } = require("./routes/customers")(express(), {
    SERVICE_READY: false, UPLOAD_DIR: uploadDir, pool, currentUser: () => "system", logAudit: async () => {},
    isAdminReq: () => true, requirePermission: () => true, sync: {},
    deleteAttachmentsFor: async (type, id) => { deleted.push(`${type}:${id}`); },
    RECORD_TYPE_REGISTRY: [{ table: "access_credentials", entityType: "access_credential" }],
  });
  assert.equal(typeof purgeCustomerFiles, "function");
  await purgeCustomerFiles(42);
  assert.deepEqual(deleted.sort(), ["access_credential:3", "device:2", "document:4", "rack:1"]);
  assert.ok(!fs.existsSync(path.join(uploadDir, "papierkorb.bin")));
  assert.ok(!fs.existsSync(path.join(uploadDir, "rackgeraet.bin")));
  assert.ok(fs.existsSync(path.join(uploadDir, "fremd.bin")), "fremde Dateien bleiben");
});

test("server.js: der customers-sync-Adapter räumt beim zentralen Purge erst die Dateien, dann die Zeile", () => {
  const src = fs.readFileSync(path.join(__dirname, "server.js"), "utf8");
  const m = src.match(/purge: async \(localId\) => \{\s*await purgeCustomerFiles\(localId\);\s*await base\.purge\(localId\);\s*\}/);
  assert.ok(m, "adapter.purge ruft purgeCustomerFiles vor base.purge");
  assert.ok(src.indexOf("const base = pgAdapter(pool") < m.index, "im doku-Adapter");
  assert.match(src, /const \{ CUSTOMER_COLUMNS, purgeDeletedCustomers, purgeCustomerFiles, takeoverEncryptedColumns \} = require\("\.\/routes\/customers"\)\(app, deps\);/);
});
