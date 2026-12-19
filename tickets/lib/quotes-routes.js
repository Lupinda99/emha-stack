"use strict";
// Routen zu den Angeboten (lib/quotes.js): Mitarbeiter unter /api/quotes …, Kundenportal als
// Erweiterung des internen Portal-Routers (/api/internal/portal/quotes …).
//
// Rechte (lib/permissions.js, Tabelle Methode + Pfad → Recht): Lesen „angebote.sehen"; Ändern
// „angebote.bearbeiten"; Versenden „angebote.versenden"; Schreiben, Versenden und PDF zusätzlich
// „preise.sehen" (ein Angebot besteht aus Beträgen). Ohne „Preise sehen" fallen Beträge aus den
// JSON-Antworten (stripPrices).
//
// Mail: Rückfrage vor dem Versand ist Teil des Vertrags — POST …/send verlangt `confirm: true`; die
// Oberfläche zeigt dazu Empfänger, Betreff, Text und Anhang (GET …/mail-preview). Die Mail und ihr
// Text bleiben als Kopie im Verlauf des Angebots.
const crypto = require("crypto");
const PDFDocument = require("pdfkit");
const Q = require("./quotes");
const quotePdf = require("./quote-pdf");
const VIS = require("./visibility");
const PERMISSIONS = require("./permissions");
const mail = require("./mail");

const MAIL_TEXT_MAX = 10000;
const SUBJECT_MAX = 200;
// Ein Entwurf hat noch keine Nummer (erst beim ersten Versand). In Vorschau-Betreff und -Text steht
// dieser Platzhalter; der Versand ersetzt ihn durch die dann vergebene Nummer.
const NUMBER_TOKEN = "[Angebotsnummer]";

function pdfToBuffer(doc) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    doc.on("data", (c) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });
}

function cleanIp(value) {
  const s = typeof value === "string" ? value.trim() : "";
  return /^[0-9a-fA-F:.]{2,64}$/.test(s) ? s : null;
}

function createQuoteService(deps) {
  const {
    db, brandName = "", branding = null, drawLogos = null, companyInfo = async () => ({}), listContacts = () => [],
    portalEnabledFor = async () => false, portalUrl = "", createTicket, insertMaterial, addEvent = () => {}, announceNewTicket = () => {},
    ticketUrl = () => "", now = () => Date.now(),
  } = deps;

  async function company() {
    try {
      return (await companyInfo()) || {};
    } catch {
      return {};
    }
  }

  const customerRow = (id) => db.prepare("SELECT id, name, central_id FROM customers WHERE id = ?").get(id) || null;
  const customerName = (id) => (customerRow(id) || {}).name || "";

  async function renderPdf(quote, versionNo) {
    const vrow = Q.getVersion(db, quote.id, versionNo);
    if (!vrow) return null;
    const locked = vrow.locked_at != null;
    const snap = locked ? Q.parseJsonObject(vrow.company_json) || {} : await company();
    const out = { number: Q.numberLabel(quote), customerName: customerName(quote.customer_ref), version: Q.versionOut(vrow) };
    const cust = customerRow(quote.customer_ref);
    const logos = branding ? await branding.load(cust && cust.central_id).catch(() => null) : null;
    const doc = new PDFDocument({ size: "A4", margin: 45, bufferPages: true, info: { Title: `Angebot ${out.number}`, Author: snap.name || brandName } });
    const done = pdfToBuffer(doc);
    quotePdf.render(doc, out, { company: snap, brandName, branding: logos, drawLogos, draft: !locked });
    doc.end();
    return done;
  }

  // Auftrag anlegen (idempotent) und danach — außerhalb der Transaktion — die Beteiligten informieren.
  function ensureOrder(quoteId) {
    const r = Q.createOrder(db, quoteId, { createTicket, insertMaterial, addEvent, now: now() });
    if (r.ok && r.created && r.ticket) {
      try { announceNewTicket(r.ticket.id, null); } catch (err) { console.error("tickets: Hinweis zum Auftrag aus Angebot fehlgeschlagen:", err && err.message); }
    }
    return r;
  }

  // Hinweis am verknüpften Ursprungsticket (Verlauf) — nur wenn es das Ticket noch gibt.
  function noteOnTicket(quote, kind, text, actor) {
    if (!quote.ticket_id) return;
    const t = db.prepare("SELECT id FROM tickets WHERE deleted_at IS NULL AND id = ?").get(quote.ticket_id);
    if (t) addEvent(t.id, actor || null, kind, { text, quote: Q.hasNumber(quote) ? quote.number : null, quoteId: quote.id }, now());
  }

  function mailDraft(quote, vrow, { contactName = "", portalLink = null, sender = "", number = quote.number } = {}) {
    const v = Q.versionOut(vrow);
    const lines = [
      `Guten Tag${contactName ? ` ${contactName}` : ""},`,
      "",
      `anbei senden wir Ihnen unser Angebot ${number} „${v.subject}“ über ${Q.euro(v.totals.grossCents)} brutto (${Q.euro(v.totals.netCents)} netto).`,
      v.validUntil ? `Es ist gültig bis ${Q.fmtDay(v.validUntil)}.` : "",
    ];
    if (portalLink) lines.push("", "Sie können das Angebot auch bequem im Kundenportal ansehen und dort annehmen oder ablehnen:", portalLink);
    lines.push("", "Bei Fragen stehen wir Ihnen gern zur Verfügung.", "", "Mit freundlichen Grüßen", sender || brandName);
    return lines.filter((l, i, a) => !(l === "" && a[i - 1] === "")).join("\n");
  }

  return { renderPdf, ensureOrder, noteOnTicket, mailDraft, company, customerRow, customerName };
}

