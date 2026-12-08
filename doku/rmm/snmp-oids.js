// Eigene SNMP-OIDs und Profile (Agent 2.9, RMM-Abgleich Nr. 16; Spec emha-plans/2026-12-08-spec-agent-snmp.md).
//
// Ein OID-Profil ist global (keine Kundendaten, keine Geheimnisse) und hängt zusätzlich zum eingebauten Profil
// an einem SNMP-Ziel (rmm_snmp_targets.oid_profile_id). Der Server bestimmt Ziele und OIDs, der Agent fragt nur
// ab und schickt Rohwerte zurück; geurteilt wird hier: Walk zusammenfassen, Zähler als Rate je Sekunde, Grenzen.
// Rein (ohne Datenbank), damit Regeln, Eingang und Urteil ohne Postgres testbar sind.
"use strict";
const net = require("net");

const PROFILE_KINDS = ["firewall", "nas", "ap", "custom"];
const KINDS = ["gauge", "counter", "string", "bool"];
const AGGS = ["sum", "max", "min", "count"];
// maxOidTargets: Ziele mit eigenen OIDs je Poller — das Messwertpaket ist auf 256 KB begrenzt (agent-api.js), der
// Agent schickt zusammen höchstens 400 Werte (Core/SnmpRules.cs MaxValuesPerPacket).
const LIMITS = Object.freeze({ maxOids: 24, walkRows: 32, maxValues: 256, maxOidTargets: 10 });
const MIN_AGENT = "2.9.0";
// Zähler: Abstand zur vorigen Messung, in dem eine Rate sinnvoll ist (Messwerte alle 5 min).
const RATE_MIN_S = 30;
const RATE_MAX_S = 3600;

// Numerische OID unter iso.org.dod.internet, 7 bis 64 Bögen, jeder höchstens 2^32-1, keine führenden Nullen.
// Gleiche Regel im Agenten (Core/SnmpRules.cs OidValid).
const OID_RE = /^1\.3\.6\.1(\.(0|[1-9]\d{0,9})){3,60}$/;
function oidValid(s) {
  if (typeof s !== "string" || !OID_RE.test(s)) return false;
  return s.split(".").every((a) => Number(a) <= 4294967295);
}

const CTRL = /[\u0000-\u001f\u007f]/;
const clean = (s, max) => String(s).replace(/[\u0000-\u001f\u007f]/g, "").slice(0, max);
const has = (v) => v !== undefined && v !== null && v !== "";

function versionAtLeast(v, min) {
  if (!v) return false;
  const a = String(v).split(".").map((n) => parseInt(n, 10) || 0);
  const b = min.split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) if ((a[i] || 0) !== b[i]) return (a[i] || 0) > b[i];
  return true;
}
const agentSupportsOids = (version) => versionAtLeast(version, MIN_AGENT);

// --- Profil prüfen (ablehnender Schritt vor dem Speichern) -------------------------------------------

function validateOid(e, i) {
  const n = `OID ${i + 1}`;
  if (!e || typeof e !== "object" || Array.isArray(e)) return { error: `${n}: Eintrag fehlt.` };
  if (!oidValid(e.oid)) return { error: `${n}: ungültige OID (nur Ziffern und Punkte, beginnt mit 1.3.6.1.).` };
  const label = typeof e.label === "string" ? e.label.trim() : "";
  if (!label || label.length > 60 || CTRL.test(label)) return { error: `${n}: Bezeichnung 1 bis 60 Zeichen.` };
  const kind = e.kind || "gauge";
  if (!KINDS.includes(kind)) return { error: `${n}: Wertart ${KINDS.join(", ")}.` };
  const unit = has(e.unit) ? e.unit : "";
  if (typeof unit !== "string" || unit.length > 12 || CTRL.test(unit)) return { error: `${n}: Einheit bis 12 Zeichen.` };
  const walk = e.walk === true;
  let agg;
  if (has(e.agg)) {
    if (!walk) return { error: `${n}: Zusammenfassung nur bei Tabellen (Walk).` };
    if (!AGGS.includes(e.agg)) return { error: `${n}: Zusammenfassung ${AGGS.join(", ")}.` };
    agg = e.agg;
  }
  const out = { oid: e.oid, label, kind, unit, walk };
  if (agg) out.agg = agg;
  if (kind === "string" && agg && agg !== "count") return { error: `${n}: Text-Werte lassen sich nur zählen (count).` };
  const numeric = kind !== "string" || agg === "count";
  for (const k of ["warnAbove", "warnBelow"]) {
    if (!has(e[k])) continue;
    if (!numeric) return { error: `${n}: Text-Werte haben keine Grenzen.` };
    const v = Number(e[k]);
    if (typeof e[k] === "boolean" || !Number.isFinite(v)) return { error: `${n}: Grenze muss eine Zahl sein.` };
    out[k] = v;
  }
  if (out.warnAbove !== undefined && out.warnBelow !== undefined && !(out.warnBelow < out.warnAbove)) {
    return { error: `${n}: untere Grenze muss unter der oberen liegen.` };
  }
  return { value: out };
}

