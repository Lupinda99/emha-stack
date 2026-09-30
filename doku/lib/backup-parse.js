"use strict";
// Parser für das Bibliotheksskript backup-monitor (data/script-library/backup-monitor.ps1,
// Backup-Überwachung Welle 2, 2026-09-30). Rein, ohne Datenbank.
//
// Das Skript schreibt je Sicherungsjob eine Zeile „EMHA-BACKUP {json}" (Kopf „hdr", Jobs „job",
// Schluss „end", Skriptfehler „err"). Eine Zeile je Job statt eines großen JSON-Blocks: der Agent
// kürzt die Ausgabe auf 16 KB, und die Schwärzung (command-state.redactOutput) kann einzelne Werte
// ersetzen — dann fällt höchstens EIN Job weg, nicht das ganze Ergebnis. Fehlt die Schlusszeile,
// ist das Ergebnis unvollständig (complete: false): Jobs, die darin fehlen, gelten dann NICHT als
// gelöscht.
//
// Robust gegen das, was Windows in der Praxis liefert:
//   - Ergebnisse als Veeam-Enum (Success/Warning/Failed/None, auch 0/1/2/-1), deutsch/englisch
//     (Erfolgreich, Warnung, Fehlgeschlagen …), als Ereignisstufe (1/2 Fehler, 3 Warnung, 4 Info)
//     oder als HRESULT der Windows-Server-Sicherung (0 = erfolgreich);
//   - Zeiten als Unix-Sekunden/-Millisekunden, ISO 8601, „/Date(…)/" (ConvertTo-Json unter
//     PowerShell 5.1), deutsch „30.09.2026 22:00[:00]" und englisch „9/30/2026 10:00:00 PM" — ohne
//     Zeitzone in Ortszeit Europe/Berlin, auch über die Zeitumstellung (doppelte Stunde im Herbst:
//     die erste, fehlende Stunde im Frühjahr: eine Stunde später);
//   - Größen als Zahl oder „12,5 GB";
//   - fehlende Module/Cmdlets („… is not recognized as the name of a cmdlet", „… wird nicht als
//     Name eines Cmdlet … erkannt") → Produkte „nicht installiert", kein Fehler.
// Wirft nie; im schlimmsten Fall { ok: false, error }.

const MARKER = "EMHA-BACKUP ";
const TZ = "Europe/Berlin";
const PRODUCTS = {
  veeam_br: "Veeam Backup & Replication",
  veeam_agent: "Veeam Agent for Windows",
  wsb: "Windows-Server-Sicherung",
};
const PRODUCT_STATES = ["ok", "not_installed", "not_configured", "error", "unknown"];
const MAX_JOBS = 60;
const MAX_RUNS = 60;
// Frühestens 2000, höchstens gut ein Jahr in der Zukunft (nächster Lauf) — alles andere ist Unsinn
// (Veeam meldet für „läuft noch" gern 01.01.1900).
const MIN_MS = Date.UTC(2000, 0, 1);
const MAX_FUTURE_MS = 400 * 86400000;

// Fehlerwörter der Windows-Server-Sicherung (Ereignisse mit Stufe Info, die trotzdem Fehlschlag heißen).
const WSB_FAIL_IDS = new Set([5, 9, 17, 19, 20, 49, 50, 517, 521, 546, 561]);
const WSB_OK_IDS = new Set([4, 14]);

function text(v, max) {
  if (v === null || v === undefined) return "";
  return String(v).replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

// --- Zeiten ----------------------------------------------------------------------------------------

const offsetFormatters = new Map();
function formatterFor(tz) {
  if (!offsetFormatters.has(tz)) {
    offsetFormatters.set(tz, new Intl.DateTimeFormat("en-US", {
      timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
    }));
  }
  return offsetFormatters.get(tz);
}

// Abstand der Ortszeit zu UTC in Millisekunden zum Zeitpunkt ms (Sommerzeit Berlin: +7 200 000).
function offsetAt(ms, tz = TZ) {
  const p = {};
  for (const part of formatterFor(tz).formatToParts(new Date(ms))) p[part.type] = part.value;
  const wall = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour) % 24, Number(p.minute), Number(p.second));
  return wall - Math.floor(ms / 1000) * 1000;
}

