// Testhilfe Kunden-Starter: die ECHTEN Schreibfunktionen aus routes/records.js und
// routes/record-types.js (insertRecordRow, Record-Typ-Registry) an einer Wegwerf-Datenbank — ohne
// server.js, das sich nicht laden lässt. Abhängigkeiten, die für das Anlegen keine Rolle spielen,
// sind schlanke Doppel. Liegt unter test/ und damit nicht im Image (.dockerignore).
"use strict";

const express = require("express");
const { maskSecret } = require("../secret-routes");
const { logAudit } = require("../lib/audit-log");

function loadRecordWriters(pool, { audit = logAudit } = {}) {
  const app = express();
  const RECORD_TYPE_REGISTRY = [];
  const deps = {
    RECORD_TYPE_REGISTRY,
    pool,
    logAudit: audit,
    maskSecret,
    currentUser: () => "tester",
    customerNameOf: async (id) => (await pool.query(`SELECT name FROM customers WHERE id = $1`, [id])).rows[0]?.name || "",
    autoLinkGeneralDevice: async (_customerId, body) => body,
    denySecretChange: () => false,
    getPermissions: () => ({ canViewSecrets: true, canWrite: true, isAdmin: true, set: new Set() }),
    registerAttachmentRoutes: () => {},
    safeUrl: (v) => (/^https?:\/\//i.test(String(v || "").trim()) ? String(v).trim() : ""),
    setEntityTags: async () => {},
    tagsForEntities: async () => new Map(),
    tagsForEntity: async () => [],
    isAdminReq: () => true,
    meshClient: null,
    meshUsers: null,
    normName: (s) => String(s || "").toLowerCase(),
    requirePermission: () => true,
  };
  const records = require("../routes/records")(app, deps);
  deps.registerRecordType = records.registerRecordType;
  require("../routes/record-types")(app, deps);
  const rt = (table) => RECORD_TYPE_REGISTRY.find((r) => r.table === table);
  return { insertRecordRow: records.insertRecordRow, RECORD_TYPE_REGISTRY, rt };
}

module.exports = { loadRecordWriters };