function validateProfile(b) {
  b = b || {};
  const name = typeof b.name === "string" ? b.name.trim() : "";
  if (!name || name.length > 80 || CTRL.test(name)) return { error: "Name: 1 bis 80 Zeichen." };
  const kind = b.kind || "custom";
  if (!PROFILE_KINDS.includes(kind)) return { error: `Art: ${PROFILE_KINDS.join(", ")}.` };
  const description = has(b.description) ? b.description : "";
  if (typeof description !== "string" || description.length > 500 || /[\u0000-\u0009\u000b-\u001f]/.test(description)) return { error: "Beschreibung: bis 500 Zeichen." };
  if (!Array.isArray(b.oids)) return { error: "OIDs: Liste fehlt." };
  if (!b.oids.length) return { error: "Profil braucht mindestens eine OID." };
  if (b.oids.length > LIMITS.maxOids) return { error: `Ein Profil hat höchstens ${LIMITS.maxOids} OIDs.` };
  const oids = [];
  const labels = new Set();
  const seen = new Set();
  for (let i = 0; i < b.oids.length; i++) {
    const r = validateOid(b.oids[i], i);
    if (r.error) return r;
    const lk = r.value.label.toLowerCase();
    if (labels.has(lk)) return { error: `Bezeichnung „${r.value.label}“ doppelt.` };
    if (seen.has(r.value.oid)) return { error: `OID ${r.value.oid} doppelt.` };
    labels.add(lk);
    seen.add(r.value.oid);
    oids.push(r.value);
  }
  return { value: { name, kind, description, oids } };
}

// --- Mitgelieferte Profile (dieselben Zeilen legt die Migration 202612081230 an) ------------------------

const BUILTIN_PROFILES = [
  { key: "fortigate", name: "FortiGate", kind: "firewall", description: "Fortinet FortiGate: CPU, Arbeitsspeicher, Sitzungen (FORTINET-FORTIGATE-MIB).", oids: [
    { oid: "1.3.6.1.4.1.12356.101.4.1.3.0", label: "CPU", kind: "gauge", unit: "%", walk: false, warnAbove: 90 },
    { oid: "1.3.6.1.4.1.12356.101.4.1.4.0", label: "Arbeitsspeicher", kind: "gauge", unit: "%", walk: false, warnAbove: 90 },
    { oid: "1.3.6.1.4.1.12356.101.4.1.8.0", label: "Sitzungen", kind: "gauge", unit: "", walk: false },
  ] },
  { key: "synology", name: "Synology", kind: "nas", description: "Synology DiskStation: Systemstatus, Temperatur, RAID (SYNOLOGY-SYSTEM-MIB, -RAID-MIB). 1 = normal.", oids: [
    { oid: "1.3.6.1.4.1.6574.1.1.0", label: "Systemstatus", kind: "gauge", unit: "", walk: false, warnAbove: 1 },
    { oid: "1.3.6.1.4.1.6574.1.2.0", label: "Temperatur", kind: "gauge", unit: "°C", walk: false, warnAbove: 60 },
    { oid: "1.3.6.1.4.1.6574.3.1.1.3", label: "RAID-Status (schlechtester)", kind: "gauge", unit: "", walk: true, agg: "max", warnAbove: 1 },
  ] },
  { key: "unifi-ap", name: "UniFi-AP", kind: "ap", description: "Ubiquiti UniFi Access Point: angemeldete Clients und Datenrate über alle Funknetze (UBNT-UniFi-MIB).", oids: [
    { oid: "1.3.6.1.4.1.41112.1.6.1.2.1.8", label: "Clients", kind: "gauge", unit: "", walk: true, agg: "sum" },
    { oid: "1.3.6.1.4.1.41112.1.6.1.2.1.10", label: "Empfang", kind: "counter", unit: "B/s", walk: true, agg: "sum" },
    { oid: "1.3.6.1.4.1.41112.1.6.1.2.1.16", label: "Senden", kind: "counter", unit: "B/s", walk: true, agg: "sum" },
  ] },
];

// --- Ziel-Adresse ------------------------------------------------------------------------------------

const HOST = /^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/;
// Private IPv4-Netze (RFC 1918). Link-Local 169.254/16 nicht (Review 12-08 Nr. 4: 169.254.169.254 ist der
// Metadatendienst virtueller Maschinen), Endungen .0/.255 nicht (Netz-/Broadcast-Adresse in /24-Netzen).
function privateIpv4(ip) {
  const [a, b] = ip.split(".").map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}
