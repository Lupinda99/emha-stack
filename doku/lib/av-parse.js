"use strict";
// Parser für das Bibliotheksskript av-monitor (data/script-library/av-monitor.ps1, Virenschutz-
// Überwachung, Welle 4 2026-09-30). Rein, ohne Datenbank. Vorbild: lib/backup-parse.js.
//
// Das Skript schreibt Zeilen „EMHA-AV {json}": Kopf „hdr", je Sicherheitscenter-Produkt „prod",
// Firewall „fw", Defender „def", je Drittprodukt „tp", je Erkennung „thr", Schluss „end",
// Skriptfehler „err". Eine Zeile je Eintrag: der Agent kürzt die Ausgabe auf 16 KB, die Schwärzung
// kann einzelne Werte ersetzen — dann fällt höchstens eine Zeile weg. Fehlt die Schlusszeile oder
// stimmen die Zahlen nicht, ist das Ergebnis unvollständig (complete: false).
//
// Robust gegen das, was Windows liefert: Wahrheitswerte als true/"True"/"Wahr"/1, Zeiten über
// backup-parse.parseWhen (Unix, ISO, „/Date()/", deutsch, englisch), Dienststatus „Running"/„Wird
// ausgeführt"/4, Erkennungsstatus als Zahl (ThreatStatusID) oder Wort (deutsch/englisch), fehlende
// Cmdlets („… is not recognized …", „… nicht als Name eines Cmdlet …"). Wirft nie.
const { parseWhen } = require("./backup-parse");

const MARKER = "EMHA-AV ";

// Bekannte Produkte: Schlüssel → Anzeigename und Muster für den Namen aus dem Sicherheitscenter.
const VENDORS = {
  defender:    { label: "Microsoft Defender", re: /(windows|microsoft)\s*defender|defender antivirus|windows[- ]?sicherheit|windows security/i },
  sophos:      { label: "Sophos", re: /sophos/i },
  eset:        { label: "ESET", re: /\beset\b|nod32/i },
  bitdefender: { label: "Bitdefender", re: /bitdefender/i },
  kaspersky:   { label: "Kaspersky", re: /kaspersky/i },
  trend:       { label: "Trend Micro", re: /trend\s*micro|apex one|officescan|worry-?free|deep security/i },
  sentinelone: { label: "SentinelOne", re: /sentinel\s*(one|agent)/i },
  crowdstrike: { label: "CrowdStrike Falcon", re: /crowdstrike|falcon/i },
  webroot:     { label: "Webroot", re: /webroot/i },
  gdata:       { label: "G DATA", re: /g\s*data/i },
  avast:       { label: "Avast/AVG", re: /\bavast\b|\bavg\b/i },
};
const MAX_PRODUCTS = 20;
const MAX_THREATS = 60;

