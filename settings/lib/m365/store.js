// Microsoft 365 in settings: die EINE mandantenfähige App-Registrierung des IT-Betriebs (kv
// "m365.app", Geheimnisse über lib/secrets.js) und je zentralem Kunden der verbundene Tenant
// (Tabelle m365_tenants). Kein Kundenpasswort, keine Nutzeranmeldung — die Zustimmung erteilt der
// Global Admin des Kunden einmal über den Admin-Consent-Link, danach holt settings je Tenant ein
// Token per Client-Credentials (lib/graph.js createTenantGraph).
//
//   kv "m365.app" = { app: { clientId, homeTenantId, authMode: "secret"|"certificate",
//                            certificatePem, thumbprint, certNotAfter, certSubject, demo },
//                     secrets: { clientSecretEnc, privateKeyEnc } }
//   AAD der Geheimnisse: "m365.clientSecret", "m365.privateKey" (Ablage "m365", sichtbar in der
//   Inventur und der Umschlüsselung wie der Mail-Konnektor).
//
// Tenant-ID und Anzeigename sind keine Geheimnisse. Der Consent-`state` ist ein zufälliger
// Einmalwert (32 Byte), gespeichert wird nur sein SHA-256 — gebunden an Kunde, Ersteller und Frist.
"use strict";

const crypto = require("crypto");
const secrets = require("../secrets");
const { kvGet, kvSet } = require("../db");
const { certificateInfo } = require("../graph");
const { demoTenantId } = require("./fake");

const KV = "m365.app";
const SECRET_FIELDS = { "m365.clientSecret": ["secrets", "clientSecretEnc"], "m365.privateKey": ["secrets", "privateKeyEnc"] };
secrets.registerStore("m365", secrets.kvSecretStore(KV, SECRET_FIELDS, "Microsoft 365 (App-Registrierung)"));

const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CONSENT_TTL_MS = 72 * 60 * 60 * 1000;
const PERMISSIONS = [
  { name: "User.Read.All", why: "Benutzerkonten lesen" },
  { name: "Directory.Read.All", why: "Administratorrollen und Verlängerungsdaten der Abonnements" },
  { name: "Organization.Read.All", why: "Organisation und gekaufte Lizenzen (subscribedSkus)" },
  { name: "AuditLog.Read.All", why: "Letzte Anmeldung und MFA-Registrierungsbericht (nur mit Entra ID P1)" },
  { name: "Reports.Read.All", why: "Berichte der Authentifizierungsmethoden (je nach Tenant zusätzlich verlangt)" },
];

const SCHEMA = `
CREATE TABLE IF NOT EXISTS m365_tenants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_central_id TEXT NOT NULL UNIQUE,
  customer_name TEXT NOT NULL DEFAULT '',
  tenant_id TEXT UNIQUE,
  tenant_name TEXT NOT NULL DEFAULT '',
  primary_domain TEXT NOT NULL DEFAULT '',
  consent_state TEXT NOT NULL DEFAULT 'pending',
  consent_at INTEGER,
  consent_by TEXT,
  demo INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  last_check_at INTEGER,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS m365_consent_states (
  nonce_hash TEXT PRIMARY KEY,
  customer_central_id TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  browser_hash TEXT NOT NULL DEFAULT ''
);
`;

function ensureSchema(db) {
  db.exec(SCHEMA);
  const cols = db.prepare("PRAGMA table_info(m365_consent_states)").all().map((c) => c.name);
  if (!cols.includes("browser_hash")) db.exec("ALTER TABLE m365_consent_states ADD COLUMN browser_hash TEXT NOT NULL DEFAULT ''");
}

// --- App-Registrierung -------------------------------------------------------------------------
function stored(db) {
  const cfg = kvGet(db, KV, null) || {};
  return { app: { ...(cfg.app || {}) }, secrets: { ...(cfg.secrets || {}) } };
}

function demoFromEnv(env = process.env) {
  return String(env.M365_DEMO || "") === "1";
}

