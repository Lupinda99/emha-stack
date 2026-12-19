// Disposition: Dispositionstafel (Techniker × Tage/Stunden), Liste „zu planende Tickets",
// Konfliktprüfung und der private Kalender-Abo-Link (ICS) für Outlook & Co.
//
// Termine selbst legt und verschiebt weiterhin lib/appointments.js an (POST/PATCH mit denselben
// Rechten, Verlauf und Benachrichtigungen). Diese Datei liefert nur, was die Tafel zusätzlich
// braucht: die Zeilen (Techniker), Abwesenheiten, Geschäftszeiten je Tag und die Ticketliste
// „noch nicht eingeplant", plus die Prüfung eines gedachten Zeitfensters vor dem Speichern.
//
// Routen:
//   GET    /api/dispatch/board?from&to[&customerId]   Techniker, Abwesenheit, Tage, zu planende Tickets
//   GET    /api/dispatch/unplanned?q&wartend&customerId   nur die Ticketliste (Suche)
//   POST   /api/dispatch/check                        Hinweise für ein Zeitfenster (nicht blockierend)
//   GET    /api/ical/feed                             Stand meines Abo-Links (ohne Schlüssel)
//   POST   /api/ical/feed                             Link neu erzeugen; Klartext genau einmal
//   DELETE /api/ical/feed                             Link widerrufen
//   GET    /api/public/ical/<schlüssel>.ics           der Kalender selbst (ohne SSO, Caddy-Zweig /api/public/*)
"use strict";

const BC = require("@emha/stack-core/business-calendar");
const APPT = require("./appointments");
const ICAL = require("./ical");
const ICAL_KEYS = require("./api-keys");
const VIS = require("./visibility");
const PERMISSIONS = require("./permissions");
const CORE = require("../public/dispatch-core");
const { remainingOf } = require("./sla");
const { rateLimiter } = require("./ratelimit");

const MAX_BOARD_DAYS = 14;
const DAY_MS = 24 * 3600 * 1000;
const UNPLANNED_LIMIT = 100;
const PLAN_STATUSES = ["neu", "offen"];

// --- Geschäftszeit je Tag -------------------------------------------------------------------------
// Ein Eintrag je Tag von `from` bis `to` (inklusive, JJJJ-MM-TT): absolute Geschäftsfenster und, wenn
// keine da sind, der Grund (Feiertag, freier Tag, Wochenende). Ein Kalender ganz ohne Geschäftszeit
// liefert eine leere Liste — dann ist „außerhalb" nicht aussagekräftig und wird nie gemeldet.
function dayInfos(cal, from, to) {
  if (!cal || !Object.values(cal.hours || {}).some((b) => b.length)) return [];
  const out = [];
  for (let iso = from, guard = 0; iso <= to && guard < 400; iso = APPT.addDays(iso, 1), guard++) {
    const [y, m, d] = iso.split("-").map(Number);
    const windows = BC.intervalsOfDay(cal, y, m - 1, d);
    let freeLabel = null;
    if (!windows.length) {
      const holiday = BC.holidaysOf(y, cal.state).get(iso);
      const custom = (cal.days || []).find((r) => iso >= r.from && iso <= r.to);
      const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
      freeLabel = holiday ? `Feiertag: ${holiday}` : custom ? `freier Tag${custom.label ? `: ${custom.label}` : ""}` : weekday === 0 || weekday === 6 ? "Wochenende" : "kein Geschäftstag";
    }
    out.push({ iso, fromMs: APPT.zonedDayStart(iso), toMs: APPT.zonedDayStart(APPT.addDays(iso, 1)), windows, freeLabel });
  }
  return out;
}

function absencesPayload(map) {
  const out = {};
  for (const [username, a] of map) {
    out[username] = {
      von: a.von, bis: a.bis, fromMs: APPT.zonedDayStart(a.von), toMs: APPT.zonedDayStart(APPT.addDays(a.bis, 1)),
      vertreter: a.vertreter || null, vertreterName: a.vertreterName || null,
    };
  }
  return out;
}

