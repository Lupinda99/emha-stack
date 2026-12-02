"use strict";
require("@emha/stack-core/service-auth-testkit").install("settings"); // Dienst-Schlüssel (vf-w3b-auth)
// M365-Import in settings: Graph je Tenant (Paging, Drosselung, Zertifikat), Schnappschuss aus der
// Demo-Attrappe, App-Registrierung (verschlüsselt), Consent-Ablauf und interne API.
const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const H = require("./helper");
const FX = require("./m365-fixtures");

H.setup("settings-m365-");
const { createApp } = require("../server");
const { getDb, kvGet } = require("../lib/db");
const { createTenantGraph, clearTokenCache, certificateInfo, clientAssertion } = require("../lib/graph");
const { buildSnapshot } = require("../lib/m365/snapshot");
const { createFakeTenantGraph, scenario, demoTenantId } = require("../lib/m365/fake");
const store = require("../lib/m365/store");
const secrets = require("../lib/secrets");

const TENANT = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const CLIENT = "11111111-2222-3333-4444-555555555555";
const SYNC = "m365-sync-test";

function jwt(roles) {
  const b = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${b({ alg: "none" })}.${b({ roles })}.sig`;
}
const json = (status, data, headers = {}) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", ...headers } });

// Attrappe für login.microsoftonline.com + graph.microsoft.com (Kunden-Tenant).
function fakeMs({ roles = ["User.Read.All", "Directory.Read.All", "Organization.Read.All", "AuditLog.Read.All"], tokenStatus = 200, routes = {} } = {}) {
  const calls = [];
  const fetch = async (url, opts = {}) => {
    calls.push({ url, opts });
    if (url.startsWith("https://login.microsoftonline.com/")) {
      if (tokenStatus !== 200) return json(tokenStatus, { error: "invalid_client", error_description: "AADSTS700016: Application not found in the directory.\r\nTrace ID: x" });
      return json(200, { access_token: jwt(roles), expires_in: 3599 });
    }
    for (const [prefix, handler] of Object.entries(routes)) if (url.includes(prefix)) return handler(url, calls);
    if (url.includes("/organization")) return json(200, { value: [{ id: TENANT, displayName: "Muster GmbH", verifiedDomains: [{ name: "muster.example", isDefault: true }] }] });
    return json(404, { error: { code: "NotFound", message: "?" } });
  };
  return { fetch, calls };
}

beforeEach(() => clearTokenCache());

// --- lib/graph.js -------------------------------------------------------------------------------
test("createTenantGraph: folgt nextLink, wartet bei 429 nach Retry-After, erneuert Token bei 401", async () => {
  const waits = [];
  let n = 0;
  const ms = fakeMs({
    routes: {
      "/users?": (url) => {
        n += 1;
        if (n === 1) return json(429, { error: { code: "TooManyRequests", message: "slow down" } }, { "retry-after": "7" });
        if (n === 2) return json(401, { error: { code: "InvalidAuthenticationToken", message: "expired" } });
        return json(200, { value: [{ id: "u1" }], "@odata.nextLink": "https://graph.microsoft.com/v1.0/users?$skiptoken=abc" });
      },
      "/users?$skiptoken=abc": () => json(200, { value: [{ id: "u2" }] }),
    },
  });
  // Die Reihenfolge der Routen entscheidet: skiptoken zuerst prüfen.
  const routesOrdered = { fetch: async (url, o) => (url.includes("skiptoken") ? json(200, { value: [{ id: "u2" }] }) : ms.fetch(url, o)) };
  const g = createTenantGraph({ tenantId: TENANT, clientId: CLIENT, clientSecret: "geheim-123" }, { fetch: routesOrdered.fetch, sleep: async (w) => waits.push(w) });
  const all = await g.getAll("/users?$top=999");
  assert.deepEqual(all.map((u) => u.id), ["u1", "u2"]);
  assert.deepEqual(waits, [7000]);
  const tokens = ms.calls.filter((c) => c.url.startsWith("https://login.")).length;
  assert.equal(tokens, 2, "einmal normal, einmal frisch nach 401");
});

test("createTenantGraph: fremder nextLink wird nicht verfolgt, Fehler mit Klartext", async () => {
  const ms = fakeMs({ routes: { "/users": () => json(200, { value: [{ id: "u1" }], "@odata.nextLink": "https://evil.example/steal" }) } });
  const g = createTenantGraph({ tenantId: TENANT, clientId: CLIENT, clientSecret: "geheim-123" }, { fetch: ms.fetch });
  assert.equal((await g.getAll("/users")).length, 1);
  assert.ok(!ms.calls.some((c) => c.url.includes("evil.example")));
  const bad = fakeMs({ tokenStatus: 400 });
  await assert.rejects(createTenantGraph({ tenantId: TENANT, clientId: CLIENT, clientSecret: "x-geheim-1" }, { fetch: bad.fetch }).getAll("/users"), /AADSTS700016/);
});

test("Zertifikat: Fingerabdruck, Schlüsselprüfung, Client-Assertion ist gültig signiert", async () => {
  const info = certificateInfo(FX.CERT, FX.KEY);
  assert.match(info.thumbprint, /^[A-Za-z0-9_-]{27}$/);
  assert.throws(() => certificateInfo(FX.CERT, FX.OTHER_KEY), /passt nicht/);
  assert.throws(() => certificateInfo("kein pem", FX.KEY), /Zertifikat/);
  const a = clientAssertion({ tenantId: TENANT, clientId: CLIENT, privateKeyPem: FX.KEY, thumbprint: info.thumbprint }, 1_700_000_000_000);
  const [h, b, s] = a.split(".");
  const head = JSON.parse(Buffer.from(h, "base64url"));
  const body = JSON.parse(Buffer.from(b, "base64url"));
  assert.equal(head.x5t, info.thumbprint);
  assert.equal(body.aud, `https://login.microsoftonline.com/${TENANT}/oauth2/v2.0/token`);
  assert.equal(body.iss, CLIENT);
  const ok = crypto.verify("RSA-SHA256", Buffer.from(`${h}.${b}`), new crypto.X509Certificate(FX.CERT).publicKey, Buffer.from(s, "base64url"));
  assert.ok(ok);
  // Token-Anfrage mit Zertifikat schickt client_assertion statt client_secret.
  const ms = fakeMs();
  await createTenantGraph({ tenantId: TENANT, clientId: CLIENT, certificate: { privateKeyPem: FX.KEY, thumbprint: info.thumbprint } }, { fetch: ms.fetch }).token();
  const form = new URLSearchParams(ms.calls[0].opts.body);
  assert.ok(form.get("client_assertion"));
  assert.equal(form.get("client_secret"), null);
});

