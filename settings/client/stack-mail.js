// stack-mail — Client der Apps für den zentralen E-Mail-Konnektor und die Benachrichtigungen in
// `settings` (Vertrag docs/superpowers/specs/2026-09-23-einstellungen-design.md, Abschnitt 5).
//
// KANONISCHE DATEI: settings/client/stack-mail.js. Die Apps (tickets, status, share) halten
// byteidentische Kopien unter <app>/lib/stack-mail.js; settings/test/client-copies.test.js bricht
// bei jeder Abweichung. Nur hier ändern, dann kopieren.
//
// Keine npm-Abhängigkeiten (nur fetch von Node >= 18). Wirft NIE: ohne Secret, bei Zeitüberschreitung
// oder wenn settings nicht erreichbar ist, kommt { ok:false, reason } zurück. Die App entscheidet
// dann selbst (Reihenfolge laut Vertrag: eigener Umgebungs-SMTP → zentraler Konnektor → kein Versand).
//
// Umgebung (Vorgaben): SETTINGS_URL=http://settings:3000, SETTINGS_INTERNAL_SECRET (Pflicht).
//
//   const stackMail = require("./lib/stack-mail");
//   const st = await stackMail.mailStatus();          // { ok, configured, kind, from, inbound }
//   const r  = await stackMail.sendMail({ app: "tickets", to: ["kunde@example.com"], subject, text,
//                inReplyTo, references, attachments: [{ filename, contentType, content: Buffer }] });
//                                                     // { ok:true, messageId } | { ok:false, reason }
//   const n  = await stackMail.notify({ app: "tickets", event: "tickets.assigned", actor: "a.schmidt",
//                recipients: { users: ["b.keller"] }, subject, text, url, dedupeKey });
//                                                     // { ok:true, sent, skipped, queued? } | { ok:false, reason }
//
// Für Tests oder abweichende Adressen: createStackMail({ url, secret, fetch, timeoutMs }).
"use strict";

const DEFAULT_TIMEOUT_MS = 35000; // settings selbst gibt dem Versand 30 s
const STATUS_CACHE_MS = 30000;

function createStackMail(options = {}) {
  const url = () => String(options.url || process.env.SETTINGS_URL || "http://settings:3000").replace(/\/+$/, "");
  const secret = () => (options.secret !== undefined ? options.secret : process.env.SETTINGS_INTERNAL_SECRET || "");
  const fetchImpl = options.fetch || ((...a) => globalThis.fetch(...a));
  const timeoutMs = options.timeoutMs || DEFAULT_TIMEOUT_MS;
  let statusCache = null;

  async function call(method, path, body) {
    if (!secret()) return failure("kein-secret");
    let res;
    try {
      res = await fetchImpl(url() + path, {
        method,
        headers: { "x-internal-auth": secret(), ...(body ? { "content-type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      return failure(err && err.name === "TimeoutError" ? "zeitueberschreitung" : "nicht-erreichbar");
    }
    let data = {};
    try {
      data = await res.json();
    } catch {
      data = {};
    }
    if (res.status >= 200 && res.status < 300) return { ok: true, status: res.status, data };
    return failure((data && data.error) || `http-${res.status}`, res.status, data && data.fields);
  }

  // Fehlerobjekt ohne leere Schlüssel: { ok:false, reason[, status][, fields] }.
  function failure(reason, status, fields) {
    const out = { ok: false, reason };
    if (status) out.status = status;
    if (fields) out.fields = fields;
    return out;
  }

  async function mailStatus({ fresh = false } = {}) {
    if (!fresh && statusCache && statusCache.at + STATUS_CACHE_MS > Date.now()) return statusCache.value;
    const r = await call("GET", "/api/internal/mail/status");
    const value = r.ok
      ? { ok: true, configured: !!r.data.configured, kind: r.data.kind || null, from: r.data.from || null, inbound: !!r.data.inbound }
      : { ok: false, configured: false, reason: r.reason };
    statusCache = { at: Date.now(), value };
    return value;
  }

  // Anhänge dürfen als { content: Buffer } oder bereits als { contentBase64 } kommen.
  function normalizeAttachments(list) {
    if (!Array.isArray(list)) return undefined;
    return list.map((a) => ({
      filename: a.filename,
      contentType: a.contentType || a.mime || "application/octet-stream",
      contentBase64: a.contentBase64 || (a.content ? Buffer.from(a.content).toString("base64") : ""),
    }));
  }

  async function sendMail(msg) {
    try {
      const body = { ...msg, to: Array.isArray(msg.to) ? msg.to : [msg.to].filter(Boolean) };
      if (msg.cc !== undefined) body.cc = Array.isArray(msg.cc) ? msg.cc : [msg.cc].filter(Boolean);
      if (msg.attachments) body.attachments = normalizeAttachments(msg.attachments);
      const r = await call("POST", "/api/internal/mail/send", body);
      if (r.ok) return { ok: true, messageId: r.data.messageId || null };
      return r;
    } catch (err) {
      return failure("client-fehler");
    }
  }

  async function notify(payload) {
    try {
      const r = await call("POST", "/api/internal/notify", payload);
      if (r.ok) {
        return { ok: true, sent: r.data.sent || 0, skipped: r.data.skipped || [], queued: r.data.queued || 0 };
      }
      return r;
    } catch (err) {
      return failure("client-fehler");
    }
  }

  return { mailStatus, sendMail, notify };
}

const defaultClient = createStackMail();

module.exports = {
  createStackMail,
  mailStatus: (...a) => defaultClient.mailStatus(...a),
  sendMail: (...a) => defaultClient.sendMail(...a),
  notify: (...a) => defaultClient.notify(...a),
};