// Fehlertext zur Ziel-Adresse oder null. IP-Literale nur aus privaten Netzen (keine Abfrage beliebiger Hosts im
// Internet); IPv6 noch nicht (Review Nr. 7, der Agent fragt nur IPv4 ab); Namen löst der Agent auf und prüft dann
// dieselbe Regel (Core/SnmpRules.cs IsPrivate).
function hostProblem(host) {
  const h = String(host || "");
  const v = net.isIP(h);
  if (v === 6 || (v === 0 && h.includes(":"))) return "IPv6-Adressen gehen für SNMP noch nicht – IPv4-Adresse oder Gerätenamen eintragen.";
  if (v === 4) {
    if (!privateIpv4(h)) return "Nur private Adressen im Netz des Kunden (10.x, 172.16–31.x, 192.168.x) oder ein Gerätename.";
    if (/\.(0|255)$/.test(h)) return "Netzadresse oder Broadcast (.0/.255) geht nicht – die Adresse des Geräts eintragen.";
    return null;
  }
  if (!HOST.test(h) || /^[0-9.]+$/.test(h)) return "Adresse ungültig.";
  return null;
}
const hostAllowed = (host) => hostProblem(host) === null;

// --- Heartbeat --------------------------------------------------------------------------------------

function watchOids(oids) {
  if (!Array.isArray(oids)) return [];
  return oids.filter((e) => e && typeof e === "object" && oidValid(e.oid)).slice(0, LIMITS.maxOids).map((e) => ({ oid: e.oid, walk: e.walk === true }));
}

// --- Eingang -----------------------------------------------------------------------------------------

const NUM_TYPES = ["integer", "counter32", "counter64", "gauge", "timeticks"];
const TEXT_TYPES = ["string", "oid", "ip"];
const round = (n) => Math.round(n * 100) / 100;

// Counter32-Überlauf nur, wenn der vorige Stand im obersten Viertel und der neue im untersten lag und das Gerät
// nicht seit dem vorigen Messpunkt neu gestartet ist (Review 12-08 Nr. 1). Sonst ist der Rücksprung ein Neustart
// oder eine Zurücksetzung: Messpunkt verwerfen statt Milliarden je Sekunde zu melden.
const C32 = 4294967296;
function counterDelta(cur, prev, type, dt, uptimeSec) {
  if (typeof prev !== "number") return NaN;
  if (cur >= prev) return cur - prev;
  const wrap = type === "counter32" && prev > C32 * 0.75 && prev < C32 && cur < C32 * 0.25
    && !(typeof uptimeSec === "number" && uptimeSec < dt);
  return wrap ? cur + C32 - prev : NaN;
}

