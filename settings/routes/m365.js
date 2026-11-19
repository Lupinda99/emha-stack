// Microsoft 365 (mandantenfähige App-Registrierung, Tenant je Kunde) — Routen von settings.
//
// Oberfläche (nur Admins, SETTINGS_PROXY_SECRET + frische Authentik-Auskunft):
//   GET    /api/m365                               Konfiguration, Tenants, Kundenliste
//   PUT    /api/m365/app                           Client-ID, Clientschlüssel oder Zertifikat
//   POST   /api/m365/app/verify                    Token im eigenen Tenant holen (Rechte prüfen)
//   PUT    /api/m365/demo                          Demo-Modus schalten
//   POST   /api/m365/customers/:id/connect         Admin-Consent-Link erzeugen (Demo: sofort verbunden)
//   POST   /api/m365/customers/:id/tenant          Tenant-ID von Hand eintragen (Zustimmung schon erteilt)
//   POST   /api/m365/customers/:id/check           Verbindung prüfen
//   PUT    /api/m365/customers/:id                 Abgleich an/aus
//   DELETE /api/m365/customers/:id                 Verbindung trennen (nur hier; die Zustimmung im
//                                                  Kunden-Tenant entfernt dessen Admin selbst)
//   GET    /m365/callback                          Rücksprung von Microsoft (state = Einmalwert)
// Intern (nur Dienst-Token von doku, lib/internal-callers.js):
//   GET    /api/internal/m365/tenants              verbundene, eingeschaltete Tenants
//   GET    /api/internal/m365/tenants/:tid/snapshot  normalisierter Schnappschuss (lib/m365/snapshot.js)
"use strict";

const m365 = require("../lib/m365");
const { createTenantGraph } = require("../lib/graph");
const secrets = require("../lib/secrets");

const { store } = m365;
const crypto = require("crypto");
const serviceAuth = require("@emha/stack-core/service-auth");