// --- Frist mit Wort ---------------------------------------------------------------------------------
function durWord(ms) {
  const min = Math.max(1, Math.round(ms / 60000));
  if (min < 60) return `${min} Min`;
  if (min < 48 * 60) return `${Math.round(min / 60)} Std`;
  return `${Math.round(min / 1440)} Tg`;
}
// „Überfällig seit 2 Std" / „Fällig in 3 Std (Geschäftszeit)" / „Frist pausiert" / „Keine Frist".
function dueOf(row, now, calendar) {
  const dueAt = row.open_due || null;
  if (!dueAt) return { dueAt: null, dueState: "keine", dueWord: "Keine Frist" };
  if (row.sla_paused_at) return { dueAt, dueState: "pausiert", dueWord: "Frist pausiert" };
  const remaining = remainingOf(row, dueAt, now, calendar);
  const suffix = row.sla_calendar === "business" ? " (Geschäftszeit)" : "";
  if (remaining <= 0) return { dueAt, dueState: "ueberfaellig", dueWord: `Überfällig seit ${durWord(-remaining)}${suffix}` };
  return { dueAt, dueState: remaining < 4 * 3600 * 1000 ? "bald" : "ok", dueWord: `Fällig in ${durWord(remaining)}${suffix}` };
}

function like(v) {
  return `%${String(v).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

// Offene Tickets ohne bevorstehenden geplanten Termin, nach Fälligkeit der laufenden SLA-Frist
// (Ticket ohne Frist zuletzt), dann nach Alter. Sichtbarkeit wie in der Liste.
function unplannedTickets(db, req, { now, calendar, ticketLabel, username, q = "", wartend = false, customerId = null }) {
  const statuses = wartend ? [...PLAN_STATUSES, "wartet_kunde"] : PLAN_STATUSES;
  const where = [`t.status IN (${statuses.map(() => "?").join(",")})`, VIS.activeCustomerSql("t.customer_id", req.scope),
    "NOT EXISTS (SELECT 1 FROM ticket_appointments a WHERE a.ticket_id = t.id AND a.status = 'geplant' AND a.ends_at > ?)"];
  const params = [...statuses, now];
  const cid = Number(customerId);
  if (Number.isInteger(cid) && cid > 0) { req.scope.require(cid); where.push("t.customer_id = ?"); params.push(cid); }
  const text = String(q || "").trim().slice(0, 100);
  if (text) {
    const num = /^t?-?(\d{1,9})$/i.exec(text);
    if (num) { where.push("(t.number = ? OR t.title LIKE ? ESCAPE '\\' OR c.name LIKE ? ESCAPE '\\')"); params.push(Number(num[1]), like(text), like(text)); }
    else { where.push("(t.title LIKE ? ESCAPE '\\' OR c.name LIKE ? ESCAPE '\\')"); params.push(like(text), like(text)); }
  }
  const vis = PERMISSIONS.visibilityCondition(req, username);
  if (vis) { where.push(vis.sql); params.push(...vis.values); }
  const rows = db
    .prepare(
      `SELECT t.*, c.name AS customer_name, tm.name AS team_name,
              COALESCE(CASE WHEN t.first_response_at IS NULL THEN t.sla_response_due_at ELSE t.sla_resolve_due_at END, t.sla_resolve_due_at) AS open_due
         FROM tickets t JOIN customers c ON c.id = t.customer_id LEFT JOIN teams tm ON tm.id = t.team_id
        WHERE t.deleted_at IS NULL AND ${where.join(" AND ")}
        ORDER BY (open_due IS NULL) ASC, open_due ASC, t.created_at ASC, t.id ASC LIMIT ${UNPLANNED_LIMIT}`
    )
    .all(...params);
  return rows.map((r) => ({
    id: r.id, number: r.number, label: ticketLabel(r.number), title: r.title, status: r.status, priority: r.priority,
    customerId: r.customer_id, customerName: r.customer_name, assignee: r.assignee || null, teamId: r.team_id == null ? null : r.team_id, teamName: r.team_name || null,
    ...dueOf(r, now, calendar),
  }));
}

// Zeilen der Tafel: wer im Service Desk arbeitet (hat Tickets/Tätigkeiten/Kommentare oder Termine im
// Zeitraum) und nicht ausdrücklich ohne Ticketrechte ist. Ist die Rechteverwaltung nicht erreichbar,
// bleibt jeder drin — lieber eine Zeile zu viel als ein Techniker, der nicht verplant werden kann.
async function technicians(db, { from, to, me, permsFor, isLocked, names }) {
  const start = APPT.zonedDayStart(from);
  const end = APPT.zonedDayStart(APPT.addDays(to, 1));
  const rows = db
    .prepare(
      `SELECT u.username, u.name,
              (EXISTS (SELECT 1 FROM tickets WHERE deleted_at IS NULL AND assignee = u.username)
               OR EXISTS (SELECT 1 FROM time_entries WHERE author = u.username)
               OR EXISTS (SELECT 1 FROM ticket_comments WHERE author = u.username)) AS works,
              EXISTS (SELECT 1 FROM ticket_appointments WHERE username = u.username AND starts_at < ? AND ends_at > ?) AS planned
         FROM users_seen u ORDER BY u.name COLLATE NOCASE ASC, u.username ASC`
    )
    .all(end, start)
    .filter((r) => r.works || r.planned || r.username === me);
  const kept = await Promise.all(rows.map(async (r) => {
    if (r.planned || r.username === me || typeof permsFor !== "function") return r;
    try {
      const answer = await permsFor(r.username);
      if (!answer || (isLocked && isLocked(answer))) return r;
      const p = answer.permissions;
      return p && (p.has("tickets.bearbeiten") || p.has("tickets.planen")) ? r : null;
    } catch {
      return r;
    }
  }));
  const list = kept.filter(Boolean).map((r) => ({ username: r.username, name: (names && names.get(r.username)) || r.name || r.username, isMe: r.username === me }));
  // Gleicher Anzeigename bei zwei Konten: Benutzername in Klammern (Welle 3b, B8).
  const seen = new Map();
  for (const t of list) seen.set(t.name.toLowerCase(), (seen.get(t.name.toLowerCase()) || 0) + 1);
  return list.map((t) => (seen.get(t.name.toLowerCase()) > 1 ? { ...t, name: `${t.name} (${t.username})` } : t));
}

function registerDispatchRoutes(app, deps) {
  const { db, authUser, userDisplayNames, ticketLabel, ticketUrl, slaCalendar, absences, permsFor, isLocked, baseUrl, brandName, feedScope, feedOwner, scopeMode } = deps;
  const base = String(baseUrl || "").replace(/\/+$/, "");

  function rangeOf(f) {
    if (!APPT.isIsoDay(f.from) || !APPT.isIsoDay(f.to)) return { error: "Zeitraum als from/to im Format JJJJ-MM-TT angeben" };
    if (f.to < f.from) return { error: "„bis“ liegt vor „von“" };
    const days = Math.round((Date.parse(f.to) - Date.parse(f.from)) / DAY_MS) + 1;
    if (days > MAX_BOARD_DAYS) return { error: `Höchstens ${MAX_BOARD_DAYS} Tage auf einmal` };
    return { from: f.from, to: f.to };
  }

  app.get("/api/dispatch/board", async (req, res, next) => {
    try {
      const r = rangeOf(req.query);
      if (r.error) return res.status(400).json({ error: r.error });
      const u = authUser(req);
      const now = Date.now();
      const calendar = slaCalendar();
      const names = userDisplayNames();
      const [techs, absent] = await Promise.all([
        technicians(db, { from: r.from, to: r.to, me: u.username, permsFor, isLocked, names }),
        absences(),
      ]);
      res.json({
        from: r.from, to: r.to, now, timeZone: process.env.TICKETS_TZ || "Europe/Berlin", me: u.username,
        technicians: techs,
        absences: absencesPayload(absent),
        days: dayInfos(calendar, r.from, r.to),
        unplanned: unplannedTickets(db, req, { now, calendar, ticketLabel, username: u.username, q: req.query.q, wartend: req.query.wartend === "1", customerId: req.query.customerId }),
      });
    } catch (err) { next(err); }
  });

  app.get("/api/dispatch/unplanned", (req, res) => {
    const u = authUser(req);
    res.json({
      unplanned: unplannedTickets(db, req, { now: Date.now(), calendar: slaCalendar(), ticketLabel, username: u.username, q: req.query.q, wartend: req.query.wartend === "1", customerId: req.query.customerId }),
    });
  });

  // Hinweise für ein gedachtes Zeitfenster. Nichts wird gespeichert, nichts blockiert; der Dialog
  // „Verschieben nach…" und der Termindialog fragen damit, bevor der Nutzer speichert.
  app.post("/api/dispatch/check", async (req, res, next) => {
    try {
      const b = req.body && typeof req.body === "object" ? req.body : {};
      const startsAt = Number(b.startsAt);
      const endsAt = Number(b.endsAt);
      const username = b.username == null || b.username === "" ? null : String(b.username).slice(0, 150);
      const excludeId = Number.isInteger(Number(b.excludeId)) && Number(b.excludeId) > 0 ? Number(b.excludeId) : null;
      if (!Number.isFinite(startsAt) || !Number.isFinite(endsAt) || endsAt <= startsAt || endsAt - startsAt > APPT.MAX_DURATION_MS) {
        return res.status(400).json({ error: "Zeitraum ungültig" });
      }
      const u = authUser(req);
      const appts = username
        ? db.prepare(
            `SELECT a.id, a.username, a.starts_at, a.ends_at, a.status, t.number
               FROM ticket_appointments a JOIN tickets t ON t.id = a.ticket_id AND t.deleted_at IS NULL
              WHERE a.username = ? AND a.status <> 'abgesagt' AND a.starts_at < ? AND a.ends_at > ? AND ${VIS.activeCustomerSql("t.customer_id", VIS.SYSTEM)}
              ORDER BY a.starts_at ASC LIMIT 20`
          ).all(username, endsAt, startsAt)
        : [];
      // Sichtbarkeit: Termine an Tickets, die die Person nicht sehen darf (Rolle oder Kundenkreis),
      // zählen mit (die Zeit des Technikers ist belegt), tragen aber keine Ticketnummer (nur „Termin").
      // Darum oben bewusst SYSTEM: die Belegung zählt, die Kennung nicht.
      const vis = PERMISSIONS.visibilityCondition(req, u.username);
      const filtered = !!vis || !req.scope.all;
      const visibleIds = new Set();
      if (filtered && appts.length) {
        const ids = appts.map((a) => a.id);
        const rows = db.prepare(`SELECT a.id FROM ticket_appointments a JOIN tickets t ON t.id = a.ticket_id AND t.deleted_at IS NULL WHERE a.id IN (${ids.map(() => "?").join(",")}) AND ${req.scope.sql("t.customer_id")}${vis ? ` AND ${vis.sql}` : ""}`).all(...ids, ...(vis ? vis.values : []));
        for (const row of rows) visibleIds.add(row.id);
      }
      const ctxAppts = appts.map((a) => ({
        id: a.id, username: a.username, startsAt: a.starts_at, endsAt: a.ends_at, status: a.status,
        ticketLabel: !filtered || visibleIds.has(a.id) ? ticketLabel(a.number) : "Termin",
      }));
      const fromIso = new Date(startsAt - DAY_MS).toISOString().slice(0, 10);
      const toIso = new Date(endsAt + DAY_MS).toISOString().slice(0, 10);
      const absent = username ? absencesPayload(await absences()) : {};
      const warnings = CORE.analyze({ username, startsAt, endsAt, excludeId }, {
        appts: ctxAppts, absences: absent, days: dayInfos(slaCalendar(), fromIso, toIso),
        fmtClock: (ts) => new Intl.DateTimeFormat("de-DE", { timeZone: process.env.TICKETS_TZ || "Europe/Berlin", hour: "2-digit", minute: "2-digit" }).format(new Date(ts)),
      });
      res.json({ warnings });
    } catch (err) { next(err); }
  });

  // --- Kalender-Abo-Link (ICS) --------------------------------------------------------------------
  function linksFor(key) {
    const url = `${base}/api/public/ical/${key}.ics`;
    return { url, webcal: url.replace(/^https?:/i, "webcal:") };
  }
  // Authentik-uid des angemeldeten Kontos (Kopfzeile von Caddy/Outpost), sonst null.
  const ownerUidOf = (req) => ICAL_KEYS.normUid(PERMISSIONS.PERMS.uidOf(req));
  function ownUsername(req, res) {
    const u = authUser(req);
    if (!u.username) { res.status(400).json({ error: "Kein Benutzer erkannt" }); return null; }
    return u.username;
  }
  app.get("/api/ical/feed", (req, res) => {
    const username = ownUsername(req, res);
    if (!username) return undefined;
    // `scopeRestricted`: der Feed enthält nur Termine aus dem Kundenkreis dieses Kontos (nur wenn der
    // Kreis wirklich durchgesetzt wird; bei off/log ist der Feed ungefiltert) — für den Hinweis im Dialog.
    const scopeRestricted = !!(req.scope && req.scope.mode === "on" && req.scope.restricted);
    // Link zu einer anderen uid (Name neu vergeben): für dieses Konto nicht vorhanden (nur wenn der Kreis gilt).
    const uid = typeof scopeMode === "function" && scopeMode() !== "off" ? ownerUidOf(req) : null;
    res.json({ ...ICAL.feedStatus(db, username, uid), host: base.replace(/^https?:\/\//i, ""), scopeRestricted });
  });
  app.post("/api/ical/feed", (req, res) => {
    const username = ownUsername(req, res);
    if (!username) return undefined;
    const key = ICAL.createFeed(db, username, Date.now(), ownerUidOf(req));
    res.set("Cache-Control", "no-store");
    res.status(201).json({ ...linksFor(key), hint: ICAL.keyHint(key) });
  });
  app.delete("/api/ical/feed", (req, res) => {
    const username = ownUsername(req, res);
    if (!username) return undefined;
    res.json({ ok: true, revoked: ICAL.revokeFeed(db, username) });
  });

  // Der Kalender selbst. Ohne SSO (Caddy lässt /api/public/* durch), geschützt allein durch den
  // Schlüssel im Pfad. Zwei Bremsen: allgemein je IP, und zusätzlich zählen falsche Schlüssel —
  // wer zu oft rät, bekommt eine Weile nur noch 429.
  const feedLimiter = rateLimiter({ windowMs: 60 * 1000, max: Number(process.env.ICAL_RATE_MAX) || 60 });
  const failMax = Number(process.env.ICAL_FAIL_MAX) || 20;
  const failWindowMs = 10 * 60 * 1000;
  const fails = new Map();
  setInterval(() => { const t = Date.now(); for (const [k, v] of fails) if (v.resetAt <= t) fails.delete(k); }, failWindowMs).unref();
  // Nur syntaktisch falsche Schlüssel zählen als Fehlversuch: gültig geformte, aber unbekannte
  // (widerrufene Abos, die Outlook.com von gemeinsamen Microsoft-Adressen weiter abfragt) geben 404
  // ohne Zählung, sonst wären die Feeds aller Nutzer hinter derselben Adresse gesperrt.
  app.get("/api/public/ical/:file", feedLimiter, async (req, res, next) => {
    try {
    const ip = req.ip || "unknown";
    const now = Date.now();
    const f = fails.get(ip);
    if (f && f.resetAt > now && f.count >= failMax) {
      res.set("Retry-After", String(Math.max(1, Math.ceil((f.resetAt - now) / 1000))));
      return res.status(429).type("text/plain").send("Zu viele Anfragen");
    }
    const notFound = () => res.status(404).type("text/plain").send("Nicht gefunden");
    const key = ICAL.keyFromParam(req.params.file);
    if (!key) {
      const cur = fails.get(ip);
      if (!cur || cur.resetAt <= now) fails.set(ip, { count: 1, resetAt: now + failWindowMs });
      else cur.count += 1;
      return notFound();
    }
    const owner = ICAL.ownerForKey(db, key);
    if (!owner) return notFound();
    const username = owner.username;
    // Ausgeschiedene oder gesperrte Techniker behalten keinen Feed: nur mit Ticketrechten ausliefern,
    // bei nicht erreichbarer Rechteverwaltung fail-closed.
    let allowed = false;
    try {
      const answer = typeof permsFor === "function" ? await permsFor(username) : null;
      allowed = !!answer && !(isLocked && isLocked(answer)) && !!answer.permissions && (answer.permissions.has("tickets.bearbeiten") || answer.permissions.has("tickets.planen"));
    } catch { allowed = false; }
    if (!allowed) return notFound();
    // Kundenkreis des Feed-Besitzers (Welle 2 P7): nur Einsätze bei Kunden im Kreis. Nicht
    // feststellbar → wie ein unbekannter Schlüssel (fail-closed).
    let scope = VIS.SYSTEM;
    if (typeof feedScope === "function") {
      try { scope = await feedScope(username); } catch { return notFound(); }
    }
    // Konto noch da und dasselbe? Gelöschte, deaktivierte oder ersetzte Konten behalten keinen Feed
    // (404). Nicht prüfbar: leerer Kalender, nie mehr als nötig. Nur bei durchgesetztem Kreis (on);
    // bei log wird gemeldet, was on täte, bei off bleibt alles wie vor dem Kundenkreis.
    const mode = typeof scopeMode === "function" ? scopeMode() : "off";
    // Bindung an die Authentik-uid: hat der Link eine uid, muss das Konto, das den Namen heute trägt,
    // dieselbe haben (sonst „replaced": der Name wurde neu vergeben → der Link ist tot und wird entfernt).
    // Altlinks ohne uid und nicht verifizierbare Konten liefern nie einen Termin mit Kunde.
    let emptyFeed = false;
    let hint = false;
    if (mode !== "off" && typeof feedOwner === "function") {
      let state = "unknown";
      let current = null;
      try { const o = await feedOwner(username, owner.ownerUid); state = o.state; current = o.uid || null; } catch { state = "unknown"; }
      let reason = null;
      if (state === "inactive" || state === "replaced") reason = `konto-${state}`;
      else if (state !== "active") reason = "konto-unbekannt";
      else if (!owner.ownerUid) reason = "link-ohne-kennung";
      else if (!current) reason = "kennung-nicht-pruefbar";
      if (reason) {
        if (mode !== "on") console.warn(`stack-scope[tickets]: würde verweigern (${reason}) GET /api/public/ical user=${username}`);
        else if (reason === "konto-inactive" || reason === "konto-replaced") {
          if (reason === "konto-replaced") ICAL.revokeFeed(db, username);
          return notFound();
        } else { emptyFeed = true; hint = reason === "link-ohne-kennung"; }
      }
    }
    ICAL.touchFeed(db, username, now);
    const names = userDisplayNames();
    const body = ICAL.buildCalendar({
      name: `${brandName ? `${brandName} ` : ""}Einsätze ${names.get(username) || username}`.trim(),
      events: emptyFeed ? (hint ? [ICAL.renewNotice(now)] : []) : ICAL.eventsFor(db, username, { now, ticketLabel, ticketUrl, scope }),
      now,
      uidDomain: base.replace(/^https?:\/\//i, "") || "tickets",
    });
    res.set({
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": 'inline; filename="einsaetze.ics"',
      "Cache-Control": "private, max-age=300",
      "X-Robots-Tag": "noindex, nofollow",
      "Referrer-Policy": "no-referrer",
    });
    res.send(body);
    } catch (err) { next(err); }
  });
}

module.exports = { dayInfos, absencesPayload, dueOf, unplannedTickets, technicians, registerDispatchRoutes, MAX_BOARD_DAYS };