// Wanduhrzeit in tz → UTC-Millisekunden. Doppelte Stunde (Herbst): die erste (Sommerzeit).
// Fehlende Stunde (Frühjahr): so, wie die Uhr sie gezeigt hätte — eine Stunde später.
function zonedToUtc(y, mo, d, h = 0, mi = 0, s = 0, tz = TZ) {
  if (![y, mo, d, h, mi, s].every(Number.isFinite)) return null;
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h < 0 || h > 23 || mi < 0 || mi > 59 || s < 0 || s > 59) return null;
  const wall = Date.UTC(y, mo - 1, d, h, mi, s);
  const check = new Date(wall);
  if (check.getUTCDate() !== d || check.getUTCMonth() !== mo - 1) return null; // 31.02.
  const offsets = [...new Set([offsetAt(wall - 3 * 3600000, tz), offsetAt(wall + 3 * 3600000, tz)])];
  const valid = offsets.map((o) => wall - o).filter((t) => offsetAt(t, tz) === wall - t).sort((a, b) => a - b);
  if (valid.length) return valid[0];
  return wall - offsetAt(wall - 3 * 3600000, tz);
}

function plausible(ms, now) {
  return Number.isFinite(ms) && ms >= MIN_MS && ms <= now + MAX_FUTURE_MS ? new Date(ms) : null;
}

