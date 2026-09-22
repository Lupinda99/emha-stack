// Zentraler Mail-Eingang für den Service Desk (Vertrag 3 und 5.5).
//
// Ist „Eingehende Mails als Tickets übernehmen" eingeschaltet (und nicht durch TICKETS_IMAP_* in
// der Umgebung gesperrt), holt settings alle 60 s die ungelesenen Nachrichten ab — per IMAP oder
// Microsoft Graph — und reicht jede geparst an tickets weiter:
//   POST http://tickets:3000/api/internal/mail/inbound   X-Internal-Auth: SETTINGS_INTERNAL_SECRET
//   2xx → verarbeitet (auch „verworfen"): als gelesen markieren
//   4xx → dauerhaft kaputt: als gelesen markieren und ins Protokoll
//   5xx / nicht erreichbar → ungelesen lassen, nächster Durchlauf versucht es erneut
"use strict";
const connector = require("./connector");

const POLL_INTERVAL_MS = 60 * 1000;
// Grenzen wie tickets/lib/mail-inbound.js.
const MAX_MAIL_BYTES = 20 * 1024 * 1024;
const MAX_ATTACHMENTS = 5;
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const MAX_HTML_CHARS = 200000;
const MAX_TEXT_CHARS = 100000;

function addr(a) {
  return { name: String((a && a.name) || "").slice(0, 200), address: String((a && a.address) || "").toLowerCase().slice(0, 254) };
}
function addrList(field) {
  if (!field) return [];
  const groups = Array.isArray(field) ? field : [field];
  const out = [];
  for (const g of groups) for (const v of (g && g.value) || []) if (v && v.address) out.push(addr(v));
  return out.slice(0, 100);
}
function refList(v) {
  if (!v) return [];
  const list = Array.isArray(v) ? v : String(v).split(/\s+/);
  return list.map((x) => String(x).trim()).filter(Boolean).slice(0, 50);
}

// mailparser-Ergebnis → Vertragsformat 5.5.
function toPayload(parsed) {
  const from = parsed.from && parsed.from.value && parsed.from.value[0] ? addr(parsed.from.value[0]) : { name: "", address: "" };
  const attachments = [];
  for (const a of parsed.attachments || []) {
    if (attachments.length >= MAX_ATTACHMENTS) break;
    if (a.contentDisposition === "inline" && a.related) continue;
    const content = Buffer.isBuffer(a.content) ? a.content : a.content ? Buffer.from(a.content) : null;
    if (!content || content.length === 0 || content.length > MAX_ATTACHMENT_BYTES) continue;
    attachments.push({
      filename: String(a.filename || "anhang").slice(0, 200),
      contentType: String(a.contentType || "application/octet-stream").slice(0, 100),
      size: content.length,
      contentBase64: content.toString("base64"),
    });
  }
  return {
    messageId: parsed.messageId || null,
    from,
    to: addrList(parsed.to),
    cc: addrList(parsed.cc),
    subject: String(parsed.subject || "").slice(0, 1000),
    date: parsed.date instanceof Date && !Number.isNaN(parsed.date.getTime()) ? parsed.date.toISOString() : null,
    text: parsed.text ? String(parsed.text).slice(0, MAX_TEXT_CHARS) : "",
    html: typeof parsed.html === "string" ? parsed.html.slice(0, MAX_HTML_CHARS) : "",
    inReplyTo: parsed.inReplyTo || null,
    references: refList(parsed.references),
    attachments,
    // Header, die tickets für die Auto-Antwort-Erkennung braucht (Auto-Submitted, Precedence …).
    headers: pickHeaders(parsed),
  };
}

const PASS_HEADERS = ["auto-submitted", "precedence", "x-auto-response-suppress", "x-autoreply", "x-autorespond", "list-id", "list-unsubscribe", "return-path"];
function pickHeaders(parsed) {
  const out = {};
  const h = parsed.headers;
  if (!h || typeof h.get !== "function") return out;
  for (const k of PASS_HEADERS) {
    const v = h.get(k);
    if (v == null) continue;
    out[k] = typeof v === "string" ? v : String(v.text || v.value || (Array.isArray(v) ? v.join(" ") : JSON.stringify(v)));
  }
  return out;
}

