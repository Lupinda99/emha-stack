// Schnappschuss eines Kunden-Tenants: liest über einen Graph-Client (lib/graph.js
// createTenantGraph oder die Demo-Attrappe lib/m365/fake.js — beide mit getAll/getJson) Benutzer,
// Lizenzen, MFA-Registrierung und Administratorrollen und bringt sie in eine feste, schmale Form.
// Nur diese Form verlässt settings (interne API für doku); Rohdaten werden nicht gespeichert.
//
// Endpunkte (alle nur lesend, Anwendungsberechtigungen):
//   /organization                                         Organization.Read.All
//   /users (+ signInActivity, nur mit Entra ID P1)        User.Read.All, AuditLog.Read.All
//   /subscribedSkus                                       Organization.Read.All
//   /directory/subscriptions (Verlängerungsdatum)         Directory.Read.All
//   /reports/authenticationMethods/userRegistrationDetails  AuditLog.Read.All (Entra ID P1)
//   /directoryRoles + /members                            Directory.Read.All
//
// Fehlt Entra ID P1 (oder die Berechtigung), liefern signInActivity und der Registrierungsbericht
// 403. Das ist kein Fehler des Abgleichs: der MFA-Status heißt dann „unknown" und die Oberfläche
// sagt, warum. Nur wenn die Benutzerliste selbst scheitert, scheitert der Schnappschuss.
"use strict";

const { friendlyName, isFree, P1_PLANS } = require("./skus");

const USER_FIELDS = "id,userPrincipalName,displayName,mail,accountEnabled,userType,jobTitle,department,onPremisesSyncEnabled,assignedLicenses";
const MAX_TEXT = 256;

function text(v, max = MAX_TEXT) {
  return v == null ? "" : String(v).slice(0, max);
}
function isoOrNull(v) {
  const t = Date.parse(v || "");
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}
function int(v) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(0, Math.trunc(n)) : 0;
}
function forbidden(err) {
  return err && (err.status === 403 || err.status === 401 || err.status === 400);
}

async function optional(fn, warn, message) {
  try {
    return { ok: true, value: await fn() };
  } catch (err) {
    warn(`${message}: ${err.message}`);
    return { ok: false, error: err };
  }
}

