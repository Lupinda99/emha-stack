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
const { serviceFetch } = require("@emha/stack-core/service-auth");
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
    // Geräteakte (Paket T, 2026-09-24): der eindeutige Schlüssel über beide doku-Tabellen
    // (`g<id>`/`r<id>`, s. doku/central-customers.js buildDevices). Fehlt er (ältere doku-Fassung
    // ohne die Geräteakte), fällt sanitizeRef beim Speichern auf `g<deviceId>` zurück — deviceId
    // war vorher ausschließlich general_devices.id.
    key: raw.key ? String(raw.key).slice(0, 40) : null,
    source: raw.source ? String(raw.source).slice(0, 20) : null,
    name: String(raw.name || raw.hostname || `Gerät ${deviceId}`).slice(0, 200),
    // doku liefert den Gerätetyp als `kind` (central-customers.js buildDevices); `type` bleibt für
    // ältere Fassungen.
    type: raw.type || raw.kind ? String(raw.type || raw.kind).slice(0, 60) : null,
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
    const res = await serviceFetch("doku", `${root}/api/internal/customers/${encodeURIComponent(centralId)}/devices`, {
      fetch: doFetch,
      iss: "tickets",
      legacySecret: secret,
      headers: { accept: "application/json" },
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

// Zählbasis für die Pauschalen je Gerät/Benutzer (lib/unit-pricing.js, Welle 3): doku liefert
// unter /billing-counts die aktiven, freigegebenen RMM-Agenten (Name, Rolle, Gerätetyp, OS), die
// dokumentierten Geräte OHNE aktiven Agenten (Name, Typ), die Benutzerzahlen (dokumentiert,
// M365 lizenziert) und ob der Kunde dort ein Demo-Kunde ist. Nie ein Fehler nach außen — wie oben.
async function fetchBillingCounts(centralId, { baseUrl = DEFAULT_BASE_URL, secret, fetchImpl, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  if (!secret) return { available: false, reason: "kein-secret" };
  if (!centralId) return { available: false, reason: "keine-central-id" };
  const doFetch = fetchImpl || ((...args) => globalThis.fetch(...args));
  const root = String(baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, "");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await serviceFetch("doku", `${root}/api/internal/customers/${encodeURIComponent(centralId)}/billing-counts`, {
      fetch: doFetch,
      iss: "tickets",
      legacySecret: secret,
      headers: { accept: "application/json" },
      signal: controller.signal,
    });
    if (res.status === 404) return { available: false, reason: "nicht-gefunden" };
    if (!res.ok) return { available: false, reason: `http-${res.status}` };
    const data = await res.json().catch(() => null);
    if (!data || typeof data !== "object" || !Array.isArray(data.agents)) return { available: false, reason: "antwort-ungueltig" };
    const str = (v, n) => (v == null ? "" : String(v).slice(0, n));
    const nat = (v) => (Number.isInteger(v) && v >= 0 ? v : null);
    const users = data.users && typeof data.users === "object" ? data.users : {};
    return {
      available: true,
      demo: data.demo === true,
      agents: data.agents.slice(0, 5000).map((a) => ({ name: str(a && a.name, 200), role: str(a && a.role, 60), deviceType: str(a && a.deviceType, 60), os: str(a && a.os, 120) })),
      devices: (Array.isArray(data.devices) ? data.devices : []).slice(0, 5000).map((d) => ({ name: str(d && d.name, 200), kind: str(d && d.kind, 120) })),
      users: { documented: nat(users.documented), m365Licensed: nat(users.m365Licensed) },
    };
  } catch (err) {
    return { available: false, reason: err && err.name === "AbortError" ? "zeitueberschreitung" : "nicht-erreichbar" };
  } finally {
    clearTimeout(timer);
  }
}

// Nur `g<id>`/`r<id>` — alles andere ist entweder Unfug oder eine nackte Zahl aus einem alten
// Eintrag (siehe unten).
const KEY_RE = /^[gr][1-9][0-9]*$/;

// Eine vom Client gelieferte Referenz auf das beschränken, was gespeichert werden darf.
//
// `key` (Geräteakte, Paket T 2026-09-24): fehlt er am eingehenden Wert — jedes Ticket, das vor
// Paket T einem Gerät zugeordnet wurde, hat noch kein `key`-Feld —, gilt er als `g<deviceId>`:
// bis zur Geräteakte konnte hier ausschließlich general_devices verknüpft werden, `deviceId` war
// also immer dessen `id`. Ein ungültiger key (nicht g<zahl>/r<zahl>) fällt auf dieselbe Regel
// zurück, statt die ganze Referenz abzulehnen — die Zuordnung bleibt nützlich (Name, Kunde),
// auch wenn der Link in die Geräteakte im Zweifel ins Leere liefe.
function normalizeKey(raw, deviceId) {
  const k = raw != null ? String(raw).trim().toLowerCase() : "";
  if (KEY_RE.test(k)) return k;
  return `g${deviceId}`;
}

function sanitizeRef(raw) {
  if (raw == null || raw === "") return null;
  if (typeof raw !== "object") return { error: "Gerätereferenz muss ein Objekt sein" };
  const deviceId = raw.deviceId != null ? String(raw.deviceId).slice(0, 64) : "";
  const centralId = raw.customerCentralId != null ? String(raw.customerCentralId).slice(0, 64) : "";
  const name = String(raw.name || "").trim().slice(0, 200);
  if (!deviceId || !centralId) return { error: "Gerätereferenz braucht deviceId und customerCentralId" };
  if (!name) return { error: "Gerätereferenz braucht einen Namen" };
  const key = normalizeKey(raw.key, deviceId);
  const source = raw.source === "rack" || raw.source === "general" ? raw.source : key[0] === "r" ? "rack" : "general";
  return { value: { app: "doku", customerCentralId: centralId, deviceId, name, key, source } };
}

module.exports = { fetchDevices, fetchBillingCounts, sanitizeRef, cleanDevice, normalizeKey, DEFAULT_BASE_URL, MAX_DEVICES };
