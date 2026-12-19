// Öffentliche REST-API v1: /api/public/v1/* (Welle 4, Paket „API und Webhooks", Migration 44).
//
// AUSNAHME ZU BAUREGEL 13 wie bei 3CX (lib/threecx-routes.js): diese Pfade liegen in Caddy im
// offenen Zweig `@public path … /api/public/*` (kein Authentik); Caddy stempelt das interne
// Geheimnis dazu, damit die allgemeine Sperre passiert. Der Schutz ist der API-Schlüssel
// (Authorization: Bearer sdk_…, lib/api-keys.js). Caddy löscht den Authorization-Kopf aus dem
// Zugriffsprotokoll (Snippet accesslog); Schlüssel in der Query werden bewusst NICHT angenommen.
//
// Rechte: Bereich (Scope) des Schlüssels UND Recht des Besitzers (Rollen aus den Einstellungen,
// fail-closed) — beides wird hier je Endpunkt geprüft. Schreibende Aufrufe laufen danach über
// genau die Routen der Oberfläche (POST /api/tickets usw.), und zwar als der Besitzer: über einen
// Aufruf an die eigene App auf 127.0.0.1 mit dem internen Geheimnis und dem Benutzernamen des
// Besitzers (ohne Admin-Gruppe). Damit gelten dieselben Prüfungen, dieselbe Rechte-Tabelle
// (lib/permissions.js), dieselbe Sichtbarkeit und dieselben Folgen (SLA, Benachrichtigungen,
// Regeln, Eingangsbestätigung) wie in der Oberfläche — ohne zweite Kopie der Fachlogik.
// Lesende Aufrufe lesen direkt und liefern die schmale öffentliche Form (lib/api-dto.js).
//
// Einheitliche Fehler: { "error": { "code": "…", "message": "…", …Details } } mit passendem Status.
// Rate-Limit je Schlüssel (X-RateLimit-*, 429 mit Retry-After), Idempotency-Key für POST,
// Audit-Log je Aufruf (Methode, Routenmuster, Status, IP, Dauer — ohne Nutzdaten).
//
// Kundenkreis (Spec 2026-12-07, 4.5): der Schlüssel sieht nur Kunden aus dem Kreis seines Besitzers
// (req.apiKey.scope, gerechnet mit Benutzername + Authentik-Uid des Besitzers, ohne Admin-Gruppe).
// Lesen filtert hier neben der Ticket-Sichtbarkeit; ein fremder Kunde/ein fremdes Ticket antwortet
// wie ein unbekanntes. Schreiben läuft als Selbstaufruf durch den Riegel der Oberfläche (mit der Uid).
"use strict";
const { serviceHeaders } = require("@emha/stack-core/service-auth");
const { serviceFetch, canCall } = require("@emha/stack-core/service-auth");

const crypto = require("crypto");
const fs = require("fs");
const http = require("http");
const path = require("path");
const K = require("./api-keys");
const PERMS = require("@emha/stack-core/stack-perms");
const { createDto } = require("./api-dto");

const BASE = "/api/public/v1";
const STATUSES = ["neu", "offen", "wartet_kunde", "geloest", "geschlossen"];
const PRIORITIES = ["niedrig", "normal", "hoch", "kritisch"];

// Welche Besitzer-Rechte eine Aktion braucht (zusätzlich zum Bereich des Schlüssels).
const ACTION_PERMS = {
  createTicket: ["tickets.anlegen"],
  setStatus: ["tickets.bearbeiten"],
  taskDone: ["tickets.bearbeiten"],
  comment: ["tickets.kommentieren"],
  time: ["zeiten.erfassen"],
};

function fail(res, status, code, message, extra = {}) {
  res.locals.apiErrorCode = code;
  return res.status(status).json({ error: { code, message, ...extra } });
}

// Routenmuster fürs Audit-Log: Zahlen werden zu :id, nichts aus der Query.
function routeOf(p) {
  return String(p || "/").replace(/\/\d+(?=\/|$)/g, "/:id").slice(0, 120) || "/";
}

