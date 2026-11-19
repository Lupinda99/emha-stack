// Zentraler Mail-Eingang für den Service Desk (Vertrag 3 und 5.5).
//
// Ist „Eingehende Mails als Tickets übernehmen" eingeschaltet (und nicht durch TICKETS_IMAP_* in
// der Umgebung gesperrt), holt settings alle 60 s die ungelesenen Nachrichten ab — per IMAP oder
// Microsoft Graph — und reicht jede geparst an tickets weiter:
//   POST http://tickets:3000/api/internal/mail/inbound   Dienst-Token (Übergang: TICKETS_INBOUND_SECRET, nur settings + tickets)
//   2xx → verarbeitet (auch „verworfen"): als gelesen markieren
//   4xx → dauerhaft kaputt: als gelesen markieren und ins Protokoll
//         (außer 401/403/404 = Secret/Einrichtung falsch → ungelesen, Durchlauf endet)
//   5xx / nicht erreichbar → ungelesen lassen, Durchlauf endet, nächster Takt versucht es erneut;
//         dieselbe Nachricht nach 3 Fehlversuchen (nicht 503) überspringen (siehe MAX_ATTEMPTS)
// Vor jedem Durchlauf: GET tickets/api/internal/mail/inbound → { accepting, reason }; bei
// accepting:false (z. B. TICKETS_IMAP_* gesetzt) wird nicht abgerufen.
"use strict";
const { serviceFetch } = require("@emha/stack-core/service-auth");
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

// Review 2026-09-24, Befund 3: authentication-results zusätzlich weiterreichen -- tickets prüft
// darüber (lib/mail-inbound.js mxAuthenticated()), ob der eigene Mail-Eingang dmarc=pass bzw.
// domain-passendes dkim=pass bestätigt hat, BEVOR es eine E-Mail automatisch einem Ansprechpartner
// zuordnet (contact_central_id).
const PASS_HEADERS = ["auto-submitted", "precedence", "x-auto-response-suppress", "x-autoreply", "x-autorespond", "list-id", "list-unsubscribe", "return-path", "authentication-results"];
function pickHeaders(parsed) {
  const out = {};
  // Rohwerte aus headerLines bevorzugen: mailparser macht aus Return-Path ein Adressobjekt, und ein
  // leerer Return-Path "<>" (Bounce) ginge dabei verloren.
  for (const l of Array.isArray(parsed.headerLines) ? parsed.headerLines : []) {
    const k = String(l.key || "").toLowerCase();
    if (PASS_HEADERS.includes(k) && !(k in out)) out[k] = String(l.line).slice(String(l.line).indexOf(":") + 1).trim().slice(0, 500);
  }
  if (Object.keys(out).length) return out;
  const h = parsed.headers;
  if (!h || typeof h.get !== "function") return out;
  for (const k of PASS_HEADERS) {
    const v = h.get(k);
    if (v == null) continue;
    out[k] = typeof v === "string" ? v : String(v.text || v.value || (Array.isArray(v) ? v.join(" ") : JSON.stringify(v)));
  }
  return out;
}

// „Giftige" Mail (Sicherheitsreview): eine Nachricht, an der tickets jedes Mal mit 5xx scheitert,
// würde sonst jeden Durchlauf abbrechen und alle nachfolgenden blockieren. Fehlversuche werden je
// Nachricht gezählt (Schlüssel der Quelle: IMAP-Ordner+UID bzw. Graph-ID); nach MAX_ATTEMPTS bleibt
// sie ungelesen im Postfach liegen (nie gelöscht), wird protokolliert und künftig übersprungen.
const MAX_ATTEMPTS = 3;
const FAILURE_KEEP_MS = 30 * 24 * 60 * 60 * 1000;

function failureStore(db) {
  const get = db.prepare("SELECT attempts, skipped FROM inbound_failures WHERE key = ?");
  return {
    isSkipped: (key) => !!(key && (get.get(key) || {}).skipped),
    skippedCount: () => db.prepare("SELECT COUNT(*) AS n FROM inbound_failures WHERE skipped = 1").get().n,
    fail(key, error) {
      const now = Date.now();
      db.prepare(
        "INSERT INTO inbound_failures (key, attempts, last_error, first_at, last_at) VALUES (?, 1, ?, ?, ?) " +
          "ON CONFLICT(key) DO UPDATE SET attempts = attempts + 1, last_error = excluded.last_error, last_at = excluded.last_at"
      ).run(key, String(error).slice(0, 300), now, now);
      const row = get.get(key);
      if (row.attempts >= MAX_ATTEMPTS && !row.skipped) db.prepare("UPDATE inbound_failures SET skipped = 1 WHERE key = ?").run(key);
      return row.attempts;
    },
    clear: (key) => key && db.prepare("DELETE FROM inbound_failures WHERE key = ?").run(key),
    prune: () => db.prepare("DELETE FROM inbound_failures WHERE last_at < ?").run(Date.now() - FAILURE_KEEP_MS),
  };
}

