// Kunden-Cockpit: fragt alle Apps aus lib/apps.js PARALLEL nach ihren Zahlen zu einem Kunden.
// Jede App bekommt 3 Sekunden; wer nicht antwortet, bekommt eine Kachel "nicht erreichbar".
// Ein Fehler einer App darf nie die Kundenakte kippen — deshalb fängt jede Abfrage für sich.
"use strict";
const { COCKPIT_APPS, summaryUrl } = require("./apps");

const TIMEOUT_MS = 3000;
const MAX_ITEMS = 8;
const UNREACHABLE = "nicht erreichbar";

// Fremde Antwort, also misstrauisch lesen: nur Felder, die wir kennen, jedes auf Typ und Länge
// geprüft, Links nur http/https (sonst stünde ein javascript:-Link in der Kundenakte).
function sanitizeItems(raw) {
  if (!raw || !Array.isArray(raw.items)) return [];
  const out = [];
  for (const item of raw.items.slice(0, MAX_ITEMS)) {
    if (!item || typeof item !== "object") continue;
    const label = String(item.label == null ? "" : item.label).replace(/\s+/g, " ").trim().slice(0, 80);
    if (!label) continue;
    let value = item.value;
    if (typeof value === "number" && Number.isFinite(value)) {
      // Zahl bleibt Zahl — die Kachel setzt sie rechtsbündig mit Tabellenziffern.
    } else if (typeof value === "string") {
      value = value.replace(/\s+/g, " ").trim().slice(0, 80);
    } else if (value == null) {
      value = "—";
    } else {
      value = String(value).slice(0, 80);
    }
    let url = null;
    if (typeof item.url === "string" && item.url.length <= 500) {
      try {
        const u = new URL(item.url);
        if (u.protocol === "http:" || u.protocol === "https:") url = item.url;
      } catch { url = null; }
    }
    out.push({ label, value, url });
  }
  return out;
}

async function appSummary(app, centralId, { secret, timeoutMs = TIMEOUT_MS, fetchImpl = fetch, name = "" } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    // `?name=`: Apps ohne eigenen Kunden-Cache (know, go, lookup) zaehlen Alteintraege nur ueber
    // den Freitext-Kundennamen — der Name reist deshalb als optionaler Parameter mit.
    const url = summaryUrl(app.slug, centralId) + (name ? "?name=" + encodeURIComponent(name) : "");
    const res = await fetchImpl(url, {
      headers: { "X-Internal-Auth": secret || "", "X-Origin-App": "customers", accept: "application/json" },
      signal: controller.signal,
    });
    if (res.status === 404) return { slug: app.slug, label: app.label, ok: true, items: [], known: false };
    if (!res.ok) return { slug: app.slug, label: app.label, ok: false, items: [], error: UNREACHABLE };
    const data = await res.json();
    return { slug: app.slug, label: app.label, ok: true, items: sanitizeItems(data), known: true };
  } catch {
    // Timeout, DNS, Verbindung abgelehnt, kaputtes JSON — für die Kachel ist das dasselbe.
    return { slug: app.slug, label: app.label, ok: false, items: [], error: UNREACHABLE };
  } finally {
    clearTimeout(timer);
  }
}

async function cockpit(centralId, { apps = COCKPIT_APPS, secret, timeoutMs = TIMEOUT_MS, fetchImpl = fetch, name = "" } = {}) {
  const results = await Promise.all(apps.map((app) => appSummary(app, centralId, { secret, timeoutMs, fetchImpl, name })));
  return { apps: results, checkedAt: Date.now() };
}

module.exports = { cockpit, appSummary, sanitizeItems, TIMEOUT_MS, UNREACHABLE };
