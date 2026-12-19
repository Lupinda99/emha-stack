// Console-API: die Operations Console lebt im Dienst `customers` (kein neuer Dienst, kein
// Broker). Caddy reicht `/api/console/*` von JEDEM App-Host hierher weiter, damit die App-Shell
// überall same-origin arbeitet — CSP bleibt `'self'`, kein CORS, kein Hostname im Code.
//
// ZWEI VERTRAUENSMODELLE AUF EINEM PORT, strikt getrennt:
//   /api/internal/*  vertraut dem geteilten Kundenstamm-Secret und IGNORIERT alle X-Authentik-*.
//   /api/console/*   vertraut den Identitätsheadern — aber nur, wenn die Anfrage das DRITTE
//                    Geheimnis `CONSOLE_PROXY_SECRET` trägt, das ausschließlich Caddy kennt.
// Ohne diese Trennung könnte jeder Container im Netz `edge`, der das Kundenstamm-Secret kennt,
// sich selbst `X-Authentik-Groups: admins` setzen und wäre Administrator der ganzen Console
// (Sicherheitsbericht 3.1). Es gibt deshalb KEINE Oder-Verknüpfung der beiden Geheimnisse; eine
// leere Variable schließt die Console (503), sie öffnet sie nicht.
//
// Rechte: `admins` sieht alles, `return True`-Module sehen alle, sonst entscheidet `tool-<slug>`.
// Ein Modul, für das der Nutzer nicht berechtigt ist, wird NIE angefragt.
"use strict";

const express = require("express");
const crypto = require("crypto");
const { callerApp } = require("@emha/stack-core/service-auth");

const { listModules, allowedSlugs, bySlug, isAllowed, moduleUrl, allowedWithCapability } = require("./lib/console/modules");
const { deadlines: fristenDeadlines, parseDays: parseFristenDays } = require("./lib/console/deadlines");
const { createCache } = require("./lib/console/cache");
const { attention } = require("./lib/console/attention");
const { search } = require("./lib/console/search");
const { readPrefs, mergePrefs, pushRecent } = require("./lib/console/prefs");
const { timeline } = require("./lib/console/timeline");
const { ingest } = require("./lib/console/events");
const { overview, retry: retryOutbox } = require("./lib/console/event-overview");
const { today } = require("./lib/console/today");
const attentionState = require("./lib/console/attention-state");
const inbox = require("./lib/console/inbox");
const { zoneOf } = require("./lib/console/clock");
const { recordSyncStatus } = require("./lib/reconcile");
const { callModule } = require("./lib/console/fanout");
const { circleKey, scopePrefs } = require("./lib/console/scope-filter");
const { related } = require("./lib/console/related");
const { parseRelatedQuery } = require("@emha/stack-core/object-ref");
const { assistantCatalog } = require("./lib/console/assistant-catalog");
const STACK_PERMS = require("@emha/stack-core/stack-perms");

const QUICK_TTL_MS = 15000;
// Startseite „Meine Tickets": zwei Zahlen je Nutzer, das Dashboard fragt sie einmal je Minute ab.
const MY_TICKETS_TTL_MS = 15000;
// Mengenbegrenzung je Nutzer. Jede Suchanfrage löst einen Fan-out an bis zu acht Dienste aus und
// umgeht wegen der Suchzeichenkette im Schlüssel den Cache — ohne Bremse kann ein Skript im
// Browser eines angemeldeten Nutzers den halben Stack fluten (Review 1, Sicherheit A6).
const SEARCH_LIMIT_PER_MIN = 60;
const ATTENTION_LIMIT_PER_MIN = 30;
// Glocke (Heute-Runde 2026-09-26; Limit 2026-09-30 von 60 auf 240 angehoben, 429 bei normalem Klicken): jede offene Seite fragt den Zähler einmal je Minute ab, „Heute"
// beim Öffnen des Panels. Beides läuft über den gecachten Fan-out; die Bremse fängt nur Ausreißer
// (viele Tabs, ein Skript). Schreibende Aufrufe (gelesen, quittieren) sind billig, aber auch begrenzt.
const BELL_LIMIT_PER_MIN = 240; // Zähler (/bell), eigenes Kontingent; der Client fragt höchstens alle 20 s je Tab, das Limit fängt Tab-Massen und Skripte
const PANEL_LIMIT_PER_MIN = 60; // Panel (/today, /inbox); die Glocke lädt höchstens alle 30 s neu
const BELL_WRITE_LIMIT_PER_MIN = 120;
// Chip „Verknüpft" (Paket objektref): je Ansicht ein bis zwei Chips, jeder lädt einmal beim
// Sichtbarwerden und dann 30 s aus dem Cache. Die Bremse fängt Skripte und Tab-Massen.
const RELATED_LIMIT_PER_MIN = 120;
const RATE_WINDOW_MS = 60000;

