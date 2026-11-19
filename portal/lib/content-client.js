// Client für die Inhalte, die andere Apps fürs Kundenportal freigeben (Tiefe-Runde portal-inhalte):
// Anleitungen/Handbuch (know), Notfallkarte/-handbuch (emergency), Wartungsnachweise (runbooks),
// Monatsberichte (tickets). Dasselbe Muster wie lib/tickets-client.js: Geheimnis PORTAL_API_SECRET
// plus der von customers signierte Kontext (X-Portal-Context), unverändert durchgereicht. Jede
// Ziel-App prüft den Kontext selbst und filtert in SQL -- das Portal entscheidet hier NICHTS über
// Sichtbarkeit, es reicht nur durch.
//
// Grundsatz: nie werfen. {ok:false, status?} bei jedem Fehler, der Aufrufer macht daraus 404/503.
//
// P9 portal-eins: dazu status (Statusseite) und share (Dateien, „Datei an uns senden“). Der Upload
// an share läuft als Stream (upload() unten) -- das Portal puffert keine Datei im Speicher.
"use strict";
const http = require("http");
const https = require("https");

const { serviceFetch, serviceHeaders } = require("@emha/stack-core/service-auth");
const TARGETS = {
  know: () => process.env.KNOW_URL || "http://know:3000",
  emergency: () => process.env.EMERGENCY_URL || "http://emergency:3000",
  runbooks: () => process.env.RUNBOOKS_URL || "http://runbooks:3000",
  tickets: () => process.env.TICKETS_URL || "http://tickets:3000",
  status: () => process.env.STATUS_URL || "http://status:3000",
  share: () => process.env.SHARE_URL || "http://share:3000",
};

function urlFor(target, path) {
  const base = String((TARGETS[target] || (() => ""))()).replace(/\/+$/, "");
  return `${base}/api/internal/portal${path}`;
}

// Dienst-Token für die Ziel-App setzt serviceFetch (Paket service-auth); PORTAL_API_SECRET reist im
// Übergang als altes Geheimnis mit.
function headers(ctx, extra = {}) {
  return { "X-Portal-Context": ctx.context || "", ...extra };
}
const legacySecret = () => process.env.PORTAL_API_SECRET || "";

async function getJson(target, ctx, path, { timeoutMs = 5000 } = {}) {
  if (!process.env.PORTAL_API_SECRET || !TARGETS[target]) return { ok: false, reason: "kein-secret" };
  try {
    const res = await serviceFetch(target, urlFor(target, path), { legacySecret: legacySecret(), headers: headers(ctx, { Accept: "application/json" }), signal: AbortSignal.timeout(timeoutMs) });
    if (res.status === 404) return { ok: false, status: 404 };
    if (!res.ok) return { ok: false, status: res.status };
    const data = await res.json().catch(() => null);
    return data ? { ok: true, data } : { ok: false, status: 502 };
  } catch (err) {
    const timedOut = err && (err.name === "TimeoutError" || err.name === "AbortError");
    return { ok: false, reason: timedOut ? "zeitueberschreitung" : "nicht-erreichbar" };
  }
}

// Rohe Antwort für Downloads (PDF, Anhang) -- der Aufrufer streamt sie an den Browser weiter.
async function stream(target, ctx, path, { timeoutMs = 20000 } = {}) {
  if (!process.env.PORTAL_API_SECRET || !TARGETS[target]) return { ok: false, reason: "kein-secret" };
  try {
    const res = await serviceFetch(target, urlFor(target, path), { legacySecret: legacySecret(), headers: headers(ctx), signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return { ok: false, status: res.status };
    return { ok: true, response: res };
  } catch {
    return { ok: false, reason: "nicht-erreichbar" };
  }
}

// Reicht den Rumpf von `source` (die Anfrage des Browsers) ungepuffert als POST weiter. `length` ist
// die vom Aufrufer geprüfte Content-Length -- sie geht unverändert mit, die Ziel-App prüft Größe und
// Inhalt selbst noch einmal. Liefert {ok, status, data} mit der (kleinen) JSON-Antwort.
const MAX_ANSWER_BYTES = 64 * 1024;
function upload(target, ctx, path, source, { length, headers = {}, timeoutMs = 120000 } = {}) {
  return new Promise((resolve) => {
    if (!process.env.PORTAL_API_SECRET || !TARGETS[target]) return resolve({ ok: false, reason: "kein-secret" });
    let url;
    try {
      url = new URL(urlFor(target, path));
    } catch {
      return resolve({ ok: false, reason: "nicht-erreichbar" });
    }
    let settled = false;
    const done = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const lib = url.protocol === "https:" ? https : http;
    const out = lib.request(url, {
      method: "POST",
      timeout: timeoutMs,
      // Dienst-Token + im Übergang PORTAL_API_SECRET wie bei getJson/stream (serviceHeaders).
      headers: serviceHeaders(target, { legacySecret: legacySecret(), headers: { ...headers, "X-Portal-Context": ctx.context || "", "Content-Length": String(length), Accept: "application/json" } }),
    }, (res) => {
      const chunks = [];
      let size = 0;
      res.on("data", (c) => {
        size += c.length;
        if (size <= MAX_ANSWER_BYTES) chunks.push(c);
      });
      res.on("end", () => {
        let data = null;
        try {
          data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        } catch {
          data = null;
        }
        done({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, data });
      });
      res.on("error", () => done({ ok: false, reason: "nicht-erreichbar" }));
    });
    out.on("timeout", () => out.destroy(new Error("zeitueberschreitung")));
    out.on("error", () => done({ ok: false, reason: "nicht-erreichbar" }));
    // Bricht der Browser ab, bricht auch die Weiterleitung ab (die Ziel-App verwirft den Rest).
    source.on("aborted", () => out.destroy());
    source.on("error", () => out.destroy());
    source.pipe(out);
  });
}

module.exports = { getJson, stream, upload, TARGETS };
