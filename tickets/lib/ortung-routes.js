// Routen der Ortung (Fachlogik: lib/ortung.js).
//
// AUSNAHME ZU BAUREGEL 13 wie bei 3CX: OwnTracks ruft /api/public/ortung/owntracks vom Handy aus und kann
// weder Authentik noch das interne Geheimnis. Der Pfad liegt im offenen Caddy-Zweig (`@public path …
// /api/public/*`), Caddy setzt das interne Geheimnis selbst dazu. Schutz ist das Gerätetoken (Basic-Auth,
// nur als SHA-256 gespeichert) mit Rate-Limit je Gerät und Fehlversuch-Sperre je IP. Alles andere liegt
// hinter Authentik: /api/ortung/* für die eigenen Besuche, /api/settings/ortung* für die Verwaltung
// (Recht „Einstellungen verwalten“ über lib/permissions.js).
"use strict";

const O = require("./ortung");
const TRAVEL = require("./travel");
const { createLimiter } = require("./threecx");

function zoned(ms, tz) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(new Date(ms));
  const get = (type) => parts.find((p) => p.type === type).value;
  return { day: `${get("year")}-${get("month")}-${get("day")}`, clock: `${get("hour")}:${get("minute")}` };
}

function install(app, deps) {
  const {
    db, authUser, V, VIS, PERMISSIONS, resolveActivity, insertActivity, createTicket, announceNewTicket, ticketLabel, q, baseUrl,
    customersFetch, geocoderUrl, fetchImpl, tz = process.env.TICKETS_TZ || "Europe/Berlin", companyAddress = () => "",
    rateMax = 600, failMax = 10, log = console,
  } = deps;
  const ortung = O.createOrtung({ db, customersFetch, geocoderUrl, fetchImpl, log });
  app.ortung = ortung;
  const rate = createLimiter({ max: rateMax, windowMs: 3600000 });
  const failRate = createLimiter({ max: failMax, windowMs: 15 * 60000 });
  const noStore = (res) => res.set({ "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow" });
  const endpoint = `${String(baseUrl || "").replace(/\/+$/, "")}/api/public/ortung/owntracks`;

  // ---- öffentlich: OwnTracks (HTTP-Modus) ----
  function basicAuth(req) {
    const m = /^Basic\s+([A-Za-z0-9+/=]+)$/i.exec(req.header("Authorization") || "");
    if (!m) return null;
    const raw = Buffer.from(m[1], "base64").toString("utf8");
    const i = raw.indexOf(":");
    return i < 0 ? null : { user: raw.slice(0, i), pass: raw.slice(i + 1) };
  }

  app.post("/api/public/ortung/owntracks", (req, res) => {
    noStore(res);
    const who = req.ip || "unbekannt";
    const cred = basicAuth(req);
    const device = cred ? ortung.deviceForToken(cred.user, cred.pass) : null;
    if (!device) {
      if (!failRate.hit(who)) {
        res.set("Retry-After", "900");
        return res.status(429).json({ error: "Zu viele Anfragen" });
      }
      res.set("WWW-Authenticate", 'Basic realm="ortung"');
      return res.status(401).json({ error: "Nicht angemeldet" });
    }
    if (!rate.hit(`d${device.id}`)) return res.status(429).json({ error: "Zu viele Anfragen" });
    const messages = Array.isArray(req.body) ? req.body.slice(0, 50) : [req.body];
    let out = [];
    try {
      out = ortung.handleMessages(device, messages);
    } catch (err) {
      log.error(JSON.stringify({ at: "ortung.owntracks", error: err.message }));
      return res.status(500).json([]);
    }
    res.json(out);
  });

  // ---- eigenes Gerät ----
  function initials(u) {
    const src = String(u.name || u.username || "").trim();
    const parts = src.split(/[\s._-]+/).filter(Boolean);
    const s = parts.length > 1 ? parts[0][0] + parts[parts.length - 1][0] : src.slice(0, 2);
    return (s || "ET").toUpperCase().replace(/[^A-ZÄÖÜ0-9]/g, "X").slice(0, 2).padEnd(2, "X");
  }

  function deviceOut(d) {
    if (!d) return null;
    return { createdAt: d.created_at, lastSeenAt: d.last_seen_at, paused: !!d.paused, tokenHint: d.token_hint, regions: safeLen(d.pushed_json) };
  }
  function safeLen(json) {
    try {
      const a = JSON.parse(json || "[]");
      return Array.isArray(a) ? a.length : 0;
    } catch {
      return 0;
    }
  }

  app.get("/api/ortung/me", (req, res) => {
    noStore(res);
    const u = authUser(req);
    const s = ortung.settings();
    const counts = db.prepare("SELECT status, COUNT(*) AS n FROM ortung_visits WHERE username = ? GROUP BY status").all(u.username);
    const office = db.prepare("SELECT geo_status FROM ortung_places WHERE kind = 'office'").get();
    const places = db.prepare("SELECT COUNT(*) AS n FROM ortung_places WHERE active = 1 AND lat IS NOT NULL").get().n;
    res.json({
      enabled: s.enabled,
      device: deviceOut(ortung.deviceByUser(u.username)),
      endpoint,
      username: u.username,
      officeReady: !!office && office.geo_status === "ok",
      places,
      counts: Object.fromEntries(counts.map((r) => [r.status, r.n])),
      retentionDays: s.retentionDays,
    });
  });

  // Einrichten (oder neues Passwort): das Token gibt es genau hier einmal im Klartext, als Teil der
  // Konfiguration für OwnTracks und als Link, den das iPhone direkt in OwnTracks öffnet.
  app.post("/api/ortung/me/device", (req, res) => {
    noStore(res);
    const u = authUser(req);
    if (!u.username) return res.status(400).json({ error: "Kein angemeldeter Nutzer" });
    if (!ortung.settings().enabled) return res.status(409).json({ error: "Die Ortung ist in den Einstellungen ausgeschaltet" });
    const { token, device } = ortung.createDevice(u.username);
    const config = ortung.deviceConfig({ username: u.username, token, url: endpoint, tid: initials(u) });
    const inline = Buffer.from(JSON.stringify(config), "utf8").toString("base64");
    res.status(201).json({ device: deviceOut(device), token, endpoint, username: u.username, config, link: `owntracks:///config?inline=${encodeURIComponent(inline)}` });
  });

  app.put("/api/ortung/me/pause", (req, res) => {
    const u = authUser(req);
    const b = req.body || {};
    if (typeof b.paused !== "boolean") return res.status(400).json({ error: "paused muss true oder false sein" });
    const d = ortung.setPaused(u.username, b.paused);
    if (!d) return res.status(404).json({ error: "Kein Gerät eingerichtet" });
    res.json({ device: deviceOut(d) });
  });

  app.delete("/api/ortung/me/device", (req, res) => {
    const u = authUser(req);
    res.json(ortung.deleteDevice(u.username));
  });

  // ---- Besuche ----
  function visitOut(v) {
    const s = ortung.settings();
    const stayMin = v.left_at ? Math.max(1, Math.round((v.left_at - v.arrived_at) / 60000)) : null;
    const travel = v.travel_start_at ? O.suggestTravel(Math.round((v.arrived_at - v.travel_start_at) / 60000), v.travel_km) : null;
    const back = v.return_start_at ? O.suggestTravel(Math.round((v.return_end_at - v.return_start_at) / 60000), v.return_km) : null;
    const customer = q.customer.get(v.customer_id);
    const visitTicket = v.ticket_id ? q.ticket.get(v.ticket_id) : null;
    const a = zoned(v.arrived_at, tz);
    const l = v.left_at ? zoned(v.left_at, tz) : null;
    return {
      id: v.id,
      status: v.status,
      customerId: v.customer_id,
      customerName: customer ? customer.name : v.place_label,
      place: v.place_label,
      arrivedAt: v.arrived_at,
      leftAt: v.left_at,
      day: a.day,
      from: a.clock,
      to: l ? l.clock : null,
      sameDay: !!l && l.day === a.day,
      stayMinutes: stayMin,
      travel: travel && { ...travel, km: v.travel_km, fromLabel: v.travel_from_label, startedAt: v.travel_start_at },
      returnTravel: back && { ...back, km: v.return_km, toLabel: v.return_to_label, startedAt: v.return_start_at },
      ticketId: v.ticket_id,
      ticketLabel: visitTicket ? ticketLabel(visitTicket.number) : null,
      decidedAt: v.decided_at,
      travelMode: s.travelMode,
    };
  }

  app.get("/api/ortung/visits", (req, res) => {
    noStore(res);
    const u = authUser(req);
    const done = req.query.status === "erledigt";
    const rows = done
      ? db.prepare("SELECT * FROM ortung_visits WHERE username = ? AND status IN ('booked','dismissed') ORDER BY arrived_at DESC LIMIT 200").all(u.username)
      : db.prepare("SELECT * FROM ortung_visits WHERE username = ? AND status IN ('open','onsite') ORDER BY arrived_at ASC LIMIT 200").all(u.username);
    res.json({ visits: rows.filter((v) => VIS.isActiveCustomerId(db, v.customer_id) && req.scope.has(v.customer_id)).map(visitOut) }); // Kundenkreis: Besuche bei fremden Kunden fehlen
  });

  function ownVisit(req, res) {
    const u = authUser(req);
    const v = db.prepare("SELECT * FROM ortung_visits WHERE id = ? AND username = ?").get(Number(req.params.id), u.username);
    if (!v) {
      res.status(404).json({ error: "Besuch nicht gefunden" });
      return null;
    }
    return v;
  }

  // Offene Tickets des Kunden für die Auswahl beim Buchen — nur die, die die Person sehen darf.
  app.get("/api/ortung/visits/:id/tickets", (req, res) => {
    const v = ownVisit(req, res);
    if (!v) return undefined;
    const u = authUser(req);
    const rows = db.prepare(
      "SELECT * FROM tickets WHERE deleted_at IS NULL AND customer_id = ? AND status NOT IN ('geloest','geschlossen') ORDER BY CASE WHEN assignee = ? THEN 0 ELSE 1 END, updated_at DESC LIMIT 100"
    ).all(v.customer_id, u.username);
    res.json({
      tickets: rows.filter((t) => PERMISSIONS.ticketVisible(req, t, u.username)).map((t) => ({ id: t.id, label: ticketLabel(t.number), title: t.title, status: t.status, mine: t.assignee === u.username })),
      canCreate: u.can("tickets.anlegen"),
    });
  });

  app.post("/api/ortung/visits/:id/dismiss", (req, res) => {
    const v = ownVisit(req, res);
    if (!v) return undefined;
    if (!["open", "onsite"].includes(v.status)) return res.status(409).json({ error: "Der Besuch ist schon erledigt" });
    db.prepare("UPDATE ortung_visits SET status = 'dismissed', left_at = COALESCE(left_at, ?), decided_at = ?, decided_by = ? WHERE id = ?").run(Date.now(), Date.now(), authUser(req).username, v.id);
    res.json({ ok: true });
  });

  // Buchen: eine Tätigkeit „Vor-Ort-Service“ und je Fahrt eine Reisezeit (RZ) auf ein Ticket des Kunden —
  // ein vorhandenes oder ein neues. Erst alles prüfen, dann schreiben (Bauregel 16).
  app.post("/api/ortung/visits/:id/book", (req, res) => {
    const visit = ownVisit(req, res);
    if (!visit) return undefined;
    if (!["open", "onsite"].includes(visit.status)) return res.status(409).json({ error: "Der Besuch ist schon erledigt" });
    if (!VIS.guardCustomer(db, visit.customer_id, res, req.scope)) return undefined;
    const u = authUser(req);
    const b = req.body || {};

    // Ziel
    let ticket = null;
    let newTitle = null;
    if (b.ticketId != null && b.ticketId !== "") {
      ticket = q.ticket.get(Number(b.ticketId));
      if (!ticket || ticket.customer_id !== visit.customer_id || !PERMISSIONS.ticketVisible(req, ticket, u.username)) {
        return res.status(400).json({ error: "Das Ticket gehört nicht zu diesem Kunden" });
      }
    } else {
      if (!u.can("tickets.anlegen")) return res.status(403).json({ error: "Dafür fehlt das Recht „Tickets anlegen“." });
      newTitle = typeof b.newTicketTitle === "string" ? b.newTicketTitle.trim().slice(0, V.LIMITS.title) : "";
      if (!newTitle) return res.status(400).json({ error: "Ticket wählen oder einen Titel für ein neues Ticket angeben" });
    }

    // Arbeitszeit
    const minutes = Number(b.minutes);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) return res.status(400).json({ error: "Arbeitszeit: ganze Minuten zwischen 1 und 1440" });
    const a = zoned(visit.arrived_at, tz);
    const spanEnd = visit.left_at ? zoned(visit.left_at, tz) : null;
    const span = visit.left_at ? Math.round((visit.left_at - visit.arrived_at) / 60000) : null;
    // Von–Bis nur, wenn die Minuten genau dem Aufenthalt entsprechen und er am selben Tag endet.
    const withClock = spanEnd && spanEnd.day === a.day && span === minutes && spanEnd.clock > a.clock;
    const stub = { id: 0, customer_id: visit.customer_id, contract_id: ticket ? ticket.contract_id : null };
    const work = V.validateTimeEntry({
      minutes, workedOn: a.day, description: b.description, activityType: b.activityType || undefined, location: "vor_ort",
      ...(withClock ? { startedAt: a.clock, endedAt: spanEnd.clock } : {}),
    });
    if (work.error) return res.status(400).json({ error: work.error });
    const workR = resolveActivity(work.value, { ticket: stub, actor: u.username });
    if (workR.error) return res.status(400).json({ error: workR.error });

    // Reisezeiten (0–2)
    const legs = [];
    for (const [key, label] of [["travel", "Anfahrt"], ["returnTravel", "Rückfahrt"]]) {
      const t = b[key];
      if (!t) continue;
      // Die Rückfahrt gehört auf den Tag, an dem sie begann (Abfahrt nach Mitternacht).
      const legDay = key === "returnTravel" && visit.return_start_at ? zoned(visit.return_start_at, tz).day : a.day;
      const tm = Number(t.minutes);
      if (!Number.isInteger(tm) || tm < 1 || tm > 1440) return res.status(400).json({ error: `${label}: ganze Minuten zwischen 1 und 1440` });
      const desc = key === "travel" ? `Anfahrt${visit.travel_from_label ? ` von ${visit.travel_from_label}` : ""}` : `Rückfahrt${visit.return_to_label ? ` zum ${visit.return_to_label}` : ""}`;
      const tv = V.validateTimeEntry({ minutes: tm, workedOn: legDay, description: desc, activityType: TRAVEL.TRAVEL_TYPE_CODE, location: "vor_ort", km: t.km == null || t.km === "" ? undefined : t.km, travelMode: t.travelMode || undefined });
      if (tv.error) return res.status(400).json({ error: `${label}: ${tv.error}` });
      const tr = resolveActivity(tv.value, { ticket: stub, actor: u.username });
      if (tr.error) return res.status(400).json({ error: `${label}: ${tr.error}` });
      legs.push(tr.value);
    }

    // Schreiben: neues Ticket, Tätigkeiten und Besuchsstatus in EINER Transaktion (createTicket schachtelt
    // per Savepoint). Scheitert etwas, bleibt kein verwaistes Ticket zurück.
    const now = Date.now();
    let created = null;
    const createNew = () => {
      const result = createTicket({
        value: {
          customerId: visit.customer_id, contractId: null, title: newTitle, description: `Vor-Ort-Einsatz am ${a.day.split("-").reverse().join(".")} (${visit.place_label}).`,
          priority: "normal", category: null, assignee: u.username, teamId: null, reporterName: null, reporterEmail: null, dueAt: null, tagIds: [], templateId: null,
        },
        source: "intern", actor: u.username, now,
      });
      if (result.error) throw Object.assign(new Error(result.error), { status: result.status || 400, expected: true });
      created = result.ticket;
      return q.ticket.get(created.id);
    };
    let ok = false;
    try {
      ok = db.transaction(() => {
        const fresh = db.prepare("SELECT status FROM ortung_visits WHERE id = ?").get(visit.id);
        if (!fresh || !["open", "onsite"].includes(fresh.status)) return false;
        if (!ticket) ticket = createNew();
        // Die Zeitart-Vorgabe hing am Stub; mit dem echten Ticket (Vertrag) neu auflösen, falls keine gewählt war.
        const finalWork = b.activityType ? workR.value : resolveActivity(work.value, { ticket, actor: u.username }).value || workR.value;
        insertActivity(ticket, finalWork, { actor: u.username, now });
        for (const leg of legs) insertActivity(ticket, leg, { actor: u.username, now });
        const leftAt = visit.left_at || visit.arrived_at + minutes * 60000;
        db.prepare("UPDATE ortung_visits SET status = 'booked', ticket_id = ?, left_at = ?, decided_at = ?, decided_by = ? WHERE id = ?").run(ticket.id, leftAt, now, u.username, visit.id);
        return true;
      })();
    } catch (err) {
      if (err.expected) return res.status(err.status).json({ error: err.message });
      log.error(JSON.stringify({ at: "ortung.book", error: err.message }));
      return res.status(500).json({ error: "Buchen fehlgeschlagen" });
    }
    if (!ok) return res.status(409).json({ error: "Der Besuch wurde inzwischen schon erledigt" });
    if (created) announceNewTicket(created.id, u.username);
    res.status(201).json({ ticketId: ticket.id, label: ticketLabel(ticket.number), created: !!created });
  });

  // ---- Verwaltung (Recht „Einstellungen verwalten“ über /api/settings) ----
  function placeOut(p) {
    return {
      id: p.id, kind: p.kind, label: p.label, address: p.address, lat: p.lat, lon: p.lon, radiusM: p.radius_m, source: p.source,
      status: p.geo_status, active: !!p.active, updatedAt: p.updated_at,
    };
  }

  // Ohne eigene Büroadresse gilt die Firmenanschrift aus settings › Unternehmen. Ändert sie sich dort,
  // zieht das Büro nach — außer es wurde von Hand (Koordinaten) gesetzt.
  function officeFromCompany() {
    const s = ortung.settings();
    if (s.officeAddress) return false;
    const addr = String(companyAddress() || "").trim();
    if (!addr) return false;
    const office = db.prepare("SELECT * FROM ortung_places WHERE kind = 'office'").get();
    if (office && (office.source === "manual" || office.address === addr)) return false;
    ortung.setOffice({ address: addr, coords: null });
    return true;
  }

  app.get("/api/settings/ortung", async (req, res) => {
    noStore(res);
    if (officeFromCompany()) await ortung.geocodePending({ limit: 1 }).catch(() => {});
    const places = db.prepare("SELECT * FROM ortung_places ORDER BY kind DESC, label COLLATE NOCASE").all();
    const officePlace = places.find((p) => p.kind === "office");
    const devices = db.prepare(
      `SELECT d.*, (SELECT COUNT(*) FROM ortung_visits v WHERE v.username = d.username AND v.status IN ('open','onsite')) AS open_visits,
              (SELECT name FROM users_seen s WHERE s.username = d.username) AS name
         FROM ortung_devices d ORDER BY d.username`
    ).all();
    res.json({
      settings: ortung.settings(),
      companyAddress: String(companyAddress() || ""),
      travelModes: TRAVEL.TRAVEL_MODES.map((m) => ({ value: m, label: TRAVEL.travelModeLabel(m) })),
      geocoder: !!geocoderUrl,
      office: officePlace ? placeOut(officePlace) : null,
      places: places.filter((p) => p.kind === "customer").map(placeOut),
      // Keine Positionen: die Verwaltung sieht nur, ob und wann ein Gerät sich gemeldet hat.
      devices: devices.map((d) => ({ username: d.username, name: d.name || d.username, createdAt: d.created_at, lastSeenAt: d.last_seen_at, paused: !!d.paused, openVisits: d.open_visits })),
    });
  });

  app.put("/api/settings/ortung", async (req, res) => {
    const b = req.body || {};
    const v = O.validateSettings(b, TRAVEL.TRAVEL_MODES);
    if (v.error) return res.status(400).json({ error: v.error });
    let coords = null;
    if (b.officeLat != null && b.officeLat !== "" && b.officeLon != null && b.officeLon !== "") {
      const c = O.validateCoords(b.officeLat, b.officeLon);
      if (c.error) return res.status(400).json({ error: `Büro: ${c.error}` });
      coords = c.value;
    }
    const u = authUser(req);
    const before = ortung.settings();
    const s = ortung.saveSettings(v.value, u.username);
    if (v.value.officeAddress !== undefined || coords) {
      const office = db.prepare("SELECT * FROM ortung_places WHERE kind = 'office'").get();
      if (!coords && !s.officeAddress && officeFromCompany()) {
        // leer = Firmenanschrift übernommen (officeFromCompany hat das Büro gesetzt)
      } else if (coords || !office || office.address !== (s.officeAddress || null) || before.officeAddress !== s.officeAddress) {
        ortung.setOffice({ address: s.officeAddress, coords });
      }
      await ortung.geocodePending({ limit: 1 });
    }
    const office = db.prepare("SELECT * FROM ortung_places WHERE kind = 'office'").get();
    res.json({ settings: s, office: office ? placeOut(office) : null });
  });

  app.post("/api/settings/ortung/sync", async (req, res) => {
    const r = await ortung.syncPlaces();
    if (r.error) return res.status(r.status || 500).json({ error: r.error });
    res.json(r);
  });

  app.patch("/api/settings/ortung/places/:id", (req, res) => {
    const b = req.body || {};
    const patch = {};
    if (b.reset === true) patch.resetCoords = true;
    else if (b.lat !== undefined || b.lon !== undefined) {
      const c = O.validateCoords(b.lat, b.lon);
      if (c.error) return res.status(400).json({ error: c.error });
      patch.coords = c.value;
    }
    if (b.radiusM !== undefined) {
      if (b.radiusM === null || b.radiusM === "") patch.radiusM = null;
      else {
        const n = Number(b.radiusM);
        if (!Number.isInteger(n) || n < O.LIMITS.radiusM[0] || n > O.LIMITS.radiusM[1]) return res.status(400).json({ error: `Radius: ${O.LIMITS.radiusM[0]}–${O.LIMITS.radiusM[1]} m` });
        patch.radiusM = n;
      }
    }
    if (b.active !== undefined) {
      if (typeof b.active !== "boolean") return res.status(400).json({ error: "active muss true oder false sein" });
      patch.active = b.active;
    }
    const p = ortung.updatePlace(Number(req.params.id), patch);
    if (!p) return res.status(404).json({ error: "Ort nicht gefunden" });
    res.json({ place: placeOut(p) });
  });

  app.delete("/api/settings/ortung/devices/:username", (req, res) => {
    const r = ortung.deleteDevice(String(req.params.username));
    if (!r.devices) return res.status(404).json({ error: "Kein Gerät für diese Person" });
    res.json(r);
  });

  // Aufbewahrung und Nachkodieren: einmal je Stunde (nicht in Tests).
  if (deps.timers !== false) {
    const tick = () => {
      try {
        ortung.retention();
      } catch (err) {
        log.error(JSON.stringify({ at: "ortung.retention", error: err.message }));
      }
      ortung.geocodePending({ limit: 20 }).catch(() => {});
    };
    const timer = setInterval(tick, 3600000);
    if (typeof timer.unref === "function") timer.unref();
  }

  return ortung;
}

module.exports = { install, zoned };
