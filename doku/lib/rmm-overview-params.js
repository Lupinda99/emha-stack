"use strict";
// Parameterprüfung der lesenden Übersichts-APIs (Patching, Software, Aktivitäten, Aktionen —
// rmm-overview-routes.js). Rein und datenbankfrei: jede Funktion liefert { value } oder
// { error } (deutsche Meldung, die die Route als 400 zurückgibt). Bewusst ein eigener,
// ablehnender Schritt VOR jeder Abfrage (Bauregel 16).

const MAX_ID = 2147483647;
const MAX_LIMIT = 200;
const DEFAULT_LIMIT = 50;
const MAX_TEXT = 100;
const MAX_PROGRAM = 160;
const MAX_DAYS = 90;
const DEFAULT_DAYS = 7;

const PATCH_STATUS = ["pending", "installed", "failed", "rejected", "open", "all"];
const SOFTWARE_FILTER = ["all", "updates", "vulns"];
// scripts, reboots und swupdates sind die Mengen der Karte „Ausgeführte Aktionen“ (erfolgreich Ausgeführtes im Zeitraum):
// jede Zahl der Karte führt auf die Liste mit genau dieser Menge (gleiche Bedingungen, lib/rmm-overview-data.js).
const ACTIVITY_KINDS = ["all", "commands", "alerts", "updates", "device", "changes", "remote", "scripts", "reboots", "swupdates"];

// Express liefert bei ?a=1&a=2 ein Array und bei ?a[x]=1 ein Objekt: beides ist hier ungültig.
function single(query, name) {
  const v = query ? query[name] : undefined;
  if (v === undefined) return { value: undefined };
  if (typeof v !== "string") return { error: `Der Parameter „${name}“ ist ungültig.` };
  return { value: v };
}

function intParam(query, name, { min, max, fallback, label }) {
  const s = single(query, name);
  if (s.error) return s;
  if (s.value === undefined || s.value === "") return { value: fallback };
  if (!/^\d{1,10}$/.test(s.value)) return { error: `${label} muss eine ganze Zahl sein.` };
  const n = Number(s.value);
  if (n < min || n > max) return { error: `${label} muss zwischen ${min} und ${max} liegen.` };
  return { value: n };
}

function enumParam(query, name, allowed, fallback, label) {
  const s = single(query, name);
  if (s.error) return s;
  if (s.value === undefined || s.value === "") return { value: fallback };
  if (!allowed.includes(s.value)) return { error: `${label}: erlaubt sind ${allowed.join(", ")}.` };
  return { value: s.value };
}

function textParam(query, name, max, label) {
  const s = single(query, name);
  if (s.error) return s;
  const v = (s.value || "").replace(/[\u0000-\u001f\u007f]/g, " ").trim();
  if (v.length > max) return { error: `${label} ist zu lang (höchstens ${max} Zeichen).` };
  return { value: v };
}

// Geräteschlüssel wie in der Route #/kunden/:id/geraete/:dev — Zahl = Doku-Gerät, a<id> bzw.
// agent-<id> = Agent ohne Doku-Gerät, r<id> = Schrankgerät.
function parseDeviceKey(raw) {
  const s = String(raw || "").trim();
  let m;
  let kind;
  if ((m = /^(\d{1,10})$/.exec(s))) kind = "g";
  else if ((m = /^a(\d{1,10})$/i.exec(s)) || (m = /^agent-(\d{1,10})$/i.exec(s))) kind = "a";
  else if ((m = /^r(\d{1,10})$/i.exec(s))) kind = "r";
  else return { error: "Ungültiges Gerät." };
  const id = Number(m[1]);
  if (!(id >= 1 && id <= MAX_ID)) return { error: "Ungültiges Gerät." };
  return { value: { kind, id } };
}

// customerId + device (nur zusammen) → scope { customerId, device }.
function parseScope(query) {
  const c = single(query, "customerId");
  if (c.error) return c;
  const d = single(query, "device");
  if (d.error) return d;
  let customerId = null;
  if (c.value !== undefined && c.value !== "") {
    if (!/^\d{1,10}$/.test(c.value) || Number(c.value) < 1 || Number(c.value) > MAX_ID) return { error: "Ungültiger Kunde." };
    customerId = Number(c.value);
  }
  let device = null;
  if (d.value !== undefined && d.value !== "") {
    if (customerId === null) return { error: "Für ein Gerät ist der Kunde nötig (customerId)." };
    const k = parseDeviceKey(d.value);
    if (k.error) return k;
    device = k.value;
  }
  return { value: { customerId, device } };
}

function parsePaging(query) {
  const limit = intParam(query, "limit", { min: 1, max: MAX_LIMIT, fallback: DEFAULT_LIMIT, label: "Die Seitengröße (limit)" });
  if (limit.error) return limit;
  const offset = intParam(query, "offset", { min: 0, max: 10000000, fallback: 0, label: "Der Versatz (offset)" });
  if (offset.error) return offset;
  return { value: { limit: limit.value, offset: offset.value } };
}