function text(v, max) {
  if (v === null || v === undefined) return "";
  return String(v).replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

// true | false | null — deutsch, englisch, Zahl.
function bool(v) {
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return v === 0 ? false : v === 1 ? true : null;
  const s = text(v, 20).toLowerCase();
  if (/^(true|wahr|ja|yes|1|an|on|enabled|aktiviert)$/.test(s)) return true;
  if (/^(false|falsch|nein|no|0|aus|off|disabled|deaktiviert)$/.test(s)) return false;
  return null;
}

function int(v) {
  if (v === null || v === undefined || v === "" || typeof v === "boolean") return null;
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : null;
}

function vendorOf(name) {
  const s = String(name || "");
  for (const [key, v] of Object.entries(VENDORS)) if (v.re.test(s)) return key;
  return null;
}

// --- productState (WSC_SECURITY_PRODUCT_STATE) ------------------------------------------------
//
// 24 Bit, hexadezimal gelesen: 0xTTSSGG. Maßgeblich sind zwei Masken aus iwscapi.h:
//   Zustand   0xF000: 0x0000 aus, 0x1000 an, 0x2000 pausiert (snoozed), 0x3000 abgelaufen
//   Signatur  0x00F0: 0x00 aktuell, 0x10 veraltet
//   Hersteller 0x0F00: 0x100 = Microsoft (Windows), 0 = Drittanbieter
// Echte Werte: 397568 (0x061100) Defender an, aktuell · 393472 (0x060100) Defender aus ·
// 266240 (0x041000) Drittprodukt an, aktuell · 397584 (0x061110) Defender an, veraltet ·
// 262144 (0x040000) Drittprodukt aus · 270352 (0x042010) Drittprodukt pausiert, veraltet.
const PS_STATES = { 0x0000: "off", 0x1000: "on", 0x2000: "snoozed", 0x3000: "expired" };
function decodeProductState(v) {
  const n = int(v);
  if (n === null || n < 0 || n > 0xffffff) return { valid: false, state: "unknown", enabled: null, upToDate: null, microsoft: null, hex: "" };
  const state = PS_STATES[n & 0xf000] || "unknown";
  const sig = n & 0x00f0;
  return {
    valid: true,
    state,
    // „an" und „pausiert" = Produkt ist der aktive Virenschutz (pausiert: Echtzeitschutz ruht).
    enabled: state === "on" || state === "snoozed" ? true : state === "unknown" ? null : false,
    upToDate: sig === 0x00 ? true : sig === 0x10 ? false : null,
    microsoft: (n & 0x0f00) === 0x0100,
    hex: `0x${n.toString(16).padStart(6, "0")}`,
  };
}

// --- Erkennungen ---------------------------------------------------------------------------------
//
// ThreatStatusID (MSFT_MpThreatDetection): 0 unbekannt, 1 erkannt, 2 bereinigt, 3 Quarantäne,
// 4 entfernt, 5 zugelassen, 6 blockiert, 102 Quarantäne fehlgeschlagen, 103 Entfernen
// fehlgeschlagen, 104 Zulassen fehlgeschlagen, 105 aufgegeben, 107 Blockieren fehlgeschlagen.
const THREAT_STATUS_BY_ID = {
  0: "unknown", 1: "active", 2: "removed", 3: "quarantined", 4: "removed", 5: "allowed", 6: "blocked",
  102: "failed", 103: "failed", 104: "failed", 105: "failed", 107: "failed",
};
const THREAT_WORDS = [
  [/quarant/i, "quarantined"],
  [/fehlgeschlagen|failed|abandon|aufgegeben/i, "failed"],
  [/entfernt|removed|bereinigt|cleaned|gelöscht|deleted/i, "removed"],
  [/blockiert|blocked/i, "blocked"],
  [/zugelassen|allowed/i, "allowed"],
  [/aktiv|active|erkannt|detected/i, "active"],
];
// CleaningActionID: 1 bereinigen, 2 Quarantäne, 3 entfernen, 6 zulassen, 10 blockieren.
const ACTION_STATUS = { 1: "removed", 2: "quarantined", 3: "removed", 6: "allowed", 10: "blocked" };
function threatStatus({ statusId = null, text: word = "", actionSuccess = null, cleaningAction = null } = {}) {
  const id = int(statusId);
  if (id !== null && Object.prototype.hasOwnProperty.call(THREAT_STATUS_BY_ID, id) && id !== 0) return THREAT_STATUS_BY_ID[id];
  const w = typeof statusId === "string" && id === null ? statusId : word;
  if (w) for (const [re, st] of THREAT_WORDS) if (re.test(String(w))) return st;
  const ok = bool(actionSuccess);
  const act = int(cleaningAction);
  if (ok === true && act !== null && ACTION_STATUS[act]) return ACTION_STATUS[act];
  if (ok === false && act !== null && act !== 9) return "failed";
  return "unknown";
}

// Pfad gekürzt: Präfix („file:_", „containerfile:_", „process:_pid:…") weg, Laufwerk + „…" + die
// letzten zwei Teile. So bleibt erkennbar, WO etwas lag, ohne den Benutzerordner auszuschreiben.
function shortenPath(p, max = 120) {
  let s = text(p, 400);
  if (!s) return "";
  s = s.replace(/^(?:containerfile|file|behavior|regkey|process|amsi|webfile|startup|service):_?/i, "").replace(/^pid:\d+,?\s*processstart:\d+,?\s*/i, "");
  const parts = s.split(/[\\/]+/).filter(Boolean);
  let out = s;
  if (parts.length > 3) {
    const head = /^[a-z]:$/i.test(parts[0]) ? parts[0] : parts[0].startsWith("HK") ? parts[0] : "";
    out = `${head ? `${head}\\` : ""}…\\${parts.slice(-2).join("\\")}`;
  }
  if (out.length > max) out = `…${out.slice(out.length - max + 1)}`;
  return out;
}

// --- Zeilen --------------------------------------------------------------------------------------

function normDefender(o, now) {
  if (!o || typeof o !== "object") return { present: false, error: "", mode: "", service: null, antivirus: null, rtp: null, tamper: null,
    sigAgeDays: null, sigUpdatedAt: null, sigVersion: "", engineVersion: "", productVersion: "", quickScanAt: null, fullScanAt: null, serviceState: "", threatError: "" };
  const err = text(o.err, 200);
  const svcState = text(o.svcState, 40);
  return {
    present: bool(o.present) === true,
    error: err,
    mode: text(o.mode, 40),
    service: bool(o.svc),
    antivirus: bool(o.av),
    rtp: bool(o.rtp),
    tamper: bool(o.tp),
    sigAgeDays: (() => { const n = int(o.sigAge); return n !== null && n >= 0 && n < 36500 ? n : null; })(),
    sigUpdatedAt: parseWhen(o.sigAt, { now }),
    sigVersion: text(o.sigVer, 40),
    engineVersion: text(o.engVer, 40),
    productVersion: text(o.prodVer, 40),
    quickScanAt: parseWhen(o.qs, { now }),
    fullScanAt: parseWhen(o.fs, { now }),
    serviceState: /^(running|wird ausgeführt|4)$/i.test(svcState) ? "running" : svcState ? "stopped" : "",
    threatError: text(o.thrErr, 160),
  };
}

function normThreat(o, now) {
  const detectedAt = parseWhen(o.t ?? o.detectedAt, { now });
  if (!detectedAt) return null;
  const id = text(o.id, 80).replace(/[{}]/g, "").toLowerCase();
  const tid = int(o.tid);
  const key = (id || `${tid ?? "x"}:${detectedAt.getTime()}`).slice(0, 100);
  const sev = int(o.sev);
  return {
    key,
    threatId: tid,
    name: text(o.n, 120) || (tid !== null ? `Bedrohung ${tid}` : "Unbekannte Bedrohung"),
    // SeverityID: 1 niedrig, 2 mittel, 4 hoch, 5 schwerwiegend.
    severity: sev === 5 ? "schwerwiegend" : sev === 4 ? "hoch" : sev === 2 ? "mittel" : sev === 1 ? "niedrig" : "",
    path: shortenPath(o.p),
    resources: int(o.nres),
    status: threatStatus({ statusId: o.st, text: o.stText, actionSuccess: o.ok, cleaningAction: o.act }),
    detectedAt,
    remediatedAt: parseWhen(o.rt, { now }),
  };
}

function normThirdParty(o) {
  const key = text(o.key, 20).toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(VENDORS, key) || key === "defender") return null;
  const run = bool(o.run);
  return {
    key, label: VENDORS[key].label, installed: bool(o.inst) !== false,
    running: run, service: text(o.svc, 80), version: text(o.ver, 40), name: text(o.n, 120),
  };
}