// --- Aufruf der eigenen App als Besitzer (127.0.0.1) ------------------------------------------------
function createDispatcher(app, secret) {
  let ready = null;
  function server() {
    if (!ready) {
      ready = new Promise((resolve, reject) => {
        const s = http.createServer(app);
        s.on("error", reject);
        s.listen(0, "127.0.0.1", () => {
          s.unref();
          resolve(s);
        });
      });
    }
    return ready;
  }
  // Authentik-Köpfe kommen in der App als Latin-1 an und werden dort nach UTF-8 umgedeutet
  // (headerUtf8) — also hier genau umgekehrt kodieren.
  const enc = (v) => Buffer.from(String(v || ""), "utf8").toString("latin1");
  async function call({ method, path: p, body, user }) {
    const s = await server();
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body), "utf8");
    // Selbstaufruf: App-Sperre mit dem eigenen INTERNAL_SECRET (dauerhaft, wie Caddy) plus Dienst-Token.
    const headers = serviceHeaders("tickets", {
      iss: "tickets",
      headers: {
        "X-Authentik-Username": enc(user.username),
        "X-Authentik-Name": enc(user.name || user.username),
        "X-Authentik-Groups": "",
        // Uid des Besitzers: der Kundenkreis im Riegel gilt für genau dieses Konto (Spec 2.1, Entscheidung 5).
        ...(user.uid ? { "X-Authentik-Uid": enc(user.uid) } : {}),
        Accept: "application/json",
      },
    });
    // App-Sperre (Caddy → App) erst nach serviceHeaders setzen — die entfernt X-Internal-Auth bewusst.
    Object.assign(headers, require("@emha/stack-core/http").appLockHeaders(secret));
    if (payload) {
      headers["Content-Type"] = "application/json";
      headers["Content-Length"] = String(payload.length);
    }
    return new Promise((resolve, reject) => {
      const r = http.request({ host: "127.0.0.1", port: s.address().port, method, path: p, headers, timeout: 30000 }, (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          let data = null;
          try { data = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { data = null; }
          resolve({ status: res.statusCode, data });
        });
      });
      r.on("timeout", () => r.destroy(new Error("Zeitüberschreitung")));
      r.on("error", reject);
      if (payload) r.write(payload);
      r.end();
    });
  }
  function close() {
    if (ready) ready.then((s) => s.close(), () => {});
  }
  return { call, close };
}

// Antwort der internen Route → einheitlicher Fehler.
function internalError(res, r) {
  const msg = (r.data && typeof r.data.error === "string" && r.data.error) || "Unbekannter Fehler";
  if (r.status === 400) return fail(res, 400, "validation_error", msg);
  if (r.status === 403) return fail(res, 403, "forbidden", msg, r.data && r.data.permission ? { permission: r.data.permission } : {});
  if (r.status === 404) return fail(res, 404, "not_found", "Nicht gefunden.");
  if (r.status === 409) return fail(res, 409, "conflict", msg);
  if (r.status === 503) return fail(res, 503, "permissions_unavailable", msg);
  return fail(res, 500, "internal_error", "Interner Fehler.");
}