// Gemeinsamer Anfang: Bereich + Seite. Gibt bei jedem Fehler sofort { error } zurück.
function parseCommon(query) {
  const scope = parseScope(query);
  if (scope.error) return scope;
  const paging = parsePaging(query);
  if (paging.error) return paging;
  return { value: { ...scope.value, ...paging.value } };
}

function parsePatchQuery(query) {
  const base = parseCommon(query);
  if (base.error) return base;
  const status = enumParam(query, "status", PATCH_STATUS, "pending", "Der Status");
  if (status.error) return status;
  const q = textParam(query, "q", MAX_TEXT, "Der Suchbegriff");
  if (q.error) return q;
  const category = textParam(query, "category", 60, "Die Kategorie");
  if (category.error) return category;
  // days: Zeitraum der installierten Updates (Vorgabe null = 90 Tage); so stimmt die Liste mit der Zahl der Karte überein.
  const days = intParam(query, "days", { min: 1, max: MAX_DAYS, fallback: null, label: "Der Zeitraum (days)" });
  if (days.error) return days;
  return { value: { ...base.value, status: status.value, q: q.value, category: category.value, days: days.value } };
}

function parseSoftwareQuery(query) {
  const base = parseCommon(query);
  if (base.error) return base;
  const filter = enumParam(query, "filter", SOFTWARE_FILTER, "all", "Der Filter");
  if (filter.error) return filter;
  const q = textParam(query, "q", MAX_TEXT, "Der Suchbegriff");
  if (q.error) return q;
  const program = textParam(query, "program", MAX_PROGRAM, "Der Programmname");
  if (program.error) return program;
  return { value: { ...base.value, filter: filter.value, q: q.value, program: program.value } };
}

// before: Blätter-Marke aus der vorigen Antwort (next): "2026-09-30T12:00:00.123456Z|cmd:<kennung>".
// Zeitpunkt in UTC (Datum allein gilt als 00:00), Mikrosekunden erlaubt, Kennung optional. Ergebnis
// { at (Text mit Mikrosekunden), tie } — die Abfragen blättern nach (Zeit, Kennung).
function parseBefore(query) {
  const s = single(query, "before");
  if (s.error) return s;
  if (s.value === undefined || s.value === "") return { value: null };
  const m = /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?Z)?(?:\|([A-Za-z0-9:_.-]{1,80}))?$/.exec(s.value);
  const bad = { error: "Ungültiger Zeitpunkt (before)." };
  if (!m || (m[4] && !m[2])) return bad;
  const clock = m[2] || "00:00:00";
  const d = new Date(`${m[1]}T${clock}Z`);
  // Auch der 31. September ist keine Zeitangabe (V8 rechnet ihn auf den 1. Oktober um, Postgres lehnt ihn ab).
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== m[1]) return bad;
  return { value: { at: `${m[1]}T${clock}.${(m[3] || "").padEnd(6, "0")}Z`, tie: m[4] || null } };
}

function parseActivityQuery(query) {
  const base = parseCommon(query);
  if (base.error) return base;
  const kind = enumParam(query, "kind", ACTIVITY_KINDS, "all", "Die Art");
  if (kind.error) return kind;
  // days=all: ohne Zeitgrenze (die Geräteseite zeigt so mindestens die letzten Einträge wie der frühere Verlauf); days = null.
  const raw = single(query, "days");
  if (raw.error) return raw;
  let days;
  if (raw.value === "all") days = { value: null };
  else {
    days = intParam(query, "days", { min: 1, max: MAX_DAYS, fallback: DEFAULT_DAYS, label: "Der Zeitraum (days)" });
    if (days.error) return days;
  }
  const before = parseBefore(query);
  if (before.error) return before;
  // Blättern läuft über before/next; ein offset gibt es hier nicht.
  return { value: { customerId: base.value.customerId, device: base.value.device, limit: base.value.limit, kind: kind.value, days: days.value, before: before.value } };
}

function parseSummaryQuery(query) {
  const scope = parseScope(query);
  if (scope.error) return scope;
  const days = intParam(query, "days", { min: 1, max: MAX_DAYS, fallback: DEFAULT_DAYS, label: "Der Zeitraum (days)" });
  if (days.error) return days;
  return { value: { ...scope.value, days: days.value } };
}

module.exports = {
  MAX_LIMIT, DEFAULT_LIMIT, MAX_DAYS, DEFAULT_DAYS,
  PATCH_STATUS, SOFTWARE_FILTER, ACTIVITY_KINDS,
  parseDeviceKey, parseScope, parsePaging, parseCommon,
  parsePatchQuery, parseSoftwareQuery, parseActivityQuery, parseSummaryQuery,
};