function demoActive(db, env = process.env) {
  return demoFromEnv(env) || stored(db).app.demo === true;
}

function publicConfig(db, env = process.env) {
  const { app, secrets: s } = stored(db);
  const authMode = app.authMode === "certificate" ? "certificate" : "secret";
  const credentialSet = authMode === "certificate" ? !!(s.privateKeyEnc && app.thumbprint) : !!s.clientSecretEnc;
  return {
    clientId: app.clientId || "",
    homeTenantId: app.homeTenantId || "",
    authMode,
    clientSecretSet: !!s.clientSecretEnc,
    privateKeySet: !!s.privateKeyEnc,
    certificate: app.thumbprint ? { thumbprint: app.thumbprint, notAfter: app.certNotAfter || null, subject: app.certSubject || "" } : null,
    configured: !!app.clientId && credentialSet,
    demo: { active: demoActive(db, env), fromEnv: demoFromEnv(env), switch: app.demo === true },
    updatedAt: app.updatedAt || null,
    updatedBy: app.updatedBy || null,
  };
}

// Prüft die Eingabe der Oberfläche. Liefert { value } oder { errors }. Leeres Geheimnis = unverändert.
function validateConfig(body, current) {
  const b = body && typeof body === "object" ? body : {};
  const errors = {};
  const clientId = String(b.clientId || "").trim().toLowerCase();
  const homeTenantId = String(b.homeTenantId || "").trim().toLowerCase();
  const authMode = b.authMode === "certificate" ? "certificate" : b.authMode === "secret" || b.authMode === undefined ? "secret" : null;
  if (!GUID_RE.test(clientId)) errors.clientId = "Anwendungs-ID (Client-ID) ist eine GUID wie 11111111-2222-3333-4444-555555555555.";
  if (homeTenantId && !GUID_RE.test(homeTenantId)) errors.homeTenantId = "Verzeichnis-ID (Tenant-ID) ist eine GUID.";
  if (!authMode) errors.authMode = "Anmeldeart: Clientschlüssel oder Zertifikat.";
  const clientSecret = typeof b.clientSecret === "string" ? b.clientSecret.trim() : "";
  if (clientSecret && (clientSecret.length < 8 || clientSecret.length > 512)) errors.clientSecret = "Der Clientschlüssel ist 8 bis 512 Zeichen lang.";
  const certificatePem = typeof b.certificatePem === "string" ? b.certificatePem.trim() : "";
  const privateKeyPem = typeof b.privateKeyPem === "string" ? b.privateKeyPem.trim() : "";
  let cert = null;
  if (certificatePem || privateKeyPem) {
    if (!certificatePem || !privateKeyPem) {
      errors.certificatePem = "Zertifikat und privaten Schlüssel immer zusammen eintragen.";
    } else if (certificatePem.length > 20000 || privateKeyPem.length > 20000) {
      errors.certificatePem = "Zertifikat oder Schlüssel ist zu lang.";
    } else {
      try {
        cert = certificateInfo(certificatePem, privateKeyPem);
      } catch (err) {
        errors[err.code === "bad_private_key" ? "privateKeyPem" : "certificatePem"] = err.message;
      }
    }
  }
  if (Object.keys(errors).length) return { errors };
  const changedClient = !!current.app.clientId && current.app.clientId !== clientId;
  const willHaveSecret = !!clientSecret || (!changedClient && !!current.secrets.clientSecretEnc && b.clearClientSecret !== true);
  const willHaveCert = !!cert || (!changedClient && !!current.secrets.privateKeyEnc && b.clearCertificate !== true);
  if (authMode === "secret" && !willHaveSecret) return { errors: { clientSecret: "Clientschlüssel fehlt." } };
  if (authMode === "certificate" && !willHaveCert) return { errors: { certificatePem: "Zertifikat und privater Schlüssel fehlen." } };
  return {
    value: {
      clientId, homeTenantId, authMode, clientSecret, cert, certificatePem, privateKeyPem, changedClient,
      clearClientSecret: b.clearClientSecret === true, clearCertificate: b.clearCertificate === true,
    },
  };
}