// Rohwerte des Agenten (oidValues) gegen das zugeordnete Profil lesen. prev = {counters, at} der vorigen
// Messung (für Raten), now = Sammelzeit dieses Pakets, opts.uptimeSec = Laufzeit des Geräts (sysUpTime).
// Ein Paket, das älter ist als die Zählerbasis (nachgereicht aus dem Postausgang, Review Nr. 6), rechnet keine
// Rate und lässt die Basis stehen. Ergebnis {oids, counters, countersAt} oder null (kein Array).
function ingestOids(profileOids, values, prev, now = new Date(), opts = {}) {
  if (!Array.isArray(values)) return null;
  const defs = (Array.isArray(profileOids) ? profileOids : []).filter((d) => d && oidValid(d.oid)).slice(0, LIMITS.maxOids);
  const byQ = new Map(defs.map((d) => [d.oid, { rows: [], seen: new Set(), error: "" }]));
  for (const r of values.slice(0, LIMITS.maxValues)) {
    if (!r || typeof r !== "object") continue;
    const slot = byQ.get(r.q);
    if (!slot) continue;                                     // nicht im Profil: verworfen
    if (r.type === "error") { slot.error = clean(typeof r.v === "string" ? r.v : "Fehler", 60); continue; }
    if (typeof r.oid !== "string" || !oidValid(r.oid) || (r.oid !== r.q && !r.oid.startsWith(`${r.q}.`))) continue;
    if (slot.seen.has(r.oid)) continue;                      // Walk-Dublette (Gerät läuft im Kreis, Review Nr. 3)
    slot.seen.add(r.oid);
    if (NUM_TYPES.includes(r.type) && typeof r.v === "number" && Number.isFinite(r.v)) slot.rows.push({ oid: r.oid, type: r.type, n: r.v });
    else if (TEXT_TYPES.includes(r.type) && typeof r.v === "string") slot.rows.push({ oid: r.oid, type: r.type, s: clean(r.v, 200) });
    else if (r.type === "none") slot.rows.push({ oid: r.oid, type: "none" });
  }
  const prevCounters = prev && prev.counters && typeof prev.counters === "object" ? prev.counters : {};
  const prevAt = prev && prev.at ? new Date(prev.at) : null;
  const dt = prevAt ? (now - prevAt) / 1000 : NaN;
  const older = !!prevAt && !(dt > 0);
  const uptimeSec = typeof opts.uptimeSec === "number" ? opts.uptimeSec : null;
  const counters = {};
  const out = [];
  for (const d of defs) {
    const { rows: all, error } = byQ.get(d.oid);
    const rows = (d.walk ? all.slice(0, LIMITS.maxValues) : all.filter((r) => r.oid === d.oid).slice(0, 1)).filter((r) => r.type !== "none");
    let value = null;
    if (d.kind === "string") {
      if (d.agg === "count") value = error ? null : rows.length;
      else {
        const texts = rows.map((r) => (r.s !== undefined ? r.s : String(r.n)));
        value = texts.length ? texts.slice(0, 10).join(", ").slice(0, 200) : null;
      }
    } else {
      const nums = [];
      let missing = false;
      for (const r of rows) {
        if (r.n === undefined) { missing = true; continue; }
        if (d.kind === "bool") nums.push(r.n === 1 ? 1 : 0);
        else if (d.kind === "counter") {
          if (Object.keys(counters).length < LIMITS.maxValues) counters[r.oid] = r.n;
          const delta = counterDelta(r.n, prevCounters[r.oid], r.type, dt, uptimeSec);
          if (!(delta >= 0) || !(dt >= RATE_MIN_S && dt <= RATE_MAX_S)) { missing = true; continue; }
          nums.push(delta / dt);
        } else nums.push(r.n);
      }
      const agg = d.walk ? d.agg || "sum" : null;
      if (agg === "count") value = error ? null : rows.length;
      else if (nums.length && !(d.kind === "counter" && missing)) {
        value = round(agg === "max" ? Math.max(...nums) : agg === "min" ? Math.min(...nums) : agg === "sum" ? nums.reduce((a, b) => a + b, 0) : nums[0]);
      }
    }
    const numeric = typeof value === "number";
    const warn = numeric && ((d.warnAbove !== undefined && value > d.warnAbove) || (d.warnBelow !== undefined && value < d.warnBelow));
    out.push({
      oid: d.oid, label: d.label, kind: d.kind, unit: d.unit || "", value,
      state: value === null ? "unknown" : warn ? "warn" : "ok",
      ...(d.warnAbove !== undefined ? { warnAbove: d.warnAbove } : {}),
      ...(d.warnBelow !== undefined ? { warnBelow: d.warnBelow } : {}),
      ...(error ? { error } : {}),
    });
  }
  if (older) return { oids: out, counters: prevCounters, countersAt: prevAt.toISOString() };
  return { oids: out, counters, countersAt: now.toISOString() };
}

// --- Urteil für den Check snmp_oid_threshold ---------------------------------------------------------

const fmt = (o) => `${o.label}: ${o.value}${o.unit ? ` ${o.unit}` : ""}`;
function evaluate(check, data) {
  const d = data || {};
  if (d.oidsMissing) return { failed: false, value: "nicht gemeldet (ab Agent 2.9)" };
  if (!Array.isArray(d.oids)) return { failed: false, value: "kein OID-Profil" };
  const label = String((check.params || {}).label || "").trim().toLowerCase();
  const list = label ? d.oids.filter((o) => String(o.label).toLowerCase() === label) : d.oids;
  if (label && !list.length) return { failed: false, value: "Wert nicht im Profil" };
  const bad = list.filter((o) => o.state === "warn");
  if (bad.length) {
    return { failed: true, value: bad.map((o) => `${fmt(o)} (${o.warnAbove !== undefined && o.value > o.warnAbove ? `über ${o.warnAbove}` : `unter ${o.warnBelow}`})`).join("; ").slice(0, 300) };
  }
  const known = list.filter((o) => o.state === "ok").length;
  // Nichts gemessen (nur Fehler/leer): unbekannt statt grün (Review Nr. 8).
  if (!known) return { failed: false, unknown: true, value: "unbekannt: keine Werte" };
  return { failed: false, value: `${known} ${known === 1 ? "Wert" : "Werte"} in Ordnung` };
}

module.exports = {
  PROFILE_KINDS, KINDS, AGGS, LIMITS, MIN_AGENT, BUILTIN_PROFILES,
  oidValid, validateProfile, hostAllowed, hostProblem, watchOids, agentSupportsOids, ingestOids, evaluate,
};