// Gleitendes Fenster im Arbeitsspeicher, wie `rateLimit.perUser` in know. Ein Neustart setzt es
// zurück; das ist in Ordnung, es geht um Bremsen, nicht um Buchhaltung.
function createRateLimiter({ limit, windowMs = RATE_WINDOW_MS, now = () => Date.now(), maxKeys = 2000 } = {}) {
  const hits = new Map();
  return function take(key) {
    const t = now();
    const list = (hits.get(key) || []).filter((ts) => t - ts < windowMs);
    if (list.length >= limit) {
      hits.set(key, list);
      return { ok: false, retryAfter: Math.max(1, Math.ceil((windowMs - (t - list[0])) / 1000)) };
    }
    list.push(t);
    hits.set(key, list);
    if (hits.size > maxKeys) {
      for (const [k, v] of hits) {
        if (!v.length || t - v[v.length - 1] >= windowMs) hits.delete(k);
        if (hits.size <= maxKeys) break;
      }
    }
    return { ok: true };
  };
}

function timingSafeEqual(got, want) {
  const a = Buffer.from(got || "");
  const b = Buffer.from(want || "");
  if (b.length === 0 || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

// `credentials` ist die einzige Schnellaktion mit einer feineren Rechtestufe als „Modul sichtbar":
// sie setzt doku-Recht voraus und fällt weg, sobald der Nutzer in `doku-no-secrets` steht.
function maySeeCredentials(groups) {
  if (groups.includes("doku-no-secrets")) return false;
  return groups.includes("admins") || groups.includes("tool-doku");
}

function quickActions(customerId, groups, env) {
  const out = [];
  const add = (key, slug, label, url) => {
    if (!isAllowed(bySlug(slug), groups)) return;
    out.push({ key, label, url });
  };
  const id = encodeURIComponent(customerId);
  add("ticket", "tickets", "Ticket anlegen", `${moduleUrl("tickets", env)}/#/new?customer=${id}`);
  add("devices", "doku", "Geräte", `${moduleUrl("doku", env)}/?customer=${id}#/geraete`);
  add("doku", "doku", "Dokumentation", `${moduleUrl("doku", env)}/?customer=${id}#/kunde`);
  add("runbook", "runbooks", "Runbooks", `${moduleUrl("runbooks", env)}/#/runs?customer=${id}`);
  add("monitoring", "status", "Monitoring", `${moduleUrl("status", env)}/#/monitors?customer=${id}`);
  if (maySeeCredentials(groups)) add("credentials", "doku", "Zugänge", `${moduleUrl("doku", env)}/?customer=${id}#/zugangsdaten`);
  return out;
}

// Der aktive Kunde aus den Prefs ist ein ANZEIGE-Zustand. Er darf nie eine Rechteentscheidung
// tragen; jede Prüfung leitet den Kunden aus dem eigenen Pfad-/Query-Parameter ab.
function activeCustomerOf(db, username) {
  const prefs = readPrefs(db, username);
  return prefs.activeCustomer;
}

function liveCustomer(db, id) {
  const row = db.prepare("SELECT * FROM customers WHERE id = ?").get(String(id || ""));
  if (!row || row.merged_into || row.purged_at) return null;
  return row;
}

function createConsoleRouter({ db, consoleSecret, fetchImpl, timeoutMs, env = process.env, cache = createCache(), authUser, permissionsFor = STACK_PERMS.permissionsFor } = {}) {
  const router = express.Router();

  // Fail-closed: ohne konfiguriertes Console-Geheimnis antwortet die Console gar nicht. Das ist
  // der Zustand vor dem Caddy-Rollout — besser eine klare Absage als eine offene Tür.
  router.use((req, res, next) => {
    const want = typeof consoleSecret === "function" ? consoleSecret() : consoleSecret;
    if (!want) return res.status(503).json({ error: "Console nicht konfiguriert" });
    if (!timingSafeEqual(req.header("X-Console-Auth"), want)) return res.status(401).json({ error: "Nicht berechtigt" });
    next();
  });

  const searchLimiter = createRateLimiter({ limit: SEARCH_LIMIT_PER_MIN });
  const attentionLimiter = createRateLimiter({ limit: ATTENTION_LIMIT_PER_MIN });
  // Eigenes Kontingent: jeder Dashboard-Start fragt /attention und /deadlines (Durchklick 2026-12-08 Nr. 26).
  const deadlinesLimiter = createRateLimiter({ limit: ATTENTION_LIMIT_PER_MIN });
  const myTicketsLimiter = createRateLimiter({ limit: ATTENTION_LIMIT_PER_MIN });
  const assistantLimiter = createRateLimiter({ limit: ATTENTION_LIMIT_PER_MIN });
  // Ohne Benutzernamen (theoretisch: Caddy hat ihn nicht gesetzt) zählt die Anfrage auf einen
  // gemeinsamen Topf — nie gar nicht.
  const limitBy = (limiter) => (req, res, next) => {
    const r = limiter(authUser(req).username || "(anonym)");
    if (r.ok) return next();
    res.setHeader("Retry-After", String(r.retryAfter));
    return res.status(429).json({ error: "Zu viele Anfragen. Bitte einen Moment warten." });
  };

  const ctx = (req) => {
    const user = authUser(req);
    // uid: Authentik-Uid, reist als X-Console-Uid zu den Modulen (Kundenkreis, forUser braucht sie).
    return { user, groups: user.groups, username: user.username, uid: STACK_PERMS.uidOf(req) };
  };
  // Kundenkreis (Rechte je Kunde): req.scope setzt der Riegel in server.js vor diesem Router. Die Console-Funktionen
  // filtern das zusammengeführte Ergebnis der Module damit ein zweites Mal (Schutznetz) und nehmen den Kreis in
  // den Cache-Schlüssel auf. Fehlt es (Router ohne Riegel), ist das ein Programmierfehler: 500 statt offen.
  const scopeOf = (req) => {
    if (!req.scope) throw new Error("console-api: req.scope fehlt (Kundenkreis-Riegel nicht vorgeschaltet)");
    return req.scope;
  };
  const fanoutOpts = (c, req) => ({ fetchImpl, cache, timeoutMs, env, groups: c.groups, actor: c.username, uid: c.uid, scope: scopeOf(req) });
  // Ein ausdrücklich genannter Kunde (?customer=) muss im Kundenkreis liegen: fremd = 404 wie eine unbekannte ID.
  const requireCustomerParam = (req, res, id) => {
    if (id && !scopeOf(req).has(id)) {
      res.status(404).json({ error: "Nicht gefunden" });
      return false;
    }
    return true;
  };

  // Rechte des Aufrufers aus den Rollen (Einstellungen), für Einträge mit eigenem Recht: die Queue, "Heute", die
  // Glocke und die Timeline lassen weg, was er ohne dieses Recht nicht sehen darf (z. B. rmm.view). Admins:
  // null (alles, ohne Nachfrage). Ohne Rechteauskunft die leere Menge — fail-closed.
  async function permsOf(c, req) {
    if (c.groups.includes("admins")) return null;
    try {
      const answer = await permissionsFor(c.username, STACK_PERMS.uidOf(req));
      return answer && answer.permissions instanceof Set ? answer.permissions : new Set();
    } catch {
      return new Set();
    }
  }

  router.get("/nav", (req, res) => {
    const c = ctx(req);
    res.json({
      user: { username: c.user.username, name: c.user.name, email: c.user.email, isAdmin: c.user.isAdmin },
      modules: listModules(c.groups, env),
      prefs: scopePrefs(readPrefs(db, c.username), scopeOf(req)),
    });
  });

  // express.Router() erbt die Promise-Hülle aus server.js nicht: ohne sie hinge eine Anfrage, deren
  // async-Handler ablehnt (z. B. Datenbankfehler), ohne Antwort. Fehler gehen an die zentrale
  // Fehlerbehandlung der App (500 ohne Interna).
  const safe = (handler) => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);

  router.get("/attention", limitBy(attentionLimiter), safe(async (req, res) => {
    const c = ctx(req);
    const result = await attention(db, {
      ...fanoutOpts(c, req),
      perms: await permsOf(c, req),
      customer: req.query.customer ? String(req.query.customer).slice(0, 64) : null,
      mine: req.query.mine === "1" || req.query.mine === "true",
      // Ein Aufrufer, der beide Sichten braucht (Dashboard), bekommt "items" (alles) und "mine"
      // aus demselben Fan-out zurueck, statt zwei komplette Anfragen zu schicken.
      includeMine: req.query.includeMine === "1" || req.query.includeMine === "true",
      username: c.username,
    });
    res.json(result);
  }));

  // Startseite „Meine Tickets" (2026-09-29): mir zugewiesen und in meinen Gruppen, gezählt vom
  // Service Desk für den Aufrufer (X-Console-Actor). Ohne Recht auf tickets wird nicht gefragt (403),
  // ein Ausfall ist 502 — das Dashboard zeigt dann „nicht verfügbar" statt einer falschen Null.
  // Der Kunde ist wie überall nur ein Anzeige-Vorfilter (zentrale Kennung).
  router.get("/my-tickets", limitBy(myTicketsLimiter), safe(async (req, res) => {
    const c = ctx(req);
    if (!needUser(c, res)) return;
    if (!isAllowed(bySlug("tickets"), c.groups)) return res.status(403).json({ error: "Kein Zugriff auf den Service Desk" });
    const customer = req.query.customer ? String(req.query.customer).trim().slice(0, 64) : "";
    // Kundenkreis: ein fremder Kunde im Filter ist 404 wie ein unbekannter; der Kreis steht im Schlüssel.
    if (!requireCustomerParam(req, res, customer)) return;
    const key = `my-tickets:${c.username}:${customer}:${circleKey(req.scope)}`;
    const cached = cache.get(key);
    if (cached !== undefined) return res.json(cached);
    const pathname = `/api/internal/my-tickets${customer ? `?customer=${encodeURIComponent(customer)}` : ""}`;
    const r = await callModule("tickets", pathname, { actor: c.username, groups: c.groups, uid: c.uid, timeoutMs, fetchImpl });
    const d = r.ok && r.data && typeof r.data === "object" ? r.data : null;
    const count = (v) => (Number.isInteger(v) && v >= 0 ? v : null);
    if (!d || count(d.assigned) === null || count(d.groups) === null) return res.status(502).json({ error: "Service Desk nicht erreichbar" });
    const out = { assigned: d.assigned, groups: d.groups, hasGroups: d.hasGroups === true, canCreate: d.canCreate === true };
    cache.set(key, out, MY_TICKETS_TTL_MS);
    res.json(out);
  }));

  // „Verknüpft" (Paket objektref): zu einer Objektreferenz die Verknüpfungen aus allen Modulen, die
  // der Nutzer sehen darf (lib/console/related.js). Abfrage als eigener, ablehnender Schritt: eine
  // ungültige Referenz ist 400 und fragt kein Modul. `customer` ist nur Kontext für Eingrenzung und
  // Deep-Links, keine Autorisierung — die Module prüfen die Rechte des Aufrufers selbst.
  const relatedLimiter = createRateLimiter({ limit: RELATED_LIMIT_PER_MIN });
  router.get("/related", limitBy(relatedLimiter), safe(async (req, res) => {
    const c = ctx(req);
    if (!needUser(c, res)) return;
    const v = parseRelatedQuery(req.query);
    if (!v.ok) return res.status(400).json({ error: v.error });
    res.json(await related(db, { ...fanoutOpts(c, req), query: v, isLiveCustomer: (id) => !!liveCustomer(db, id) }));
  }));

  // Sammel-Katalog des Assistenten (Paket P5): die Übergabe-Ziele aller Apps, die dieser Nutzer
  // sehen und benutzen darf (Gruppen für den Zugang, Rechte aus den Rollen für die Aktion). Der
  // Browser (shared/assistant-widget.js) holt ihn einmal je Sitzung und reicht ihn an
  // /api/assistant/interpret der App weiter; ausgeführt wird dadurch nichts — es sind nur Ziele.
  router.get("/assistant-catalog", limitBy(assistantLimiter), safe(async (req, res) => {
    const c = ctx(req);
    res.json(await assistantCatalog({ ...fanoutOpts(c, req), permissionsFor: (user) => permissionsFor(user, STACK_PERMS.uidOf(req)) }));
  }));

  router.get("/search", limitBy(searchLimiter), safe(async (req, res) => {
    const c = ctx(req);
    // Der Kunde kommt aus dem Query, sonst aus den Prefs — in beiden Fällen nur als Vorfilter
    // der Anzeige. Die Zielroute prüft ihr Recht selbst.
    const queryCustomer = req.query.customer ? String(req.query.customer).slice(0, 64) : null;
    let active = null;
    if (queryCustomer) {
      const row = liveCustomer(db, queryCustomer);
      // Kundenkreis: ein fremder Kunde wird wie ein unbekannter behandelt (kein Name, keine Aktion „Neues Ticket für …“).
      active = row && scopeOf(req).has(row.id) ? { id: row.id, name: row.name, number: row.number } : null;
    } else {
      const fromPrefs = activeCustomerOf(db, c.username);
      active = fromPrefs && scopeOf(req).has(fromPrefs.id) ? fromPrefs : null;
    }
    const result = await search(db, { ...fanoutOpts(c, req), q: req.query.q, limit: req.query.limit, customer: active });
    res.json(result);
  }));

  // Fristen-Zentrale (Paket P17 fristen): dieselbe Zusammenführung wie in der Kundenakte, hier für das
  // Dashboard (Kachel „Fristen ≤ 30 Tage" über ALLE Kunden — ohne `customer`). `count=1` reicht nur Zahlen
  // weiter (kein Zeilenmaterial an eine Kachel). Nur Module, die der Nutzer sehen darf; ein Ausfall steht in
  // `degraded`, nie als stille Null.
  router.get("/deadlines", limitBy(deadlinesLimiter), safe(async (req, res) => {
    const c = ctx(req);
    const parsed = parseFristenDays(req.query.days);
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    let customer = null;
    if (req.query.customer) {
      const row = liveCustomer(db, String(req.query.customer).slice(0, 64));
      if (!row || !scopeOf(req).has(row.id)) return res.status(404).json({ error: "Nicht gefunden" });
      customer = row.id;
    }
    const mods = allowedWithCapability("deadlines", c.groups);
    const result = await fristenDeadlines({ mods, customer, days: parsed.days, fetchImpl, timeoutMs, cache, actor: c.username, groups: c.groups, uid: c.uid, scope: scopeOf(req) });
    if (req.query.count === "1" || req.query.count === "true") {
      return res.json({ due30: result.due30, overdue: result.overdue, total: result.total, degraded: result.degraded, days: result.days, checkedAt: result.checkedAt });
    }
    res.json(result);
  }));

  router.get("/customers/:id/quick", (req, res) => {
    const c = ctx(req);
    const row = liveCustomer(db, req.params.id);
    if (!row) return res.status(404).json({ error: "Nicht gefunden" });
    const key = `quick:${row.id}`;
    let base = cache.get(key);
    if (base === undefined) {
      const contact = db
        .prepare("SELECT name, email, phone, mobile FROM contacts WHERE customer_id = ? AND deleted_at IS NULL ORDER BY is_primary DESC, created_at ASC LIMIT 1")
        .get(row.id);
      base = {
        customer: { id: row.id, name: row.name, number: row.number, status: row.status, city: row.city },
        primaryContact: contact ? { name: contact.name, email: contact.email, phone: contact.phone || contact.mobile } : null,
      };
      cache.set(key, base, QUICK_TTL_MS);
    }
    res.json({ ...base, actions: quickActions(row.id, c.groups, env) });
  });

  router.get("/prefs", (req, res) => {
    res.json({ prefs: scopePrefs(readPrefs(db, ctx(req).username), scopeOf(req)) });
  });

  router.put("/prefs", (req, res) => {
    const c = ctx(req);
    if (!c.username) return res.status(400).json({ error: "Kein Benutzer im Kontext" });
    res.json({ prefs: scopePrefs(mergePrefs(db, c.username, req.body), scopeOf(req)) });
  });

  router.post("/recent", (req, res) => {
    const c = ctx(req);
    if (!c.username) return res.status(400).json({ error: "Kein Benutzer im Kontext" });
    const b = req.body || {};
    const result = pushRecent(db, c.username, { customer: b.customer, module: b.module, groups: c.groups });
    if (result.error) return res.status(400).json({ error: result.error });
    res.json({ prefs: scopePrefs(result.value, scopeOf(req)) });
  });

  router.get("/timeline", safe(async (req, res) => {
    const c = ctx(req);
    // Ereignisse mit eigenem Recht im Katalog (Zugangsdaten eingesehen, Einmal-Geheimnis abgerufen …)
    // nur mit diesem Recht (lib/console/timeline.js). Ohne Rechteauskunft: gesperrt (fail-closed).
    const perms = await permsOf(c, req);
    res.json(timeline(db, {
      customer: req.query.customer ? String(req.query.customer).slice(0, 64) : null,
      limit: req.query.limit,
      groups: c.groups,
      scope: scopeOf(req),
      app: typeof req.query.app === "string" && /^[a-z][a-z0-9-]{0,31}$/.test(req.query.app) ? req.query.app : null,
      perms,
    }));
  }));

  // --- Glocke: „Heute" und Posteingang (Heute-Runde 2026-09-26) -------------------------------
  // „Heute" ist die Attention Queue nach Fälligkeit, mit dem Nutzerzustand quittiert/zurückgestellt
  // (lib/console/today.js). Der Posteingang sind persönliche Meldungen aus settings
  // (lib/console/inbox.js), gefiltert auf die Module, die der Nutzer jetzt sehen darf.
  const bellLimiter = createRateLimiter({ limit: BELL_LIMIT_PER_MIN });
  const panelLimiter = createRateLimiter({ limit: PANEL_LIMIT_PER_MIN });
  const bellWriteLimiter = createRateLimiter({ limit: BELL_WRITE_LIMIT_PER_MIN });
  const needUser = (c, res) => {
    if (c.username) return true;
    res.status(400).json({ error: "Kein Benutzer im Kontext" });
    return false;
  };

  router.get("/today", limitBy(panelLimiter), safe(async (req, res) => {
    const c = ctx(req);
    res.json(await today(db, { ...fanoutOpts(c, req), perms: await permsOf(c, req), username: c.username }));
  }));

  // Zähler der Glocke: ungelesen im Posteingang plus aktive „Heute"-Einträge (überfällig und heute
  // fällig). Die nächsten 48 h zählen nicht mit — sie stehen im Panel, sind aber noch nicht dran.
  // `severe` (Design-Runde 2, Nachbesserung d2-fix) zählt dieselben zwei Buckets nur für
  // Kritisch+Warnung — die Glocke zeigt im roten Punkt nur diese, Hinweise bleiben außen vor.
  router.get("/bell", limitBy(bellLimiter), safe(async (req, res) => {
    const c = ctx(req);
    const unread = inbox.unreadCount(db, c.username, { apps: allowedSlugs(c.groups), scope: scopeOf(req) });
    let due = null;
    try {
      const t = await today(db, { ...fanoutOpts(c, req), perms: await permsOf(c, req), username: c.username });
      due = { overdue: t.counts.overdue, today: t.counts.today, soon: t.counts.soon, degraded: t.degraded.length, severe: t.counts.severe };
    } catch {
      due = null; // Fan-out gescheitert: der Posteingang zählt trotzdem.
    }
    res.json({ unread, due });
  }));

  router.post("/attention/state", limitBy(bellWriteLimiter), (req, res) => {
    const c = ctx(req);
    if (!needUser(c, res)) return;
    const v = attentionState.validateStateChange(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    res.json(attentionState.applyStateChange(db, c.username, v.value, { tz: zoneOf(env) }));
  });

  router.get("/inbox", limitBy(panelLimiter), (req, res) => {
    const c = ctx(req);
    // Kundenkreis: Liste und Zähler nur mit Meldungen, deren Kunde im Kreis liegt (lib/console/inbox.js, Kopf).
    const opts = { apps: allowedSlugs(c.groups), scope: scopeOf(req) };
    const page = inbox.list(db, c.username, { ...opts, before: req.query.before, limit: req.query.limit });
    res.json({ ...page, unread: inbox.unreadCount(db, c.username, opts) });
  });

  router.post("/inbox/read", limitBy(bellWriteLimiter), (req, res) => {
    const c = ctx(req);
    if (!needUser(c, res)) return;
    const v = inbox.validateRead(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    // Kundenkreis: markiert und gezählt werden nur Zeilen, die das Konto sieht.
    const scope = scopeOf(req);
    const changed = inbox.markRead(db, c.username, v.value, { scope });
    res.json({ changed, unread: inbox.unreadCount(db, c.username, { apps: allowedSlugs(c.groups), scope }) });
  });

  // Modulliste für Debug-Zwecke der Shell: welche Module sieht dieser Nutzer überhaupt.
  router.get("/modules", (req, res) => {
    const c = ctx(req);
    res.json({ modules: listModules(c.groups, env), allowed: allowedSlugs(c.groups) });
  });

  router.use((req, res) => res.status(404).json({ error: "Nicht gefunden" }));
  return router;
}

// Interne Endpunkte der Console-Grundlage. Sie hängen an der Aufrufer-Prüfung (lib/caller-auth.js)
// und ignorieren jeden Identitätsheader — hier spricht eine App, kein Mensch. Der Absender ist
// callerApp(req): per Dienst-Token bestätigt, im Übergang der alte Name.
function createInternalConsoleRouter({ db, headerUtf8, log = console, fetchImpl, cache = createCache(), timeoutMs, env = process.env, permissionsFor = STACK_PERMS.permissionsFor } = {}) {
  const router = express.Router();

  // Sammel-Katalog für den Assistenten einer App (Welle A, Nacharbeit P5): doku und tickets holen
  // ihn serverseitig für ihren angemeldeten Nutzer (Allowlist doku/tickets, lib/caller-auth.js),
  // statt ihn aus dem Browser-Request zu nehmen. Nutzer und Gruppen nennt die App wie der Fan-out
  // in X-Console-Actor/-Groups; gefiltert wird hier genau wie bei GET /api/console/assistant-catalog.
  router.get("/assistant-catalog", async (req, res) => {
    const actor = headerUtf8(req, "X-Console-Actor");
    const groups = headerUtf8(req, "X-Console-Groups").split("|").filter(Boolean);
    if (!actor) return res.json({ catalog: [], degraded: [] });
    try {
      res.json(await assistantCatalog({ fetchImpl, cache, timeoutMs, env, groups, actor, permissionsFor }));
    } catch (err) {
      log.error("customers: Sammel-Katalog für eine App fehlgeschlagen:", err && err.message);
      res.status(500).json({ error: "Katalog nicht verfügbar" });
    }
  });

  router.post("/events", (req, res) => {
    const app = callerApp(req);
    // Das Portal hat einen eigenen Weg (/api/internal/portal/events, eigenes Geheimnis).
    if (app === "portal") return res.status(400).json({ error: "portal sendet über /api/internal/portal/events" });
    const result = ingest(db, req.body, { app, log });
    if (result.error) return res.status(result.status || 400).json({ error: result.error });
    res.json(result.value);
  });

  // Karte „Ereignisse" in settings (Allowlist: nur settings, lib/caller-auth.js).
  router.get("/events/overview", async (req, res) => {
    try {
      res.json(await overview(db, { fetchImpl }));
    } catch (err) {
      log.error("customers: Ereignis-Übersicht fehlgeschlagen:", err && err.message);
      res.status(500).json({ error: "Übersicht nicht verfügbar" });
    }
  });

  router.post("/events/outbox-retry", async (req, res) => {
    const app = req.body && typeof req.body.app === "string" ? req.body.app.trim().slice(0, 32) : "";
    if (!app) return res.status(400).json({ error: "Feld app erforderlich" });
    try {
      const r = await retryOutbox(db, app, { fetchImpl });
      res.status(r.status).json(r.body);
    } catch (err) {
      log.error("customers: Erneut zustellen fehlgeschlagen:", err && err.message);
      res.status(500).json({ error: "Erneut zustellen fehlgeschlagen" });
    }
  });

  // Posteingang der Glocke: NUR settings schreibt hierher (lib/console/inbox.js, Kopf). settings
  // hat Empfänger und Kanal „In-App" schon aufgelöst; jede andere Herkunft wird abgewiesen, damit
  // kein Modul an den Benachrichtigungs-Vorgaben vorbei in fremde Glocken schreibt.
  router.post("/inbox", (req, res) => {
    const app = callerApp(req);
    if (app !== "settings") return res.status(403).json({ error: "Nur settings darf den Posteingang füllen" });
    const v = inbox.validatePush(req.body);
    if (v.error) return res.status(400).json({ error: v.error });
    res.json(inbox.push(db, v.value));
  });

  router.post("/sync-status", (req, res) => {
    const app = callerApp(req);
    const result = recordSyncStatus(db, req.body, { app });
    if (result.error) return res.status(400).json({ error: result.error });
    if (result.value.lastError) log.warn(`customers: ${result.value.app} meldet Syncfehler: ${result.value.lastError}`);
    res.json({ ok: true });
  });

  return router;
}

module.exports = {
  createConsoleRouter, createInternalConsoleRouter, createRateLimiter,
  quickActions, maySeeCredentials, timingSafeEqual,
  QUICK_TTL_MS, SEARCH_LIMIT_PER_MIN, ATTENTION_LIMIT_PER_MIN, BELL_LIMIT_PER_MIN, PANEL_LIMIT_PER_MIN, RELATED_LIMIT_PER_MIN,
};