// Speichert eine geprüfte Konfiguration. Wechselt die Client-ID, fallen beide gespeicherten
// Geheimnisse weg (sie gehören zur alten App) — wie beim Mail-Konnektor beim Serverwechsel.
function saveConfig(db, v, actor) {
  const cur = stored(db);
  const app = { ...cur.app, clientId: v.clientId, homeTenantId: v.homeTenantId, authMode: v.authMode, updatedAt: Date.now(), updatedBy: actor };
  const s = { ...cur.secrets };
  const changed = [];
  if (v.changedClient) {
    for (const k of ["clientSecretEnc", "privateKeyEnc"]) if (s[k]) { delete s[k]; changed.push(k === "clientSecretEnc" ? "clientSecret (verworfen)" : "privateKey (verworfen)"); }
    delete app.certificatePem; delete app.thumbprint; delete app.certNotAfter; delete app.certSubject;
  }
  if (v.clearClientSecret && s.clientSecretEnc) { delete s.clientSecretEnc; changed.push("clientSecret (entfernt)"); }
  if (v.clearCertificate && s.privateKeyEnc) {
    delete s.privateKeyEnc; delete app.certificatePem; delete app.thumbprint; delete app.certNotAfter; delete app.certSubject;
    changed.push("privateKey (entfernt)");
  }
  if (v.clientSecret) { s.clientSecretEnc = secrets.seal(v.clientSecret, "m365.clientSecret"); changed.push("clientSecret"); }
  if (v.cert) {
    s.privateKeyEnc = secrets.seal(v.privateKeyPem, "m365.privateKey");
    app.certificatePem = v.certificatePem;
    app.thumbprint = v.cert.thumbprint;
    app.certNotAfter = v.cert.notAfter;
    app.certSubject = v.cert.subject;
    changed.push("privateKey");
  }
  kvSet(db, KV, { app, secrets: s }, actor);
  return changed;
}

function setDemoSwitch(db, enabled, actor) {
  const cur = stored(db);
  kvSet(db, KV, { app: { ...cur.app, demo: !!enabled }, secrets: cur.secrets }, actor);
}

// Entschlüsselte Zugangsdaten für createTenantGraph oder null (nicht eingerichtet / unlesbar).
function credentials(db) {
  const { app, secrets: s } = stored(db);
  if (!app.clientId) return null;
  try {
    if (app.authMode === "certificate") {
      if (!s.privateKeyEnc || !app.thumbprint) return null;
      return { clientId: app.clientId, certificate: { privateKeyPem: secrets.open(s.privateKeyEnc, "m365.privateKey"), thumbprint: app.thumbprint } };
    }
    if (!s.clientSecretEnc) return null;
    return { clientId: app.clientId, clientSecret: secrets.open(s.clientSecretEnc, "m365.clientSecret") };
  } catch {
    return null;
  }
}

// --- Tenants je Kunde --------------------------------------------------------------------------
function rowOut(r) {
  if (!r) return null;
  return {
    customerCentralId: r.customer_central_id,
    customerName: r.customer_name,
    tenantId: r.tenant_id || null,
    tenantName: r.tenant_name,
    primaryDomain: r.primary_domain,
    consentState: r.consent_state,
    consentAt: r.consent_at,
    consentBy: r.consent_by,
    demo: !!r.demo,
    enabled: !!r.enabled,
    lastCheckAt: r.last_check_at,
    lastError: r.last_error || null,
  };
}

function listTenants(db) {
  return db.prepare("SELECT * FROM m365_tenants ORDER BY lower(customer_name), customer_central_id").all().map(rowOut);
}
function tenantOfCustomer(db, centralId) {
  return rowOut(db.prepare("SELECT * FROM m365_tenants WHERE customer_central_id = ?").get(String(centralId)));
}
function tenantById(db, tenantId) {
  return rowOut(db.prepare("SELECT * FROM m365_tenants WHERE tenant_id = ?").get(String(tenantId).toLowerCase()));
}

