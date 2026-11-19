// „Betrifft" einer Tätigkeit: Geräte UND Benutzer eines Kunden aus doku. Die Geräte kommen über
// den bestehenden Endpunkt (lib/doku-devices.js), die Benutzer über
// GET /api/internal/customers/:centralId/users (Vertrag zwischen doku- und tickets-Agent, Spec
// Abschnitt 2.6: { users: [{ id, name, username, email, department }] }, max. 500).
//
// Tolerant wie der Geräte-Baustein: fehlt der Benutzer-Endpunkt noch (404) oder ist doku nicht
// erreichbar, gibt es eben nur Geräte — oder gar nichts, dann zeigt die Oberfläche ein
// Freitextfeld. Nie ein Fehler, der ein Tätigkeitsformular sprengt.
//
// Übernommen werden ausschließlich Anzeigefelder. Selbst wenn doku mehr schicken sollte
// (Zugangsdaten o. Ä.), wird es hier weggeworfen, bevor es den Browser erreicht.
const { serviceFetch } = require("@emha/stack-core/service-auth");
const dokuDevices = require("./doku-devices");

const DEFAULT_TIMEOUT_MS = 4000;
const MAX_USERS = 500;

function cleanUser(raw) {
  if (!raw || typeof raw !== "object") return null;
  const id = raw.id != null ? String(raw.id).slice(0, 64) : "";
  if (!id) return null;
  const s = (v, max) => (v == null || v === "" ? null : String(v).slice(0, max));
  const name = s(raw.name, 200) || s(raw.username, 200) || s(raw.email, 200) || `Benutzer ${id}`;
  return { id, name, username: s(raw.username, 150), email: s(raw.email, 254), department: s(raw.department, 120) };
}

async function fetchUsers(centralId, { baseUrl = dokuDevices.DEFAULT_BASE_URL, secret, fetchImpl, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  if (!secret) return { available: false, reason: "kein-secret", users: [] };
  if (!centralId) return { available: false, reason: "keine-central-id", users: [] };
  const doFetch = fetchImpl || ((...args) => globalThis.fetch(...args));
  const root = String(baseUrl || dokuDevices.DEFAULT_BASE_URL).replace(/\/+$/, "");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await serviceFetch("doku", `${root}/api/internal/customers/${encodeURIComponent(centralId)}/users`, {
      fetch: doFetch,
      iss: "tickets",
      legacySecret: secret,
      headers: { accept: "application/json" },
      signal: controller.signal,
    });
    // 404: Kunde in doku unbekannt ODER Endpunkt noch nicht ausgerollt — beides heißt „keine
    // Benutzerliste", nicht „Fehler".
    if (res.status === 404) return { available: false, reason: "nicht-gefunden", users: [] };
    if (!res.ok) return { available: false, reason: `http-${res.status}`, users: [] };
    const data = await res.json().catch(() => null);
    const list = data && Array.isArray(data.users) ? data.users : [];
    const users = list.slice(0, MAX_USERS).map(cleanUser).filter(Boolean);
    return { available: true, users };
  } catch (err) {
    return { available: false, reason: err && err.name === "AbortError" ? "zeitueberschreitung" : "nicht-erreichbar", users: [] };
  } finally {
    clearTimeout(timer);
  }
}

// Geräte und Benutzer parallel. `available` ist wahr, sobald eine der beiden Listen kam.
async function fetchSubjects(centralId, opts = {}) {
  const [devices, users] = await Promise.all([dokuDevices.fetchDevices(centralId, opts), fetchUsers(centralId, opts)]);
  return {
    available: devices.available || users.available,
    devicesAvailable: devices.available,
    usersAvailable: users.available,
    devices: devices.devices.map((d) => ({ id: d.deviceId, name: d.name, type: d.type, location: d.location })),
    users: users.users,
  };
}

module.exports = { fetchUsers, fetchSubjects, cleanUser, MAX_USERS };
