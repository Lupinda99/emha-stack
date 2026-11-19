// Datenquellen des Kundenberichts (P10 monatsbericht): Verfügbarkeit aus status, RMM-Kennzahlen und
// Fristen aus doku, Zufriedenheit aus tickets selbst. Gleiches Muster wie lib/doku-devices.js: alles,
// was schiefgehen kann (kein Secret, keine zentrale Kennung, Quelle nicht erreichbar, 404, Zeitüber-
// schreitung, unbrauchbare Antwort), endet in { available: false, reason } — nie in einem Fehler, der
// den Bericht verhindert; der Bericht zeigt dann „Keine Daten verfügbar“ mit Wort. Antworten werden
// auf die benutzten Felder bereinigt (Zahlen als Zahlen, Längen begrenzt), nie 1:1 durchgereicht.
//
// Die Fristen-Route GET /api/internal/deadlines?customer=<central>&days=<n> baut P17 (fristen) in doku;
// hier wird nur ihre Normalform {kind, title, due, daysLeft, url, severity} gelesen, die Hülle
// (Liste, { items } oder { deadlines }) tolerant. Die CSAT-Zusammenfassung GET /api/csat/summary baut
// P16 (csat): 404 (und fehlende Rechte) heißt „gibt es noch nicht / nicht für diesen Aufrufer“ und lässt
// den Abschnitt weg.
"use strict";

const { serviceFetch } = require("@emha/stack-core/service-auth");

const DEFAULT_TIMEOUT_MS = 5000;
const SEVERITIES = new Set(["info", "warning", "critical"]);
const MAX_DEADLINES = 200;
const MAX_MONITORS = 200;

const str = (v, n) => (typeof v === "string" ? v.trim().slice(0, n) : "");
const num = (v) => (v != null && v !== "" && Number.isFinite(Number(v)) ? Number(v) : null);
const nat = (v) => (Number.isInteger(v) && v >= 0 ? v : null);
const isObj = (v) => v && typeof v === "object" && !Array.isArray(v);

// GET <baseUrl><path>?<query> an den Dienst `target` (Dienst-Token, im Übergang zusätzlich das
// Geheimnis; lib/service-auth.js) → { ok: true, data } | { ok: false, reason }
async function getJson(target, baseUrl, path, query, { secret, fetchImpl, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  const doFetch = fetchImpl || ((...args) => globalThis.fetch(...args));
  const root = String(baseUrl || "").replace(/\/+$/, "");
  const qs = Object.entries(query).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await serviceFetch(target, `${root}${path}?${qs}`, {
      fetch: doFetch,
      iss: "tickets",
      legacySecret: secret,
      headers: { accept: "application/json" },
      signal: controller.signal,
    });
    // 404: Kunde dort unbekannt, falsches Geheimnis oder die Route gibt es (noch) nicht — für den
    // Bericht dasselbe: der Abschnitt hat keine Daten.
    if (res.status === 404) return { ok: false, reason: "nicht-gefunden" };
    if (!res.ok) return { ok: false, reason: `http-${res.status}` };
    const data = await res.json().catch(() => null);
    if (data == null) return { ok: false, reason: "antwort-ungueltig" };
    return { ok: true, data };
  } catch (err) {
    return { ok: false, reason: err && err.name === "AbortError" ? "zeitueberschreitung" : "nicht-erreichbar" };
  } finally {
    clearTimeout(timer);
  }
}

function preflight(centralId, secret) {
  if (!secret) return { available: false, reason: "kein-secret" };
  if (!centralId) return { available: false, reason: "keine-central-id" };
  return null;
}

// --- status: Verfügbarkeit ---------------------------------------------------------------------------
function cleanAvailability(data) {
  if (!isObj(data) || !Array.isArray(data.monitors) || !isObj(data.total)) return null;
  const monitors = data.monitors.slice(0, MAX_MONITORS).filter((m) => isObj(m) && typeof m.name === "string" && m.name.trim()).map((m) => ({
    id: nat(m.id), name: str(m.name, 200), kind: str(m.kind, 20),
    availabilityPercent: num(m.availabilityPercent), incidents: nat(m.incidents) || 0, downMinutes: nat(m.downMinutes) || 0, longestMinutes: nat(m.longestMinutes) || 0,
  }));
  return {
    available: true,
    from: str(data.from, 40) || null,
    to: str(data.to, 40) || null,
    monitors,
    total: { monitors: nat(data.total.monitors) || monitors.length, availabilityPercent: num(data.total.availabilityPercent), incidents: nat(data.total.incidents) || 0, downMinutes: nat(data.total.downMinutes) || 0 },
  };
}

async function fetchAvailability(centralId, month, { baseUrl, secret, fetchImpl, timeoutMs } = {}) {
  const pre = preflight(centralId, secret);
  if (pre) return pre;
  const r = await getJson("status", baseUrl, "/api/internal/report/monthly", { customer: centralId, month }, { secret, fetchImpl, timeoutMs });
  if (!r.ok) return { available: false, reason: r.reason };
  return cleanAvailability(r.data) || { available: false, reason: "antwort-ungueltig" };
}