// Kunde → Tenant (Zustimmung erteilt oder manuell eingetragen). Wirft code "tenant-vergeben", wenn
// der Tenant schon einem ANDEREN Kunden gehört — nie still umhängen.
function linkTenant(db, { centralId, customerName, tenantId, consentState = "pending", actor, demo = false }) {
  const tid = String(tenantId).toLowerCase();
  const other = db.prepare("SELECT customer_central_id FROM m365_tenants WHERE tenant_id = ? AND customer_central_id <> ?").get(tid, String(centralId));
  if (other) throw Object.assign(new Error("Dieser Tenant ist bereits einem anderen Kunden zugeordnet."), { code: "tenant-vergeben" });
  // Ein verbundener Tenant wird nie ersetzt (Sicherheitsreview 2026-09-26) — weder per Rücksprung
  // noch von Hand. Erst „Verbindung trennen“, dann neu verbinden. Derselbe Tenant erneut (erneute
  // Zustimmung, z. B. nach neuen Berechtigungen) ist erlaubt.
  const mine = db.prepare("SELECT tenant_id FROM m365_tenants WHERE customer_central_id = ?").get(String(centralId));
  if (mine && mine.tenant_id && mine.tenant_id !== tid) {
    throw Object.assign(new Error("Für diesen Kunden ist bereits ein anderer Tenant verbunden. Zuerst die Verbindung trennen."), { code: "tenant-verbunden" });
  }
  const now = Date.now();
  db.prepare(
    `INSERT INTO m365_tenants (customer_central_id, customer_name, tenant_id, consent_state, consent_at, consent_by, demo, enabled, last_error, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, NULL, ?, ?)
     ON CONFLICT(customer_central_id) DO UPDATE SET customer_name = excluded.customer_name, tenant_id = excluded.tenant_id,
       consent_state = excluded.consent_state, consent_at = excluded.consent_at, consent_by = excluded.consent_by,
       demo = excluded.demo, enabled = 1, last_error = NULL, updated_at = excluded.updated_at`
  ).run(String(centralId), String(customerName || ""), tid, consentState, now, actor || null, demo ? 1 : 0, now, now);
  return tenantOfCustomer(db, centralId);
}

// Link erzeugt, Zustimmung steht aus: eine Zeile ohne Tenant, damit die Liste „wartet auf
// Zustimmung" zeigen kann. Eine vorhandene Zeile (schon verbunden) bleibt unverändert.
function markPending(db, { centralId, customerName }) {
  const now = Date.now();
  db.prepare(
    `INSERT INTO m365_tenants (customer_central_id, customer_name, consent_state, created_at, updated_at)
     VALUES (?, ?, 'pending', ?, ?) ON CONFLICT(customer_central_id) DO NOTHING`
  ).run(String(centralId), String(customerName || ""), now, now);
}

function linkDemoTenant(db, { centralId, customerName, actor }) {
  const t = linkTenant(db, { centralId, customerName, tenantId: demoTenantId(centralId), consentState: "granted", actor, demo: true });
  return t;
}

function recordCheck(db, centralId, { ok, error = null, tenantName, primaryDomain, consentState }) {
  const sets = ["last_check_at = ?", "last_error = ?", "updated_at = ?"];
  const args = [Date.now(), ok ? null : String(error || "Unbekannter Fehler").slice(0, 500), Date.now()];
  if (consentState) { sets.push("consent_state = ?"); args.push(consentState); }
  if (tenantName !== undefined && tenantName !== null) { sets.push("tenant_name = ?"); args.push(String(tenantName).slice(0, 200)); }
  if (primaryDomain !== undefined && primaryDomain !== null) { sets.push("primary_domain = ?"); args.push(String(primaryDomain).slice(0, 200)); }
  args.push(String(centralId));
  db.prepare(`UPDATE m365_tenants SET ${sets.join(", ")} WHERE customer_central_id = ?`).run(...args);
}

