// Öffentliche REST-API v1, RMM-Teil (Paket api-rmm, 2026-10-02): Inventar, Software, Richtlinie,
// Alarme, Skripte, Befehle, Jobs und Kundenzähler aus der Dokumentation (doku).
//
// Prüfung hier: Schlüssel (public-api.js authenticate), Bereich (rmm:*; Geräte-Unterrouten zusätzlich
// devices:read) und — als schnelle Vorprüfung mit verständlicher Antwort — das Recht des Besitzers
// aus dem Rollen-Katalog (wie bei den Ticket-Routen). Entschieden wird in doku: die internen Routen
// /api/internal/rmm/api/* rechnen die Rechte des Besitzers selbst noch einmal, prüfen die
// Kundenbindung in SQL und führen jede Handlung über die Route der Oberfläche aus (Richtlinie,
// Notaus, Vorfall-Modus, Feature-Flags, Bedenkzeit). Nichts davon wird hier nachgebaut.
//
// Absender-Nachweis gegenüber doku: Dienst-Token (serviceFetch "doku", iss tickets) — doku nimmt für
// diese Routen bewusst KEIN altes Geheimnis an. Der Besitzer reist als X-Api-Actor, der
// Schlüsselname als X-Api-Key-Name (Verlauf in doku: „via api (<Name>)").
//
// Kunden: doku nennt die zentrale Kennung; hier wird daraus die Kunden-ID dieser API (wie
// GET /customers). Ein Kunde, den es hier nicht (aktiv) gibt, ist „nicht gefunden"; in Listen fällt
// die Zeile weg. Seriennummer, IP- und MAC-Adressen nur mit dem Bereich devices:details.
// Handlungen: eigenes, engeres Rate-Limit je Schlüssel (Vorgabe 60/min), Idempotency-Key wie überall.
// Vor jeder Handlung fragt tickets doku nach dem Kunden des Ziels (GET …/scope/<art>/<id>) und gibt
// die Handlung nur weiter, wenn er hier sichtbar ist — fremder Kunde → 404 ohne Seiteneffekt (Review
// rl-w1, Befund 3; vorher prüfte erst die Antwort, also nach getaner Handlung).
//
// Kundenkreis des Besitzers (Spec 2026-12-07, 4.5; req.apiKey.scope aus public-api.js): „sichtbar"
// heißt zusätzlich „im Kreis". Für beschränkte Besitzer zusätzlich: Software und Richtlinie eines
// Geräts erst nach der Kundenprüfung, Zeilen ohne Kundenangabe fallen weg, Läufe und Starts
// kundenübergreifender Jobs sind gesperrt (ihre Ziele liegen bei mehreren Kunden). doku rechnet den
// Kreis des X-Api-Actor selbst noch einmal (Paket kk2-doku); hier ist die zweite Sperre.
"use strict";
const { serviceFetch } = require("@emha/stack-core/service-auth");

const DEVICE_REF = /^(?:[ga])?[1-9]\d{0,9}$/;
const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
// Aktionen am Gerät → Recht des Besitzers (dieselbe Tabelle wie doku lib/rmm-api.js ACTIONS).
const ACTION_PERMS = Object.freeze({
  reboot: "rmm.command.reboot",
  shutdown: "rmm.command.reboot",
  wake: "rmm.power.wake",
  patch_scan: "rmm.patch.scan",
  patch_install: "rmm.patch.install",
  inventory: "rmm.command.inventory",
  metrics: "rmm.command.inventory",
  service_restart: "rmm.command.service",
});
// Fehlercodes, die doku liefern darf — alles andere wird zu internal_error.
const PASS_CODES = new Set([
  "not_found", "forbidden", "policy_denied", "not_resolvable", "conflict", "validation_error", "invalid_cursor",
  "rate_limited", "permissions_unavailable", "internal_error",
]);