// --- doku: RMM-Kennzahlen ----------------------------------------------------------------------------
// Sicherheits-Grundschutz (doku Paket G2, lib/compliance-store.js reportSection): Prozentwert und je
// Vorgabe die Geräteanzahl erfüllt/abweichend/unbekannt. Bereinigt wie der Rest: Zahlen als Zahlen,
// Texte gekürzt, höchstens 20 Vorgaben, nichts Unbekanntes durchgereicht. Ohne Block null.
const MAX_GRUNDSCHUTZ_RULES = 20;
function cleanGrundschutz(g) {
  if (!isObj(g)) return null;
  const pct = num(g.percent);
  const day = typeof g.checkedDay === "string" && /^\d{4}-\d{2}-\d{2}$/.test(g.checkedDay) ? g.checkedDay : null;
  const rules = (Array.isArray(g.rules) ? g.rules : []).filter(isObj).slice(0, MAX_GRUNDSCHUTZ_RULES)
    .map((r) => ({ label: str(r.label, 120), ok: nat(r.ok) || 0, deviation: nat(r.deviation) || 0, unknown: nat(r.unknown) || 0 }))
    .filter((r) => r.label);
  return {
    percent: pct !== null && pct >= 0 && pct <= 100 ? pct : null,
    ok: nat(g.ok) || 0, deviation: nat(g.deviation) || 0, unknown: nat(g.unknown) || 0, high: nat(g.high) || 0, devices: nat(g.devices) || 0,
    checkedDay: day, rules,
  };
}

function cleanSecurity(data) {
  if (!isObj(data) || !isObj(data.devices) || !isObj(data.patching)) return null;
  const d = data.devices;
  const p = data.patching;
  const b = isObj(data.backups) ? data.backups : null;
  const a = isObj(data.antivirus) ? data.antivirus : null;
  const al = isObj(data.alerts) ? data.alerts : {};
  const sev = {};
  if (isObj(al.bySeverityOpen)) for (const [k, v] of Object.entries(al.bySeverityOpen)) if (nat(v) != null) sev[str(k, 20)] = v;
  return {
    available: true,
    devices: { total: nat(d.total), withAgent: nat(d.withAgent), exempt: nat(d.exempt), orphaned: nat(d.orphaned), agents: nat(d.agents) || 0, online: nat(d.online) || 0, offline: nat(d.offline) || 0, unknown: nat(d.unknown) || 0 },
    patching: { devicesTotal: nat(p.devicesTotal) || 0, devicesCompliant: nat(p.devicesCompliant) || 0, complianceRate: num(p.complianceRate), installedMonth: nat(p.installedMonth) || 0, open: nat(p.open) || 0, critical: nat(p.critical) || 0, failed: nat(p.failed) || 0 },
    backups: b ? { jobs: nat(b.jobs) || 0, runs: nat(b.runs) || 0, ok: nat(b.ok) || 0, warning: nat(b.warning) || 0, failed: nat(b.failed) || 0, rate: num(b.rate), problems: nat(b.problems) || 0 } : null,
    antivirus: a ? { devices: nat(a.devices) || 0, protected: nat(a.protected) || 0, noEffective: nat(a.noEffective) || 0, outdated: nat(a.outdated) || 0, unknown: nat(a.unknown) || 0, threatsMonth: nat(a.threatsMonth) || 0, threatsOpen: nat(a.threatsOpen) || 0 } : null,
    alerts: { openAtMonthEnd: nat(al.openAtMonthEnd), openedInMonth: nat(al.openedInMonth) || 0, bySeverityOpen: sev },
    grundschutz: cleanGrundschutz(data.grundschutz),
  };
}

async function fetchSecurity(centralId, month, { baseUrl, secret, fetchImpl, timeoutMs } = {}) {
  const pre = preflight(centralId, secret);
  if (pre) return pre;
  const r = await getJson("doku", baseUrl, "/api/internal/report/monthly", { customer: centralId, month }, { secret, fetchImpl, timeoutMs });
  if (!r.ok) return { available: false, reason: r.reason };
  return cleanSecurity(r.data) || { available: false, reason: "antwort-ungueltig" };
}

// --- Fristen (doku, P17) -----------------------------------------------------------------------------
function isoDay(v) {
  const s = typeof v === "string" ? v.trim() : "";
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T ])/.exec(s);
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]) ? `${m[1]}-${m[2]}-${m[3]}` : null;
}
function dayDiff(toIso, fromIso) {
  const t = (iso) => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)));
  return Math.round((t(toIso) - t(fromIso)) / 86400000);
}
function safeUrl(v) {
  const s = typeof v === "string" ? v.trim().slice(0, 500) : "";
  return /^https?:\/\//i.test(s) ? s : null;
}