// Zeitpunkt aus allem, was die Skripte und ConvertTo-Json liefern. null, wenn unbrauchbar.
function parseWhen(v, { now = Date.now() } = {}) {
  if (v === null || v === undefined || v === "" || typeof v === "boolean") return null;
  if (v instanceof Date) return plausible(v.getTime(), now);
  if (typeof v === "number") return plausible(v > 1e11 ? v : v * 1000, now);
  const s = String(v).trim();
  let m;
  if (/^\d{9,13}$/.test(s)) return parseWhen(Number(s), { now });
  if ((m = /^\\?\/Date\((-?\d+)([+-]\d{4})?\)\\?\/$/.exec(s))) return plausible(Number(m[1]), now);
  if ((m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/i.exec(s))) {
    if (m[7]) return plausible(Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4].padStart(2, "0")}:${m[5]}:${m[6] || "00"}${m[7].toUpperCase() === "Z" ? "Z" : m[7].length === 5 ? `${m[7].slice(0, 3)}:${m[7].slice(3)}` : m[7]}`), now);
    return plausible(zonedToUtc(+m[1], +m[2], +m[3], +m[4], +m[5], +(m[6] || 0)), now);
  }
  if ((m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s))) return plausible(zonedToUtc(+m[1], +m[2], +m[3]), now);
  // Deutsch: 30.09.2026 22:00[:00] (auch „30.09.2026, 22:00")
  if ((m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})(?:[ ,T]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?(?:\s*Uhr)?$/i.exec(s))) {
    return plausible(zonedToUtc(+m[3], +m[2], +m[1], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)), now);
  }
  // Englisch (USA): 9/30/2026 10:00:00 PM bzw. 9/30/2026 22:00
  if ((m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?)?$/i.exec(s))) {
    let h = +(m[4] || 0);
    if (m[7]) {
      if (h < 1 || h > 12) return null;
      h = (h % 12) + (m[7].toUpperCase() === "PM" ? 12 : 0);
    }
    return plausible(zonedToUtc(+m[3], +m[1], +m[2], h, +(m[5] || 0), +(m[6] || 0)), now);
  }
  return null;
}

// --- Ergebnisse -----------------------------------------------------------------------------------

const RESULT_WORDS = [
  [/^(success|succeeded|successful|erfolgreich|erfolg|ok|completed|abgeschlossen|s)$/, "success"],
  [/^(warning|warnung|warn|w|completed with warnings?|mit warnung(en)?)$/, "warning"],
  [/^(failed|failure|fail|error|fehler|fehlgeschlagen|f|abgebrochen|canceled|cancelled|stopped with error)$/, "failed"],
  [/^(none|keine?|running|working|läuft|laeuft|in progress|wird ausgeführt|starting|postprocessing|idle)$/, "running"],
];

// Ergebnis eines Laufs: success | warning | failed | running | null (nicht erkennbar).
function normResult(value, { level = null, hr = null, eventId = null, message = "", state = "" } = {}) {
  if (typeof value === "number" && Number.isFinite(value)) {
    if (value === 0) return "success";
    if (value === 1) return "warning";
    if (value === 2) return "failed";
    if (value === -1) return "running";
  }
  const s = text(value, 60).toLowerCase();
  if (/^-?\d+$/.test(s)) return normResult(Number(s), { level, hr, eventId, message, state });
  if (s) {
    for (const [re, r] of RESULT_WORDS) if (re.test(s)) {
      // Veeam: Result „None" mit State „Stopped" = abgebrochen ohne Ergebnis.
      if (r === "running" && /^stopped$/i.test(String(state || ""))) return "failed";
      return r;
    }
  }
  if (hr !== null && hr !== undefined && hr !== "" && Number.isFinite(Number(hr))) return Number(hr) === 0 ? "success" : "failed";
  const msg = text(message, 400).toLowerCase();
  if (eventId !== null && eventId !== undefined) {
    const id = Number(eventId);
    if (WSB_FAIL_IDS.has(id)) return "failed";
    if (WSB_OK_IDS.has(id) && !(Number(level) >= 1 && Number(level) <= 3)) return "success";
  }
  if (level !== null && level !== undefined && level !== "") {
    const l = Number(level);
    if (l === 1 || l === 2) return "failed";
    if (l === 3) return "warning";
    // Stufe 4 (Information) oder 0 (LogAlways): im Text nachsehen, sonst erfolgreich.
    if (l === 4 || l === 0) return messageResult(msg) || "success";
  }
  return messageResult(msg);
}

function messageResult(msg) {
  if (!msg) return null;
  let m;
  if ((m = /finished with (success|warning|failed|error)/.exec(msg))) return m[1] === "success" ? "success" : m[1] === "warning" ? "warning" : "failed";
  if ((m = /(?:beendet|abgeschlossen) mit (erfolg|warnung|fehler)/.exec(msg))) return m[1] === "erfolg" ? "success" : m[1] === "warnung" ? "warning" : "failed";
  if (/fehlgeschlagen|failed|fehler|error/.test(msg)) return "failed";
  if (/warnung|warning/.test(msg)) return "warning";
  if (/erfolgreich|successfully|success/.test(msg)) return "success";
  return null;
}

// --- Größen ---------------------------------------------------------------------------------------

const UNITS = { b: 1, byte: 1, bytes: 1, kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3, tb: 1024 ** 4 };
function parseSize(v) {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "number") return Number.isFinite(v) && v >= 0 ? Math.round(v) : null;
  const s = String(v).trim();
  if (/^\d+$/.test(s)) return Number(s);
  const m = /^([\d.,]+)\s*(b|bytes?|kb|mb|gb|tb)$/i.exec(s);
  if (!m) return null;
  let num = m[1];
  // „1.234,5" (deutsch) bzw. „1,234.5" (englisch) bzw. „12,5"
  if (num.includes(",") && num.includes(".")) num = num.lastIndexOf(",") > num.lastIndexOf(".") ? num.replace(/\./g, "").replace(",", ".") : num.replace(/,/g, "");
  else if (num.includes(",")) num = num.replace(",", ".");
  const n = Number(num);
  return Number.isFinite(n) ? Math.round(n * UNITS[m[2].toLowerCase()]) : null;
}

// --- Zeilen ---------------------------------------------------------------------------------------

function normProductState(v) {
  const s = text(v, 40).toLowerCase();
  if (PRODUCT_STATES.includes(s)) return s;
  if (/nicht installiert|not installed|missing|fehlt/.test(s)) return "not_installed";
  if (/nicht eingerichtet|not configured|kein plan/.test(s)) return "not_configured";
  if (/fehler|error/.test(s)) return "error";
  if (/^(ok|installiert|installed|vorhanden)$/.test(s)) return "ok";
  return "unknown";
}

function normRun(r, product, now) {
  if (!r || typeof r !== "object") return null;
  // Kurzform als Liste [Start, Ende, Ergebnis, Größe] ist auch erlaubt.
  const o = Array.isArray(r) ? { s: r[0], e: r[1], r: r[2], b: r[3] } : r;
  const ended = parseWhen(o.e ?? o.end ?? o.EndTime, { now });
  const started = parseWhen(o.s ?? o.start ?? o.StartTime ?? o.CreationTime, { now }) || ended;
  if (!started) return null;
  let result = normResult(o.r ?? o.result ?? o.Result, { level: o.l ?? null, hr: o.hr ?? null, eventId: o.id ?? null, message: o.m || "", state: o.st || "" });
  const state = String(o.st || "").toLowerCase();
  if (/^(working|starting|postprocessing|läuft)$/.test(state)) result = "running";
  if (!result) return null;
  // Ein „laufender" Lauf mit Ende ist abgebrochen worden; ohne Ende und älter als zwei Tage auch.
  if (result === "running" && (ended || now - started.getTime() > 2 * 86400000)) result = "failed";
  const endMs = ended ? ended.getTime() : null;
  const duration = endMs !== null && endMs >= started.getTime() ? Math.round((endMs - started.getTime()) / 1000) : null;
  return {
    startedAt: started, endedAt: result === "running" ? null : ended, result,
    durationSeconds: duration !== null && duration <= 30 * 86400 ? duration : null,
    sizeBytes: parseSize(o.b ?? o.size ?? null),
    message: text(o.m ?? o.msg ?? "", 300),
    product,
  };
}

function normJob(j, now) {
  const product = text(j.p ?? j.product, 20);
  if (!Object.prototype.hasOwnProperty.call(PRODUCTS, product)) return null;
  const name = text(j.n ?? j.name, 160) || PRODUCTS[product];
  const runsIn = Array.isArray(j.runs) ? j.runs : j.runs && typeof j.runs === "object" ? [j.runs] : [];
  const seen = new Map();
  for (const r of runsIn.slice(0, 200)) {
    const run = normRun(r, product, now);
    if (!run) continue;
    const k = run.startedAt.getTime();
    // Derselbe Start zweimal (Ereignis doppelt gelesen): der fertige gewinnt über „läuft".
    if (!seen.has(k) || seen.get(k).result === "running") seen.set(k, run);
  }
  const runs = [...seen.values()].sort((a, b) => b.startedAt - a.startedAt).slice(0, MAX_RUNS);
  // Windows-Server-Sicherung ohne Jobliste: der letzte Lauf aus Get-WBSummary.
  const lastRun = parseWhen(j.lr, { now });
  if (!runs.length && lastRun) {
    const r = normResult(null, { hr: j.hr });
    if (r) runs.push({ startedAt: lastRun, endedAt: lastRun, result: r, durationSeconds: null, sizeBytes: null, message: "", product });
  }
  const nextRaw = text(j.nxr ?? "", 60);
  const next = parseWhen(j.nx, { now }) || parseWhen(nextRaw, { now });
  return {
    product, name, key: `${product}:${name.toLowerCase()}`.slice(0, 200),
    type: text(j.t ?? j.type, 60), target: text(j.tg ?? j.target, 160),
    scheduleEnabled: typeof j.en === "boolean" ? j.en : null,
    nextRunAt: next,
    // „<not scheduled>", „After job: …" — als Hinweis behalten, wenn kein Zeitpunkt daraus wird.
    nextRunNote: next ? "" : nextRaw.replace(/[<>]/g, ""),
    lastSuccessAt: parseWhen(j.ls, { now }),
    runs,
  };
}

// Ein fehlendes Modul/Cmdlet in der Rohausgabe (ältere Skriptfassung, PowerShell ohne Modul).
const MODULE_MISSING = [
  /is not recognized as the name of a cmdlet/i,
  /nicht als Name eines Cmdlet/i,
  /module .* (?:was not loaded|could not be loaded|not found)/i,
  /modul .* (?:wurde nicht geladen|konnte nicht geladen werden|nicht gefunden)/i,
  /no snap-?ins have been registered/i,
  /es wurden keine snap-?ins/i,
];

function emptyProducts(state = "unknown", detail = "") {
  return Object.fromEntries(Object.keys(PRODUCTS).map((k) => [k, { state, detail }]));
}

// text: Ausgabe des RUN_SCRIPT. Ergebnis:
//   { ok: true, complete, host, products: {veeam_br: {state, detail}, …}, jobs: [...], skipped }
//   { ok: false, error }
function parseOutput(textIn, { now = Date.now() } = {}) {
  const nowMs = now instanceof Date ? now.getTime() : Number(now);
  const raw = typeof textIn === "string" ? textIn : textIn === null || textIn === undefined ? "" : String(textIn);
  let hdr = null, end = null, err = null, skipped = 0, jobLines = 0;
  const jobs = new Map();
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
    else if (k === "job") {
      if (jobs.size >= MAX_JOBS) { skipped++; continue; }
      const j = normJob(obj, nowMs);
      if (!j) { skipped++; continue; }
      jobLines++;
      // Zwei Jobs gleichen Namens (Ereignisse ohne Namen): Läufe zusammenlegen.
      if (jobs.has(j.key)) {
        const prev = jobs.get(j.key);
        const merged = new Map(prev.runs.map((r) => [r.startedAt.getTime(), r]));
        for (const r of j.runs) if (!merged.has(r.startedAt.getTime())) merged.set(r.startedAt.getTime(), r);
        prev.runs = [...merged.values()].sort((a, b) => b.startedAt - a.startedAt).slice(0, MAX_RUNS);
      } else jobs.set(j.key, j);
    } else skipped++;
  }

  if (!hdr && !jobs.size) {
    if (err) return { ok: false, error: `Skriptfehler: ${text(err.m, 300) || "ohne Meldung"}` };
    if (MODULE_MISSING.some((re) => re.test(raw))) {
      return { ok: true, complete: true, host: "", products: emptyProducts("not_installed", "PowerShell-Modul bzw. Cmdlet fehlt"), jobs: [], skipped };
    }
    const first = text(raw.split(/\r?\n/).find((l) => l.trim()) || "", 160);
    return { ok: false, error: raw.trim() ? `Kein auswertbares Ergebnis${first ? `: ${first}` : ""}` : "Leere Ausgabe — das Skript hat nichts gemeldet." };
  }

  const products = emptyProducts();
  const src = hdr && hdr.products && typeof hdr.products === "object" ? hdr.products : {};
  for (const key of Object.keys(PRODUCTS)) {
    const p = src[key];
    if (p && typeof p === "object") products[key] = { state: normProductState(p.state), detail: text(p.detail, 300) };
    else if (typeof p === "string") products[key] = { state: normProductState(p), detail: "" };
  }
  // Jobs eines Produkts, das im Kopf fehlt, belegen: es ist da.
  for (const j of jobs.values()) if (products[j.product].state === "unknown") products[j.product].state = "ok";
  const list = [...jobs.values()];
  // Vollständig nur mit Kopf, Schluss und genau so vielen Jobzeilen, wie der Schluss ansagt.
  const complete = Boolean(hdr && end && !err && Number(end.jobs) === jobLines);
  return { ok: true, complete, host: text(hdr && hdr.host, 80), products, jobs: list, skipped, error: err ? text(err.m, 300) : "" };
}

module.exports = {
  MARKER, TZ, PRODUCTS, PRODUCT_STATES,
  parseOutput, parseWhen, normResult, parseSize, zonedToUtc, offsetAt, normProductState,
};