// Ein Durchlauf. options: { deps, fetch, ticketsUrl, secret, audit(entry), parse }
async function pollOnce(db, options = {}) {
  const src = connector.inboundSource(db, options.deps || {});
  if (!src || !src.source) return { skipped: "nicht aktiv" };
  const secret = options.secret !== undefined ? options.secret : process.env.SETTINGS_INTERNAL_SECRET || "";
  const ticketsUrl = options.ticketsUrl || process.env.TICKETS_URL || "http://tickets:3000";
  const fetchImpl = options.fetch || ((...a) => globalThis.fetch(...a));
  const parse = options.parse || require("mailparser").simpleParser;
  const audit = options.audit || (() => {});
  const own = String(src.ownAddress || "").toLowerCase();
  const result = { forwarded: 0, rejected: 0, retry: 0, skipped: 0 };

  const handle = async (raw, meta = {}) => {
    if (!raw) {
      audit({ actor: "system", action: "mail.inbound.skipped", target: "Mail-Eingang", after: { grund: "zu groß", bytes: meta.size } });
      result.skipped += 1;
      return "done";
    }
    if (raw.length > MAX_MAIL_BYTES) {
      audit({ actor: "system", action: "mail.inbound.skipped", target: "Mail-Eingang", after: { grund: "zu groß", bytes: raw.length } });
      result.skipped += 1;
      return "done";
    }
    let parsed;
    try {
      parsed = await parse(raw);
    } catch (err) {
      audit({ actor: "system", action: "mail.inbound.rejected", target: "Mail-Eingang", after: { grund: "nicht lesbar", fehler: String(err.message).slice(0, 200) } });
      result.rejected += 1;
      return "done";
    }
    const payload = toPayload(parsed);
    // Schleifenschutz: was das eigene Postfach selbst verschickt hat, wird kein Ticket.
    if (own && payload.from.address === own) {
      result.skipped += 1;
      return "done";
    }
    let res;
    try {
      res = await fetchImpl(`${ticketsUrl}/api/internal/mail/inbound`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-internal-auth": secret },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(30000),
      });
    } catch (err) {
      result.retry += 1;
      throw new Error(`tickets nicht erreichbar: ${err.message}`);
    }
    if (res.status >= 200 && res.status < 300) {
      result.forwarded += 1;
      return "done";
    }
    if (res.status >= 400 && res.status < 500) {
      const body = await res.text().catch(() => "");
      audit({
        actor: "system",
        action: "mail.inbound.rejected",
        target: "Mail-Eingang",
        after: { status: res.status, betreff: payload.subject.slice(0, 120), absender: payload.from.address, antwort: body.slice(0, 200) },
      });
      result.rejected += 1;
      return "done";
    }
    result.retry += 1;
    return "retry";
  };

  try {
    await src.source.fetchUnread(handle);
    connector.recordRuntime(db, { lastFetchAt: Date.now(), lastFetchError: null });
  } catch (err) {
    const msg = src.scrub(err && err.message);
    connector.recordRuntime(db, { lastFetchError: msg, lastFetchErrorAt: Date.now() });
    result.error = msg;
  }
  return result;
}

function startPolling(db, options = {}) {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const r = await pollOnce(db, options);
      if (r.error) console.error("settings: Mail-Eingang:", r.error);
    } catch (err) {
      console.error("settings: Mail-Eingang fehlgeschlagen:", err.message);
    } finally {
      running = false;
    }
  };
  const timer = setInterval(tick, options.intervalMs || POLL_INTERVAL_MS);
  if (typeof timer.unref === "function") timer.unref();
  setTimeout(tick, 5000).unref();
  return timer;
}

module.exports = { POLL_INTERVAL_MS, toPayload, pollOnce, startPolling };
