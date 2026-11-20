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
  return { app, deps, insertRecordRow: records.insertRecordRow, RECORD_TYPE_REGISTRY, rt };
}

// Alle Abhängigkeiten von lib/starter-commit.js aus den echten Modulen (records, record-types,
// network, import-scan, rack-routes) — dieselben Funktionen, die server.js hineinreicht.
function loadStarterDeps(pool) {
  const { app, deps, insertRecordRow, RECORD_TYPE_REGISTRY } = loadRecordWriters(pool);
  const network = require("../routes/network")(app, {
    ...deps,
    auditSecretReveal: () => {},
    locationInfo: async (id) => (await pool.query(
      `SELECT l.id, l.name, l.customer_id, c.name AS customer_name FROM locations l JOIN customers c ON c.id = l.customer_id WHERE l.id = $1`, [id])).rows[0] || null,
  });
  const importScan = require("../routes/import-scan")(app, {
    ...deps,
    insertRecordRow,
    hasPermission: () => true,
    ipInDhcpRange: network.ipInDhcpRange,
    isLikelyUserDevice: network.isLikelyUserDevice,
    parseDhcpRange: network.parseDhcpRange,
    pickImportLocation: async () => null,
    resolveLocationId: async () => null,
    uploadScan: { single: () => (_req, _res, next) => next() },
  });
  const racks = require("../rack-routes")(app, {
    pool,
    logAudit: deps.logAudit,
    currentUser: () => "tester",
    isAdminReq: () => true,
    viaAssistant: (_req, detail) => detail,
    safeUrl: deps.safeUrl,
    parseVlanList: (v) => String(v || ""),
    publicBaseUrl: () => "https://doku.test",
    deleteAttachmentsFor: async () => {},
    resolveLocationId: async () => null,
    DEVICE_TYPES: ["switch", "patchpanel", "firewall", "router", "server", "ups", "other"],
  });
  return {
    insertRecordRow,
    RECORD_TYPE_REGISTRY,
    insertWlan: network.insertWlan,
    upsertNetworkOverviewPartial: importScan.upsertNetworkOverviewPartial,
    rackOverlaps: racks.overlaps,
    createRackPorts: racks.createPorts,
    logAudit: deps.logAudit,
  };
}

module.exports = { loadRecordWriters, loadStarterDeps };