// client: { getAll(path, what), getJson(path, what) }. tenantId nur zur Kennzeichnung.
async function buildSnapshot(client, { tenantId, now = Date.now() } = {}) {
  const warnings = [];
  const warn = (w) => warnings.push(text(w, 400));

  const orgRes = await optional(() => client.getAll("/organization?$select=id,displayName,verifiedDomains", "Organisation lesen"), warn, "Organisation");
  const org = orgRes.ok ? orgRes.value[0] || {} : {};
  const domains = Array.isArray(org.verifiedDomains) ? org.verifiedDomains : [];
  const primary = domains.find((d) => d && d.isDefault) || domains.find((d) => d && d.isInitial) || {};

  // Benutzer — Pflicht. Erst mit signInActivity (braucht Entra ID P1 + AuditLog.Read.All), bei 403
  // ohne. Der zweite Versuch ist der Normalfall bei Business Standard.
  let rawUsers;
  let signIn = true;
  try {
    rawUsers = await client.getAll(`/users?$select=${USER_FIELDS},signInActivity&$top=999`, "Benutzer lesen");
  } catch (err) {
    if (!forbidden(err)) throw err;
    signIn = false;
    rawUsers = await client.getAll(`/users?$select=${USER_FIELDS}&$top=999`, "Benutzer lesen");
  }

  const skuRes = await optional(() => client.getAll("/subscribedSkus", "Lizenzen lesen"), warn, "Lizenzen");
  const rawSkus = skuRes.ok ? skuRes.value : [];
  const subRes = await optional(() => client.getAll("/directory/subscriptions", "Abonnements lesen"), warn, "Verlängerungsdaten");
  const rawSubs = subRes.ok ? subRes.value : [];

  let mfaReport = "ok";
  const regByUser = new Map();
  try {
    const regs = await client.getAll("/reports/authenticationMethods/userRegistrationDetails", "MFA-Registrierung lesen");
    for (const r of regs) if (r && r.id) regByUser.set(String(r.id), r);
  } catch (err) {
    mfaReport = "nicht-verfuegbar";
    // 401/403 = kein Entra ID P1 oder keine Berechtigung: erwartbar, keine Warnung. Alles andere schon.
    if (err.status !== 401 && err.status !== 403) warn(`MFA-Registrierung: ${err.message}`);
  }

  // Administratorrollen: nur aktivierte Rollen erscheinen in /directoryRoles.
  const rolesByUser = new Map();
  const rolesRes = await optional(() => client.getAll("/directoryRoles?$select=id,displayName,roleTemplateId", "Rollen lesen"), warn, "Administratorrollen");
  if (rolesRes.ok) {
    for (const role of rolesRes.value.slice(0, 100)) {
      const members = await optional(() => client.getAll(`/directoryRoles/${encodeURIComponent(role.id)}/members?$select=id`, "Rollenmitglieder lesen"), warn, `Rolle ${text(role.displayName, 80)}`);
      if (!members.ok) continue;
      for (const m of members.value) {
        if (!m || !m.id) continue;
        const list = rolesByUser.get(String(m.id)) || [];
        list.push(text(role.displayName, 120));
        rolesByUser.set(String(m.id), list);
      }
    }
  }

  // Verlängerung je SKU: das früheste nächste Lebenszyklusdatum aller aktiven Abonnements dieser SKU.
  const lifecycleBySku = new Map();
  for (const s of rawSubs) {
    const at = isoOrNull(s && s.nextLifecycleDateTime);
    if (!at || !s.skuId) continue;
    const status = String(s.status || "").toLowerCase();
    if (status && !["enabled", "warning", "suspended", "lockedout"].includes(status)) continue;
    const prev = lifecycleBySku.get(s.skuId);
    if (!prev || at < prev) lifecycleBySku.set(s.skuId, at);
  }

  let entraP1 = null;
  if (skuRes.ok) {
    entraP1 = rawSkus.some((s) => String(s.capabilityStatus || "").toLowerCase() !== "deleted" && (s.servicePlans || []).some((p) => P1_PLANS.has(p && p.servicePlanName)));
  }

  const subscriptions = rawSkus
    .filter((s) => s && s.skuId)
    .map((s) => {
      const prepaid = s.prepaidUnits || {};
      return {
        skuId: text(s.skuId, 64),
        skuPartNumber: text(s.skuPartNumber, 120),
        friendlyName: text(friendlyName(s.skuPartNumber), 200),
        free: isFree(s.skuPartNumber),
        enabledUnits: int(prepaid.enabled),
        consumedUnits: int(s.consumedUnits),
        suspendedUnits: int(prepaid.suspended),
        warningUnits: int(prepaid.warning),
        capabilityStatus: text(s.capabilityStatus, 40),
        nextLifecycleAt: lifecycleBySku.get(s.skuId) || null,
      };
    });

  const users = rawUsers
    .filter((u) => u && u.id)
    .map((u) => {
      const reg = regByUser.get(String(u.id));
      const roles = rolesByUser.get(String(u.id)) || [];
      let mfaState = "unknown";
      if (mfaReport === "ok" && reg) mfaState = reg.isMfaRegistered ? "registered" : "not_registered";
      return {
        objectId: text(u.id, 64),
        upn: text(u.userPrincipalName),
        displayName: text(u.displayName),
        mail: text(u.mail),
        accountEnabled: u.accountEnabled !== false,
        userType: String(u.userType || "").toLowerCase() === "guest" ? "Guest" : "Member",
        jobTitle: text(u.jobTitle),
        department: text(u.department),
        onPremSynced: u.onPremisesSyncEnabled === true,
        lastSignInAt: signIn && u.signInActivity ? isoOrNull(u.signInActivity.lastSignInDateTime) : null,
        mfaState,
        mfaMethods: reg && Array.isArray(reg.methodsRegistered) ? reg.methodsRegistered.slice(0, 20).map((m) => text(m, 60)) : [],
        isAdmin: roles.length > 0,
        adminRoles: roles.slice(0, 30),
        skuIds: (u.assignedLicenses || []).map((l) => l && l.skuId).filter(Boolean).map((s) => text(s, 64)),
      };
    });

  return {
    tenantId: text(tenantId, 64),
    fetchedAt: new Date(now).toISOString(),
    organization: { displayName: text(org.displayName), primaryDomain: text(primary.name) },
    capabilities: { mfaReport, signIn, entraP1, lifecycleDates: subRes.ok },
    warnings,
    users,
    subscriptions,
  };
}

module.exports = { buildSnapshot };