function installRmm(app, ctx) {
  const {
    BASE, db, VIS, fail, need, route, idempotent, idParam,
    dokuUrl, doFetch, actionLimiter,
  } = ctx;
  const dokuBase = `${String(dokuUrl || "http://doku:3000").replace(/\/+$/, "")}/api/internal/rmm/api`;

  // --- Kunden: zentrale Kennung ↔ Kunden-ID dieser API ---
  function customerByCentral(req, central) {
    if (!central) return null;
    const row = db.prepare("SELECT id, name FROM customers WHERE central_id = ? AND COALESCE(active, 1) = 1").get(String(central));
    return row && req.apiKey.scope.has(row.id) && VIS.isActiveCustomerId(db, row.id) ? row : null;
  }
  // Durchgesetzt beschränkt (Modus on; im Probebetrieb log nur gemeldet über has()).
  const limited = (req) => !req.apiKey.scope.all;
  // Ersetzt data.customer {centralId, name} durch {id, name}. false = Kunde hier nicht sichtbar.
  // Ohne Feld customer: für beschränkte Besitzer nicht sichtbar (Kunde nicht prüfbar).
  function mapCustomer(req, obj, cache) {
    if (!obj || typeof obj !== "object") return true;
    if (!("customer" in obj)) return !limited(req);
    if (obj.customer === null) return true; // kundenübergreifend (globales Skript, globaler Job)
    const central = obj.customer && obj.customer.centralId;
    if (!cache.has(central)) cache.set(central, customerByCentral(req, central));
    const c = cache.get(central);
    if (!c) return false;
    obj.customer = { id: c.id, name: c.name };
    return true;
  }
  function stripDetails(req, inv) {
    if (req.apiKey.scopes.has("devices:details") || !inv) return inv;
    if (inv.hardware) inv.hardware.serial = null;
    if (inv.network) inv.network = { ips: [], macs: [], hidden: "devices:details" };
    return inv;
  }

  // --- Aufruf von doku ---
  async function doku(req, res, method, path, { query = null, body, timeoutMs = 15000 } = {}) {
    const qs = query ? `?${new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined && v !== null && v !== "")).toString()}` : "";
    let r;
    let data = null;
    try {
      r = await serviceFetch("doku", `${dokuBase}${path}${qs === "?" ? "" : qs}`, {
        fetch: doFetch,
        iss: "tickets",
        method,
        headers: {
          accept: "application/json",
          ...(body !== undefined ? { "content-type": "application/json" } : {}),
          "X-Api-Actor": encodeURIComponent(req.apiKey.owner),
          // Uid des Besitzers: doku rechnet damit dessen Kundenkreis (ohne sie gilt ein Konto mit
          // gespeicherter Uid dort als „beschränkt, leer“).
          ...(/^[A-Za-z0-9._:-]{1,128}$/.test(String(req.apiKey.ownerUid || "")) ? { "X-Api-Actor-Uid": String(req.apiKey.ownerUid) } : {}),
          "X-Api-Key-Name": encodeURIComponent(String(req.apiKey.name || "").slice(0, 80)),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
      const text = await r.text();
      try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    } catch {
      fail(res, 503, "upstream_unavailable", "Die Dokumentation ist gerade nicht erreichbar.");
      return null;
    }
    const err = data && data.error && typeof data.error === "object" ? data.error : null;
    if (r.status >= 400) {
      // 404 ohne Fehlerobjekt = doku hat den Absender abgewiesen (kein Dienst-Token) — kein „nicht gefunden".
      if (!err) {
        fail(res, 503, "upstream_unavailable", "Die Dokumentation hat die Anfrage nicht angenommen (Dienst-Anmeldung).");
        return null;
      }
      const code = PASS_CODES.has(err.code) ? err.code : "internal_error";
      const { code: _c, message, ...extra } = err;
      const status = code === "internal_error" ? 500 : r.status;
      fail(res, status, code, code === "internal_error" ? "Interner Fehler." : String(message || "").slice(0, 500), code === "internal_error" ? {} : extra);
      return null;
    }
    return { status: r.status, data: data || {} };
  }
  // Einzelnes Objekt: Kunde umsetzen, sonst 404.
  function sendOne(req, res, r, { notFound = "Nicht gefunden.", transform = (x) => x } = {}) {
    const cache = new Map();
    const d = r.data && r.data.data;
    if (d && !mapCustomer(req, d, cache)) return fail(res, 404, "not_found", notFound);
    return res.status(r.status).json({ ...r.data, data: transform(d) });
  }
  // Liste: Zeilen mit fremdem Kunden fallen weg.
  function sendList(req, res, r) {
    const cache = new Map();
    const list = Array.isArray(r.data && r.data.data) ? r.data.data.filter((x) => mapCustomer(req, x, cache)) : [];
    return res.status(r.status).json({ ...r.data, data: list, nextCursor: (r.data && r.data.nextCursor) || null });
  }

  // Kundenbindung VOR der Handlung. global: ein Job ohne Kunden (kundenübergreifend) ist erlaubt —
  // seine Ziele bindet doku selbst in SQL (CUSTOMER_OK_SQL). Gerät und Alarm haben immer einen Kunden.
  async function targetVisible(req, res, path, notFound, { global = false } = {}) {
    const r = await doku(req, res, "GET", `/scope/${path}`);
    if (!r) return false;
    const d = r.data && r.data.data;
    if (!d || typeof d !== "object" || Array.isArray(d) || !("customer" in d)) {
      fail(res, 503, "upstream_unavailable", "Die Dokumentation nennt den Kunden des Ziels nicht — keine Handlung ausgeführt.");
      return false;
    }
    if ((d.customer === null && (!global || limited(req))) || !mapCustomer(req, d, new Map())) {
      fail(res, 404, "not_found", notFound);
      return false;
    }
    return true;
  }

  function deviceRef(req, res) {
    const ref = String(req.params.id || "");
    if (!DEVICE_REF.test(ref)) {
      fail(res, 404, "not_found", "Gerät nicht gefunden. Kennung wie in GET /customers/{id}/devices (key, z. B. g12) oder a<Agent-ID>.");
      return null;
    }
    return ref;
  }
  // Eigenes Rate-Limit für Handlungen (nach dem Idempotency-Key: eine Wiederholung kostet nichts).
  function actionLimit(req, res, next) {
    const r = actionLimiter.hit(`k${req.apiKey.id}`);
    if (!r.ok) {
      res.set("Retry-After", String(r.retryAfter));
      return fail(res, 429, "rate_limited", `Höchstens ${r.limit} Aktionen je Minute und Schlüssel.`, { retryAfter: r.retryAfter });
    }
    return next();
  }
  function bodyObject(req, res) {
    const b = req.body === undefined || req.body === null ? {} : req.body;
    if (typeof b !== "object" || Array.isArray(b)) {
      fail(res, 400, "validation_error", "JSON-Objekt im Rumpf erwartet (Content-Type: application/json).");
      return null;
    }
    return b;
  }
  const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);

  // --- Geräte ---
  app.get(`${BASE}/devices/:id/inventory`, route("/devices/:id/inventory"), need("devices:read"), need("rmm:read", ["rmm.view"]), wrap(async (req, res) => {
    const ref = deviceRef(req, res);
    if (!ref) return undefined;
    const r = await doku(req, res, "GET", `/devices/${ref}/inventory`);
    return r && sendOne(req, res, r, { notFound: "Gerät nicht gefunden.", transform: (d) => stripDetails(req, d) });
  }));

  app.get(`${BASE}/devices/:id/software`, route("/devices/:id/software"), need("devices:read"), need("rmm:read", ["rmm.view", "rmm.software.read"]), wrap(async (req, res) => {
    const ref = deviceRef(req, res);
    if (!ref) return undefined;
    if (limited(req) && !(await targetVisible(req, res, `devices/${ref}`, "Gerät nicht gefunden."))) return undefined;
    const r = await doku(req, res, "GET", `/devices/${ref}/software`);
    return r && res.status(r.status).json({ data: Array.isArray(r.data.data) ? r.data.data : [], scannedAt: r.data.scannedAt || null, nextCursor: null });
  }));

  app.get(`${BASE}/devices/:id/policy`, route("/devices/:id/policy"), need("devices:read"), need("rmm:read", ["rmm.view"]), wrap(async (req, res) => {
    const ref = deviceRef(req, res);
    if (!ref) return undefined;
    if (limited(req) && !(await targetVisible(req, res, `devices/${ref}`, "Gerät nicht gefunden."))) return undefined;
    const r = await doku(req, res, "GET", `/devices/${ref}/policy`);
    return r && res.status(r.status).json({ data: r.data.data || null });
  }));

  app.post(`${BASE}/devices/:id/actions`, route("/devices/:id/actions"), need("devices:read"), need("rmm:actions"), idempotent, actionLimit, wrap(async (req, res) => {
    const ref = deviceRef(req, res);
    if (!ref) return undefined;
    const b = bodyObject(req, res);
    if (!b) return undefined;
    const perm = Object.prototype.hasOwnProperty.call(ACTION_PERMS, String(b.type)) ? ACTION_PERMS[b.type] : null;
    if (!perm) return fail(res, 400, "validation_error", `type: ${Object.keys(ACTION_PERMS).join(", ")}.`);
    // Recht je Aktionstyp (need() antwortet selbst mit 403/503, wenn es fehlt).
    let passed = false;
    need("rmm:actions", [perm])(req, res, () => { passed = true; });
    if (!passed) return undefined;
    if (!(await targetVisible(req, res, `devices/${ref}`, "Gerät nicht gefunden."))) return undefined;
    const r = await doku(req, res, "POST", `/devices/${ref}/actions`, { body: b, timeoutMs: 35000 });
    return r && res.status(r.status).json(r.data);
  }));

  app.post(`${BASE}/devices/:id/scripts/:scriptId/run`, route("/devices/:id/scripts/:scriptId/run"), need("devices:read"), need("rmm:scripts", ["rmm.script.run"]), idempotent, actionLimit, wrap(async (req, res) => {
    const ref = deviceRef(req, res);
    if (!ref) return undefined;
    const sid = idParam(req.params.scriptId);
    if (!sid) return fail(res, 404, "not_found", "Skript nicht gefunden.");
    const b = bodyObject(req, res);
    if (!b) return undefined;
    if (!(await targetVisible(req, res, `devices/${ref}`, "Gerät nicht gefunden."))) return undefined;
    const r = await doku(req, res, "POST", `/devices/${ref}/scripts/${sid}/run`, { body: b, timeoutMs: 35000 });
    return r && res.status(r.status).json(r.data);
  }));

  // --- Alarme ---
  app.get(`${BASE}/alerts`, route("/alerts"), need("rmm:read", ["rmm.view"]), wrap(async (req, res) => {
    const q = req.query || {};
    let central;
    if (q.customer !== undefined && q.customer !== "") {
      const cid = idParam(q.customer);
      const row = cid ? db.prepare("SELECT central_id FROM customers WHERE id = ? AND COALESCE(active, 1) = 1").get(cid) : null;
      if (!row || !row.central_id || !req.apiKey.scope.has(cid) || !VIS.isActiveCustomerId(db, cid)) return fail(res, 404, "not_found", "Kunde nicht gefunden.");
      central = row.central_id;
    }
    const pick = (v) => (v === undefined || v === null ? undefined : String(v).slice(0, 300));
    const r = await doku(req, res, "GET", "/alerts", {
      query: { status: pick(q.status), severity: pick(q.severity), since: pick(q.since), limit: pick(q.limit), cursor: pick(q.cursor), customer: central },
    });
    return r && sendList(req, res, r);
  }));

  app.get(`${BASE}/alerts/:id`, route("/alerts/:id"), need("rmm:read", ["rmm.view"]), wrap(async (req, res) => {
    const id = idParam(req.params.id);
    if (!id) return fail(res, 404, "not_found", "Alarm nicht gefunden.");
    const r = await doku(req, res, "GET", `/alerts/${id}`);
    return r && sendOne(req, res, r, { notFound: "Alarm nicht gefunden." });
  }));

  for (const action of ["ack", "resolve"]) {
    app.post(`${BASE}/alerts/:id/${action}`, route(`/alerts/:id/${action}`), need("rmm:alerts", ["rmm.alerts.ack"]), idempotent, actionLimit, wrap(async (req, res) => {
      const id = idParam(req.params.id);
      if (!id) return fail(res, 404, "not_found", "Alarm nicht gefunden.");
      const b = bodyObject(req, res);
      if (!b) return undefined;
      for (const k of Object.keys(b)) if (k !== "note") return fail(res, 400, "validation_error", `Unbekanntes Feld „${k.slice(0, 40)}“ (erlaubt: note).`);
      if (b.note !== undefined && (typeof b.note !== "string" || b.note.length > 1000)) return fail(res, 400, "validation_error", "note: Text bis 1000 Zeichen.");
      if (!(await targetVisible(req, res, `alerts/${id}`, "Alarm nicht gefunden."))) return undefined;
      const r = await doku(req, res, "POST", `/alerts/${id}/${action}`, { body: b.note ? { note: b.note } : {} });
      return r && sendOne(req, res, r, { notFound: "Alarm nicht gefunden." });
    }));
  }

  // --- Skripte, Befehle ---
  app.get(`${BASE}/scripts`, route("/scripts"), need("rmm:read", ["rmm.view"]), wrap(async (req, res) => {
    const r = await doku(req, res, "GET", "/scripts");
    return r && sendList(req, res, r);
  }));

  app.get(`${BASE}/commands/:id`, route("/commands/:id"), need("rmm:read", ["rmm.view"]), wrap(async (req, res) => {
    const id = String(req.params.id || "");
    if (!UUID.test(id)) return fail(res, 404, "not_found", "Befehl nicht gefunden.");
    const r = await doku(req, res, "GET", `/commands/${id.toLowerCase()}`);
    return r && sendOne(req, res, r, { notFound: "Befehl nicht gefunden." });
  }));

  // --- Jobs ---
  app.get(`${BASE}/jobs`, route("/jobs"), need("rmm:read", ["rmm.view"]), wrap(async (req, res) => {
    const r = await doku(req, res, "GET", "/jobs");
    return r && sendList(req, res, r);
  }));

  app.get(`${BASE}/jobs/runs/:runId`, route("/jobs/runs/:runId"), need("rmm:read", ["rmm.view"]), wrap(async (req, res) => {
    const id = idParam(req.params.runId);
    if (!id) return fail(res, 404, "not_found", "Lauf nicht gefunden.");
    const r = await doku(req, res, "GET", `/jobs/runs/${id}`);
    if (!r) return undefined;
    // Beschränkt: nur Läufe eines Jobs mit Kunde im Kreis (Ziele eines globalen Jobs liegen bei mehreren Kunden).
    if (limited(req)) {
      const jobId = r.data.data && idParam(r.data.data.jobId);
      if (!jobId) return fail(res, 404, "not_found", "Lauf nicht gefunden.");
      if (!(await targetVisible(req, res, `jobs/${jobId}`, "Lauf nicht gefunden."))) return undefined;
    }
    return res.status(r.status).json({ data: r.data.data || null });
  }));

  app.get(`${BASE}/jobs/:id`, route("/jobs/:id"), need("rmm:read", ["rmm.view"]), wrap(async (req, res) => {
    const id = idParam(req.params.id);
    if (!id) return fail(res, 404, "not_found", "Job nicht gefunden.");
    const r = await doku(req, res, "GET", `/jobs/${id}`);
    return r && sendOne(req, res, r, { notFound: "Job nicht gefunden." });
  }));

  app.post(`${BASE}/jobs/:id/run`, route("/jobs/:id/run"), need("rmm:jobs", ["rmm.jobs.edit"]), idempotent, actionLimit, wrap(async (req, res) => {
    const id = idParam(req.params.id);
    if (!id) return fail(res, 404, "not_found", "Job nicht gefunden.");
    const b = bodyObject(req, res);
    if (!b) return undefined;
    if (!(await targetVisible(req, res, `jobs/${id}`, "Job nicht gefunden.", { global: true }))) return undefined;
    const r = await doku(req, res, "POST", `/jobs/${id}/run`, { body: b, timeoutMs: 35000 });
    return r && res.status(r.status).json(r.data);
  }));

  // --- Kunde ---
  app.get(`${BASE}/customers/:id/rmm`, route("/customers/:id/rmm"), need("customers:read"), need("rmm:read", ["rmm.view"]), wrap(async (req, res) => {
    const id = idParam(req.params.id);
    const row = id ? db.prepare("SELECT id, name, central_id FROM customers WHERE id = ? AND COALESCE(active, 1) = 1").get(id) : null;
    if (!row || !req.apiKey.scope.has(row.id) || !VIS.isActiveCustomerId(db, row.id)) return fail(res, 404, "not_found", "Kunde nicht gefunden.");
    if (!row.central_id) return fail(res, 404, "not_found", "Kunde steht nicht im Kundenstamm — keine RMM-Daten.");
    const r = await doku(req, res, "GET", `/customers/${encodeURIComponent(row.central_id)}/rmm`);
    return r && sendOne(req, res, r, { notFound: "Kunde nicht gefunden." });
  }));
}

module.exports = { installRmm, ACTION_PERMS, PASS_CODES };