function setEnabled(db, centralId, enabled) {
  return db.prepare("UPDATE m365_tenants SET enabled = ?, updated_at = ? WHERE customer_central_id = ?").run(enabled ? 1 : 0, Date.now(), String(centralId)).changes > 0;
}

function removeTenant(db, centralId) {
  return db.prepare("DELETE FROM m365_tenants WHERE customer_central_id = ?").run(String(centralId)).changes > 0;
}

// --- Admin-Consent -----------------------------------------------------------------------------
const hash = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");

// `browser`: Zufallswert aus dem Cookie des Browsers, der den Link erzeugt hat. Der Rücksprung muss
// in genau diesem Browser und von genau diesem Admin ankommen (Sicherheitsreview 2026-09-26).
function createConsentState(db, { centralId, actor, browser, now = Date.now(), ttlMs = CONSENT_TTL_MS }) {
  if (!browser) throw new Error("Browser-Bindung fehlt");
  db.prepare("DELETE FROM m365_consent_states WHERE expires_at < ?").run(now - 7 * 24 * 60 * 60 * 1000);
  const nonce = crypto.randomBytes(32).toString("base64url");
  db.prepare("INSERT INTO m365_consent_states (nonce_hash, customer_central_id, created_by, created_at, expires_at, browser_hash) VALUES (?, ?, ?, ?, ?, ?)")
    .run(hash(nonce), String(centralId), String(actor || ""), now, now + ttlMs, hash(browser));
  return { state: nonce, expiresAt: now + ttlMs };
}

// Einmal einlösbar, nur innerhalb der Frist, nur im erzeugenden Browser durch den erzeugenden Admin.
// Liefert { centralId, createdBy } oder { error }. Ein fremder Browser/Nutzer verbraucht den Wert nicht.
function consumeConsentState(db, state, { browser = "", actor = "", now = Date.now() } = {}) {
  if (typeof state !== "string" || !/^[A-Za-z0-9_-]{20,100}$/.test(state)) return { error: "state-ungueltig" };
  const row = db.prepare("SELECT * FROM m365_consent_states WHERE nonce_hash = ?").get(hash(state));
  if (!row) return { error: "state-unbekannt" };
  if (row.used_at) return { error: "state-verbraucht" };
  if (row.expires_at < now) return { error: "state-abgelaufen" };
  const want = Buffer.from(row.browser_hash || "");
  const got = Buffer.from(browser ? hash(browser) : "");
  if (!want.length || want.length !== got.length || !crypto.timingSafeEqual(want, got)) return { error: "state-fremder-browser" };
  if (String(actor || "") !== row.created_by) return { error: "state-fremder-nutzer" };
  const upd = db.prepare("UPDATE m365_consent_states SET used_at = ? WHERE nonce_hash = ? AND used_at IS NULL").run(now, row.nonce_hash);
  if (upd.changes !== 1) return { error: "state-verbraucht" };
  return { centralId: row.customer_central_id, createdBy: row.created_by };
}

function consentUrl({ clientId, redirectUri, state }) {
  const q = new URLSearchParams({ client_id: clientId, scope: "https://graph.microsoft.com/.default", redirect_uri: redirectUri, state });
  return `https://login.microsoftonline.com/organizations/v2.0/adminconsent?${q.toString()}`;
}

module.exports = {
  KV, GUID_RE, PERMISSIONS, CONSENT_TTL_MS, ensureSchema, stored, publicConfig, validateConfig, saveConfig,
  setDemoSwitch, demoActive, demoFromEnv, credentials, listTenants, tenantOfCustomer, tenantById, linkTenant,
  linkDemoTenant, markPending, recordCheck, setEnabled, removeTenant, createConsentState, consumeConsentState, consentUrl,
};