// ------------------------------------------------------------------------------------------------
// Mitarbeiter
// ------------------------------------------------------------------------------------------------
function registerQuoteRoutes(app, deps) {
  const { db, authUser, userDisplayNames, sendAsAttachment, addEvent = () => {}, listContacts = () => [], portalEnabledFor = async () => false, portalUrl = "", now = () => Date.now() } = deps;
  const svc = deps.svc || createQuoteService(deps);

  function load(req, res) {
    const quote = Q.getQuote(db, req.params.id);
    if (!quote) { res.status(404).json({ error: "Angebot nicht gefunden" }); return null; }
    if (!VIS.guardCustomer(db, quote.customer_ref, res, req.scope)) return null;
    return quote;
  }
  const out = (quote, opts = {}) => Q.quoteOut(db, quote, { names: userDisplayNames(), customerName: svc.customerName, now: now(), ...opts });

  function contactsOf(customerId) {
    try {
      return (listContacts(customerId) || []).filter((c) => c && !c.deletedAt).map((c) => ({ id: String(c.id), name: c.name || "", email: c.email || "" }));
    } catch {
      return [];
    }
  }

  app.get("/api/quotes", (req, res) => {
    Q.expireDue(db, now());
    const status = String(req.query.status || "");
    if (status && status !== "alle" && status !== "offen" && !Q.STATUSES.includes(status)) return res.status(400).json({ error: "Unbekannter Status" });
    let customerId = null;
    if (req.query.customerId) {
      customerId = Number(req.query.customerId);
      if (!Number.isInteger(customerId) || customerId < 1) return res.status(400).json({ error: "Ungültiger Kunde" });
    }
    if (customerId) req.scope.require(customerId); // Kundenfilter gegen den Kundenkreis
    let ticketId = null;
    if (req.query.ticketId) {
      ticketId = Number(req.query.ticketId);
      if (!Number.isInteger(ticketId) || ticketId < 1) return res.status(400).json({ error: "Ungültiges Ticket" });
    }
    const result = Q.listQuotes(db, {
      status, customerId, ticketId, q: req.query.q, limit: req.query.limit, offset: req.query.offset,
      scope: req.scope, customerName: svc.customerName, now: now(),
    });
    res.json(result);
  });

  app.post("/api/quotes", (req, res) => {
    const u = authUser(req);
    const body = req.body && typeof req.body === "object" ? req.body : {};
    let ticket = null;
    if (body.ticketId != null && body.ticketId !== "") {
      ticket = db.prepare("SELECT * FROM tickets WHERE deleted_at IS NULL AND id = ?").get(Number(body.ticketId) || 0);
      // Ohne Sichtrecht auf das Ticket wie „gibt es nicht" (sonst landen Titel und Melder-Mail im Angebot).
      if (!ticket || !req.scope.has(ticket.customer_id) || !PERMISSIONS.ticketVisible(req, ticket, u.username)) return res.status(404).json({ error: "Ticket nicht gefunden" });
    }
    const customerId = Number(body.customerId || (ticket && ticket.customer_id));
    req.scope.require(Number.isInteger(customerId) && customerId > 0 ? customerId : null); // Kunde im Rumpf
    const customer = Number.isInteger(customerId) ? svc.customerRow(customerId) : null;
    if (!customer) return res.status(400).json({ error: "Bitte einen Kunden wählen" });
    if (!VIS.guardCustomer(db, customer.id, res, req.scope)) return undefined;
    if (ticket && ticket.customer_id !== customer.id) return res.status(400).json({ error: "Das Ticket gehört zu einem anderen Kunden" });
    const h = Q.validateHeader(body, { forCreate: true });
    if (h.error) return res.status(400).json({ error: h.error });
    const header = { ...h.value };
    if (!header.subject && ticket) header.subject = String(ticket.title || "").slice(0, 200);
    if (!header.contactCentralId && ticket && ticket.contact_central_id) header.contactCentralId = ticket.contact_central_id;
    if (header.contactCentralId && (!header.contactName || !header.contactEmail)) {
      const c = contactsOf(customer.id).find((k) => k.id === header.contactCentralId);
      if (c) { header.contactName = header.contactName || c.name; header.contactEmail = header.contactEmail || c.email || null; }
    }
    if (!header.contactName && ticket && ticket.reporter_name) header.contactName = ticket.reporter_name;
    if (!header.contactEmail && ticket && ticket.reporter_email) header.contactEmail = ticket.reporter_email;
    let items = [];
    if (body.items !== undefined) {
      const it = Q.validateItems(body.items);
      if (it.error) return res.status(400).json({ error: it.error });
      items = it.value;
    }
    const id = Q.createQuote(db, { customerId: customer.id, ticketId: ticket ? ticket.id : null, header, items, actor: u.username, now: now() });
    const row = Q.getQuote(db, id);
    if (ticket) addEvent(ticket.id, u.username, "quote_created", { text: "Angebotsentwurf angelegt (die Nummer folgt beim Versand)", quote: null, quoteId: id }, now());
    res.status(201).json({ id, number: Q.hasNumber(row) ? row.number : null, label: Q.numberLabel(row) });
  });

  app.get("/api/quotes/:id", async (req, res) => {
    Q.expireDue(db, now());
    const quote = load(req, res);
    if (!quote) return undefined;
    const version = req.query.version != null && req.query.version !== "" ? Number(req.query.version) : null;
    if (version != null && (!Number.isInteger(version) || !Q.getVersion(db, quote.id, version))) return res.status(404).json({ error: "Version nicht gefunden" });
    const data = out(quote, { version });
    const customer = svc.customerRow(quote.customer_ref);
    data.customer = { id: quote.customer_ref, name: customer ? customer.name : "" };
    data.contacts = contactsOf(quote.customer_ref);
    // Verknüpfte Tickets nur zeigen, wenn der Aufrufer sie sehen darf (sonst kein Titel, kein Link).
    const ticketOf = (id) => {
      const t = id ? db.prepare("SELECT id, number, title, status, assignee, created_by FROM tickets WHERE deleted_at IS NULL AND id = ?").get(id) : null;
      if (!t || !PERMISSIONS.ticketVisible(req, t, authUser(req).username)) return null;
      return { id: t.id, label: `T-${t.number}`, title: t.title, status: t.status };
    };
    data.ticket = ticketOf(quote.ticket_id);
    data.orderTicket = ticketOf(quote.order_ticket_id);
    data.problems = quote.status === "entwurf" ? Q.sendProblems(Q.getVersion(db, quote.id, quote.current_version), Q.parseItems(Q.getVersion(db, quote.id, quote.current_version).items_json), { today: Q.dayIso(now()) }) : [];
    data.mailAvailable = mail.emailAvailable();
    // Festgeschrieben, aber die (letzte) Mail kam nicht an: die Ansicht bietet „Erneut senden" als Hauptaktion.
    const lastSend = data.events.find((e) => e.kind === "versendet" || e.kind === "erneut_versendet" || e.kind === "mail_fehler");
    data.mailFailed = quote.status === "versendet" && !!lastSend && lastSend.kind === "mail_fehler";
    // Der Text einer versendeten Mail nennt Beträge: ohne „Preise sehen" bleibt er (und der Betreff) aus dem Verlauf.
    if (!authUser(req).can("preise.sehen")) {
      data.events = data.events.map((e) => (e.payload && e.payload.text !== undefined ? { ...e, payload: { ...e.payload, text: undefined, subject: undefined } } : e));
    }
    res.json(data);
  });

  app.put("/api/quotes/:id", (req, res) => {
    const quote = load(req, res);
    if (!quote) return undefined;
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const h = Q.validateHeader(body);
    if (h.error) return res.status(400).json({ error: h.error });
    let items = null;
    if (body.items !== undefined) {
      const it = Q.validateItems(body.items);
      if (it.error) return res.status(400).json({ error: it.error });
      items = it.value;
    }
    const r = Q.updateDraft(db, quote.id, { header: h.value, items, actor: authUser(req).username, now: now() });
    if (r.error) return res.status(r.status || 400).json({ error: r.error });
    const fresh = Q.getQuote(db, quote.id);
    const ver = Q.versionOut(Q.getVersion(db, quote.id, fresh.current_version));
    res.json({ ok: true, updatedAt: fresh.updated_at, items: ver.items, totals: ver.totals });
  });

  app.post("/api/quotes/:id/new-version", (req, res) => {
    const quote = load(req, res);
    if (!quote) return undefined;
    const r = Q.newVersion(db, quote.id, { actor: authUser(req).username, now: now() });
    if (r.error) return res.status(r.status || 400).json({ error: r.error });
    res.status(201).json(r);
  });

  app.delete("/api/quotes/:id/revision", (req, res) => {
    const quote = load(req, res);
    if (!quote) return undefined;
    const r = Q.discardRevision(db, quote.id, { actor: authUser(req).username, now: now() });
    if (r.error) return res.status(r.status || 400).json({ error: r.error });
    res.json(r);
  });

  app.post("/api/quotes/:id/cancel", (req, res) => {
    const quote = load(req, res);
    if (!quote) return undefined;
    const u = authUser(req);
    const r = Q.cancelQuote(db, quote.id, { reason: (req.body || {}).reason, actor: u.username, now: now() });
    if (r.error) return res.status(r.status || 400).json({ error: r.error });
    svc.noteOnTicket(quote, "quote_cancelled", Q.hasNumber(quote) ? `Angebot ${quote.number} storniert` : "Angebotsentwurf storniert", u.username);
    res.json(r);
  });

  app.get("/api/quotes/:id/pdf", async (req, res) => {
    const quote = load(req, res);
    if (!quote) return undefined;
    const version = req.query.version != null && req.query.version !== "" ? Number(req.query.version) : quote.current_version;
    if (!Number.isInteger(version) || !Q.getVersion(db, quote.id, version)) return res.status(404).json({ error: "Version nicht gefunden" });
    const buffer = await svc.renderPdf(quote, version);
    const pdfName = `${Q.fileBase(quote)}-v${version}.pdf`;
    sendAsAttachment(res, pdfName, "application/pdf");
    // ?inline=1: Ansicht im Browser-Tab statt Download (Vorschau/„PDF ansehen").
    if (req.query.inline === "1") res.setHeader("Content-Disposition", `inline; filename="${pdfName.replace(/[^A-Za-z0-9._-]+/g, "_")}"; filename*=UTF-8''${encodeURIComponent(pdfName)}`);
    res.send(buffer);
  });

  // Vorschau für die Rückfrage vor dem Versand.
  app.get("/api/quotes/:id/mail-preview", async (req, res) => {
    const quote = load(req, res);
    if (!quote) return undefined;
    if (quote.status !== "entwurf" && quote.status !== "versendet") return res.status(409).json({ error: "Dieses Angebot lässt sich nicht (mehr) versenden." });
    const versionNo = quote.status === "entwurf" ? quote.current_version : quote.sent_version;
    const vrow = Q.getVersion(db, quote.id, versionNo);
    const items = Q.parseItems(vrow.items_json);
    const problems = quote.status === "entwurf" ? Q.sendProblems(vrow, items, { today: Q.dayIso(now()) }) : [];
    const co = await svc.company();
    const contact = vrow.contact_central_id ? contactsOf(quote.customer_ref).find((c) => c.id === String(vrow.contact_central_id)) : null;
    let portalLink = null;
    if (contact && portalUrl && (await portalEnabledFor(quote.customer_ref).catch(() => false))) {
      const full = (listContacts(quote.customer_ref) || []).find((c) => String(c.id) === String(vrow.contact_central_id));
      if (full && full.portalAccess && full.portalAccess !== "none") portalLink = `${portalUrl}/angebote.html?ref=${quote.portal_ref}`;
    }
    const u = authUser(req);
    const numberPending = !Q.hasNumber(quote);
    const number = numberPending ? NUMBER_TOKEN : quote.number;
    res.json({
      resend: quote.status === "versendet",
      version: versionNo,
      to: vrow.contact_email || "",
      subject: `Angebot ${number}: ${vrow.subject}`.slice(0, SUBJECT_MAX),
      text: svc.mailDraft(quote, vrow, { contactName: vrow.contact_name || "", portalLink, sender: co.senderName || u.name || co.name || "", number }),
      signature: co.signature || "",
      pdfName: `${number}-v${versionNo}.pdf`,
      numberPending,
      numberToken: NUMBER_TOKEN,
      problems,
      mailAvailable: mail.emailAvailable(),
      portalLink: !!portalLink,
    });
  });

  app.post("/api/quotes/:id/send", async (req, res) => {
    const quote = load(req, res);
    if (!quote) return undefined;
    const u = authUser(req);
    const body = req.body && typeof req.body === "object" ? req.body : {};
    if (body.confirm !== true) return res.status(400).json({ error: "Bitte den Versand bestätigen." });
    if (quote.status !== "entwurf" && quote.status !== "versendet") return res.status(409).json({ error: "Dieses Angebot lässt sich nicht (mehr) versenden." });
    if (!mail.emailAvailable()) return res.status(400).json({ error: "Kein E-Mail-Versand eingerichtet. Bitte in den Einstellungen einen Mailweg einrichten." });
    const resend = quote.status === "versendet";
    const versionNo = resend ? quote.sent_version : quote.current_version;
    const vrow = Q.getVersion(db, quote.id, versionNo);
    const to = Q.cleanText(body.to !== undefined ? body.to : vrow.contact_email, 254);
    if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to) || to.length > 254) return res.status(400).json({ error: "Für den Versand fehlt eine gültige E-Mail-Adresse des Ansprechpartners." });
    const rawSubject = Q.cleanText(body.subject !== undefined ? body.subject : `Angebot ${Q.hasNumber(quote) ? quote.number : NUMBER_TOKEN}: ${vrow.subject}`, SUBJECT_MAX);
    if (!rawSubject || rawSubject.length > SUBJECT_MAX) return res.status(400).json({ error: `Betreff erforderlich (höchstens ${SUBJECT_MAX} Zeichen)` });
    const rawText = Q.cleanText(body.text, MAIL_TEXT_MAX, { multiline: true });
    if (!rawText || rawText.length > MAIL_TEXT_MAX) return res.status(400).json({ error: `Text erforderlich (höchstens ${MAIL_TEXT_MAX} Zeichen)` });
    const at = now();
    const co = await svc.company();
    if (!resend) {
      const locked = Q.lockAndMarkSent(db, quote.id, { actor: u.username, to, company: co, now: at });
      if (locked.error) return res.status(locked.status || 400).json({ error: locked.error, problems: locked.problems });
    } else {
      db.prepare("UPDATE quotes SET sent_to = ?, updated_at = ? WHERE id = ?").run(to, at, quote.id);
    }
    const fresh = Q.getQuote(db, quote.id);
    // Die Nummer steht erst jetzt fest: Platzhalter in Betreff und Text ersetzen (Nummer ist kürzer).
    const subject = rawSubject.split(NUMBER_TOKEN).join(fresh.number);
    const text = rawText.split(NUMBER_TOKEN).join(fresh.number);
    let pdf;
    try {
      pdf = await svc.renderPdf(fresh, versionNo);
    } catch (err) {
      Q.addQuoteEvent(db, quote.id, versionNo, "mail_fehler", u.username, { to, grund: `PDF: ${(err && err.message) || err}` }, now());
      return res.status(502).json({ error: "Das PDF konnte nicht erzeugt werden. Das Angebot ist festgeschrieben; bitte über „Erneut senden“ wiederholen.", mailFailed: true, quote: { status: fresh.status, number: fresh.number } });
    }
    const filename = `${fresh.number}-v${versionNo}.pdf`;
    const signature = resend ? ((Q.parseJsonObject(vrow.company_json) || co).signature || "") : (co.signature || "");
    const info = await mail.sendMail({
      to, subject, text: mail.withSignature(text, signature),
      attachments: [{ filename, content: pdf, contentType: "application/pdf" }],
      ...(co.email ? { replyTo: co.email } : {}),
    }, `Angebot ${fresh.number}`);
    if (!info) {
      Q.addQuoteEvent(db, quote.id, versionNo, "mail_fehler", u.username, { to, subject }, now());
      return res.status(502).json({ error: "Das Angebot ist festgeschrieben, die E-Mail konnte aber nicht zugestellt werden. Bitte über „Erneut senden“ wiederholen.", mailFailed: true, quote: { status: fresh.status, number: fresh.number } });
    }
    Q.addQuoteEvent(db, quote.id, versionNo, resend ? "erneut_versendet" : "versendet", u.username, {
      to, subject, text, messageId: info.messageId || null, pdf: { name: filename, bytes: pdf.length, sha256: crypto.createHash("sha256").update(pdf).digest("hex") },
    }, now());
    svc.noteOnTicket(fresh, "quote_sent", `Angebot ${fresh.number} (Version ${versionNo}) ${resend ? "erneut " : ""}an ${to} versendet`, u.username);
    res.json({ ok: true, status: "versendet", number: fresh.number, sentTo: to, messageId: info.messageId || null });
  });

  // „Als angenommen/abgelehnt markieren" — Mitarbeiter trägt eine Antwort des Kunden nach.
  app.post("/api/quotes/:id/decision", (req, res) => {
    const quote = load(req, res);
    if (!quote) return undefined;
    const u = authUser(req);
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const name = Q.cleanText(body.name, 200) || u.name || u.username;
    const r = Q.decide(db, quote.id, {
      action: body.action, channel: "intern", name, note: body.note, optionalKeys: body.optionalKeys, version: body.version, actor: u.username, now: now(),
    });
    if (r.error) return res.status(r.status || 400).json({ error: r.error });
    let order = null;
    if (r.status === "angenommen") order = svc.ensureOrder(quote.id);
    svc.noteOnTicket(quote, r.status === "angenommen" ? "quote_accepted" : "quote_declined", `Angebot ${quote.number} ${r.status === "angenommen" ? "als angenommen" : "als abgelehnt"} markiert (${name})`, u.username);
    res.json({ ok: true, status: r.status, orderTicketId: order && order.ok ? order.ticketId : null, orderError: order && order.error ? order.error : null });
  });

  app.post("/api/quotes/:id/order", (req, res) => {
    const quote = load(req, res);
    if (!quote) return undefined;
    const r = svc.ensureOrder(quote.id);
    if (r.error) return res.status(r.status || 400).json({ error: r.error });
    res.json({ ok: true, ticketId: r.ticketId, created: !!r.created, already: !!r.already });
  });

  app.put("/api/quotes/:id/procurement", (req, res) => {
    const quote = load(req, res);
    if (!quote) return undefined;
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const r = Q.setProcurement(db, quote.id, { itemKey: body.itemKey, status: body.status, actor: authUser(req).username, now: now() });
    if (r.error) return res.status(r.status || 400).json({ error: r.error });
    res.json(r);
  });

  return svc;
}