// Normalform {kind, title, due, daysLeft, url, severity}, nach Fälligkeit sortiert. Fristen jenseits
// von `days` Tagen, ohne Titel oder ohne gültiges Datum fallen weg; überfällige (daysLeft < 0) bleiben.
function normalizeDeadlines(raw, { days = 90, today } = {}) {
  const list = Array.isArray(raw) ? raw : isObj(raw) && Array.isArray(raw.items) ? raw.items : isObj(raw) && Array.isArray(raw.deadlines) ? raw.deadlines : [];
  const out = [];
  for (const it of list.slice(0, MAX_DEADLINES * 5)) {
    if (!isObj(it)) continue;
    const title = str(it.title, 200);
    const due = isoDay(it.due);
    if (!title || !due) continue;
    const daysLeft = Number.isInteger(it.daysLeft) ? it.daysLeft : today ? dayDiff(due, today) : null;
    if (daysLeft == null || daysLeft > days) continue;
    out.push({ kind: str(it.kind, 40) || "frist", title, due, daysLeft, url: safeUrl(it.url), severity: SEVERITIES.has(it.severity) ? it.severity : "info" });
  }
  out.sort((a, b) => (a.due < b.due ? -1 : a.due > b.due ? 1 : a.title.localeCompare(b.title, "de")));
  return out.slice(0, MAX_DEADLINES);
}

async function fetchDeadlines(centralId, days, { baseUrl, secret, fetchImpl, timeoutMs, today } = {}) {
  const pre = preflight(centralId, secret);
  if (pre) return { ...pre, items: [] };
  const r = await getJson("doku", baseUrl, "/api/internal/deadlines", { customer: centralId, days: String(days) }, { secret, fetchImpl, timeoutMs });
  if (!r.ok) return { available: false, reason: r.reason, items: [] };
  const looksRight = Array.isArray(r.data) || (isObj(r.data) && (Array.isArray(r.data.items) || Array.isArray(r.data.deadlines)));
  if (!looksRight) return { available: false, reason: "antwort-ungueltig", items: [] };
  return { available: true, items: normalizeDeadlines(r.data, { days, today }) };
}

// --- Zufriedenheit (tickets selbst, P16) ----------------------------------------------------------------
// `call(path)` ruft die eigene App auf und liefert { status, data } (server.js: app.publicApi.dispatcher).
// Nur Summen, nie Technikernamen oder Kommentare — der Bericht geht an den Kunden.
async function fetchCsat(call, { customerId, from, to }) {
  let r;
  try {
    r = await call(`/api/csat/summary?customer=${encodeURIComponent(customerId)}&customerId=${encodeURIComponent(customerId)}&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
  } catch {
    return { available: false, reason: "nicht-erreichbar" };
  }
  // 404: die Auswertung gibt es (noch) nicht; 401/403: der Aufrufer darf sie nicht sehen (der Takt des
  // automatischen Versands hat keine Nutzerrechte) — in beiden Fällen entfällt der Abschnitt, statt
  // „Keine Daten“ zu behaupten.
  if (!r || r.status === 404 || r.status === 401 || r.status === 403) return null;
  if (r.status !== 200 || !isObj(r.data)) return { available: false, reason: r.status && r.status !== 200 ? `http-${r.status}` : "antwort-ungueltig" };
  const d = r.data;
  const distribution = {};
  if (isObj(d.distribution)) for (const [k, v] of Object.entries(d.distribution)) if (nat(v) != null && /^\d{1,2}$/.test(k)) distribution[k] = v;
  const answered = nat(d.answered ?? d.count ?? d.responses) ?? 0;
  return {
    available: true,
    average: answered > 0 ? num(d.average ?? d.avg) : null,
    answered,
    requested: nat(d.requested ?? d.sent),
    responseRate: num(d.responseRate ?? d.rate),
    distribution,
  };
}

// Welle C: der Bericht liest die Zufriedenheit direkt aus lib/csat.js summary() (P16) statt über die
// Route im Namen eines Nutzers — der automatische Versand („tageslauf“) hat keine Nutzerrechte. Dort
// heißt die Zahl der Bewertungen `ratings`, die der verschickten Abfragen `requests` (`answered` sind
// beantwortete Abfragen), die Antwortquote ist ein Anteil 0..1; hier in die Form von fetchCsat
// (Quote in Prozent). Nur Summen, nie die Zeilen je Techniker.
function csatFromSummary(s) {
  if (!isObj(s)) return { available: false, reason: "antwort-ungueltig" };
  const distribution = {};
  if (isObj(s.distribution)) for (const [k, v] of Object.entries(s.distribution)) if (nat(v) != null && /^\d{1,2}$/.test(k)) distribution[k] = v;
  const answered = nat(s.ratings) ?? 0;
  const rate = num(s.responseRate);
  return {
    available: true,
    average: answered > 0 ? num(s.average) : null,
    answered,
    requested: nat(s.requests),
    responseRate: rate == null ? null : Math.round(rate * 1000) / 10,
    distribution,
  };
}

module.exports = { fetchAvailability, fetchSecurity, fetchDeadlines, fetchCsat, csatFromSummary, normalizeDeadlines, cleanAvailability, cleanSecurity, isoDay, dayDiff, DEFAULT_TIMEOUT_MS };
