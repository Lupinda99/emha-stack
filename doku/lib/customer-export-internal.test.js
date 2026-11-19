// Export-Paket der Kundenakte (Paket P13 on-offboarding): doku liefert über
// GET /api/internal/export?customer= dieselben PDFs wie „Alles exportieren" (IT-Dokumentation +
// Schrank-PDFs), aber IMMER ohne Passwörter — das breite Fan-out-Geheimnis darf nie Klartext-
// Zugangsdaten öffnen. Läuft ohne node_modules und ohne Datenbank (gefälschter Pool).
"use strict";
require("@emha/stack-core/service-auth-testkit").install("doku"); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test } = require("node:test");
const assert = require("node:assert/strict");

const KIT = require("@emha/stack-core/customer-export-kit");
const { customerExportHandler, noSecretsRequest } = require("./customer-export-internal");
const permissions = require("../permissions");

const A = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa";

function fakePool() {
  return {
    async query(sql, params) {
      if (/FROM customers/.test(sql)) return { rows: params[0] === A ? [{ id: 7, name: "Doku A GmbH" }] : [] };
      if (/FROM racks/.test(sql)) {
        assert.deepEqual(params, [7], "Schränke nur des lokalen Kunden");
        return { rows: [{ id: 1, name: "Keller/Serverraum" }, { id: 2, name: "Büro" }] };
      }
      throw new Error(`unerwartet: ${sql}`);
    },
  };
}

function call(handler, headers, query) {
  return new Promise((resolve) => {
    const res = {
      statusCode: 200, headers: {},
      status(c) { this.statusCode = c; return this; },
      set(k, v) { this.headers[k] = v; return this; },
      end() { resolve({ status: this.statusCode }); },
      json(b) { resolve({ status: this.statusCode, body: b }); },
    };
    const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
    handler({ header: (n) => lower[n.toLowerCase()], get: (n) => lower[n.toLowerCase()], query }, res);
  });
}

test("synthetische Anfrage hat kein Passwortrecht (doku-Rechte fail-closed)", () => {
  const req = noSecretsRequest();
  const groups = String(req.header("X-Authentik-Groups") || "").split("|").filter(Boolean);
  assert.deepEqual(groups, []);
  assert.equal(req.rolePerms.source, "gesperrt");
  // Dieselbe Rechnung wie getPermissions() in server.js für source "gesperrt" ohne admins.
  const set = permissions.restrictByStandardRole(permissions.permissionsFor(groups), []);
  assert.equal(set.has("doku.secrets"), false);
  assert.equal(set.has("doku.export"), false);
});

test("Export: IT-Doku + Schränke als PDF, Audit, nur mit Geheimnis und nur für customers", async () => {
  const seen = [];
  const audits = [];
  const handler = customerExportHandler({
    getPool: () => fakePool(),
    secret: "fanout",
    version: "9",
    buildItDokuPdf: async (req, id, name) => {
      seen.push({ id, name, secretsHeader: req.header("X-Authentik-Groups") });
      return Buffer.from("%PDF-doku");
    },
    getRackFullData: async (id) => (id === 2 ? null : { id }),
    buildRackPdf: async () => Buffer.from("%PDF-rack"),
    logAudit: async (pool, entry) => audits.push(entry),
  });
  assert.equal((await call(handler, { "X-Internal-Auth": "falsch", "X-Origin-App": "customers" }, { customer: A })).status, 404);
  assert.equal((await call(handler, require("@emha/stack-core/service-auth-testkit").headers("status", "doku"), { customer: A })).status, 404, "fremder Absender wie ein unbekannter Pfad");
  const r = await call(handler, require("@emha/stack-core/service-auth-testkit").headers("customers", "doku"), { customer: A });
  assert.equal(r.status, 200);
  const parsed = KIT.parseEnvelope(r.body, { app: "doku", customer: A });
  assert.equal(parsed.error, undefined);
  assert.deepEqual(parsed.value.files.map((f) => f.path).sort(), ["IT-Dokumentation.pdf", "Schrank - Keller_Serverraum.pdf"]);
  assert.deepEqual(seen, [{ id: 7, name: "Doku A GmbH", secretsHeader: "" }]);
  assert.ok(r.body.notes.some((n) => /ohne Passwörter/.test(n)));
  assert.equal(audits.length, 1);
  assert.match(audits[0].detail, /ohne Passwörter/);
  assert.equal(audits[0].customerId, 7);
});

test("unbekannter Kunde → found=false; PDF-Fehler → übersprungen statt 500", async () => {
  const handler = customerExportHandler({
    getPool: () => fakePool(),
    secret: "fanout",
    buildItDokuPdf: async () => { throw new Error("Schrift fehlt"); },
    getRackFullData: async () => ({}),
    buildRackPdf: async () => { throw new Error("kaputt"); },
    logAudit: async () => {},
  });
  const none = await call(handler, require("@emha/stack-core/service-auth-testkit").headers("customers", "doku"), { customer: "cccccccc-3333-4333-8333-cccccccccccc" });
  assert.equal(none.status, 200);
  assert.equal(none.body.found, false);
  const r = await call(handler, require("@emha/stack-core/service-auth-testkit").headers("customers", "doku"), { customer: A });
  assert.equal(r.status, 200);
  assert.equal(r.body.files.length, 0);
  assert.equal(r.body.skipped.length, 3);
});