// ------------------------------------------------------------------------------------------------
// Kundenportal (im Router von lib/portal-internal.js). Jede Abfrage filtert auf den Kunden aus dem
// signierten Kontext; „own"-Kontakte sehen nur Angebote, die an sie adressiert sind. Nicht
// Berechtigtes ist immer 404.
// ------------------------------------------------------------------------------------------------
function portalExtension(deps, svc) {
  const { db, addEvent = () => {}, notifyStaff = () => {}, now = () => Date.now() } = deps;
  return function extend(router, { portalCtx, smallJson, contentDisposition }) {
    router.get("/quotes", (req, res) => {
      const ctx = portalCtx(req);
      if (!ctx) return res.status(404).end();
      res.json({ quotes: Q.portalList(db, ctx, { now: now() }) });
    });

    router.get("/quotes/:ref", (req, res) => {
      const ctx = portalCtx(req);
      if (!ctx) return res.status(404).end();
      const detail = Q.portalDetail(db, ctx, req.params.ref, { now: now() });
      if (!detail) return res.status(404).end();
      res.json(detail);
    });

    router.get("/quotes/:ref/pdf", async (req, res) => {
      const ctx = portalCtx(req);
      if (!ctx) return res.status(404).end();
      const detail = Q.portalDetail(db, ctx, req.params.ref, { now: now() });
      if (!detail) return res.status(404).end();
      const quote = db.prepare("SELECT * FROM quotes WHERE portal_ref = ? AND customer_ref = ?").get(String(req.params.ref), ctx.localCustomerId);
      let buffer;
      try {
        buffer = await svc.renderPdf(quote, detail.version);
      } catch (err) {
        console.error("tickets: Angebots-PDF für das Portal fehlgeschlagen:", err && err.message);
        return res.status(500).json({ error: "Das PDF konnte nicht erzeugt werden." });
      }
      res.set("Content-Type", "application/pdf");
      res.set("X-Content-Type-Options", "nosniff");
      res.set("Content-Disposition", contentDisposition(`${quote.number}.pdf`));
      res.send(buffer);
    });

    router.post("/quotes/:ref/decision", smallJson, (req, res) => {
      const ctx = portalCtx(req);
      if (!ctx) return res.status(404).end();
      const detail = Q.portalDetail(db, ctx, req.params.ref, { now: now() });
      if (!detail) return res.status(404).end();
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const accept = body.action === "annehmen";
      if (!accept && body.action !== "ablehnen") return res.status(400).json({ error: "Unbekannte Aktion." });
      if (body.confirm !== true) return res.status(400).json({ error: accept ? "Bitte bestätigen Sie die Annahme ausdrücklich." : "Bitte bestätigen Sie die Ablehnung ausdrücklich." });
      const name = Q.cleanText(body.name, 200);
      if (name.length < 2) return res.status(400).json({ error: "Bitte geben Sie Ihren vollständigen Namen an." });
      const quote = db.prepare("SELECT * FROM quotes WHERE portal_ref = ? AND customer_ref = ?").get(String(req.params.ref), ctx.localCustomerId);
      const r = Q.decide(db, quote.id, {
        action: body.action, channel: "portal", name, contactId: ctx.contactId, ip: cleanIp(body.ip), note: body.reason, optionalKeys: body.optional, version: body.version, actor: null, now: now(),
      });
      if (r.error) return res.status(r.status === 404 ? 404 : r.status || 400).json({ error: r.error });
      let order = null;
      if (accept) order = svc.ensureOrder(quote.id);
      if (quote.ticket_id) {
        const t = db.prepare("SELECT * FROM tickets WHERE deleted_at IS NULL AND id = ?").get(quote.ticket_id);
        if (t) {
          addEvent(t.id, null, accept ? "quote_accepted" : "quote_declined", { text: `Angebot ${quote.number} im Kundenportal ${accept ? "angenommen" : "abgelehnt"} von ${name}`, quote: quote.number }, now());
          notifyStaff(t, `Angebot ${quote.number} im Kundenportal ${accept ? "angenommen" : "abgelehnt"}`);
        }
      }
      res.json({ ok: true, status: r.status, orderCreated: !!(order && order.ok) });
    });
  };
}

// Ein Aufruf in server.js: Dienst einmal bauen, Portal-Erweiterung und Mitarbeiter-Routen daraus ableiten.
function createQuoteApi(deps) {
  const svc = createQuoteService(deps);
  return {
    svc,
    portalExtend: portalExtension(deps, svc),
    register: (app, extra) => registerQuoteRoutes(app, { ...deps, ...extra, svc }),
  };
}

module.exports = { registerQuoteRoutes, createQuoteService, createQuoteApi, portalExtension, cleanIp };
