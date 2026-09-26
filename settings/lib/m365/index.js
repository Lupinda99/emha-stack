// Einstieg für den M365-Import in settings: den passenden Graph-Client je Tenant wählen (echt über
// die App-Registrierung, Demo über lib/m365/fake.js), die Verbindung prüfen und den normalisierten
// Schnappschuss bauen. Die HTTP-Routen stehen in routes/m365.js.
"use strict";

const store = require("./store");
const { createTenantGraph } = require("../graph");
const { createFakeTenantGraph } = require("./fake");
const { buildSnapshot } = require("./snapshot");

function fail(status, code, message) {
  return Object.assign(new Error(message), { status, code });
}

// Demo-Daten NUR für Tenants, die als Demo angelegt wurden (Sicherheitsreview 2026-09-26): der
// Demo-Modus entscheidet allein, was „Verbinden“ anlegt — ein echter Tenant liefert immer echte
// Daten, sonst überschriebe doku echte Konten mit der Attrappe und markierte sie als entfernt.
function usesDemo(tenant) {
  return !!(tenant && tenant.demo);
}

function clientFor(db, tenant, { deps = {} } = {}) {
  if (!tenant || !tenant.tenantId) throw fail(409, "kein-tenant", "Für diesen Kunden ist noch kein Tenant verbunden.");
  if (usesDemo(tenant)) return createFakeTenantGraph(tenant.customerCentralId, { customerName: tenant.customerName });
  const cred = store.credentials(db);
  if (!cred) throw fail(409, "nicht-eingerichtet", "Die App-Registrierung ist nicht vollständig eingerichtet (Client-ID und Clientschlüssel bzw. Zertifikat).");
  return createTenantGraph({ tenantId: tenant.tenantId, ...cred }, deps);
}

// Welche Anwendungsberechtigungen trägt das Token? Directory.Read.All deckt User/Organization mit ab.
function missingRoles(roles) {
  const has = (r) => roles.includes(r);
  const missing = [];
  if (!has("User.Read.All") && !has("Directory.Read.All")) missing.push("User.Read.All");
  if (!has("Organization.Read.All") && !has("Directory.Read.All")) missing.push("Organization.Read.All");
  if (!has("Directory.Read.All")) missing.push("Directory.Read.All");
  return missing;
}

// Verbindung prüfen: Token holen (beweist die Zustimmung im Kunden-Tenant), Berechtigungen
// auswerten, Organisation lesen. Liefert { ok, tenantName, primaryDomain, missing, hints, error }.
async function checkTenant(db, tenant, opts = {}) {
  let client;
  try {
    client = clientFor(db, tenant, opts);
    const t = await client.token({ fresh: true });
    const roles = Array.isArray(t.roles) ? t.roles : [];
    const missing = missingRoles(roles);
    const hints = [];
    if (!roles.includes("AuditLog.Read.All")) hints.push("AuditLog.Read.All fehlt: letzte Anmeldung und MFA-Status bleiben „unbekannt“.");
    const org = (await client.getAll("/organization?$select=id,displayName,verifiedDomains", "Organisation lesen"))[0] || {};
    const domains = Array.isArray(org.verifiedDomains) ? org.verifiedDomains : [];
    const primary = domains.find((d) => d && d.isDefault) || domains.find((d) => d && d.isInitial) || {};
    if (missing.length) {
      return { ok: false, tenantName: org.displayName || "", primaryDomain: primary.name || "", missing, hints, error: `Anwendungsberechtigung fehlt: ${missing.join(", ")} (Zustimmung erneut erteilen)` };
    }
    return { ok: true, tenantName: org.displayName || "", primaryDomain: primary.name || "", missing, hints, demo: !!client.demo };
  } catch (err) {
    return { ok: false, missing: [], hints: [], error: err.message, code: err.code || null, status: err.status || null };
  }
}

async function snapshotFor(db, tenant, opts = {}) {
  const client = clientFor(db, tenant, opts);
  const snap = await buildSnapshot(client, { tenantId: tenant.tenantId, now: opts.now });
  return { ...snap, demo: !!client.demo };
}

module.exports = { store, clientFor, checkTenant, snapshotFor, usesDemo, missingRoles };
