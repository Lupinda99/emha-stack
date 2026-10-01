// stack-mail — Client der Apps für den zentralen E-Mail-Konnektor und die Benachrichtigungen im
// Dienst `settings` (Vertrag docs/superpowers/specs/2026-09-23-einstellungen-design.md, Abschnitt 5).
//
// Original: settings/client/stack-mail.js. Byteidentische Kopien liegen in tickets/lib/,
// status/lib/, share/lib/ (und doku/lib/); settings/test/client-copies.test.js wacht darüber.
// Nie eine Kopie allein ändern.
//
// Keine npm-Abhängigkeiten, nur das eingebaute `fetch` (Node >= 18) über serviceFetch aus
// service-auth.js (Dienst-Token, Kopie liegt daneben, Paket service-auth 2026-10-01). Konfiguration aus der
// Umgebung, bei jedem Aufruf frisch gelesen (Tests und Neustarts ohne Modul-Cache-Falle):
//   SETTINGS_INTERNAL_SECRET   Pflicht; ohne ihn ist jeder Aufruf ein stilles {ok:false}
//   SETTINGS_URL               Vorgabe http://settings:3000 (Docker-Netz)
//
// Grundsatz: NIE werfen. Ein fehlender Konnektor, ein nicht erreichbarer Dienst oder eine
// kaputte Antwort ergibt {ok:false, reason}, damit der Aufrufer (Ticketanlage, Prüflauf,
// Freigabe) nie an einer Mail scheitert.

const { serviceFetch } = require("./service-auth");

const DEFAULT_URL = "http://settings:3000";
const TIMEOUT_STATUS_MS = 5000;
const TIMEOUT_SEND_MS = 35000; // settings selbst gibt dem Versand 30 s
const TIMEOUT_NOTIFY_MS = 35000;

function config() {
  const secret = process.env.SETTINGS_INTERNAL_SECRET || "";
  const baseUrl = String(process.env.SETTINGS_URL || DEFAULT_URL).replace(/\/+$/, "");
  return { secret, baseUrl };
}

async function call(method, path, body, timeoutMs) {
  const { secret, baseUrl } = config();
  if (!secret) return { ok: false, reason: "kein-secret" };
  if (typeof fetch !== "function") return { ok: false, reason: "kein-fetch" };
  let res;
  try {
    const init = {
      method,
      headers: { Accept: "application/json" },
      legacySecret: secret,
      signal: AbortSignal.timeout(timeoutMs),
    };
    if (body !== undefined) {
      init.headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(body);
    }
    res = await serviceFetch("settings", `${baseUrl}${path}`, init);
  } catch (err) {
    const timedOut = err && (err.name === "TimeoutError" || err.name === "AbortError");
    return { ok: false, reason: timedOut ? "zeitueberschreitung" : "nicht-erreichbar" };
  }
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (res.status >= 200 && res.status < 300) return { ok: true, status: res.status, data: data || {} };
  const reason = data && typeof data.error === "string" && data.error ? data.error : `http-${res.status}`;
  return { ok: false, status: res.status, reason };
}

// GET /api/internal/mail/status → {ok:true, configured, kind, from, inbound} | {ok:false, reason}
async function mailStatus() {
  const r = await call("GET", "/api/internal/mail/status", undefined, TIMEOUT_STATUS_MS);
  if (!r.ok) return r;
  const d = r.data;
  return {
    ok: true,
    configured: !!d.configured,
    kind: d.kind === "smtp" || d.kind === "m365" ? d.kind : null,
    from: typeof d.from === "string" ? d.from : null,
    inbound: !!d.inbound,
  };
}

// POST /api/internal/mail/send → {ok:true, messageId} | {ok:false, reason, status?}
// `msg` wie Vertrag 5.2: {app, to:[addr], cc?, subject, text, html?, replyTo?, inReplyTo?,
// references?, attachments?:[{filename, contentType, contentBase64}], signature?}
async function sendMail(msg) {
  if (!msg || typeof msg !== "object") return { ok: false, reason: "ungueltig" };
  const to = Array.isArray(msg.to) ? msg.to : msg.to ? [msg.to] : [];
  if (to.length === 0) return { ok: false, reason: "kein-empfaenger" };
  const r = await call("POST", "/api/internal/mail/send", { ...msg, to }, TIMEOUT_SEND_MS);
  if (!r.ok) return r;
  return { ok: true, messageId: typeof r.data.messageId === "string" ? r.data.messageId : null };
}

// POST /api/internal/notify → {ok:true, sent, skipped, queued} | {ok:false, reason, status?}
// `payload` wie Vertrag 5.3: {app, event, actor?, recipients:{users?, groups?}, subject, text,
// url?, dedupeKey?}. 202 (Hintergrund, > 5 Empfänger) gilt als Erfolg mit queued:true.
async function notify(payload) {
  if (!payload || typeof payload !== "object" || !payload.event) return { ok: false, reason: "ungueltig" };
  const r = await call("POST", "/api/internal/notify", payload, TIMEOUT_NOTIFY_MS);
  if (!r.ok) return r;
  const d = r.data;
  return {
    ok: true,
    queued: r.status === 202,
    sent: Number.isFinite(d.sent) ? d.sent : 0,
    skipped: Array.isArray(d.skipped) ? d.skipped : [],
  };
}

// GET /api/internal/company → Firmenname des IT-Betriebs (Einstellungen → Unternehmen) für
// PDF-Köpfe (sonst Markenname). 5 Minuten zwischengespeichert; leer, wenn nichts eingetragen oder settings nicht
// erreichbar ist — der Aufrufer nimmt dann seinen bisherigen Text.
let companyCache = { at: 0, name: "" };
async function companyName() {
  if (Date.now() - companyCache.at < 5 * 60 * 1000) return companyCache.name;
  const r = await call("GET", "/api/internal/company", undefined, TIMEOUT_STATUS_MS);
  // Ohne eingetragenen Firmennamen der Markenname der Installation (BRAND_NAME), nie leer, solange
  // settings antwortet.
  const pick = (v) => (typeof v === "string" ? v.trim() : "");
  const name = r.ok ? (pick(r.data.name) || pick(r.data.brandName)).slice(0, 120) : "";
  companyCache = { at: Date.now(), name };
  return name;
}

// GET /api/internal/company → Firmendaten des IT-Betriebs (Name, Anschrift, Kontakt, USt-ID,
// Absendername, Signatur) für Angebots-PDF und -Mail. 5 Minuten zwischengespeichert; ohne settings
// oder Secret ein leeres Objekt — der Aufrufer fällt dann auf den Markennamen zurück.
let companyInfoCache = { at: 0, value: {} };
async function companyInfo() {
  if (Date.now() - companyInfoCache.at < 5 * 60 * 1000) return companyInfoCache.value;
  const r = await call("GET", "/api/internal/company", undefined, TIMEOUT_STATUS_MS);
  const pick = (v, max = 200) => (typeof v === "string" ? v.trim().slice(0, max) : "");
  const value = r.ok
    ? {
        name: pick(r.data.name) || pick(r.data.brandName), street: pick(r.data.street), zip: pick(r.data.zip, 20), city: pick(r.data.city), country: pick(r.data.country),
        phone: pick(r.data.phone, 60), email: pick(r.data.email, 254), website: pick(r.data.website), vatId: pick(r.data.vatId, 40),
        senderName: pick(r.data.senderName), signature: pick(r.data.signature, 2000),
      }
    : {};
  companyInfoCache = { at: r.ok ? Date.now() : Date.now() - 4 * 60 * 1000, value };
  return value;
}

module.exports = { mailStatus, sendMail, notify, companyName, companyInfo };