// Browser-Bindung des Admin-Consents: ein Zufallswert im Cookie des Browsers, der den Link erzeugt.
// SameSite=Lax, weil Microsoft per Top-Level-GET zurückspringt; Pfad nur der Rücksprung.
const CONSENT_COOKIE = "m365_consent";
const COOKIE_RE = /^[A-Za-z0-9_-]{43}$/;
function cookieOf(req, name) {
  for (const part of String(req.get("cookie") || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return "";
}

function register(app, { db, requireAdmin, isAdmin, audit, actorOf, customers, deps = {}, env = process.env }) {
  store.ensureSchema(db);

  // Fest aus DOMAIN, nie aus Host-Kopfzeilen der Anfrage (Sicherheitsreview 2026-09-26). Muss exakt
  // so in der App-Registrierung stehen.
  const redirectUriOf = () => `https://settings.${String(env.DOMAIN || "localhost").trim()}/m365/callback`;
  const badRequest = (res, fields) => res.status(400).json({ error: "Bitte die markierten Felder prüfen.", fields });
  const centralIdOk = (id) => typeof id === "string" && id.length > 0 && id.length <= 80 && /^[A-Za-z0-9_-]+$/.test(id);

  async function customerList() {
    const r = await customers.list();
    if (r.status !== 200) return { list: [], error: (r.data && r.data.error) || "Kundenstamm nicht erreichbar." };
    const list = (r.data.customers || [])
      .filter((c) => c && c.id && !c.deletedAt && !c.mergedInto)
      .map((c) => ({ centralId: c.id, name: c.name || "", number: c.number || "", status: c.status || "" }))
      .sort((a, b) => a.name.localeCompare(b.name, "de"));
    return { list, error: null };
  }

  // Kunde muss im Kundenstamm existieren (nicht gelöscht). Liefert { name } oder null.
  async function liveCustomer(centralId) {
    const r = await customers.get(centralId);
    if (r.status !== 200 || !r.data || !r.data.customer) return null;
    const c = r.data.customer;
    if (c.deletedAt || c.mergedInto) return null;
    return { name: c.name || "" };
  }

  function view(req, custs) {
    const byId = new Map((custs.list || []).map((c) => [c.centralId, c]));
    const tenants = store.listTenants(db).map((t) => {
      const c = byId.get(t.customerCentralId);
      return { ...t, customerName: c ? c.name : t.customerName, customerNumber: c ? c.number : "", customerMissing: !c && !custs.error };
    });
    return {
      config: store.publicConfig(db, env),
      redirectUri: redirectUriOf(req),
      permissions: store.PERMISSIONS,
      tenants,
      customers: custs.list,
      customersError: custs.error,
      syncSecretSet: serviceAuth.isReady(env) && serviceAuth.publicKeys(env).has("doku"),
    };
  }

  app.get("/api/m365", requireAdmin, async (req, res) => {
    res.json(view(req, await customerList()));
  });

  app.put("/api/m365/app", requireAdmin, async (req, res) => {
    const current = store.stored(db);
    const v = store.validateConfig(req.body, current);
    if (v.errors) return badRequest(res, v.errors);
    const newSecret = !!(v.value.clientSecret || v.value.cert);
    if (newSecret && !secrets.keyAvailable()) return res.status(503).json({ error: "SETTINGS_ENCRYPTION_KEY fehlt auf dem Server — Geheimnisse können nicht gespeichert werden." });
    const unreadable = ((secrets.selfTest(db).inventory.stores.m365 || {}).unreadableFields || []).length;
    if (newSecret && unreadable) {
      return res.status(409).json({ code: "key-mismatch", error: "Gespeicherte Geheimnisse lassen sich mit dem aktuellen Schlüssel nicht entschlüsseln. Bitte SETTINGS_ENCRYPTION_KEY prüfen — es wurde nichts gespeichert." });
    }
    const before = store.publicConfig(db, env);
    const changed = store.saveConfig(db, v.value, actorOf(req));
    const after = store.publicConfig(db, env);
    audit(req, {
      action: "m365.app.update",
      target: "Microsoft 365: App-Registrierung",
      before: { clientId: before.clientId, homeTenantId: before.homeTenantId, authMode: before.authMode, zertifikat: before.certificate && before.certificate.thumbprint },
      after: { clientId: after.clientId, homeTenantId: after.homeTenantId, authMode: after.authMode, zertifikat: after.certificate && after.certificate.thumbprint, geaenderteGeheimnisse: changed },
    });
    res.json(view(req, await customerList()));
  });

  // Anmeldung im EIGENEN Tenant (Verzeichnis-ID der App-Registrierung): prüft Client-ID und
  // Geheimnis/Zertifikat, ohne einen Kunden zu berühren.
  app.post("/api/m365/app/verify", requireAdmin, async (req, res) => {
    const cfg = store.publicConfig(db, env);
    if (!cfg.homeTenantId) return res.status(400).json({ error: "Für den Test die Verzeichnis-ID (Tenant-ID) deines eigenen Tenants eintragen." });
    const cred = store.credentials(db);
    if (!cred) return res.status(409).json({ error: "Client-ID und Clientschlüssel bzw. Zertifikat sind nicht vollständig gespeichert." });
    let result;
    try {
      const t = await createTenantGraph({ tenantId: cfg.homeTenantId, ...cred }, deps).token({ fresh: true });
      result = { ok: true, detail: "Anmeldung erfolgreich. Die Anwendungsberechtigungen gelten je Kunden-Tenant erst nach dessen Zustimmung.", roles: t.roles || [] };
    } catch (err) {
      result = { ok: false, error: err.message };
    }
    audit(req, { action: "m365.app.verify", target: "Microsoft 365: App-Registrierung", after: { ok: result.ok, fehler: result.error || null } });
    res.status(result.ok ? 200 : 502).json(result);
  });

  app.put("/api/m365/demo", requireAdmin, async (req, res) => {
    const enabled = !!(req.body && req.body.enabled === true);
    // Nie Demo und echte Kunden-Tenants gemischt einschalten (Sicherheitsreview 2026-09-26).
    if (enabled && store.listTenants(db).some((t) => t.tenantId && !t.demo)) {
      return res.status(409).json({ error: "Demo-Modus geht nur, solange kein echter Tenant verbunden ist. Zuerst die echten Verbindungen trennen." });
    }
    store.setDemoSwitch(db, enabled, actorOf(req));
    audit(req, { action: "m365.demo", target: "Microsoft 365: Demo-Modus", after: { eingeschaltet: enabled } });
    res.json(view(req, await customerList()));
  });

  // „Microsoft 365 verbinden": Consent-Link zum Weitergeben an den Global Admin des Kunden (oder
  // selbst öffnen). Im Demo-Modus gibt es keinen Umweg über Microsoft: der Demo-Tenant ist sofort da.
  app.post("/api/m365/customers/:id/connect", requireAdmin, async (req, res) => {
    const centralId = req.params.id;
    if (!centralIdOk(centralId)) return res.status(400).json({ error: "Ungültige Kunden-ID." });
    const customer = await liveCustomer(centralId);
    if (!customer) return res.status(404).json({ error: "Kunde nicht gefunden (oder im Papierkorb)." });
    if (store.demoActive(db, env)) {
      let tenant;
      try {
        tenant = store.linkDemoTenant(db, { centralId, customerName: customer.name, actor: actorOf(req) });
      } catch (err) {
        return res.status(409).json({ error: err.message });
      }
      const check = await m365.checkTenant(db, tenant, { deps, env });
      store.recordCheck(db, centralId, { ok: check.ok, error: check.error, tenantName: check.tenantName, primaryDomain: check.primaryDomain });
      audit(req, { action: "m365.connect.demo", target: customer.name, after: { tenant: tenant.tenantId, demo: true } });
      return res.json({ demo: true, tenant: store.tenantOfCustomer(db, centralId) });
    }
    const cfg = store.publicConfig(db, env);
    if (!cfg.configured) return res.status(409).json({ error: "Zuerst die App-Registrierung eintragen (Client-ID und Clientschlüssel oder Zertifikat)." });
    let browser = cookieOf(req, CONSENT_COOKIE);
    if (!COOKIE_RE.test(browser)) browser = crypto.randomBytes(32).toString("base64url");
    res.append("Set-Cookie", `${CONSENT_COOKIE}=${browser}; Path=/m365/callback; HttpOnly; Secure; SameSite=Lax; Max-Age=${Math.floor(store.CONSENT_TTL_MS / 1000)}`);
    const { state, expiresAt } = store.createConsentState(db, { centralId, actor: actorOf(req), browser });
    store.markPending(db, { centralId, customerName: customer.name });
    const url = store.consentUrl({ clientId: cfg.clientId, redirectUri: redirectUriOf(req), state });
    audit(req, { action: "m365.consent.link", target: customer.name, after: { gueltigBis: new Date(expiresAt).toISOString() } });
    res.json({ url, expiresAt });
  });

  // Zustimmung schon erteilt (z. B. der Kunde hat den Link geöffnet, der Rücksprung landete bei ihm
  // statt hier): Tenant-ID eintragen, die Prüfung (Token im Kunden-Tenant) beweist die Zustimmung.
  app.post("/api/m365/customers/:id/tenant", requireAdmin, async (req, res) => {
    const centralId = req.params.id;
    if (!centralIdOk(centralId)) return res.status(400).json({ error: "Ungültige Kunden-ID." });
    const tenantId = String((req.body && req.body.tenantId) || "").trim().toLowerCase();
    if (!store.GUID_RE.test(tenantId)) return badRequest(res, { tenantId: "Die Tenant-ID (Verzeichnis-ID) ist eine GUID." });
    const customer = await liveCustomer(centralId);
    if (!customer) return res.status(404).json({ error: "Kunde nicht gefunden (oder im Papierkorb)." });
    let tenant;
    try {
      tenant = store.linkTenant(db, { centralId, customerName: customer.name, tenantId, consentState: "pending", actor: actorOf(req) });
    } catch (err) {
      return res.status(409).json({ error: err.message });
    }
    const check = await m365.checkTenant(db, tenant, { deps, env });
    store.recordCheck(db, centralId, { ok: check.ok, error: check.error, tenantName: check.tenantName, primaryDomain: check.primaryDomain, consentState: check.ok ? "granted" : "pending" });
    audit(req, { action: "m365.tenant.manual", target: customer.name, after: { tenant: tenantId, ok: check.ok, fehler: check.error || null } });
    res.status(check.ok ? 200 : 502).json({ check, tenant: store.tenantOfCustomer(db, centralId) });
  });

  app.post("/api/m365/customers/:id/check", requireAdmin, async (req, res) => {
    const tenant = store.tenantOfCustomer(db, req.params.id);
    if (!tenant || !tenant.tenantId) return res.status(404).json({ error: "Für diesen Kunden ist kein Tenant verbunden." });
    const check = await m365.checkTenant(db, tenant, { deps, env });
    store.recordCheck(db, tenant.customerCentralId, {
      ok: check.ok, error: check.error, tenantName: check.tenantName, primaryDomain: check.primaryDomain,
      consentState: check.ok ? "granted" : tenant.consentState === "granted" ? "error" : tenant.consentState,
    });
    audit(req, { action: "m365.check", target: tenant.customerName, after: { tenant: tenant.tenantId, ok: check.ok, fehler: check.error || null } });
    res.status(check.ok ? 200 : 502).json({ check, tenant: store.tenantOfCustomer(db, tenant.customerCentralId) });
  });

  app.put("/api/m365/customers/:id", requireAdmin, (req, res) => {
    if (!req.body || typeof req.body.enabled !== "boolean") return badRequest(res, { enabled: "an oder aus" });
    if (!store.setEnabled(db, req.params.id, req.body.enabled)) return res.status(404).json({ error: "Nicht gefunden." });
    const t = store.tenantOfCustomer(db, req.params.id);
    audit(req, { action: "m365.enabled", target: t.customerName, after: { abgleich: req.body.enabled } });
    res.json({ tenant: t });
  });

  app.delete("/api/m365/customers/:id", requireAdmin, (req, res) => {
    const t = store.tenantOfCustomer(db, req.params.id);
    if (!t || !store.removeTenant(db, req.params.id)) return res.status(404).json({ error: "Nicht gefunden." });
    audit(req, { action: "m365.disconnect", target: t.customerName, before: { tenant: t.tenantId, demo: t.demo } });
    res.json({ ok: true });
  });

  // Rücksprung von Microsoft nach dem Admin-Consent: ?admin_consent=True&tenant=<id>&state=… oder
  // ?error=access_denied&error_description=…&state=…. Nur mit Admin-Sitzung; state ist einmalig und
  // an den Kunden gebunden. Die Zustimmung gilt erst als erteilt, wenn ein Token im Kunden-Tenant
  // kommt — ein manipulierter tenant-Parameter scheitert daran.
  app.get("/m365/callback", async (req, res) => {
    const back = (p) => res.redirect(303, `/#/m365/${p}`);
    if (!(await isAdmin(req))) return back("fehler/kein-admin");
    const st = store.consumeConsentState(db, String(req.query.state || ""), { browser: cookieOf(req, CONSENT_COOKIE), actor: actorOf(req) });
    if (st.error) return back(`fehler/${st.error}`);
    const centralId = st.centralId;
    const customer = (await liveCustomer(centralId)) || { name: "" };
    if (req.query.error) {
      const desc = String(req.query.error_description || req.query.error).split(/\r?\n/)[0].replace(/\s*Trace ID:.*$/i, "").slice(0, 300);
      const existing = store.tenantOfCustomer(db, centralId);
      if (existing) store.recordCheck(db, centralId, { ok: false, error: `Zustimmung nicht erteilt: ${desc}` });
      audit(req, { action: "m365.consent.denied", target: customer.name || centralId, after: { fehler: desc } });
      return back(`fehler/abgelehnt/${encodeURIComponent(centralId)}`);
    }
    const tenantId = String(req.query.tenant || "").toLowerCase();
    if (!store.GUID_RE.test(tenantId)) return back("fehler/tenant-fehlt");
    if (String(req.query.admin_consent || "").toLowerCase() !== "true") return back("fehler/keine-zustimmung");
    let tenant;
    try {
      tenant = store.linkTenant(db, { centralId, customerName: customer.name, tenantId, consentState: "pending", actor: actorOf(req) });
    } catch (err) {
      return back(`fehler/${err.code === "tenant-verbunden" ? "tenant-verbunden" : "tenant-vergeben"}`);
    }
    const check = await m365.checkTenant(db, tenant, { deps, env });
    // Microsoft verteilt eine frische Zustimmung mit etwas Verzug; scheitert das erste Token, bleibt
    // der Tenant „wartet" und die Oberfläche bietet „Verbindung prüfen" an.
    store.recordCheck(db, centralId, {
      ok: check.ok,
      error: check.ok ? null : `${check.error} — Microsoft verteilt eine neue Zustimmung oft mit einigen Minuten Verzug; dann „Verbindung prüfen".`,
      tenantName: check.tenantName, primaryDomain: check.primaryDomain, consentState: check.ok ? "granted" : "pending",
    });
    audit(req, { action: "m365.consent", target: customer.name || centralId, after: { tenant: tenantId, ok: check.ok, fehler: check.error || null } });
    return back(`${check.ok ? "verbunden" : "pruefen"}/${encodeURIComponent(centralId)}`);
  });

  // --- Intern: für doku (Dienst-Token) -----------------------------------------------------------
  app.get("/api/internal/m365/tenants", (req, res) => {
    res.set("Cache-Control", "no-store");
    const tenants = store
      .listTenants(db)
      .filter((t) => t.tenantId && t.enabled && t.consentState === "granted")
      .map((t) => ({ customerCentralId: t.customerCentralId, tenantId: t.tenantId, tenantName: t.tenantName, primaryDomain: t.primaryDomain, demo: m365.usesDemo(t) }));
    res.json({ demoMode: store.demoActive(db, env), tenants });
  });

  app.get("/api/internal/m365/tenants/:tid/snapshot", async (req, res) => {
    res.set("Cache-Control", "no-store");
    const tid = String(req.params.tid || "").toLowerCase();
    if (!store.GUID_RE.test(tid)) return res.status(400).json({ error: "Ungültige Tenant-ID." });
    const tenant = store.tenantById(db, tid);
    if (!tenant || !tenant.enabled || tenant.consentState !== "granted") return res.status(404).json({ error: "Tenant nicht verbunden oder Abgleich ausgeschaltet." });
    try {
      const snap = await m365.snapshotFor(db, tenant, { deps, env });
      store.recordCheck(db, tenant.customerCentralId, { ok: true, tenantName: snap.organization.displayName || undefined, primaryDomain: snap.organization.primaryDomain || undefined });
      res.json({ customerCentralId: tenant.customerCentralId, ...snap });
    } catch (err) {
      store.recordCheck(db, tenant.customerCentralId, { ok: false, error: err.message });
      const status = err.status === 409 ? 409 : 502;
      res.status(status).json({ error: String(err.message || "Abruf fehlgeschlagen").slice(0, 400), code: err.code || null });
    }
  });
}

module.exports = { register };