function encodeCursor(obj) {
  return Buffer.from(JSON.stringify(obj), "utf8").toString("base64url");
}
function decodeCursor(raw) {
  if (raw == null || raw === "") return { value: null };
  const s = String(raw);
  if (s.length > 200) return { error: true };
  try {
    const v = JSON.parse(Buffer.from(s, "base64url").toString("utf8"));
    return v && typeof v === "object" ? { value: v } : { error: true };
  } catch {
    return { error: true };
  }
}
function parseLimit(raw, def = 50, max = 100) {
  if (raw == null || raw === "") return def;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= max ? n : null;
}
function parseIsoTime(raw) {
  if (raw == null || raw === "") return { value: null };
  const s = String(raw);
  if (s.length > 40 || !/^\d{4}-\d{2}-\d{2}([T ][\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/.test(s)) return { error: true };
  const t = new Date(s).getTime();
  return Number.isFinite(t) ? { value: t } : { error: true };
}

function install(app, deps) {
  const {
    db, VIS, PERMISSIONS, sync, baseUrl, internalSecret,
    dokuUrl = "http://doku:3000", fetchImpl,
    rateMax = 120, failMax = 20, actionRateMax = 60, ownerActive: ownerActiveOverride,
  } = deps;
  const scopes = deps.scopes || VIS.fallbackScopes(db);
  const store = K.createStore(db);
  const dto = createDto(db, { baseUrl });
  const limiter = K.createLimiter({ max: rateMax, windowMs: 60000 });
  const failLimiter = K.createLimiter({ max: failMax, windowMs: 60000 });
  const ownerActive = ownerActiveOverride || K.createOwnerCheck({ fetchImpl });
  const dispatcher = createDispatcher(app, internalSecret);
  const doFetch = fetchImpl || ((...a) => globalThis.fetch(...a));
  const openapiFile = path.join(__dirname, "public-api-openapi.json");
  const apiRoot = `${String(baseUrl || "").replace(/\/+$/, "")}${BASE}`;
  let lastPrune = 0;

  // --- OpenAPI (ohne Schlüssel lesbar: beschreibt nur die Schnittstelle) ---
  app.get(`${BASE}/openapi.json`, (req, res) => {
    let spec;
    try {
      spec = JSON.parse(fs.readFileSync(openapiFile, "utf8"));
    } catch {
      return fail(res, 500, "internal_error", "OpenAPI-Beschreibung nicht lesbar.");
    }
    spec.servers = [{ url: apiRoot }];
    res.set("Cache-Control", "no-cache");
    res.json(spec);
  });

  // --- Anmeldung per Schlüssel, Rate-Limit, Besitzer, Audit ---
  async function authenticate(req, res, next) {
    const started = Date.now();
    const relPath = req.path; // relativ zu /api/public/v1 (hier eingehängt)
    res.set({ "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow", "X-Request-Id": crypto.randomUUID() });
    res.on("finish", () => {
      // Audit F10: anonyme Fehlversuche über der Bremse schreiben keine Zeile mehr — sonst wüchse
      // das Protokoll (hier und im Zentralprotokoll) ungebremst mit jeder Anfrage ohne Schlüssel.
      if (res.locals.skipAudit) return;
      try {
        store.audit({
          keyId: req.apiKey ? req.apiKey.id : null, method: req.method, route: req.apiRoute || routeOf(relPath), status: res.statusCode,
          errorCode: res.locals.apiErrorCode || null, ip: req.ip, durationMs: Date.now() - started,
        });
        if (Date.now() - lastPrune > 3600 * 1000) {
          lastPrune = Date.now();
          store.prune();
        }
      } catch (err) {
        console.error(JSON.stringify({ at: "public-api.audit", error: err.message }));
      }
    });
    const ip = req.ip || "unbekannt";
    const bearer = /^Bearer\s+(\S+)\s*$/i.exec(req.header("Authorization") || "");
    const found = bearer ? store.lookup(bearer[1]) : { code: "missing" };
    if (!found.row || found.code) {
      const f = failLimiter.hit(ip);
      if (!f.ok) {
        res.locals.skipAudit = true;
        res.set("Retry-After", String(f.retryAfter));
        return fail(res, 429, "rate_limited", "Zu viele fehlgeschlagene Anmeldungen. Bitte später erneut versuchen.", { retryAfter: f.retryAfter });
      }
      if (found.row) req.apiKey = { id: found.row.id }; // nur fürs Audit-Log (widerrufen/abgelaufen)
      res.set("WWW-Authenticate", 'Bearer realm="api"');
      return fail(res, 401, "unauthorized", found.code === "missing"
        ? "API-Schlüssel fehlt. Kopfzeile: Authorization: Bearer <Schlüssel>."
        : "API-Schlüssel ungültig, abgelaufen oder widerrufen.");
    }
    const row = found.row;
    req.apiKey = { id: row.id };
    if (!K.ipAllowed(K.describe(row).ipAllowlist, ip)) return fail(res, 403, "ip_not_allowed", "Dieser Schlüssel ist für diese IP-Adresse nicht freigegeben.");
    const rate = limiter.hit(`k${row.id}`);
    res.set({ "X-RateLimit-Limit": String(rate.limit), "X-RateLimit-Remaining": String(rate.remaining) });
    if (!rate.ok) {
      res.set("Retry-After", String(rate.retryAfter));
      return fail(res, 429, "rate_limited", `Höchstens ${rate.limit} Aufrufe je Minute und Schlüssel.`, { retryAfter: rate.retryAfter });
    }
    // Besitzer aktiv UND dasselbe Konto wie beim Anlegen (owner_uid, Audit C21). Eine Prüfung ohne
    // .check (Test-Ersatz) prüft nur „aktiv".
    let owner;
    if (typeof ownerActive.check === "function") owner = await ownerActive.check(row.owner, row.owner_uid);
    else {
      const active = await ownerActive(row.owner);
      owner = { state: active === null ? "unknown" : active ? "active" : "inactive", uid: null };
    }
    if (owner.state === "unknown") return fail(res, 503, "owner_unknown", "Der Besitzer des Schlüssels lässt sich gerade nicht prüfen (Einstellungen nicht erreichbar). Bitte gleich erneut versuchen.");
    if (owner.state === "inactive") return fail(res, 403, "owner_inactive", "Der Besitzer dieses Schlüssels ist deaktiviert. Der Schlüssel gilt nicht mehr.");
    if (owner.state === "replaced") return fail(res, 403, "owner_replaced", "Der Schlüssel gehört zu einem früheren Konto mit diesem Benutzernamen und gilt nicht mehr.");
    if (owner.state !== "active") return fail(res, 403, "owner_inactive", "Der Besitzer dieses Schlüssels ist deaktiviert. Der Schlüssel gilt nicht mehr.");
    // Altschlüssel ohne uid: beim ersten erfolgreichen Abgleich die heutige uid nachtragen.
    if (!row.owner_uid && owner.uid) store.setOwnerUid(row.id, owner.uid);
    const ownerUid = row.owner_uid || owner.uid || undefined;
    const answer = await PERMS.permissionsFor(row.owner, ownerUid);
    // Kundenkreis des Besitzers (ohne Gruppen: kein Admin-Bypass über den Schlüssel). Nicht
    // feststellbar (settings weg, Modus on) = 503 wie bei gesperrten Rechten, nie offen.
    let scope;
    try {
      scope = await scopes.forUser(row.owner, [], ownerUid);
    } catch {
      return fail(res, 503, "permissions_unavailable", PERMS.LOCKED_MESSAGE);
    }
    const info = K.describe(row);
    req.apiKey = {
      id: row.id, name: row.name, keyHint: row.key_hint, owner: row.owner, ownerName: row.owner_name || row.owner, ownerUid: ownerUid || null, expiresAt: row.expires_at || null,
      scopes: new Set(info.scopes), perms: answer.permissions, locked: PERMS.isLocked(answer), scope,
    };
    store.touch(row.id, ip);
    next();
  }
  app.use(BASE, (req, res, next) => {
    if (req.path === "/openapi.json") return next();
    authenticate(req, res, next).catch(next);
  });

  // Bereich + Besitzer-Rechte.
  function need(scope, perms = []) {
    return (req, res, next) => {
      const k = req.apiKey;
      if (!k.scopes.has(scope)) return fail(res, 403, "insufficient_scope", `Dem Schlüssel fehlt der Bereich „${scope}“.`, { scope });
      for (const p of perms) {
        if (k.perms.has(p)) continue;
        if (k.locked) return fail(res, 503, "permissions_unavailable", PERMS.LOCKED_MESSAGE, { permission: p });
        return fail(res, 403, "forbidden", `Dem Besitzer des Schlüssels fehlt das Recht „${PERMS.labelOf(p)}“.`, { permission: p });
      }
      next();
    };
  }
  function route(name) {
    return (req, res, next) => {
      req.apiRoute = name;
      next();
    };
  }

  // Idempotency-Key (nur POST): gleiche Anfrage → gespeicherte Antwort, andere Anfrage → 422.
  function idempotent(req, res, next) {
    const idemKey = req.header("Idempotency-Key");
    if (idemKey == null) return next();
    if (!/^[A-Za-z0-9_.:-]{1,200}$/.test(idemKey)) return fail(res, 400, "invalid_idempotency_key", "Idempotency-Key: 1–200 Zeichen aus A–Z, a–z, 0–9, _ . : -");
    const hash = crypto.createHash("sha256").update(`${req.method} ${req.path}\n${JSON.stringify(req.body == null ? null : req.body)}`).digest("hex");
    const r = store.idemBegin(req.apiKey.id, idemKey, hash);
    if (r.conflict === "mismatch") return fail(res, 422, "idempotency_mismatch", "Dieser Idempotency-Key wurde schon für eine andere Anfrage benutzt.");
    if (r.conflict === "in_progress") return fail(res, 409, "idempotency_in_progress", "Eine Anfrage mit diesem Idempotency-Key läuft noch.");
    if (r.replay) {
      res.set("Idempotent-Replayed", "true");
      return res.status(r.replay.status).json(r.replay.body);
    }
    const json = res.json.bind(res);
    res.json = (body) => {
      try { store.idemFinish(req.apiKey.id, idemKey, res.statusCode, body); } catch (err) { console.error(JSON.stringify({ at: "public-api.idempotency", error: err.message })); }
      return json(body);
    };
    next();
  }

  const ownerUser = (req) => ({ username: req.apiKey.owner, name: req.apiKey.ownerName, uid: req.apiKey.ownerUid });
  const permReq = (req) => ({ perms: req.apiKey.perms });

  function idParam(raw) {
    const n = Number(raw);
    return /^\d{1,12}$/.test(String(raw)) && Number.isSafeInteger(n) && n > 0 ? n : null;
  }
  // Ticket nur, wenn es existiert, sein Kunde nicht im Papierkorb und im Kundenkreis des Besitzers
  // liegt und der Besitzer es sehen darf.
  function visibleTicket(req, rawId) {
    const id = idParam(rawId);
    if (!id) return null;
    const row = db.prepare("SELECT * FROM tickets WHERE deleted_at IS NULL AND id = ?").get(id);
    if (!row || !req.apiKey.scope.has(row.customer_id) || !VIS.isActiveCustomerId(db, row.customer_id)) return null;
    if (!PERMISSIONS.ticketVisible(permReq(req), row, req.apiKey.owner)) return null;
    return row;
  }
  function visibleCustomer(req, rawId) {
    const id = idParam(rawId);
    if (!id) return null;
    const row = db.prepare("SELECT * FROM customers WHERE id = ?").get(id);
    return row && req.apiKey.scope.has(row.id) && VIS.isActiveCustomerId(db, row.id) ? row : null;
  }

  // --- Wer bin ich ---
  app.get(`${BASE}/me`, route("/me"), (req, res) => {
    const k = req.apiKey;
    res.json({
      data: {
        key: { id: k.id, name: k.name, keyHint: k.keyHint, scopes: [...k.scopes], expiresAt: dto.iso(k.expiresAt) },
        owner: { username: k.owner, name: k.ownerName, permissionsLocked: k.locked },
        rateLimit: { perMinute: rateMax, actionsPerMinute: actionRateMax },
      },
    });
  });

  // --- Tickets lesen ---
  app.get(`${BASE}/tickets`, route("/tickets"), need("tickets:read"), (req, res) => {
    const f = req.query;
    const limit = parseLimit(f.limit);
    if (limit == null) return fail(res, 400, "validation_error", "limit: ganze Zahl von 1 bis 100.");
    const order = f.order == null || f.order === "" ? "newest" : String(f.order);
    if (!["newest", "updated"].includes(order)) return fail(res, 400, "validation_error", "order: newest oder updated.");
    const cur = decodeCursor(f.cursor);
    if (cur.error || (cur.value && (cur.value.o !== order || !Number.isSafeInteger(cur.value.i) || (order === "updated" && !Number.isSafeInteger(cur.value.u))))) {
      return fail(res, 400, "invalid_cursor", "cursor: ungültig oder gehört zu einer anderen Sortierung.");
    }
    const conds = [VIS.activeCustomerSql("t.customer_id", req.apiKey.scope)];
    const params = [];
    const vis = PERMISSIONS.visibilityCondition(permReq(req), req.apiKey.owner);
    if (vis) { conds.push(vis.sql); params.push(...vis.values); }
    if (f.status != null && f.status !== "") {
      const list = String(f.status).split(",").map((s) => s.trim()).filter(Boolean);
      if (!list.length || list.some((s) => !STATUSES.includes(s))) return fail(res, 400, "validation_error", `status: ${STATUSES.join(", ")} (mehrere mit Komma).`);
      conds.push(`t.status IN (${list.map(() => "?").join(",")})`);
      params.push(...list);
    }
    if (f.priority != null && f.priority !== "") {
      if (!PRIORITIES.includes(String(f.priority))) return fail(res, 400, "validation_error", `priority: ${PRIORITIES.join(", ")}.`);
      conds.push("t.priority = ?");
      params.push(String(f.priority));
    }
    if (f.customerId != null && f.customerId !== "") {
      const id = idParam(f.customerId);
      if (!id) return fail(res, 400, "validation_error", "customerId: positive ganze Zahl.");
      conds.push("t.customer_id = ?");
      params.push(id);
    }
    if (f.assignee != null && f.assignee !== "") {
      conds.push("t.assignee = ?");
      params.push(String(f.assignee).slice(0, 150));
    }
    for (const [name, col] of [["updatedSince", "t.updated_at"], ["createdSince", "t.created_at"]]) {
      const t = parseIsoTime(f[name]);
      if (t.error) return fail(res, 400, "validation_error", `${name}: Zeitpunkt nach ISO 8601, z. B. 2026-09-30T08:00:00Z.`);
      if (t.value != null) { conds.push(`${col} >= ?`); params.push(t.value); }
    }
    if (f.q != null && f.q !== "") {
      const like = `%${String(f.q).slice(0, 100)}%`;
      conds.push("(t.title LIKE ? OR t.description LIKE ? OR CAST(t.number AS TEXT) = ?)");
      params.push(like, like, String(f.q).replace(/^t-?/i, "").slice(0, 20));
    }
    let orderSql;
    if (order === "updated") {
      if (cur.value) { conds.push("(t.updated_at > ? OR (t.updated_at = ? AND t.id > ?))"); params.push(cur.value.u, cur.value.u, cur.value.i); }
      orderSql = "t.updated_at ASC, t.id ASC";
    } else {
      if (cur.value) { conds.push("t.id < ?"); params.push(cur.value.i); }
      orderSql = "t.id DESC";
    }
    const rows = db.prepare(`SELECT t.* FROM tickets t WHERE t.deleted_at IS NULL AND ${conds.join(" AND ")} ORDER BY ${orderSql} LIMIT ?`).all(...params, limit + 1);
    const more = rows.length > limit;
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    res.json({
      data: page.map((r) => dto.ticket(r)),
      nextCursor: more && last ? encodeCursor(order === "updated" ? { o: order, u: last.updated_at, i: last.id } : { o: order, i: last.id }) : null,
    });
  });

  app.get(`${BASE}/tickets/:id`, route("/tickets/:id"), need("tickets:read"), (req, res) => {
    const row = visibleTicket(req, req.params.id);
    if (!row) return fail(res, 404, "not_found", "Ticket nicht gefunden.");
    res.json({ data: dto.ticket(row) });
  });

  app.get(`${BASE}/tickets/:id/comments`, route("/tickets/:id/comments"), need("tickets:read"), (req, res) => {
    const row = visibleTicket(req, req.params.id);
    if (!row) return fail(res, 404, "not_found", "Ticket nicht gefunden.");
    const limit = parseLimit(req.query.limit, 100, 200);
    if (limit == null) return fail(res, 400, "validation_error", "limit: ganze Zahl von 1 bis 200.");
    const cur = decodeCursor(req.query.cursor);
    if (cur.error || (cur.value && !Number.isSafeInteger(cur.value.i))) return fail(res, 400, "invalid_cursor", "cursor: ungültig.");
    const rows = db.prepare(`SELECT * FROM ticket_comments WHERE ticket_id = ?${cur.value ? " AND id > ?" : ""} ORDER BY id ASC LIMIT ?`)
      .all(...(cur.value ? [row.id, cur.value.i] : [row.id]), limit + 1);
    const more = rows.length > limit;
    const page = rows.slice(0, limit);
    res.json({ data: page.map((c) => dto.comment(c)), nextCursor: more ? encodeCursor({ i: page[page.length - 1].id }) : null });
  });

  // Aufgaben des Tickets (D3) mit Fortschritt; ohne Verlauf, ohne Vorlage. Das Portal sieht sie nie.
  app.get(`${BASE}/tickets/:id/tasks`, route("/tickets/:id/tasks"), need("tickets:read"), (req, res) => {
    const row = visibleTicket(req, req.params.id);
    if (!row) return fail(res, 404, "not_found", "Ticket nicht gefunden.");
    res.json({ ...dto.tasks(row), nextCursor: null });
  });

  // --- Tickets schreiben (über die Routen der Oberfläche, als Besitzer) ---
  function bodyOf(req, res) {
    const b = req.body;
    if (!b || typeof b !== "object" || Array.isArray(b)) {
      fail(res, 400, "validation_error", "JSON-Objekt im Rumpf erwartet (Content-Type: application/json).");
      return null;
    }
    return b;
  }
  function pick(b, keys) {
    const out = {};
    for (const k of keys) if (b[k] !== undefined) out[k] = b[k];
    return out;
  }

  app.post(`${BASE}/tickets`, route("/tickets"), need("tickets:write", ACTION_PERMS.createTicket), idempotent, async (req, res) => {
    const b = bodyOf(req, res);
    if (!b) return undefined;
    const body = pick(b, ["customerId", "title", "description", "priority", "category", "assignee", "teamId", "reporterName", "reporterEmail"]);
    if (b.dueAt != null && b.dueAt !== "") {
      const t = parseIsoTime(b.dueAt);
      if (t.error || t.value == null) return fail(res, 400, "validation_error", "dueAt: Zeitpunkt nach ISO 8601.");
      body.dueAt = t.value;
    }
    const cid = idParam(body.customerId);
    if (!cid || !visibleCustomer(req, cid)) return fail(res, 400, "validation_error", "customerId: unbekannter oder gelöschter Kunde.");
    const r = await dispatcher.call({ method: "POST", path: "/api/tickets", body, user: ownerUser(req) });
    if (r.status !== 201 || !r.data || !r.data.id) return internalError(res, r);
    const row = db.prepare("SELECT * FROM tickets WHERE deleted_at IS NULL AND id = ?").get(r.data.id);
    res.set("Location", `${apiRoot}/tickets/${r.data.id}`);
    return res.status(201).json({ data: dto.ticket(row) });
  });

  app.post(`${BASE}/tickets/:id/status`, route("/tickets/:id/status"), need("tickets:write", ACTION_PERMS.setStatus), idempotent, async (req, res) => {
    const row = visibleTicket(req, req.params.id);
    if (!row) return fail(res, 404, "not_found", "Ticket nicht gefunden.");
    const b = bodyOf(req, res);
    if (!b) return undefined;
    if (!STATUSES.includes(b.status)) return fail(res, 400, "validation_error", `status: ${STATUSES.join(", ")}.`);
    const r = await dispatcher.call({ method: "PATCH", path: `/api/tickets/${row.id}`, body: { status: b.status }, user: ownerUser(req) });
    if (r.status !== 200) return internalError(res, r);
    return res.json({ data: dto.ticket(db.prepare("SELECT * FROM tickets WHERE deleted_at IS NULL AND id = ?").get(row.id)) });
  });

  // Aufgabe abhaken (oder mit { "done": false } wieder öffnen). Läuft über die Route der Oberfläche
  // (Verlaufseintrag „Aufgabe erledigt“, Rechte des Besitzers); wiederholen ändert nichts.
  app.post(`${BASE}/tickets/:id/tasks/:taskId/done`, route("/tickets/:id/tasks/:taskId/done"), need("tickets:write", ACTION_PERMS.taskDone), idempotent, async (req, res) => {
    const row = visibleTicket(req, req.params.id);
    if (!row) return fail(res, 404, "not_found", "Ticket nicht gefunden.");
    const taskId = idParam(req.params.taskId);
    const task = taskId ? db.prepare("SELECT id FROM ticket_checklist WHERE id = ? AND ticket_id = ?").get(taskId, row.id) : null;
    if (!task) return fail(res, 404, "not_found", "Aufgabe nicht gefunden.");
    const b = bodyOf(req, res);
    if (!b) return undefined;
    if (b.done !== undefined && typeof b.done !== "boolean") return fail(res, 400, "validation_error", "done: true oder false.");
    const r = await dispatcher.call({ method: "PATCH", path: `/api/checklist/${task.id}`, body: { done: b.done !== false }, user: ownerUser(req) });
    if (r.status !== 200) return internalError(res, r);
    const fresh = db.prepare("SELECT * FROM tickets WHERE deleted_at IS NULL AND id = ?").get(row.id);
    const all = dto.tasks(fresh);
    return res.json({ data: all.data.find((t) => t.id === task.id), summary: all.summary });
  });

  app.post(`${BASE}/tickets/:id/comments`, route("/tickets/:id/comments"), need("comments:write", ACTION_PERMS.comment), idempotent, async (req, res) => {
    const row = visibleTicket(req, req.params.id);
    if (!row) return fail(res, 404, "not_found", "Ticket nicht gefunden.");
    const b = bodyOf(req, res);
    if (!b) return undefined;
    if (b.internal !== undefined && typeof b.internal !== "boolean") return fail(res, 400, "validation_error", "internal: true oder false.");
    if (b.notifyReporter !== undefined && typeof b.notifyReporter !== "boolean") return fail(res, 400, "validation_error", "notifyReporter: true oder false.");
    // Vorgabe: interne Notiz. Öffentlich (und per Mail an den Melder) nur ausdrücklich.
    const internal = b.internal !== false;
    if (internal && b.notifyReporter) return fail(res, 400, "validation_error", "notifyReporter geht nur mit internal: false.");
    const r = await dispatcher.call({
      method: "POST", path: `/api/tickets/${row.id}/comments`, user: ownerUser(req),
      body: { body: b.body, internal, sendMail: !!b.notifyReporter },
    });
    if (r.status !== 201 || !r.data || !r.data.id) return internalError(res, r);
    const c = db.prepare("SELECT * FROM ticket_comments WHERE id = ?").get(r.data.id);
    return res.status(201).json({ data: dto.comment(c), mail: r.data.mail ? { sent: !!r.data.mail.sent } : null });
  });

  app.post(`${BASE}/tickets/:id/time`, route("/tickets/:id/time"), need("time:write", ACTION_PERMS.time), idempotent, async (req, res) => {
    const row = visibleTicket(req, req.params.id);
    if (!row) return fail(res, 404, "not_found", "Ticket nicht gefunden.");
    const b = bodyOf(req, res);
    if (!b) return undefined;
    // Kein `author`: die Zeit gehört immer dem Besitzer des Schlüssels.
    const body = pick(b, ["minutes", "description", "workedOn", "activityType", "startedAt", "endedAt", "internalNote"]);
    const r = await dispatcher.call({ method: "POST", path: `/api/tickets/${row.id}/time`, body, user: ownerUser(req) });
    if (r.status !== 201 || !r.data || !r.data.id) return internalError(res, r);
    const e = db.prepare("SELECT id, ticket_id, minutes, worked_on, activity_type, description, author FROM time_entries WHERE id = ?").get(r.data.id);
    return res.status(201).json({
      data: { id: e.id, ticketId: e.ticket_id, minutes: e.minutes, workedOn: e.worked_on, activityType: e.activity_type, description: e.description, author: e.author },
    });
  });

  // --- Kunden (lokaler Spiegel des Kundenstamms, vorher frisch abgeglichen) ---
  async function freshCustomers() {
    if (!canCall("customers") || !sync) return;
    try { await sync.ensureFresh(); } catch { /* Spiegel bleibt, wie er ist */ }
  }
  function openCounts(req, ids) {
    if (!ids.length) return new Map();
    const vis = PERMISSIONS.visibilityCondition(permReq(req), req.apiKey.owner);
    const rows = db.prepare(`SELECT t.customer_id AS id, COUNT(*) AS n FROM tickets t WHERE t.deleted_at IS NULL AND t.status NOT IN ('geloest','geschlossen')
        AND t.customer_id IN (${ids.map(() => "?").join(",")})${vis ? ` AND ${vis.sql}` : ""} GROUP BY t.customer_id`)
      .all(...ids, ...(vis ? vis.values : []));
    return new Map(rows.map((r) => [r.id, r.n]));
  }

  app.get(`${BASE}/customers`, route("/customers"), need("customers:read"), async (req, res) => {
    const limit = parseLimit(req.query.limit);
    if (limit == null) return fail(res, 400, "validation_error", "limit: ganze Zahl von 1 bis 100.");
    const cur = decodeCursor(req.query.cursor);
    if (cur.error || (cur.value && !Number.isSafeInteger(cur.value.i))) return fail(res, 400, "invalid_cursor", "cursor: ungültig.");
    await freshCustomers();
    const conds = ["COALESCE(active, 1) = 1", req.apiKey.scope.sql("id")];
    const params = [];
    if (req.query.q != null && req.query.q !== "") { conds.push("name LIKE ?"); params.push(`%${String(req.query.q).slice(0, 100)}%`); }
    if (cur.value) { conds.push("id > ?"); params.push(cur.value.i); }
    const rows = db.prepare(`SELECT * FROM customers WHERE ${conds.join(" AND ")} ORDER BY id ASC LIMIT ?`).all(...params, limit + 1);
    const more = rows.length > limit;
    const page = rows.slice(0, limit);
    const counts = openCounts(req, page.map((r) => r.id));
    res.json({ data: page.map((r) => dto.customer(r, counts.get(r.id) || 0)), nextCursor: more ? encodeCursor({ i: page[page.length - 1].id }) : null });
  });

  app.get(`${BASE}/customers/:id`, route("/customers/:id"), need("customers:read"), async (req, res) => {
    await freshCustomers();
    const row = visibleCustomer(req, req.params.id);
    if (!row) return fail(res, 404, "not_found", "Kunde nicht gefunden.");
    res.json({ data: dto.customer(row, openCounts(req, [row.id]).get(row.id) || 0) });
  });

  // --- Geräte (doku, nur Grunddaten; Seriennummer/IP nur mit devices:details; nie Zugangsdaten) ---
  app.get(`${BASE}/customers/:id/devices`, route("/customers/:id/devices"), need("devices:read"), async (req, res) => {
    const row = visibleCustomer(req, req.params.id);
    if (!row) return fail(res, 404, "not_found", "Kunde nicht gefunden.");
    if (!row.central_id || !canCall("doku")) return res.json({ data: [], available: false, reason: !row.central_id ? "nicht-im-kundenstamm" : "keine-anbindung" });
    const details = req.apiKey.scopes.has("devices:details");
    let data;
    try {
      const r = await serviceFetch("doku", `${String(dokuUrl).replace(/\/+$/, "")}/api/internal/customers/${encodeURIComponent(row.central_id)}/devices`, {
        fetch: doFetch,
        iss: "tickets",
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(5000),
      });
      if (r.status === 404) return res.json({ data: [], available: false, reason: "nicht-in-der-dokumentation" });
      if (!r.ok) throw new Error(`http-${r.status}`);
      data = await r.json();
    } catch {
      return fail(res, 503, "upstream_unavailable", "Die Dokumentation ist gerade nicht erreichbar.");
    }
    const list = data && Array.isArray(data.devices) ? data.devices.slice(0, 1000) : [];
    const str = (v, n) => (v == null || v === "" ? null : String(v).slice(0, n));
    // Positivliste: nur diese Felder, egal was doku künftig mitliefert.
    res.json({
      data: list.map((d) => ({
        key: str(d.key, 40), source: str(d.source, 20), name: str(d.name, 200), kind: str(d.kind, 120), location: str(d.location, 200), url: str(d.url, 500),
        ...(details ? { serial: str(d.serial, 120), ip: str(d.ip, 64) } : {}),
      })),
      available: true,
    });
  });

  // --- RMM (Paket api-rmm): Inventar, Software, Richtlinie, Alarme, Skripte, Befehle, Jobs, Kundenzähler ---
  require("./public-api-rmm").installRmm(app, {
    BASE, db, VIS, fail, need, route, idempotent, idParam, dokuUrl, doFetch,
    actionLimiter: K.createLimiter({ max: actionRateMax, windowMs: 60000 }),
  });

  // Unbekannter Pfad unter /api/public/v1: einheitlicher Fehler statt der allgemeinen 404.
  app.all(`${BASE}/*`, (req, res) => fail(res, 404, "not_found", "Unbekannter Endpunkt. Beschreibung: /api/public/v1/openapi.json"));

  // Fehler (auch kaputtes JSON aus express.json) im einheitlichen Format, ohne Interna.
  app.use(BASE, (err, req, res, next) => {
    if (res.headersSent) return next(err);
    const status = Number.isInteger(err && err.status) && err.status >= 400 && err.status < 500 ? err.status : 500;
    if (status === 500) console.error(JSON.stringify({ at: "public-api", error: (err && err.message) || String(err) }));
    if (status === 413) return fail(res, 413, "payload_too_large", "Rumpf zu groß (höchstens 256 KB).");
    if (status >= 400 && status < 500) return fail(res, 400, "invalid_json", "Rumpf ist kein gültiges JSON.");
    return fail(res, 500, "internal_error", "Interner Fehler.");
  });

  return { store, dispatcher };
}

module.exports = { install, routeOf, encodeCursor, decodeCursor, ACTION_PERMS, BASE };
