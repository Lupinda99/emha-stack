"use strict";
const { serviceFetch } = require("@emha/stack-core/service-auth");
const serviceAuth = require("@emha/stack-core/service-auth");
// Geräte eines Kunden aus doku holen (Kopie der Leseseite von tickets/lib/doku-devices.js,
// Ausbau-Runde 2026-09-24 "Rückverweise", Auftrag Punkt 2). runbooks kennt selbst keine Geräte;
// die Auswahlliste beim Anlegen eines Durchlaufs kommt bei Bedarf über doku's internen Endpunkt.
//
// Der Aufruf braucht die ZENTRALE Kundenkennung (central_id aus dem Kundenstamm), nicht die
// lokale — die kennt doku nicht. Fehlt sie am Kunden, blendet die Oberfläche den Baustein ganz
// aus, statt eine leere Liste zu zeigen.
//
// Alles, was schiefgehen kann (kein Secret, doku nicht erreichbar, 404, Zeitüberschreitung),
// endet in { available: false, reason } — nie in einem Fehler, der das Anlegen-Dialog sprengt.
const DEFAULT_BASE_URL = "http://doku:3000";
const DEFAULT_TIMEOUT_MS = 4000;
const MAX_DEVICES = 200;

function cleanDevice(raw) {
  if (!raw || typeof raw !== "object") return null;
  const deviceId = raw.id != null ? String(raw.id) : null;
  if (!deviceId) return null;
  return {
    deviceId,
    // Geräteakte-Schlüssel (`g<id>`/`r<id>`, s. doku/central-customers.js buildDevices). Fehlt er
    // (ältere doku-Fassung ohne die Geräteakte), fällt normalizeKey() beim Speichern des
    // Durchlaufs auf `g<deviceId>` zurück.
    key: raw.key ? String(raw.key).slice(0, 40) : `g${deviceId}`,
    name: String(raw.name || raw.hostname || `Gerät ${deviceId}`).slice(0, 200),
    type: raw.type ? String(raw.type).slice(0, 60) : null,
    location: raw.rackName || raw.location ? String(raw.rackName || raw.location).slice(0, 200) : null,
  };
}

// Die Liste steht je nach Fassung des doku-Endpunkts unter `devices` oder unter `items`.
function deviceList(data) {
  if (!data || typeof data !== "object") return [];
  if (Array.isArray(data.devices)) return data.devices;
  if (Array.isArray(data.items)) return data.items;
  return [];
}

async function fetchDevices(centralId, { baseUrl = DEFAULT_BASE_URL, fetchImpl, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  if (!serviceAuth.canCall("doku")) return { available: false, reason: "kein-secret", devices: [] };
  if (!centralId) return { available: false, reason: "keine-central-id", devices: [] };
  const doFetch = fetchImpl || ((...args) => globalThis.fetch(...args));
  const root = String(baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, "");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await serviceFetch("doku", `${root}/api/internal/customers/${encodeURIComponent(centralId)}/devices`, {
      fetch: doFetch,
      iss: "runbooks",
      headers: { accept: "application/json" },
      signal: controller.signal,
    });
    // 404 heißt bei doku sowohl „Kunde dort unbekannt" als auch „Endpunkt gibt es noch nicht" —
    // beides ist für runbooks dasselbe: der Baustein bleibt aus.
    if (res.status === 404) return { available: false, reason: "nicht-gefunden", devices: [] };
    if (!res.ok) return { available: false, reason: `http-${res.status}`, devices: [] };
    const data = await res.json().catch(() => null);
    const devices = deviceList(data).slice(0, MAX_DEVICES).map(cleanDevice).filter(Boolean);
    return { available: true, devices };
  } catch (err) {
    return { available: false, reason: err && err.name === "AbortError" ? "zeitueberschreitung" : "nicht-erreichbar", devices: [] };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { fetchDevices, cleanDevice, DEFAULT_BASE_URL, MAX_DEVICES };
