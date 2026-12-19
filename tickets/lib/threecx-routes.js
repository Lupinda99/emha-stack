// Routen der 3CX-Anbindung (Fachlogik: lib/threecx.js).
//
// AUSNAHME ZU BAUREGEL 13 (Internal-Auth als erste Middleware): 3CX ruft /api/public/3cx/* serverseitig
// und kann weder Authentik noch das interne Geheimnis. Diese Pfade liegen deshalb im offenen Zweig von
// Caddy (`@public path … /api/public/*`, caddy/Caddyfile, Block tickets.{$DOMAIN}) — dort setzt Caddy
// das interne Geheimnis selbst dazu, sodass die allgemeine Sperre passiert. Der Schutz ist stattdessen
// der API-Schlüssel je 3CX-Anlage (Kopf X-Api-Key, nur als SHA-256-Hash gespeichert) mit Rate-Limit
// (je Schlüssel und je IP bei Fehlversuchen). Alles andere in dieser Datei (/api/settings/threecx,
// /api/calls/lookup, Buchen) liegt hinter Authentik und den Rechten wie jede andere Route.
"use strict";

const { createThreecx, buildTemplateXml } = require("./threecx");
const { normalizePhone } = require("./phone");

function install(app, deps) {
  const {
    db, authUser, requireAdmin, addEvent, ticketLabel, V, VIS, PERMISSIONS, resolveActivity, insertActivity, q, baseUrl, brand,
  } = deps;
  const tcx = createThreecx(deps);
  app.threecx = tcx;

  const noStore = (res) => res.set({ "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow" });

  // ---- öffentlich (API-Schlüssel) ----
  function keyAuth(req, res, next) {
    noStore(res);
    const bearer = /^Bearer\s+(.+)$/i.exec(req.header("Authorization") || "");
    const r = tcx.authenticate({ key: req.header("X-Api-Key") || (bearer && bearer[1]) || "", ip: req.ip });
    if (r.error) {
      if (r.status === 429) res.set("Retry-After", "60");
      return res.status(r.status).json({ error: r.error });
    }
    req.threecx = r.system;
    next();
  }
  const forLookup = (list) => list.map((c) => ({
    id: c.id, firstName: c.firstName, lastName: c.lastName, company: c.company, email: c.email || "", phoneBusiness: c.phoneBusiness,
    phoneMobile: c.phoneMobile, phoneOther: c.phoneOther, url: c.url, openTickets: c.openTicketsContact,
  }));

  app.get("/api/public/3cx/ping", keyAuth, (req, res) => res.json({ ok: true, system: req.threecx.name }));

  app.get("/api/public/3cx/contact", keyAuth, (req, res) => {
    const number = String(req.query.number || "").slice(0, 60);
    const found = tcx.lookup(number);
    // Kein Treffer ist eine leere Liste (200), kein Fehler: 3CX wertet nur die Treffer aus.
    res.json({ contacts: forLookup(found.contacts) });
  });

  app.post("/api/public/3cx/contact", keyAuth, async (req, res) => {
    const r = await tcx.createContact(req.threecx, req.body);
    if (r.error) return res.status(r.status).json({ error: r.error });
    res.status(r.status).json({ contacts: forLookup(r.contacts), created: r.created });
  });

  app.post("/api/public/3cx/journal", keyAuth, (req, res) => {
    let r;
    try {
      r = tcx.journal(req.threecx, req.body);
    } catch (err) {
      console.error(JSON.stringify({ at: "3cx.journal", error: err.message }));
      return res.status(500).json({ error: "Anruf konnte nicht protokolliert werden" });
    }
    if (r.error) return res.status(r.status).json({ error: r.error });
    if (r.announce && r.ticketId && typeof deps.announceNewTicket === "function") deps.announceNewTicket(r.ticketId, null);
    res.json({ ok: true, action: r.action, ticketId: r.ticketId || null });
  });

  // ---- Anrufer-Popup (angemeldete Nutzer) ----
  // 3CX-Client öffnet /anrufer?number=… (oder ?contact=… über ContactUrl). Liefert Kontakt, Kunde,
  // offene Tickets (nur sichtbare) und den Link „Neues Ticket für diesen Anrufer“.
  app.get("/api/calls/lookup", (req, res) => {
    noStore(res);
    const u = authUser(req);
    const number = String(req.query.number || "").slice(0, 60);
    const contactId = String(req.query.contact || "").slice(0, 80);
    let contacts = [];
    let query = normalizePhone(number);
    if (contactId) {
      const e = tcx.contactById(contactId);
      if (e) contacts = [tcx.describe(e, "exakt", null)];
    } else if (number) {
      contacts = tcx.lookup(number).contacts;
    }
    // Kundenkreis: Ansprechpartner (und damit Tickets) fremder Kunden fallen still weg.
    contacts = req.scope.filterRows(contacts, "customerId");
    const customerIds = [...new Set(contacts.map((c) => c.customerId))];
    const tickets = [];
    for (const cid of customerIds) {
      const rows = db
        .prepare("SELECT * FROM tickets WHERE deleted_at IS NULL AND customer_id = ? AND status NOT IN ('geloest','geschlossen') ORDER BY updated_at DESC LIMIT 30")
        .all(cid);
      for (const r of rows) {
        if (PERMISSIONS && req.perms && !PERMISSIONS.ticketVisible(req, r, u.username)) continue;
        tickets.push({
          id: r.id, label: ticketLabel(r.number), title: r.title, status: r.status, priority: r.priority, customerId: r.customer_id,
          own: contacts.some((c) => String(c.id) === String(r.contact_central_id)), updatedAt: r.updated_at,
        });
      }
    }
    tickets.sort((a, b) => Number(b.own) - Number(a.own) || b.updatedAt - a.updatedAt);
    res.json({
      number: number || null,
      e164: query.e164 || null,
      contacts: contacts.map((c) => ({
        id: c.id, name: c.name, role: c.role, email: c.email, phone: c.phone, mobile: c.mobile, quality: c.quality, customerId: c.customerId,
        customerName: c.customerName, customerUrl: c.customerUrl, openTicketsContact: c.openTicketsContact, openTicketsCustomer: c.openTicketsCustomer,
      })),
      tickets: tickets.slice(0, 20),
    });
  });

  // ---- Verwaltung „Telefonie (3CX)“ (Recht einstellungen.verwalten über lib/permissions.js) ----
  function adminPayload() {
    return {
      systems: tcx.listSystems(),
      calls: tcx.recentCalls(25),
      apiUrl: `${String(baseUrl).replace(/\/+$/, "")}/api/public/3cx`,
      popupUrl: `${String(baseUrl).replace(/\/+$/, "")}/anrufer?number=%CallerNumber%`,
      templateUrl: "/api/settings/threecx/template.xml",
    };
  }
  app.get("/api/settings/threecx", (req, res) => { noStore(res); res.json(adminPayload()); });

  app.get("/api/settings/threecx/template.xml", (req, res) => {
    const xml = buildTemplateXml({ baseUrl, brand });
    res.set({
      "Content-Type": "application/xml; charset=utf-8",
      "Content-Disposition": 'attachment; filename="service-desk-3cx-crm.xml"',
      "Cache-Control": "no-store",
    });
    res.send(xml);
  });

  app.post("/api/settings/threecx", (req, res) => {
    const r = tcx.createSystem(req.body, authUser(req).username);
    if (r.error) return res.status(r.status || 400).json({ error: r.error });
    noStore(res);
    // Der Klartext-Schlüssel wird genau EINMAL ausgeliefert; danach existiert nur noch der Hash.
    res.status(201).json({ id: r.id, apiKey: r.apiKey, ...adminPayload() });
  });

  app.put("/api/settings/threecx/:id", (req, res) => {
    const r = tcx.updateSystem(Number(req.params.id), req.body);
    if (r.error) return res.status(r.status || 400).json({ error: r.error });
    res.json({ ok: true, ...adminPayload() });
  });

  app.post("/api/settings/threecx/:id/rotate", (req, res) => {
    const r = tcx.rotateKey(Number(req.params.id));
    if (r.error) return res.status(r.status || 400).json({ error: r.error });
    noStore(res);
    res.json({ ok: true, apiKey: r.apiKey, ...adminPayload() });
  });

  app.delete("/api/settings/threecx/:id", (req, res) => {
    const r = tcx.deleteSystem(Number(req.params.id));
    if (r.error) return res.status(r.status || 400).json({ error: r.error });
    res.json({ ok: true, ...adminPayload() });
  });

  // ---- Tätigkeit aus einem Anruf übernehmen (Vorschlag, nie automatisch) ----
  app.post("/api/tickets/:id/calls/:callId/book", (req, res) => {
    const ticket = q.ticket.get(req.params.id);
    if (!ticket) return res.status(404).json({ error: "Nicht gefunden" });
    if (!VIS.guardCustomer(db, ticket.customer_id, res, req.scope)) return undefined;
    const call = db.prepare("SELECT * FROM phone_calls WHERE id = ? AND ticket_id = ?").get(req.params.callId, ticket.id);
    if (!call) return res.status(404).json({ error: "Anruf nicht gefunden" });
    if (call.booked_entry_id != null) return res.status(409).json({ error: "Aus diesem Anruf wurde schon eine Tätigkeit erfasst" });
    const u = authUser(req);
    const body = req.body || {};
    const minutes = body.minutes != null ? body.minutes : call.suggested_minutes;
    if (!minutes) return res.status(400).json({ error: "Für diesen Anruf gibt es keinen Vorschlag — bitte die Dauer angeben" });
    const label = call.direction === "ausgehend" ? "Telefonat (ausgehend)" : "Telefonat (eingehend)";
    const v = V.validateTimeEntry({
      minutes,
      description: body.description || `${label}${call.contact_name ? ` mit ${call.contact_name}` : ""}`,
      activityType: body.activityType,
    });
    if (v.error) return res.status(400).json({ error: v.error });
    const r = resolveActivity(v.value, { ticket, actor: u.username });
    if (r.error) return res.status(400).json({ error: r.error });
    const now = Date.now();
    const id = db.transaction(() => {
      const entryId = insertActivity(ticket, r.value, { actor: u.username, now });
      db.prepare("UPDATE phone_calls SET booked_entry_id = ?, booked_by = ?, booked_at = ? WHERE id = ?").run(entryId, u.username || null, now, call.id);
      addEvent(ticket.id, u.username, "call_booked", { callId: call.id, minutes: Number(v.value.minutes) }, now);
      return entryId;
    })();
    res.status(201).json({ id, activityType: r.value.activityType });
  });

  // ---- Anzeige in der Ticketakte ----
  return { tcx };
}

module.exports = { install };
