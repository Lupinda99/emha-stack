// Demo-Tenant für Vorführungen und Tests (Muster lib/authentik/fake.js): ein Graph-Client mit
// derselben Schnittstelle wie createTenantGraph() (getAll/getJson), der statt Microsoft
// deterministische Beispieldaten liefert — je Kunde (Schlüssel = zentrale Kunden-ID) immer
// dieselben Benutzer, Lizenzen und MFA-Stände. Alle Adressen liegen unter *.example, nichts davon
// ist ein echtes Postfach.
//
// Aktiv, wenn der Tenant als Demo angelegt wurde (m365_tenants.demo = 1) oder der Demo-Modus
// eingeschaltet ist (Schalter in Einstellungen → Microsoft 365 oder M365_DEMO=1). Die Oberflächen
// in settings und doku kennzeichnen solche Daten mit dem Wort „Demo".
//
// Etwa zwei Drittel der Demo-Tenants haben Business Premium (mit Entra ID P1: MFA-Bericht und
// letzte Anmeldung verfügbar), der Rest Business Standard — dort antworten die beiden Endpunkte
// wie bei Microsoft mit 403, und der Import zeigt „MFA unbekannt".
"use strict";

const crypto = require("crypto");
const { GraphError } = require("../graph");

const SKU = {
  SPB: { skuId: "cbdc14ab-d96c-4c30-b9f4-6ada7cdc1d46", plans: ["AAD_PREMIUM", "INTUNE_A", "EXCHANGE_S_STANDARD"] },
  O365_BUSINESS_PREMIUM: { skuId: "f245ecc8-75af-4f8e-b61f-27d8114de5f3", plans: ["EXCHANGE_S_STANDARD", "TEAMS1"] },
  O365_BUSINESS_ESSENTIALS: { skuId: "3b555118-da6a-4418-894f-7df1e2096870", plans: ["EXCHANGE_S_STANDARD", "TEAMS1"] },
  EXCHANGESTANDARD: { skuId: "4b9405b0-7788-4568-add1-99614e613b69", plans: ["EXCHANGE_S_STANDARD"] },
  FLOW_FREE: { skuId: "f30db892-07e9-47e9-837c-80727f46fd3d", plans: ["FLOW_P2_VIRAL"] },
};

const FIRST = ["Anna", "Ben", "Clara", "David", "Eva", "Felix", "Greta", "Hannes", "Ida", "Jonas", "Katrin", "Lukas", "Mara", "Niklas", "Olga", "Paul", "Rita", "Stefan", "Tina", "Uwe"];
const LAST = ["Albrecht", "Brandt", "Czerny", "Dietz", "Engel", "Fuchs", "Graf", "Hahn", "Iser", "Jäger", "Kurz", "Lorenz", "Maier", "Nagel", "Ott", "Pohl", "Roth", "Seitz", "Thiel", "Vogt"];
const DEPTS = ["Vertrieb", "Buchhaltung", "Technik", "Verwaltung", "Einkauf", "Geschäftsleitung"];
const METHODS = [["microsoftAuthenticatorPush"], ["microsoftAuthenticatorPush", "softwareOneTimePasscode"], ["mobilePhone"], ["fido2", "microsoftAuthenticatorPush"]];
const ROLE_GA = { id: "role-ga", displayName: "Globaler Administrator", roleTemplateId: "62e90394-69f5-4237-9190-012177145e10" };
const ROLE_UA = { id: "role-ua", displayName: "Benutzeradministrator", roleTemplateId: "fe930be7-5e62-47db-91af-98c3a49a38b1" };
const ROLE_EA = { id: "role-ea", displayName: "Exchange-Administrator", roleTemplateId: "29232cdf-9323-42fd-ade2-1d097af3e4de" };