// --- Schnappschuss --------------------------------------------------------------------------------
function premiumKey(want) {
  for (let i = 0; i < 200; i += 1) if (scenario(`kunde-${i}`).premium === want) return `kunde-${i}`;
  throw new Error("kein Szenario");
}

test("Schnappschuss (Demo mit Entra ID P1): MFA, Rollen, Lizenzen, Verlängerung", async () => {
  const key = premiumKey(true);
  const snap = await buildSnapshot(createFakeTenantGraph(key, { customerName: "Müller & Söhne" }), { tenantId: demoTenantId(key) });
  assert.equal(snap.capabilities.mfaReport, "ok");
  assert.equal(snap.capabilities.signIn, true);
  assert.equal(snap.capabilities.entraP1, true);
  assert.ok(snap.users.length >= 13);
  const admin = snap.users.find((u) => u.upn.startsWith("admin@"));
  assert.equal(admin.mfaState, "registered");
  assert.ok(admin.adminRoles.includes("Globaler Administrator"));
  assert.ok(snap.users.some((u) => u.mfaState === "not_registered"));
  assert.ok(snap.users.some((u) => u.userType === "Guest"));
  assert.ok(snap.users.some((u) => !u.accountEnabled && u.skuIds.length > 0), "deaktiviert, aber lizenziert");
  assert.ok(snap.users.every((u) => /\.example$/.test(u.upn) || /#EXT#/.test(u.upn)), "nur *.example");
  const spb = snap.subscriptions.find((s) => s.skuPartNumber === "SPB");
  assert.equal(spb.friendlyName, "Microsoft 365 Business Premium");
  assert.ok(spb.enabledUnits >= spb.consumedUnits);
  assert.ok(spb.nextLifecycleAt);
  assert.equal(snap.subscriptions.find((s) => s.skuPartNumber === "FLOW_FREE").free, true);
  // Deterministisch: zweimal derselbe Tenant.
  const again = await buildSnapshot(createFakeTenantGraph(key, { customerName: "Müller & Söhne" }), { tenantId: demoTenantId(key) });
  assert.deepEqual(again.users.map((u) => u.upn), snap.users.map((u) => u.upn));
});

test("Schnappschuss ohne Entra ID P1: MFA „unknown“, keine Anmeldezeiten, kein Fehler", async () => {
  const key = premiumKey(false);
  const snap = await buildSnapshot(createFakeTenantGraph(key), { tenantId: demoTenantId(key) });
  assert.equal(snap.capabilities.mfaReport, "nicht-verfuegbar");
  assert.equal(snap.capabilities.signIn, false);
  assert.ok(snap.users.every((u) => u.mfaState === "unknown" && u.lastSignInAt === null));
  assert.deepEqual(snap.warnings, []);
});

// --- App-Registrierung ------------------------------------------------------------------------------
test("validateConfig/saveConfig: Geheimnis verschlüsselt, Client-ID-Wechsel verwirft Geheimnisse", () => {
  const db = getDb();
  store.ensureSchema(db);
  db.prepare("DELETE FROM kv WHERE key = ?").run(store.KV);
  let v = store.validateConfig({ clientId: "nicht-guid", clientSecret: "x" }, store.stored(db));
  assert.ok(v.errors.clientId);
  v = store.validateConfig({ clientId: CLIENT, authMode: "secret" }, store.stored(db));
  assert.ok(v.errors.clientSecret, "ohne Geheimnis nicht speicherbar");
  v = store.validateConfig({ clientId: CLIENT, authMode: "secret", clientSecret: "Sehr~Geheim.123" }, store.stored(db));
  store.saveConfig(db, v.value, "test");
  const raw = JSON.stringify(kvGet(db, store.KV));
  assert.ok(!raw.includes("Sehr~Geheim.123"), "kein Klartext im kv");
  assert.equal(store.credentials(db).clientSecret, "Sehr~Geheim.123");
  assert.ok(secrets.storeNames().includes("m365"));
  const other = "99999999-2222-3333-4444-555555555555";
  v = store.validateConfig({ clientId: other, authMode: "secret" }, store.stored(db));
  assert.ok(v.errors && v.errors.clientSecret, "neue App braucht neues Geheimnis");
  v = store.validateConfig({ clientId: other, authMode: "certificate", certificatePem: FX.CERT, privateKeyPem: FX.KEY }, store.stored(db));
  const changed = store.saveConfig(db, v.value, "test");
  assert.ok(changed.includes("clientSecret (verworfen)"));
  const cfg = store.publicConfig(db, {});
  assert.equal(cfg.clientSecretSet, false);
  assert.equal(cfg.configured, true);
  assert.ok(store.credentials(db).certificate.privateKeyPem.includes("PRIVATE KEY"));
  assert.ok(!JSON.stringify(cfg).includes("PRIVATE KEY"));
});

test("Consent-state: einmalig, befristet, an Browser und Admin gebunden, nur als Hash gespeichert", () => {
  const db = getDb();
  store.ensureSchema(db);
  const B = "b".repeat(43);
  const { state } = store.createConsentState(db, { centralId: "c-1", actor: "a", browser: B, now: 1000, ttlMs: 500 });
  assert.equal(db.prepare("SELECT count(*) AS n FROM m365_consent_states WHERE nonce_hash = ? OR browser_hash = ?").get(state, B).n, 0);
  assert.equal(store.consumeConsentState(db, state, { browser: B, actor: "a", now: 2000 }).error, "state-abgelaufen");
  const s2 = store.createConsentState(db, { centralId: "c-2", actor: "a", browser: B }).state;
  assert.equal(store.consumeConsentState(db, s2, { browser: "x".repeat(43), actor: "a" }).error, "state-fremder-browser");
  assert.equal(store.consumeConsentState(db, s2, { browser: "", actor: "a" }).error, "state-fremder-browser");
  assert.equal(store.consumeConsentState(db, s2, { browser: B, actor: "jemand" }).error, "state-fremder-nutzer");
  assert.equal(store.consumeConsentState(db, s2, { browser: B, actor: "a" }).centralId, "c-2", "fremde Versuche verbrauchen nichts");
  assert.equal(store.consumeConsentState(db, s2, { browser: B, actor: "a" }).error, "state-verbraucht");
  assert.equal(store.consumeConsentState(db, "x").error, "state-ungueltig");
  assert.throws(() => store.createConsentState(db, { centralId: "c-3", actor: "a" }));
});

// --- HTTP --------------------------------------------------------------------------------------------
const CUSTOMERS = [
  { id: "cust-a", name: "Alpha GmbH", number: "K-1" },
  { id: "cust-b", name: "Beta KG", number: "K-2" },
  { id: "cust-x", name: "Gelöscht AG", number: "K-3", deletedAt: 1 },
];
const customersClient = {
  list: async () => ({ status: 200, data: { customers: CUSTOMERS } }),
  get: async (id) => {
    const c = CUSTOMERS.find((x) => x.id === id);
    return c ? { status: 200, data: { customer: c } } : { status: 404, data: { error: "Nicht gefunden" } };
  },
};
const directory = H.fakeDirectory({
  users: {
    "a.schmidt": { username: "a.schmidt", isActive: true, isSuperuser: true },
    "b.keller": { username: "b.keller", isActive: true },
    "c.berg": { username: "c.berg", isActive: true, isSuperuser: true },
  },
});

let server;
let base;
const call = H.caller(() => base);
let ms;
const env = { M365_SYNC_SECRET: SYNC, DOMAIN: "example.test" };
const ADMIN2 = { ...H.ADMIN, "X-Authentik-Username": "c.berg", "X-Authentik-Email": "c.berg@example.test" };

// Link erzeugen wie der Browser: Set-Cookie (Browser-Bindung) mitnehmen.
async function connectLink(id, headers = H.ADMIN) {
  const res = await fetch(`${base}/api/m365/customers/${id}/connect`, { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: "{}" });
  const data = await res.json();
  const setCookie = res.headers.get("set-cookie") || "";
  const cookie = (/m365_consent=([^;]+)/.exec(setCookie) || [])[1] || "";
  return { status: res.status, data, setCookie, cookie, state: data.url ? new URL(data.url).searchParams.get("state") : null };
}
function callback(qs, cookie, headers = H.ADMIN) {
  return fetch(`${base}/m365/callback?${qs}`, { headers: { ...headers, ...(cookie ? { cookie: `m365_consent=${cookie}` } : {}) }, redirect: "manual" });
}

before(async () => {
  ms = fakeMs();
  server = await H.listen(createApp({ directory, customersClient, m365Secret: SYNC, env, m365Deps: { fetch: (...a) => ms.fetch(...a), sleep: async () => {} } }));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server && server.close());
beforeEach(() => {
  const db = getDb();
  store.ensureSchema(db);
  db.prepare("DELETE FROM m365_tenants").run();
  db.prepare("DELETE FROM kv WHERE key = ?").run(store.KV);
  ms = fakeMs();
});

async function configure() {
  const r = await call("PUT", "/api/m365/app", { body: { clientId: CLIENT, authMode: "secret", clientSecret: "Geheim-12345" } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
}

test("Nur Admins: Oberflächen-Routen 403 für Nicht-Admins", async () => {
  for (const [m, url] of [["GET", "/api/m365"], ["PUT", "/api/m365/app"], ["PUT", "/api/m365/demo"], ["POST", "/api/m365/customers/cust-a/connect"], ["DELETE", "/api/m365/customers/cust-a"]]) {
    const r = await call(m, url, { headers: H.USER, body: m === "GET" || m === "DELETE" ? undefined : {} });
    assert.equal(r.status, 403, `${m} ${url}`);
  }
});

test("Interne API nur mit M365_SYNC_SECRET — nicht mit dem breiten internen Geheimnis", async () => {
  const OTHER = require("@emha/stack-core/service-auth-testkit").headers("tickets", "settings"); // ein anderer Dienst (früher: das breite interne Geheimnis)
  assert.equal((await call("GET", "/api/internal/m365/tenants", { headers: OTHER })).status, 403);
  assert.equal((await call("GET", "/api/internal/m365/tenants", { headers: { "X-Internal-Auth": "proxy-test" } })).status, 403);
  assert.equal((await call("GET", "/API/Internal/M365/tenants", { headers: OTHER })).status, 404);
  const ok = await call("GET", "/api/internal/m365/tenants", { headers: require("@emha/stack-core/service-auth-testkit").headers("doku", "settings") });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.data.tenants, []);
  // Das M365-Geheimnis öffnet sonst nichts.
  assert.equal((await call("GET", "/api/internal/mail/status", { headers: { "X-Internal-Auth": SYNC } })).status, 403);
});

test("Demo-Modus: verbinden legt Demo-Tenant an, doku bekommt Schnappschuss", async () => {
  assert.equal((await call("PUT", "/api/m365/demo", { body: { enabled: true } })).status, 200);
  const c = await call("POST", "/api/m365/customers/cust-a/connect", { body: {} });
  assert.equal(c.status, 200, JSON.stringify(c.data));
  assert.equal(c.data.demo, true);
  assert.equal(c.data.tenant.consentState, "granted");
  const view = await call("GET", "/api/m365");
  assert.equal(view.data.customers.length, 2, "gelöschter Kunde fehlt in der Auswahl");
  assert.equal(view.data.tenants[0].demo, true);
  const list = await call("GET", "/api/internal/m365/tenants", { headers: require("@emha/stack-core/service-auth-testkit").headers("doku", "settings") });
  assert.equal(list.data.tenants.length, 1);
  assert.equal(list.data.tenants[0].demo, true);
  const snap = await call("GET", `/api/internal/m365/tenants/${list.data.tenants[0].tenantId}/snapshot`, { headers: require("@emha/stack-core/service-auth-testkit").headers("doku", "settings") });
  assert.equal(snap.status, 200);
  assert.equal(snap.data.customerCentralId, "cust-a");
  assert.equal(snap.data.demo, true);
  assert.ok(snap.data.users.length > 5);
  assert.ok(!ms.calls.length, "kein Aufruf bei Microsoft im Demo-Modus");
  // Gelöschter Kunde lässt sich nicht verbinden.
  assert.equal((await call("POST", "/api/m365/customers/cust-x/connect", { body: {} })).status, 404);
});

test("Consent-Ablauf: Link → Rücksprung → verbunden; Browser/Admin gebunden; state nur einmal", async () => {
  assert.equal((await connectLink("cust-a")).status, 409, "ohne App-Registrierung kein Link");
  await configure();
  const r = await connectLink("cust-a");
  assert.equal(r.status, 200);
  assert.match(r.setCookie, /HttpOnly/);
  assert.match(r.setCookie, /Secure/);
  assert.match(r.setCookie, /SameSite=Lax/);
  assert.match(r.setCookie, /Path=\/m365\/callback/);
  const u = new URL(r.data.url);
  assert.equal(u.origin + u.pathname, "https://login.microsoftonline.com/organizations/v2.0/adminconsent");
  assert.equal(u.searchParams.get("client_id"), CLIENT);
  assert.equal(u.searchParams.get("redirect_uri"), "https://settings.example.test/m365/callback", "fest aus DOMAIN");
  const q = `admin_consent=True&tenant=${TENANT}&state=${r.state}`;
  assert.equal((await call("GET", "/api/m365")).data.tenants[0].tenantId, null, "wartet auf Zustimmung");

  assert.match((await callback(q, r.cookie, H.USER)).headers.get("location"), /#\/m365\/fehler\/kein-admin$/);
  assert.match((await callback(q, "")).headers.get("location"), /fehler\/state-fremder-browser$/, "ohne Cookie");
  assert.match((await callback(q, "z".repeat(43))).headers.get("location"), /fehler\/state-fremder-browser$/, "fremder Browser");
  assert.match((await callback(q, r.cookie, ADMIN2)).headers.get("location"), /fehler\/state-fremder-nutzer$/, "anderer Admin");

  const cb = await callback(q, r.cookie);
  assert.equal(cb.status, 303);
  assert.match(cb.headers.get("location"), /#\/m365\/verbunden\/cust-a$/);
  const t = (await call("GET", "/api/m365")).data.tenants[0];
  assert.equal(t.tenantId, TENANT);
  assert.equal(t.consentState, "granted");
  assert.equal(t.tenantName, "Muster GmbH");
  assert.ok(ms.calls.some((c) => c.url.startsWith(`https://login.microsoftonline.com/${TENANT}/`)), "Token im Kunden-Tenant geholt");
  assert.match((await callback(q, r.cookie)).headers.get("location"), /fehler\/state-verbraucht$/);

  // Derselbe Tenant für einen zweiten Kunden: abgelehnt, nie still umhängen.
  const r2 = await connectLink("cust-b");
  assert.match((await callback(`admin_consent=True&tenant=${TENANT}&state=${r2.state}`, r2.cookie)).headers.get("location"), /fehler\/tenant-vergeben$/);

  // Verbundener Tenant wird nie ersetzt — weder per Rücksprung noch von Hand; erneute Zustimmung
  // für DENSELBEN Tenant geht.
  const OTHER = "cccccccc-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  const r3 = await connectLink("cust-a");
  assert.match((await callback(`admin_consent=True&tenant=${OTHER}&state=${r3.state}`, r3.cookie)).headers.get("location"), /fehler\/tenant-verbunden$/);
  assert.equal((await call("POST", "/api/m365/customers/cust-a/tenant", { body: { tenantId: OTHER } })).status, 409);
  assert.equal((await call("GET", "/api/m365")).data.tenants[0].tenantId, TENANT);
  const r4 = await connectLink("cust-a");
  assert.match((await callback(`admin_consent=True&tenant=${TENANT}&state=${r4.state}`, r4.cookie)).headers.get("location"), /verbunden\/cust-a$/);
  // Erst nach dem Trennen ein anderer Tenant.
  assert.equal((await call("DELETE", "/api/m365/customers/cust-a")).status, 200);
  const r5 = await connectLink("cust-a");
  assert.match((await callback(`admin_consent=True&tenant=${OTHER}&state=${r5.state}`, r5.cookie)).headers.get("location"), /verbunden\/cust-a$/);
});

test("Demo nur für Demo-Tenants: Schalter 409 bei echtem Tenant, echter Tenant liefert echte Daten", async () => {
  await configure();
  const r = await connectLink("cust-a");
  assert.match((await callback(`admin_consent=True&tenant=${TENANT}&state=${r.state}`, r.cookie)).headers.get("location"), /verbunden/);
  const sw = await call("PUT", "/api/m365/demo", { body: { enabled: true } });
  assert.equal(sw.status, 409);
  assert.equal((await call("GET", "/api/m365")).data.config.demo.active, false);
  // Auch wenn der Demo-Modus anderweitig an ist: echter Tenant → Microsoft, nie die Attrappe.
  store.setDemoSwitch(getDb(), true, "test");
  ms = fakeMs({ routes: { "/users": () => json(200, { value: [{ id: "echt-1", userPrincipalName: "echt@muster.example", accountEnabled: true }] }) } });
  clearTokenCache();
  const list = await call("GET", "/api/internal/m365/tenants", { headers: require("@emha/stack-core/service-auth-testkit").headers("doku", "settings") });
  assert.equal(list.data.tenants[0].demo, false);
  const snap = await call("GET", `/api/internal/m365/tenants/${TENANT}/snapshot`, { headers: require("@emha/stack-core/service-auth-testkit").headers("doku", "settings") });
  assert.equal(snap.status, 200);
  assert.equal(snap.data.demo, false);
  assert.deepEqual(snap.data.users.map((u) => u.upn), ["echt@muster.example"]);
  // Demo-Verbinden für einen Kunden mit echtem Tenant ersetzt ihn nicht.
  assert.equal((await call("POST", "/api/m365/customers/cust-a/connect", { body: {} })).status, 409);
});

test("Consent abgelehnt und Token scheitert: Status bleibt „wartet“, Fehler sichtbar", async () => {
  await configure();
  const r = await connectLink("cust-a");
  const denied = await callback(`error=access_denied&error_description=${encodeURIComponent("AADSTS65004: User declined.\r\nTrace ID: 1")}&state=${r.state}`, r.cookie);
  assert.match(denied.headers.get("location"), /fehler\/abgelehnt\/cust-a$/);
  const t = (await call("GET", "/api/m365")).data.tenants[0];
  assert.match(t.lastError, /AADSTS65004/);
  assert.ok(!/Trace ID/.test(t.lastError));

  ms = fakeMs({ tokenStatus: 400 });
  const r2 = await connectLink("cust-a");
  const cb = await callback(`admin_consent=True&tenant=${TENANT}&state=${r2.state}`, r2.cookie);
  assert.match(cb.headers.get("location"), /#\/m365\/pruefen\/cust-a$/);
  const t2 = (await call("GET", "/api/m365")).data.tenants[0];
  assert.equal(t2.consentState, "pending");
  const list = await call("GET", "/api/internal/m365/tenants", { headers: require("@emha/stack-core/service-auth-testkit").headers("doku", "settings") });
  assert.equal(list.data.tenants.length, 0, "nicht bestätigte Tenants gehen nicht an doku");
});

test("Tenant-ID von Hand, fehlende Berechtigung wird benannt, Snapshot-Fehler sichtbar", async () => {
  await configure();
  assert.equal((await call("POST", "/api/m365/customers/cust-a/tenant", { body: { tenantId: "kaputt" } })).status, 400);
  ms = fakeMs({ roles: ["User.Read.All"] });
  let r = await call("POST", "/api/m365/customers/cust-a/tenant", { body: { tenantId: TENANT } });
  assert.equal(r.status, 502);
  assert.match(r.data.check.error, /Directory\.Read\.All/);
  ms = fakeMs();
  clearTokenCache();
  r = await call("POST", "/api/m365/customers/cust-a/check", { body: {} });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.tenant.consentState, "granted");
  // Benutzerliste scheitert → Snapshot 502 mit Klartext, Fehler steht am Tenant.
  ms = fakeMs({ routes: { "/users": () => json(500, { error: { code: "InternalServerError", message: "Kaputt" } }) } });
  clearTokenCache();
  const snap = await call("GET", `/api/internal/m365/tenants/${TENANT}/snapshot`, { headers: require("@emha/stack-core/service-auth-testkit").headers("doku", "settings") });
  assert.equal(snap.status, 502);
  assert.match(snap.data.error, /Kaputt/);
  assert.match((await call("GET", "/api/m365")).data.tenants[0].lastError, /Kaputt/);
  // Abgleich aus → nicht mehr an doku.
  assert.equal((await call("PUT", "/api/m365/customers/cust-a", { body: { enabled: false } })).status, 200);
  assert.equal((await call("GET", `/api/internal/m365/tenants/${TENANT}/snapshot`, { headers: require("@emha/stack-core/service-auth-testkit").headers("doku", "settings") })).status, 404);
  assert.equal((await call("DELETE", "/api/m365/customers/cust-a")).status, 200);
  assert.equal((await call("GET", "/api/m365")).data.tenants.length, 0);
});

test("Protokoll enthält nie das Geheimnis", async () => {
  await configure();
  const a = await call("GET", "/api/audit?action=m365");
  assert.ok(a.data.entries.length >= 1);
  assert.ok(!JSON.stringify(a.data).includes("Geheim-12345"));
});
