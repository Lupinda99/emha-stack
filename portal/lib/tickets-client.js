// Client für die internen, nur lesenden Portal-Endpunkte in tickets (Spec §1.2). Identität geht als
// EIN HMAC-signierter Kontext-Header (X-Portal-Context, Review 2026-09-24 Befund 2) -- nicht mehr
// als Klartext-Header, die das Portal selbst hätte setzen können. Der Token kommt von customers'
// Live-Check (lib/customers-client.js liveContact(), Feld `context`) und wird hier UNVERÄNDERT
// durchgereicht; tickets verifiziert ihn selbst (PORTAL_CONTEXT_SECRET, das Portal nicht kennt) und
// filtert selbst in SQL auf den darin enthaltenen Kunden/Kontakt.
"use strict";
const { serviceFetch } = require("@emha/stack-core/service-auth");

function config() {
  return {
    secret: process.env.PORTAL_API_SECRET || "",
    baseUrl: String(process.env.TICKETS_URL || "http://tickets:3000").replace(/\/+$/, ""),
  };
}

function ctxHeaders(ctx) {
  return { "X-Portal-Context": ctx.context };
}

async function call(ctx, method, path, { timeoutMs = 5000 } = {}) {
  const { secret, baseUrl } = config();
  if (!secret) return { ok: false, reason: "kein-secret" };
  try {
    const res = await serviceFetch("tickets", `${baseUrl}${path}`, {
      legacySecret: secret,
      method,
      headers: { Accept: "application/json", ...ctxHeaders(ctx) },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status === 404) return { ok: false, reason: "nicht-gefunden", status: 404 };
    if (!res.ok) return { ok: false, reason: `http-${res.status}`, status: res.status };
    const data = await res.json().catch(() => null);
    return { ok: true, data: data || {} };
  } catch (err) {
    const timedOut = err && (err.name === "TimeoutError" || err.name === "AbortError");
    return { ok: false, reason: timedOut ? "zeitueberschreitung" : "nicht-erreichbar" };
  }
}

// Tiefe-Runde portal-inhalte: zusätzlich Reiter „alle“, Status, Suche, „nur meine“, Sortierung --
// alles nur als Wunsch an tickets weitergereicht, das die Grenzen selbst setzt.
function ticketsList(ctx, { state, page, number, q, status, mine, sort } = {}) {
  const qs = new URLSearchParams();
  qs.set("state", state === "erledigt" || state === "alle" ? state : "offen");
  if (page) qs.set("page", String(page));
  if (number) qs.set("number", String(number));
  if (q) qs.set("q", String(q).slice(0, 100));
  if (status) qs.set("status", String(status).slice(0, 30));
  if (mine === "1") qs.set("mine", "1");
  if (sort === "created") qs.set("sort", "created");
  return call(ctx, "GET", `/api/internal/portal/tickets?${qs.toString()}`);
}

// JSON-POST (Bestätigen/Schließen, Bewertung). Fehlertext von tickets (400/409) wird mitgegeben.
async function postJson(ctx, path, body, { timeoutMs = 8000 } = {}) {
  const { secret, baseUrl } = config();
  if (!secret) return { ok: false, reason: "kein-secret" };
  try {
    const res = await serviceFetch("tickets", `${baseUrl}${path}`, {
      legacySecret: secret,
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json", ...ctxHeaders(ctx) },
      body: JSON.stringify(body || {}),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) return { ok: false, status: res.status, data };
    return { ok: true, status: res.status, data: data || {} };
  } catch (err) {
    const timedOut = err && (err.name === "TimeoutError" || err.name === "AbortError");
    return { ok: false, reason: timedOut ? "zeitueberschreitung" : "nicht-erreichbar" };
  }
}

function resolution(ctx, ref, { action, reason }) {
  return postJson(ctx, `/api/internal/portal/tickets/${encodeURIComponent(ref)}/resolution`, { action, reason });
}

function rating(ctx, ref, { score, comment }) {
  return postJson(ctx, `/api/internal/portal/tickets/${encodeURIComponent(ref)}/rating`, { score, comment });
}

// Angebote (Welle 4): Annahme/Ablehnung. Kunde und Kontakt bestimmt tickets aus dem signierten Kontext;
// `ip` ist die Adresse, die das Portal für die Anfrage gesehen hat (Nachweis der Annahme).
function quoteDecision(ctx, ref, body) {
  return postJson(ctx, `/api/internal/portal/quotes/${encodeURIComponent(ref)}/decision`, body);
}

function ticketDetail(ctx, ref) {
  return call(ctx, "GET", `/api/internal/portal/tickets/${encodeURIComponent(ref)}`);
}

// Kategorien/Grenzen fürs Formular (Schritt 3) -- braucht keinen Kontext (dieselbe Liste für jeden
// berechtigten Kontakt), trotzdem hinter demselben Kontext-Header wie alles andere, damit ein
// falscher/abgelaufener Kontext auch hier 404 statt Daten liefert.
function ticketMeta(ctx) {
  return call(ctx, "GET", "/api/internal/portal/meta");
}

// Multipart-Weiterleitung an tickets: `files` sind die Objekte, die multer (memoryStorage) im
// Portal selbst schon gegen Typ/Größe/Anzahl geprüft hat (server.js) -- hier werden sie nur
// unverändert durchgereicht. `fields` sind die Formularfelder (title/description/category/priority
// bzw. body), tickets validiert sie selbst noch einmal (nie dem Absender vertrauen, auch nicht dem
// eigenen Portal-Prozess).
async function postMultipart(ctx, path, fields, files, { timeoutMs = 15000 } = {}) {
  const { secret, baseUrl } = config();
  if (!secret) return { ok: false, reason: "kein-secret" };
  try {
    const form = new FormData();
    for (const [key, value] of Object.entries(fields || {})) if (value != null) form.append(key, String(value));
    for (const f of files || []) form.append("files", new Blob([f.buffer], { type: f.mimetype || "application/octet-stream" }), f.originalname || "datei");
    const res = await serviceFetch("tickets", `${baseUrl}${path}`, {
      legacySecret: secret,
      method: "POST",
      headers: { Accept: "application/json", ...ctxHeaders(ctx) },
      body: form,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const data = await res.json().catch(() => null);
    if (res.status === 404) return { ok: false, reason: "nicht-gefunden", status: 404 };
    if (!res.ok) return { ok: false, reason: `http-${res.status}`, status: res.status, data };
    return { ok: true, data: data || {} };
  } catch (err) {
    const timedOut = err && (err.name === "TimeoutError" || err.name === "AbortError");
    return { ok: false, reason: timedOut ? "zeitueberschreitung" : "nicht-erreichbar" };
  }
}

function createTicket(ctx, { title, description, category, priority }, files) {
  return postMultipart(ctx, "/api/internal/portal/tickets", { title, description, category, priority }, files);
}

function postReply(ctx, ref, { body }, files) {
  return postMultipart(ctx, `/api/internal/portal/tickets/${encodeURIComponent(ref)}/replies`, { body }, files);
}

// Streamt den Anhang direkt weiter (kein res.json()) -- der Aufrufer bekommt die rohe Response,
// um sie 1:1 an den Browser durchzureichen (Content-Disposition/Content-Type kommen aus tickets).
async function attachmentStream(ctx, ref, { timeoutMs = 15000 } = {}) {
  const { secret, baseUrl } = config();
  if (!secret) return { ok: false, reason: "kein-secret" };
  try {
    const res = await serviceFetch("tickets", `${baseUrl}/api/internal/portal/attachments/${encodeURIComponent(ref)}`, {
      legacySecret: secret,
      headers: { ...ctxHeaders(ctx) },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return { ok: false, status: res.status };
    return { ok: true, response: res };
  } catch {
    return { ok: false, reason: "nicht-erreichbar" };
  }
}

module.exports = { ticketsList, ticketDetail, attachmentStream, ticketMeta, createTicket, postReply, resolution, rating, quoteDecision };
