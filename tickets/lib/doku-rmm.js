// Gerätezustand aus dem RMM in doku für die RMM-Automationen (lib/rmm-rules.js). Ruft
// GET {DOKU_URL}/api/internal/rmm/devices mit dem vorhandenen Geheimnis TICKETS_ALERTS_SECRET
// (dasselbe wie Alarm-Eingang und Rückkanal; kennen nur tickets, status, doku und lookup) —
// kein neues Secret. Fehlt es oder antwortet doku nicht, liefert fetchRmmDevices
// { available: false } und der Minutenlauf tut NICHTS (vor allem: er löst keine Tickets).
const { serviceFetch } = require("@emha/stack-core/service-auth");
const DEFAULT_BASE_URL = "http://doku:3000";
const DEFAULT_TIMEOUT_MS = 8000;
const MAX_DEVICES = 20000;

const str = (v, n) => (v == null ? "" : String(v).slice(0, n));
const numOrNull = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const isoOrNull = (v) => (v && Number.isFinite(Date.parse(v)) ? new Date(v).toISOString() : null);

// Nur die Felder, die die Regeln lesen — alles andere aus der Antwort fällt weg.
function cleanDevice(raw) {
  if (!raw || typeof raw !== "object") return null;
  const key = str(raw.key, 40);
  if (!/^[gr][1-9][0-9]*$/.test(key)) return null;
  const list = (v) => (Array.isArray(v) ? v.slice(0, 50) : []);
  return {
    deviceId: numOrNull(raw.deviceId),
    key,
    name: str(raw.name, 200) || key,
    kind: str(raw.kind, 60),
    role: str(raw.role, 40),
    server: raw.server === true,
    customerCentralId: raw.customerCentralId ? str(raw.customerCentralId, 64) : null,
    customerName: str(raw.customerName, 200),
    lastSeenAt: isoOrNull(raw.lastSeenAt),
    offlineMinutes: numOrNull(raw.offlineMinutes),
    inMaintenance: raw.inMaintenance === true,
    shutdownAt: isoOrNull(raw.shutdownAt),
    enrolledAt: isoOrNull(raw.enrolledAt),
    memPercent: numOrNull(raw.memPercent),
    disks: list(raw.disks).map((d) => ({ drive: str(d && d.drive, 16), freeGb: numOrNull(d && d.freeGb), totalGb: numOrNull(d && d.totalGb), freePercent: numOrNull(d && d.freePercent) })).filter((d) => d.freePercent != null),
    failedChecks: list(raw.failedChecks).map((f) => ({ checkId: numOrNull(f && f.checkId), name: str(f && f.name, 200), type: str(f && f.type, 40), severity: str(f && f.severity, 12) })),
    openAlerts: list(raw.openAlerts).map((a) => ({ id: numOrNull(a && a.id), severity: str(a && a.severity, 12), title: str(a && a.title, 200), kind: str(a && a.kind, 20) })),
  };
}

async function fetchRmmDevices({ baseUrl = DEFAULT_BASE_URL, secret, fetchImpl, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  if (!secret) return { available: false, reason: "kein-secret", devices: [] };
  const doFetch = fetchImpl || ((...args) => globalThis.fetch(...args));
  const root = String(baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, "");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await serviceFetch("doku", `${root}/api/internal/rmm/devices`, {
      fetch: doFetch,
      iss: "tickets",
      legacySecret: secret,
      headers: { accept: "application/json" },
      signal: controller.signal,
    });
    // 404: doku kennt den Endpunkt (noch) nicht oder das Geheimnis passt nicht.
    if (!res.ok) return { available: false, reason: `http-${res.status}`, devices: [] };
    const data = await res.json().catch(() => null);
    if (!data || !Array.isArray(data.devices)) return { available: false, reason: "antwort-ungueltig", devices: [] };
    return { available: true, devices: data.devices.slice(0, MAX_DEVICES).map(cleanDevice).filter(Boolean) };
  } catch (err) {
    return { available: false, reason: err && err.name === "AbortError" ? "zeitueberschreitung" : "nicht-erreichbar", devices: [] };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { fetchRmmDevices, cleanDevice };
