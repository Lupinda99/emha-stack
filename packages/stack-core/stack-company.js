// stack-company — firmenweite Angaben aus settings › Unternehmen für die Apps (Welle 2 der
// Vereinfachung, 2026-11-18): Geschäftszeiten/Feiertage (`calendar`, Rechenform von
// business-calendar.js), E-Mail-Signatur und Anschrift. settings ist die EINZIGE Quelle; die Apps
// lesen über GET /api/internal/company (Dienst-Token, Übergang SETTINGS_INTERNAL_SECRET).
//
// Liegt einmal in packages/stack-core (Paket @emha/stack-core); die Apps laden sie mit
// require("@emha/stack-core/stack-company") — keine Kopien mehr (Architektur-Review M1, 2026-11-19).
//
// Grundsatz: nie werfen, nie warten lassen. current() ist synchron (die SLA-Rechnung fragt je
// Ticketzeile) und liefert den zuletzt bekannten Stand — aus dem Speicher oder, nach einem Neustart,
// aus `store.load()` (die App legt ihn in ihrer eigenen Datenbank ab). refresh() holt im Hintergrund
// nach; scheitert es, bleibt der letzte Stand gültig. Ganz ohne Stand gibt current() null, und der
// Aufrufer nimmt seine Vorgabe.
"use strict";
const { serviceFetch } = require("./service-auth");

const DEFAULT_TTL_MS = 5 * 60 * 1000;
const DEFAULT_TIMEOUT_MS = 4000;
const SIGNATURE_MAX = 2000;

const pick = (v, max = 200) => (typeof v === "string" ? v.trim().slice(0, max) : "");

// Antwort von /api/internal/company → gespeicherter Stand (nur, was Apps brauchen; keine USt-ID).
function snapshotOf(data, at) {
  const d = data && typeof data === "object" ? data : {};
  return {
    at,
    configured: !!d.configured,
    name: pick(d.name) || pick(d.brandName),
    address: { street: pick(d.street), zip: pick(d.zip, 20), city: pick(d.city, 120), country: pick(d.country, 80) },
    signature: typeof d.signature === "string" ? d.signature.replace(/\r\n/g, "\n").slice(0, SIGNATURE_MAX) : "",
    calendar: d.calendar && typeof d.calendar === "object" ? d.calendar : null,
  };
}

function createCompanySource({
  app = "",
  store = null, // { load(): snapshot|null, save(snapshot) } — Rückfall über Neustarts
  baseUrl = process.env.SETTINGS_URL || "http://settings:3000",
  secret = process.env.SETTINGS_INTERNAL_SECRET || "",
  fetchImpl,
  ttlMs = DEFAULT_TTL_MS,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  now = () => Date.now(),
  onChange = null,
} = {}) {
  let mem = null;
  let lastTry = 0;
  let lastError = null;
  let inflight = null;

  function current() {
    if (mem) return mem;
    if (store) {
      try {
        const s = store.load();
        if (s && typeof s === "object") mem = s;
      } catch {
        // kaputter gespeicherter Stand: wie keiner
      }
    }
    return mem;
  }

  async function refresh() {
    if (inflight) return inflight;
    inflight = (async () => {
      lastTry = now();
      try {
        const res = await serviceFetch("settings", `${String(baseUrl).replace(/\/+$/, "")}/api/internal/company`, {
          iss: app || undefined,
          legacySecret: secret,
          headers: { accept: "application/json" },
          timeoutMs,
          ...(fetchImpl ? { fetch: fetchImpl } : {}),
        });
        if (!res.ok) { lastError = `http-${res.status}`; return { ok: false, reason: lastError }; }
        const snap = snapshotOf(await res.json(), now());
        const changed = !mem || JSON.stringify({ ...mem, at: 0 }) !== JSON.stringify({ ...snap, at: 0 });
        mem = snap;
        lastError = null;
        if (store) {
          try { store.save(snap); } catch { /* Speichern ist Kür */ }
        }
        if (changed && typeof onChange === "function") {
          try { onChange(snap); } catch { /* nie werfen */ }
        }
        return { ok: true, snapshot: snap };
      } catch (err) {
        lastError = err && /abort|timeout/i.test(`${err.name} ${err.message}`) ? "zeitueberschreitung" : "nicht-erreichbar";
        return { ok: false, reason: lastError };
      } finally {
        inflight = null;
      }
    })();
    return inflight;
  }

  // Frisch genug? Sonst im Hintergrund nachladen (ohne zu warten).
  function touch() {
    if (now() - lastTry >= ttlMs) refresh().catch(() => {});
  }

  function start(intervalMs = ttlMs) {
    refresh().catch(() => {});
    const timer = setInterval(() => refresh().catch(() => {}), intervalMs);
    if (typeof timer.unref === "function") timer.unref();
    return timer;
  }

  // Für die Anzeige („aus Unternehmen übernommen · Stand …“).
  function status() {
    const s = current();
    return { source: s ? "settings" : "vorgabe", at: s ? s.at : null, lastError };
  }

  // Nur für Tests und die Verwaltung: Stand direkt setzen.
  function set(snapshot) {
    mem = snapshot;
    if (store && snapshot) store.save(snapshot);
  }

  return { current, refresh, touch, start, status, set };
}

// Platzhalter der Signatur ({{techniker.name}}, {{techniker.email}}, {{techniker.telefon}},
// {{techniker.mobil}}). Eine Zeile, in der ALLE Platzhalter leer blieben, fällt weg — sonst stünde
// z. B. „Mobil: " ohne Nummer in der Mail. Ohne Platzhalter bleibt die Signatur unverändert.
const PLACEHOLDER_RE = /\{\{\s*techniker\.(name|email|telefon|mobil)\s*\}\}/g;
function hasPlaceholders(template) {
  return /\{\{\s*techniker\./.test(String(template || ""));
}
function renderSignature(template, tech = {}) {
  const text = String(template || "");
  if (!hasPlaceholders(text)) return text;
  return text
    .split("\n")
    .map((line) => {
      const keys = [...line.matchAll(PLACEHOLDER_RE)].map((m) => m[1]);
      if (!keys.length) return line;
      if (keys.every((k) => !String(tech[k] || "").trim())) return null;
      return line.replace(PLACEHOLDER_RE, (_, k) => String(tech[k] || "").trim());
    })
    .filter((line) => line !== null)
    .join("\n");
}

// Anschrift als eine Zeile („Straße, PLZ Ort“) — leer, wenn nichts eingetragen ist.
function addressLine(address) {
  const a = address || {};
  const town = [a.zip, a.city].filter(Boolean).join(" ");
  return [a.street, town].filter(Boolean).join(", ");
}

module.exports = { createCompanySource, snapshotOf, renderSignature, hasPlaceholders, addressLine, SIGNATURE_MAX };