// Für die Oberfläche (E-Mail → Status): die übersprungenen Mails mit Quelle-Schlüssel, Versuchen
// und letztem Fehler. Absender/Betreff kennt die Tabelle nicht — dafür bräuchte es die geplante
// Quarantäne (Audit A4, Paket 4); der Schlüssel reicht, um die Mail im Postfach zu finden.
function skippedList(db, limit = 50) {
  return db
    .prepare("SELECT key, attempts, last_error AS lastError, first_at AS firstAt, last_at AS lastAt FROM inbound_failures WHERE skipped = 1 ORDER BY last_at DESC LIMIT ?")
    .all(limit);
}

// „Erneut versuchen": Zähler löschen, der nächste Abruf versucht die Mail wieder. true, wenn es
// die übersprungene Mail gab.
function retrySkipped(db, key) {
  return db.prepare("DELETE FROM inbound_failures WHERE key = ? AND skipped = 1").run(String(key)).changes > 0;
}

// Ein Durchlauf. options: { deps, fetch, ticketsUrl, secret, audit(entry), parse }
async function pollOnce(db, options = {}) {
  const secret = options.secret !== undefined ? options.secret : process.env.TICKETS_INBOUND_SECRET || "";
  const ticketsUrl = options.ticketsUrl || process.env.TICKETS_URL || "http://tickets:3000";
  const fetchImpl = options.fetch || ((...a) => globalThis.fetch(...a));
  // Erst fragen, ob tickets überhaupt annimmt (TICKETS_IMAP_* belegt → gesperrt). Das hält auch
  // die Anzeige „durch Umgebung belegt" in der Oberfläche aktuell.
  const cfg = connector.stored(db);
  if (cfg.inboundToTickets) {
    const t = await connector.refreshTicketsInbound({ fetch: fetchImpl, ticketsUrl, secret });
    if (t.accepting === false) return { skipped: `tickets nimmt nicht an (${t.reason})` };
  }
  const src = connector.inboundSource(db, options.deps || {});
  if (!src || !src.source) return { skipped: "nicht aktiv" };
  const parse = options.parse || require("mailparser").simpleParser;
  const audit = options.audit || (() => {});
  const own = String(src.ownAddress || "").toLowerCase();
  const failures = failureStore(db);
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
      res = await serviceFetch("tickets", `${ticketsUrl}/api/internal/mail/inbound`, {
        fetch: fetchImpl,
        iss: "settings",
        legacySecret: secret,
        method: "POST",
        headers: { "content-type": "application/json" },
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
    // 401/403/404 heißt bei tickets „falsches oder fehlendes Secret" bzw. Endpunkt fehlt — ein
    // Einrichtungsfehler, kein kaputter Brief. Nicht als gelesen markieren, sonst gingen bei einem
    // vertauschten Secret alle Mails verloren.
    if (res.status === 401 || res.status === 403 || res.status === 404) {
      result.retry += 1;
      throw new Error(`tickets lehnt ab (${res.status}) — TICKETS_INBOUND_SECRET bei tickets und settings gleich?`);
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
    // 5xx: Nachricht bleibt ungelesen. 503 heißt „tickets nimmt gerade nichts an" (Umgebung belegt,
    // nicht eingerichtet) — das liegt nicht an dieser Mail: Durchlauf abbrechen, nichts zählen.
    // Andere 5xx (500 = Verarbeitung scheitert) zählen als Fehlversuch DIESER Nachricht; nach
    // MAX_ATTEMPTS wird sie übersprungen und der Durchlauf geht mit der nächsten weiter.
    const body = await res.json().catch(() => ({}));
    const reason = `tickets antwortet ${res.status}${body && body.error ? ` (${body.error})` : ""}`;
    if (res.status !== 503 && meta.key) {
      const attempts = failures.fail(meta.key, reason);
      if (attempts >= MAX_ATTEMPTS) {
        audit({
          actor: "system",
          action: "mail.inbound.poison",
          target: "Mail-Eingang",
          after: { versuche: attempts, fehler: reason, betreff: payload.subject.slice(0, 120), absender: payload.from.address, messageId: payload.messageId, verbleib: "ungelesen im Postfach, wird übersprungen" },
        });
        result.poisoned = (result.poisoned || 0) + 1;
        return "skip";
      }
    }
    result.retry += 1;
    throw new Error(`${reason} — später erneut`);
  };

  // Erfolgreich verarbeitete Nachrichten vergessen ihre Fehlversuche.
  const handleAndTrack = async (raw, meta = {}) => {
    const outcome = await handle(raw, meta);
    if (outcome === "done" && meta.key) failures.clear(meta.key);
    return outcome;
  };

  try {
    failures.prune();
    await src.source.fetchUnread(handleAndTrack, { maxBytes: MAX_MAIL_BYTES, isSkipped: failures.isSkipped, skippedCount: failures.skippedCount() });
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

module.exports = { POLL_INTERVAL_MS, MAX_ATTEMPTS, toPayload, pollOnce, startPolling, skippedList, retrySkipped };
