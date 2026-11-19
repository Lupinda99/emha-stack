// Zentrales Protokoll (P12): GET /api/internal/audit-export liefert das Portal-Prüfprotokoll an
// settings — eigenes Geheimnis PORTAL_AUDIT_SECRET (kennen nur portal und settings), vor dem
// INTERNAL_SECRET-Gate, Allowlist nur settings, nie die Kontaktkennung.
"use strict";
require("@emha/stack-core/service-auth-testkit").install("portal", { off: ["doku", "go", "labels", "lookup", "pass", "profile", "sites", "speak"] }); // Dienst-Schlüssel statt alter Dienst-Geheimnisse (vf-w3b-auth)
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.PORTAL_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "portal-auditexport-"));
process.env.INTERNAL_SECRET = "test";
require("@emha/stack-core/service-auth-testkit").install("portal");
process.env.PUBLIC_BASE_URL = "https://portal.example.test";

const { getDb } = require("../lib/db");
const audit = require("../lib/audit");
const L = require("@emha/stack-core/audit-export");

let server;
let base;
const SETTINGS = require("@emha/stack-core/service-auth-testkit").headers("settings", "portal"); // Dienst-Token (vf-w3b-auth)
async function get(p, headers = SETTINGS) {
  const res = await fetch(base + p, { headers });
  return { status: res.status, data: await res.json().catch(() => null) };
}

before(async () => {
  const { createApp } = require("../server");
  const db = getDb();
  audit.record(db, { contactId: "kontakt-geheim-1", customerId: "kunde-zentral-2", kind: "login", ip: "203.0.113.9", detail: "link" }, 1000);
  audit.record(db, { contactId: "kontakt-geheim-1", kind: "admin_revoke" }, 2000);
  server = createApp().listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server && server.close());

test("nur mit PORTAL_AUDIT_SECRET (sonst 404, auch nicht mit dem App- oder Admin-Geheimnis), nur settings", async () => {
  for (const secret of ["test", "portal-admin-secret", "portal-api-secret", "falsch"]) {
    assert.equal((await get("/api/internal/audit-export", { "X-Internal-Auth": secret, "X-Stack-Caller": "settings" })).status, 404, secret);
  }
  assert.equal((await get("/api/internal/audit-export", require("@emha/stack-core/service-auth-testkit").headers("customers", "portal"))).status, 404, "fremder Absender scheitert an der Sperre (immer 404)");
});

test("Normalform ohne Kontaktkennung, Netz als Präfix, Cursor", async () => {
  const r = await get("/api/internal/audit-export");
  assert.equal(r.status, 200);
  assert.equal(r.data.app, "portal");
  const [login, revoke] = r.data.entries;
  assert.equal(login.action, "portal.login");
  assert.equal(login.customerCentralId, "kunde-zentral-2");
  assert.deepEqual(login.detail, { art: "login", netz: "203.0.113.0/24", weg: "link" });
  assert.equal(revoke.actorRaw, "administrator (kundenstamm)");
  assert.ok(!JSON.stringify(r.data).includes("kontakt-geheim-1"));
  assert.deepEqual(L.decodeCursor(r.data.cursor), { audit: 2 });
});
