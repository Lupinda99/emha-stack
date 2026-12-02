// Audit C10: Die Importe (Excel-Vorlage/-Mappe, Windows-/kombinierter Geräte-Import) legen über
// insertRecordRow an und schrieben dabei jedes mitgelieferte Passwort — auch ohne „Passwörter
// ändern“ (doku.secrets-edit). Jetzt leert insertRecordRow das verschlüsselte Feld ohne dieses
// Recht; der Kunden-Starter (prüft selbst) übergibt secretsChecked.
// Ohne Datenbank: echte routes/records.js + routes/record-types.js, Pool als Stub, der das INSERT mitschreibt.
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
process.env.DOKU_ENCRYPTION_KEY = process.env.DOKU_ENCRYPTION_KEY || "c".repeat(64);
const express = require("express");
const { maskSecret } = require("./secret-routes");

function writers(perms) {
  const inserts = [];
  const pool = {
    async query(sql, params = []) {
      if (/^\s*INSERT INTO access_credentials/.test(sql)) {
        inserts.push(params);
        return { rows: [{ id: 1, customer_id: params[0] }] };
      }
      return { rows: [], rowCount: 0 };
    },
  };
  const RECORD_TYPE_REGISTRY = [];
  const deps = {
    RECORD_TYPE_REGISTRY, pool, logAudit: async () => {}, maskSecret, currentUser: () => "tester",
    customerNameOf: async () => "Kunde", autoLinkGeneralDevice: async (_c, body) => body,
    denySecretChange: () => false,
    getPermissions: () => ({ canViewSecrets: true, canWrite: true, isAdmin: false, set: new Set(perms) }),
    registerAttachmentRoutes: () => {}, safeUrl: (v) => String(v || ""), setEntityTags: async () => {},
    tagsForEntities: async () => new Map(), tagsForEntity: async () => [], isAdminReq: () => false,
    meshClient: null, meshUsers: null, normName: (s) => String(s || "").toLowerCase(), requirePermission: () => true,
  };
  const app = express();
  const records = require("./routes/records")(app, deps);
  deps.registerRecordType = records.registerRecordType;
  require("./routes/record-types")(app, deps);
  const rt = RECORD_TYPE_REGISTRY.find((r) => r.table === "access_credentials");
  const pwIndex = 1 + rt.fields.indexOf(rt.encryptedField);
  return { insert: records.insertRecordRow, rt, inserts, pwOf: (i) => inserts[i][pwIndex] };
}
const row = { anwendung: "Router", benutzer: "admin", passwort: "vom-azubi-gesetzt" };

test("Import ohne doku.secrets-edit: Eintrag entsteht, das Passwort bleibt leer", async () => {
  const w = writers(["doku.write"]);
  await w.insert({}, w.rt, 7, "Kunde", { ...row }, "azubi", "Import via Excel-Vorlage");
  assert.equal(w.inserts.length, 1);
  assert.equal(w.pwOf(0), "", "kein Chiffrat gespeichert");
});

test("Import mit doku.secrets-edit: Passwort wird verschlüsselt gespeichert (bisheriges Verhalten)", async () => {
  const w = writers(["doku.write", "doku.secrets-edit"]);
  await w.insert({}, w.rt, 7, "Kunde", { ...row }, "tech", "Import via Excel-Vorlage");
  assert.ok(w.pwOf(0) && w.pwOf(0) !== row.passwort, "verschlüsselt, nicht leer");
});

test("Kunden-Starter (secretsChecked): prüft selbst, insertRecordRow leert nicht", async () => {
  const w = writers(["doku.write"]);
  await w.insert({}, w.rt, 7, "Kunde", { ...row }, "tech", "Starter", { secretsChecked: true });
  assert.ok(w.pwOf(0));
});
