// Geräte eines Kunden aus doku holen. tickets kennt selbst keine Geräte; das Ticket merkt sich
// nur eine Referenz ({app, customerCentralId, deviceId, name}) und holt die Auswahlliste bei
// Bedarf über den internen Endpunkt von doku.
//
// Der Aufruf braucht die ZENTRALE Kundenkennung (central_id aus dem Kundenstamm), nicht die
// lokale — die kennt doku nicht. Fehlt sie am Kunden, blendet die Oberfläche den Baustein ganz
// aus, statt eine leere Liste zu zeigen.
//
// Alles, was schiefgehen kann (kein Secret, doku nicht erreichbar, 404, Zeitüberschreitung),
// endet in { available: false, reason } — nie in einem Fehler, der eine Ticketansicht sprengt.
const DEFAULT_BASE_URL = "http://doku:3000";
const DEFAULT_TIMEOUT_MS = 4000;
const MAX_DEVICES = 200;

function cleanDevice(raw, centralId) {
  if (!raw || typeof raw !== "object") return null;
  const deviceId = raw.id != null ? String(raw.id) : null;
  if (!deviceId) return null;
  return {
    app: "doku",
    customerCentralId: String(centralId),
    deviceId,
    name: String(raw.name || raw.hostname || `Gerät ${deviceId}`).slice(0, 200),
    type: raw.type ? String(raw.type).slice(0, 60) : null,
    location: raw.rackName || raw.location ? String(raw.rackName || raw.location).slice(0, 200) : null,
    url: raw.url ? String(raw.url).slice(0, 500) : null,
  };
}

// Die Liste steht je nach Fassung des doku-Endpunkts unter `devices` oder unter `items`.
function deviceList(data) {
  if (!data || typeof data !== "object") return [];
  if (Array.isArray(data.devices)) return data.devices;
  if (Array.isArray(data.items)) return data.items;
  return [];
}

async function fetchDevices(centralId, { baseUrl = DEFAULT_BASE_URL, secret, fetchImpl, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  if (!secret) return { available: false, reason: "kein-secret", devices: [] };
  if (!centralId) return { available: false, reason: "keine-central-id", devices: [] };
  const doFetch = fetchImpl || ((...args) => globalThis.fetch(...args));
  const root = String(baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, "");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await doFetch(`${root}/api/internal/customers/${encodeURIComponent(centralId)}/devices`, {
      headers: { "X-Internal-Auth": secret, "X-Origin-App": "tickets", accept: "application/json" },
      signal: controller.signal,
    });
    // 404 heißt bei doku sowohl „Kunde dort unbekannt" als auch „Endpunkt gibt es noch nicht" —
    // beides ist für tickets dasselbe: der Baustein bleibt aus.
    if (res.status === 404) return { available: false, reason: "nicht-gefunden", devices: [] };
    if (!res.ok) return { available: false, reason: `http-${res.status}`, devices: [] };
    const data = await res.json().catch(() => null);
    const devices = deviceList(data).slice(0, MAX_DEVICES).map((d) => cleanDevice(d, centralId)).filter(Boolean);
    return { available: true, devices };
  } catch (err) {
    return { available: false, reason: err && err.name === "AbortError" ? "zeitueberschreitung" : "nicht-erreichbar", devices: [] };
  } finally {
    clearTimeout(timer);
  }
}

// Eine vom Client gelieferte Referenz auf das beschränken, was gespeichert werden darf.
function sanitizeRef(raw) {
  if (raw == null || raw === "") return null;
  if (typeof raw !== "object") return { error: "Gerätereferenz muss ein Objekt sein" };
  const deviceId = raw.deviceId != null ? String(raw.deviceId).slice(0, 64) : "";
  const centralId = raw.customerCentralId != null ? String(raw.customerCentralId).slice(0, 64) : "";
  const name = String(raw.name || "").trim().slice(0, 200);
  if (!deviceId || !centralId) return { error: "Gerätereferenz braucht deviceId und customerCentralId" };
  if (!name) return { error: "Gerätereferenz braucht einen Namen" };
  return { value: { app: "doku", customerCentralId: centralId, deviceId, name } };
}

module.exports = { fetchDevices, sanitizeRef, cleanDevice, DEFAULT_BASE_URL, MAX_DEVICES };