const MODULE_MISSING = [
  /is not recognized as the name of a cmdlet/i,
  /nicht als Name eines Cmdlet/i,
];

// text: Ausgabe des RUN_SCRIPT. Ergebnis:
//   { ok: true, complete, host, os: { name, productType, server }, securityCenter: { state, detail },
//     scProducts: [{ name, vendor, productState, decoded }], firewall: { profiles, products, error },
//     defender: {...}, thirdParty: [...], threats: [...], threatTotal, partial: [...], skipped, error }
//   { ok: false, error }
function parseOutput(textIn, { now = Date.now() } = {}) {
  const nowMs = now instanceof Date ? now.getTime() : Number(now);
  const raw = typeof textIn === "string" ? textIn : textIn === null || textIn === undefined ? "" : String(textIn);
  let hdr = null, end = null, err = null, fw = null, def = null, skipped = 0;
  const prods = [], tps = [], thr = [];
  for (const line of raw.split(/\r?\n/)) {
    const idx = line.indexOf(MARKER);
    if (idx < 0) continue;
    let obj;
    try { obj = JSON.parse(line.slice(idx + MARKER.length).trim()); } catch { skipped++; continue; }
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) { skipped++; continue; }
    const k = String(obj.k || "");
    if (k === "hdr") hdr = obj;
    else if (k === "end") end = obj;
    else if (k === "err") err = obj;
    else if (k === "fw") fw = obj;
    else if (k === "def") def = obj;
    else if (k === "prod") { if (prods.length < MAX_PRODUCTS) prods.push(obj); else skipped++; }
    else if (k === "tp") { if (tps.length < MAX_PRODUCTS) tps.push(obj); else skipped++; }
    else if (k === "thr") { if (thr.length < MAX_THREATS) thr.push(obj); else skipped++; }
    else skipped++;
  }

  if (!hdr && !def && !prods.length && !tps.length) {
    if (err) return { ok: false, error: `Skriptfehler: ${text(err.m, 300) || "ohne Meldung"}` };
    const first = text(raw.split(/\r?\n/).find((l) => l.trim()) || "", 160);
    if (MODULE_MISSING.some((re) => re.test(raw))) return { ok: false, error: `Befehl auf dem Gerät nicht vorhanden${first ? `: ${first}` : ""}` };
    return { ok: false, error: raw.trim() ? `Kein auswertbares Ergebnis${first ? `: ${first}` : ""}` : "Leere Ausgabe — das Skript hat nichts gemeldet." };
  }

  const pt = int(hdr && hdr.pt);
  const scIn = hdr && hdr.sc && typeof hdr.sc === "object" ? hdr.sc : {};
  const scState = ["ok", "not_available", "error"].includes(String(scIn.state)) ? String(scIn.state) : "unknown";
  const server = pt === 2 || pt === 3 || (pt === null && scState === "not_available");

  const scProducts = [];
  const seen = new Set();
  for (const p of prods) {
    const name = text(p.n, 120);
    if (!name) { skipped++; continue; }
    const k = `${name.toLowerCase()}|${p.ps}`;
    if (seen.has(k)) continue;
    seen.add(k);
    scProducts.push({ name, vendor: vendorOf(name), productState: int(p.ps), decoded: decodeProductState(p.ps), exe: text(p.exe, 160) });
  }

  const thirdParty = [];
  for (const o of tps) {
    const t = normThirdParty(o);
    if (!t) { skipped++; continue; }
    if (!thirdParty.some((x) => x.key === t.key)) thirdParty.push(t);
  }

  const threats = [];
  const tkeys = new Set();
  for (const o of thr) {
    const t = normThreat(o, nowMs);
    if (!t) { skipped++; continue; }
    if (tkeys.has(t.key)) continue;
    tkeys.add(t.key);
    threats.push(t);
  }
  threats.sort((a, b) => b.detectedAt - a.detectedAt);

  const profiles = {};
  if (fw && fw.profiles && typeof fw.profiles === "object") {
    for (const [name, v] of Object.entries(fw.profiles).slice(0, 5)) profiles[text(name, 20)] = bool(v);
  }
  const firewall = {
    profiles,
    products: (Array.isArray(fw && fw.prods) ? fw.prods : fw && fw.prods && typeof fw.prods === "object" ? [fw.prods] : [])
      .slice(0, 5).map((p) => ({ name: text(p && p.n, 120), decoded: decodeProductState(p && p.ps) })).filter((p) => p.name),
    error: text(fw && fw.err, 160),
  };

  const defender = normDefender(def, nowMs);
  const complete = Boolean(hdr && end && !err
    && Number(end.prods) === prods.length && Number(end.tps) === tps.length && Number(end.thr) === thr.length && def);
  return {
    ok: true, complete,
    host: text(hdr && hdr.host, 80),
    os: { name: text(hdr && hdr.os, 120), productType: pt, server },
    securityCenter: { state: scState, detail: text(scIn.detail, 200) },
    scProducts, firewall, defender, thirdParty, threats,
    threatTotal: Math.max(threats.length, int(end && end.thrTotal) || 0),
    partial: Array.isArray(hdr && hdr.partial) ? hdr.partial.map((x) => text(x, 80)).filter(Boolean).slice(0, 5) : [],
    skipped, error: err ? text(err.m, 300) : "",
  };
}

module.exports = {
  MARKER, VENDORS, parseOutput, decodeProductState, threatStatus, shortenPath, vendorOf, bool,
};
