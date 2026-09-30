// Verwaltung „API & Webhooks" (Welle 4, Migration 44): /api/settings/api-keys* und
// /api/settings/webhooks*. Hinter Authentik; das Recht „einstellungen.verwalten" erzwingt die
// Tabelle in lib/permissions.js (/api/settings/*). Ein Schlüssel bzw. Webhook gehört immer dem, der
// ihn anlegt — es gibt bewusst kein Feld „Besitzer": sonst könnte jemand mit diesem Recht einen
// Schlüssel im Namen eines Kollegen mit mehr Rechten erzeugen.
"use strict";

const K = require("./api-keys");
const W = require("./webhooks");

function install(app, { authUser, store, webhooks, baseUrl }) {
  const noStore = (res) => res.set({ "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow" });
  const apiUrl = `${String(baseUrl || "").replace(/\/+$/, "")}/api/public/v1`;
  const idOf = (raw) => (/^\d{1,12}$/.test(String(raw)) ? Number(raw) : null);

  function payload() {
    return {
      keys: store.list(),
      webhooks: webhooks.list(),
      webhooksReady: webhooks.keyReady(),
      scopes: K.SCOPES,
      events: W.EVENTS,
      audit: store.auditList({ limit: 30 }),
      apiUrl,
      openapiUrl: `${apiUrl}/openapi.json`,
    };
  }

  app.get("/api/settings/api-keys", (req, res) => {
    noStore(res);
    res.json(payload());
  });

  app.post("/api/settings/api-keys", (req, res) => {
    const v = K.validateKeyInput(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    const u = authUser(req);
    if (!u.username) return res.status(400).json({ error: "Ohne Benutzernamen lässt sich kein Schlüssel anlegen." });
    const r = store.create(v.value, { username: u.username, name: u.name });
    noStore(res);
    // Der Klartext geht genau EINMAL hinaus; danach existiert nur noch der Hash.
    res.status(201).json({ id: r.id, apiKey: r.apiKey, ...payload() });
  });

  app.post("/api/settings/api-keys/:id/revoke", (req, res) => {
    const id = idOf(req.params.id);
    const r = id ? store.revoke(id, authUser(req).username) : { status: 404, error: "Schlüssel nicht gefunden" };
    if (r.error) return res.status(r.status || 400).json({ error: r.error });
    noStore(res);
    res.json({ ok: true, ...payload() });
  });

  app.get("/api/settings/api-keys/:id/audit", (req, res) => {
    const id = idOf(req.params.id);
    const key = id ? store.get(id) : null;
    if (!key) return res.status(404).json({ error: "Schlüssel nicht gefunden" });
    noStore(res);
    res.json({ key, audit: store.auditList({ keyId: id, limit: 100 }) });
  });

  app.post("/api/settings/webhooks", async (req, res) => {
    const u = authUser(req);
    if (!u.username) return res.status(400).json({ error: "Ohne Benutzernamen lässt sich kein Webhook anlegen." });
    const r = await webhooks.create(req.body, { username: u.username, name: u.name });
    if (r.error) return res.status(r.status || 400).json({ error: r.error });
    noStore(res);
    res.status(201).json({ id: r.id, secret: r.secret, ...payload() });
  });

  app.put("/api/settings/webhooks/:id", async (req, res) => {
    const id = idOf(req.params.id);
    const r = id ? await webhooks.update(id, req.body) : { status: 404, error: "Webhook nicht gefunden" };
    if (r.error) return res.status(r.status || 400).json({ error: r.error });
    noStore(res);
    res.json({ ok: true, ...payload() });
  });

  app.post("/api/settings/webhooks/:id/rotate", (req, res) => {
    const id = idOf(req.params.id);
    const r = id ? webhooks.rotate(id) : { status: 404, error: "Webhook nicht gefunden" };
    if (r.error) return res.status(r.status || 400).json({ error: r.error });
    noStore(res);
    res.json({ ok: true, secret: r.secret, ...payload() });
  });

  app.post("/api/settings/webhooks/:id/test", async (req, res) => {
    const id = idOf(req.params.id);
    const r = id ? await webhooks.testSend(id) : { status: 404, error: "Webhook nicht gefunden" };
    if (r.error) return res.status(r.status || 400).json({ error: r.error });
    noStore(res);
    res.json({ ...r, ...payload() });
  });

  app.delete("/api/settings/webhooks/:id", (req, res) => {
    const id = idOf(req.params.id);
    const r = id ? webhooks.remove(id) : { status: 404, error: "Webhook nicht gefunden" };
    if (r.error) return res.status(r.status || 400).json({ error: r.error });
    res.json({ ok: true, ...payload() });
  });

  app.get("/api/settings/webhooks/:id/deliveries", (req, res) => {
    const id = idOf(req.params.id);
    const list = id ? webhooks.deliveries(id, 50) : null;
    if (!list) return res.status(404).json({ error: "Webhook nicht gefunden" });
    noStore(res);
    res.json({ webhook: webhooks.get(id), deliveries: list });
  });

  app.post("/api/settings/webhooks/deliveries/:id/retry", (req, res) => {
    const id = idOf(req.params.id);
    const r = id ? webhooks.retry(id) : { status: 404, error: "Zustellung nicht gefunden" };
    if (r.error) return res.status(r.status || 400).json({ error: r.error });
    res.json({ ok: true });
  });
}

module.exports = { install };