// Kleiner deterministischer Zufall (mulberry32) aus einem Text.
function rng(seedText) {
  let a = crypto.createHash("sha256").update(String(seedText)).digest().readUInt32LE(0);
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function guidFrom(text) {
  const h = crypto.createHash("sha256").update(String(text)).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

// Deterministische Demo-Tenant-ID je Kunde (als Demo erkennbar nur über die Markierung demo=1).
function demoTenantId(customerKey) {
  return guidFrom(`emha-demo-tenant:${customerKey}`);
}

function slugOf(name) {
  const s = String(name || "kunde")
    .toLowerCase()
    .replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue").replace(/ß/g, "ss")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 30);
  return s || "kunde";
}

function ascii(s) {
  return s.toLowerCase().replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue").replace(/ß/g, "ss");
}

// Der ganze Demo-Tenant als Graph-Rohdaten. `now` für die Anmeldezeiten und Verlängerungsdaten.
function scenario(customerKey, { customerName = "", now = Date.now() } = {}) {
  const r = rng(customerKey);
  const pick = (arr) => arr[Math.floor(r() * arr.length)];
  const premium = r() < 0.67;
  const domain = `${slugOf(customerName || customerKey)}.example`;
  const mainSku = premium ? "SPB" : "O365_BUSINESS_PREMIUM";
  const day = 24 * 60 * 60 * 1000;

  const users = [];
  const regs = [];
  const roleMembers = { [ROLE_GA.id]: [], [ROLE_UA.id]: [], [ROLE_EA.id]: [] };
  const assign = { [mainSku]: 0, O365_BUSINESS_ESSENTIALS: 0, EXCHANGESTANDARD: 0, FLOW_FREE: 0 };
  const add = (u, { sku = null, mfa = null, roles = [], signInDays = null }) => {
    const id = guidFrom(`${customerKey}:${u.userPrincipalName}`);
    const assignedLicenses = sku ? [{ skuId: SKU[sku].skuId, disabledPlans: [] }] : [];
    if (sku) assign[sku] += 1;
    users.push({
      id,
      accountEnabled: true,
      userType: "Member",
      jobTitle: null,
      department: null,
      mail: u.userPrincipalName,
      onPremisesSyncEnabled: null,
      ...u,
      assignedLicenses,
      signInActivity: signInDays == null ? null : { lastSignInDateTime: new Date(now - signInDays * day - Math.floor(r() * 8) * 3600000).toISOString() },
    });
    regs.push({
      id,
      userPrincipalName: u.userPrincipalName,
      isMfaRegistered: !!mfa,
      isMfaCapable: !!mfa,
      methodsRegistered: mfa || [],
    });
    for (const role of roles) roleMembers[role.id].push({ id });
  };

  // Administrator mit MFA, ein zweiter Admin ohne (ein klassischer Befund).
  add({ userPrincipalName: `admin@${domain}`, displayName: "IT-Administration" }, { sku: null, mfa: ["microsoftAuthenticatorPush", "fido2"], roles: [ROLE_GA], signInDays: 3 });
  const count = 8 + Math.floor(r() * 12);
  const used = new Set();
  for (let i = 0; i < count; i += 1) {
    let first;
    let last;
    do {
      first = pick(FIRST);
      last = pick(LAST);
    } while (used.has(first + last));
    used.add(first + last);
    const upn = `${ascii(first)}.${ascii(last)}@${domain}`;
    const roll = r();
    const mfa = roll < 0.72 ? pick(METHODS) : null;
    const sku = r() < 0.15 ? "O365_BUSINESS_ESSENTIALS" : mainSku;
    add(
      { userPrincipalName: upn, displayName: `${first} ${last}`, jobTitle: r() < 0.5 ? "Sachbearbeitung" : null, department: pick(DEPTS), onPremisesSyncEnabled: r() < 0.3 ? true : null },
      { sku, mfa, roles: i === 0 ? [ROLE_UA, ROLE_EA] : [], signInDays: r() < 0.9 ? Math.floor(r() * 20) : 70 + Math.floor(r() * 60) }
    );
  }
  // Ausgeschieden, aber noch lizenziert (Befund „deaktiviert, aber lizenziert").
  add({ userPrincipalName: `ehemalig.mitarbeiter@${domain}`, displayName: "Ehemaliger Mitarbeiter", accountEnabled: false, department: "Vertrieb" }, { sku: mainSku, mfa: null, signInDays: 95 });
  // Freigegebenes Postfach und Besprechungsraum: deaktiviert, ohne Lizenz (üblich in M365).
  add({ userPrincipalName: `info@${domain}`, displayName: "Info (freigegebenes Postfach)", accountEnabled: false }, { sku: null, mfa: null, signInDays: null });
  add({ userPrincipalName: `besprechung@${domain}`, displayName: "Besprechungsraum", accountEnabled: false }, { sku: "EXCHANGESTANDARD", mfa: null, signInDays: null });
  // Zwei Gäste.
  add({ userPrincipalName: `steuerberater_kanzlei.example#EXT#@${domain}`, displayName: "Kanzlei (Gast)", userType: "Guest", mail: "steuerberater@kanzlei.example" }, { sku: null, mfa: null, signInDays: 40 });
  add({ userPrincipalName: `support_dienstleister.example#EXT#@${domain}`, displayName: "Dienstleister Support (Gast)", userType: "Guest", mail: "support@dienstleister.example" }, { sku: "FLOW_FREE", mfa: ["mobilePhone"], signInDays: 12 });

  const buy = (sku, extra) => ({
    skuId: SKU[sku].skuId,
    skuPartNumber: sku,
    capabilityStatus: "Enabled",
    consumedUnits: assign[sku],
    prepaidUnits: { enabled: sku === "FLOW_FREE" ? 10000 : assign[sku] + extra, suspended: 0, warning: 0, lockedOut: 0 },
    servicePlans: SKU[sku].plans.map((p) => ({ servicePlanName: p, provisioningStatus: "Success" })),
  });
  const subscribedSkus = [buy(mainSku, 1 + Math.floor(r() * 3))];
  if (assign.O365_BUSINESS_ESSENTIALS) subscribedSkus.push(buy("O365_BUSINESS_ESSENTIALS", 0));
  subscribedSkus.push(buy("EXCHANGESTANDARD", 0), buy("FLOW_FREE", 0));

  const subscriptions = subscribedSkus
    .filter((s) => s.skuPartNumber !== "FLOW_FREE")
    .map((s, i) => ({
      id: guidFrom(`${customerKey}:sub:${s.skuPartNumber}`),
      skuId: s.skuId,
      skuPartNumber: s.skuPartNumber,
      status: "Enabled",
      totalLicenses: s.prepaidUnits.enabled,
      isTrial: false,
      nextLifecycleDateTime: new Date(now + (i === 0 ? 20 + Math.floor(r() * 50) : 120 + Math.floor(r() * 200)) * day).toISOString(),
    }));

  const orgName = customerName || `Demo-Kunde ${String(customerKey).slice(0, 6)}`;
  return {
    premium,
    organization: [{ id: demoTenantId(customerKey), displayName: `${orgName} (Demo)`, verifiedDomains: [{ name: domain, isDefault: true, isInitial: false }, { name: `${slugOf(orgName)}demo.onmicrosoft.com`, isDefault: false, isInitial: true }] }],
    users,
    regs,
    subscribedSkus,
    subscriptions,
    roles: [ROLE_GA, ROLE_UA, ROLE_EA],
    roleMembers,
  };
}

function p1Missing(what) {
  return new GraphError(`${what}: Tenant does not have a SKU required for this feature (Entra ID P1).`, 403, "Authentication_RequestFromNonPremiumTenantOrB2CTenant");
}

// Client mit derselben Schnittstelle wie createTenantGraph(). customerKey = zentrale Kunden-ID.
function createFakeTenantGraph(customerKey, opts = {}) {
  const data = scenario(customerKey, opts);
  async function getAll(path, what) {
    const p = String(path);
    if (p.startsWith("/organization")) return data.organization;
    if (p.startsWith("/users")) {
      if (/signInActivity/.test(p) && !data.premium) throw p1Missing(what || "Benutzer lesen");
      return data.users.map((u) => (/signInActivity/.test(p) ? u : { ...u, signInActivity: undefined }));
    }
    if (p.startsWith("/subscribedSkus")) return data.subscribedSkus;
    if (p.startsWith("/directory/subscriptions")) return data.subscriptions;
    if (p.startsWith("/reports/authenticationMethods/userRegistrationDetails")) {
      if (!data.premium) throw p1Missing(what || "MFA-Registrierung lesen");
      return data.regs;
    }
    const m = /^\/directoryRoles\/([^/?]+)\/members/.exec(p);
    if (m) return data.roleMembers[decodeURIComponent(m[1])] || [];
    if (p.startsWith("/directoryRoles")) return data.roles;
    throw new GraphError(`${what || p}: in der Demo nicht nachgebildet`, 404, "NotFound");
  }
  return {
    demo: true,
    getAll,
    async getJson(path, what) {
      return { value: await getAll(path, what) };
    },
    async token() {
      return { accessToken: "demo", expiresAt: Date.now() + 3600000, roles: ["User.Read.All", "Directory.Read.All", "Organization.Read.All", "AuditLog.Read.All"] };
    },
  };
}

module.exports = { createFakeTenantGraph, scenario, demoTenantId, slugOf };
