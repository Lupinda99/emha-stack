"use strict";
// Virenschutz-Überwachung (Welle 4, 2026-09-30) — die reinen Regeln, ohne Datenbank.
// Datenbankseite: av-engine.js, Routen: av-routes.js, Parser: lib/av-parse.js. Vorbild: backups.js.
//
// Herstellerunabhängig: das Bibliotheksskript av-monitor liest das Windows-Sicherheitscenter
// (Arbeitsplätze), Microsoft Defender und bekannte Drittprodukte über Dienste/Registry (auch auf
// Servern ohne Sicherheitscenter). mergeProducts() macht daraus EINE Produktliste je Gerät,
// evaluate() das Urteil (immer mit Wort und Zeichen, nie nur Farbe):
//   Geschützt ✓ · Signaturen veraltet ! · Echtzeitschutz aus ✕ · Kein Virenschutz ✕ ·
//   Unbekannt – (kein aktueller Stand) · Nicht überwacht – (Richtlinie aus)
// Dazu ein Hinweis (kein Alarm), wenn zwei Virenschutzprogramme gleichzeitig aktiv sind.
// Bedrohungen (Defender-Erkennungen) laufen getrennt: threatsToAlert().
const parse = require("../lib/av-parse");

const DAY = 86400000;
const HOUR = 3600000;

const STATUS = {
  none:     { label: "Kein Virenschutz", kind: "danger", sign: "✕", order: 0 },
  rtp_off:  { label: "Echtzeitschutz aus", kind: "danger", sign: "✕", order: 1 },
  outdated: { label: "Signaturen veraltet", kind: "warn", sign: "!", order: 2 },
  unknown:  { label: "Unbekannt", kind: "info", sign: "–", order: 3 },
  ok:       { label: "Geschützt", kind: "ok", sign: "✓", order: 4 },
  off:      { label: "Nicht überwacht", kind: "info", sign: "–", order: 5 },
};
// Alarm je Zustand (alert_state in rmm_av_agents): none/rtp_off Fehler, outdated Warnung.
const ALERT_OF = { none: "error", rtp_off: "error", outdated: "warning" };
const ALERT_TITLES = { none: "Kein wirksamer Virenschutz", rtp_off: "Echtzeitschutz aus", outdated: "Virensignaturen veraltet" };

const THREAT_STATUS = {
  active:      { label: "aktiv", kind: "danger", sign: "✕", order: 0 },
  failed:      { label: "nicht entfernt", kind: "danger", sign: "✕", order: 1 },
  unknown:     { label: "Status unbekannt", kind: "warn", sign: "!", order: 2 },
  allowed:     { label: "zugelassen", kind: "warn", sign: "!", order: 3 },
  quarantined: { label: "in Quarantäne", kind: "ok", sign: "✓", order: 4 },
  blocked:     { label: "blockiert", kind: "ok", sign: "✓", order: 5 },
  removed:     { label: "entfernt", kind: "ok", sign: "✓", order: 6 },
};
// Eine neue Erkennung alarmiert, wenn sie noch nicht beseitigt ist — oder frisch (72 h). Ältere,
// schon beseitigte Erkennungen aus der ersten Abfrage eines Geräts stehen nur in der Liste.
const THREAT_FRESH_MS = 72 * HOUR;
const THREAT_OPEN = new Set(["active", "failed", "unknown"]);

const PRODUCT_STATE_LABELS = {
  on: "aktiv", off: "ausgeschaltet", snoozed: "pausiert", expired: "abgelaufen", passive: "passiv (anderer Virenschutz führt)",
  running: "Dienst läuft", stopped: "Dienst läuft nicht", unknown: "unbekannt",
};
const SOURCE_LABELS = { sc: "Sicherheitscenter", defender: "Defender", service: "Dienst/Registry" };

// Richtlinienwerte (policies.js, Gruppe „Virenschutz") mit Rückfall auf die Vorgaben.
function settingsFrom(values = {}) {
  const int = (v, d, lo, hi) => (Number.isInteger(Number(v)) && Number(v) >= lo && Number(v) <= hi ? Number(v) : d);
  return {
    mode: values.avMonitor === "off" ? "off" : "on",
    intervalMinutes: int(values.avIntervalMinutes, 240, 60, 1440),
    maxSigAgeDays: int(values.avMaxSignatureAgeDays, 3, 1, 30),
    ticket: values.avTicket !== false,
  };
}

// Ohne neues Ergebnis nach drei Abfrageintervallen (+ 15 min Luft) ist der Stand nicht mehr aktuell.
function staleAfterMs(intervalMinutes) {
  return (3 * Math.max(60, Number(intervalMinutes) || 240) + 15) * 60000;
}

const ms = (d) => (d ? new Date(d).getTime() : null);

// --- Produkte zusammenführen (beim Speichern eines Ergebnisses) ---------------------------------
//
// Quellen: Sicherheitscenter (maßgeblich für „aktiv" und die Signaturen auf Arbeitsplätzen),
// Defender (Modus, Echtzeitschutz, Signaturalter — auch auf Servern), Dienste/Registry (Version,
// „Dienst läuft"; auf Servern die einzige Quelle für Drittprodukte). Ein Drittprodukt, das nur
// über seinen Dienst bekannt ist, zählt als aktiv, solange der Dienst läuft (EDR wie CrowdStrike
// meldet sich nicht immer im Sicherheitscenter); Echtzeitschutz und Signaturen sind dann nicht prüfbar.
function mergeProducts(parsed) {
  const list = [];
  const byKey = new Map();
  const scOk = parsed.securityCenter && parsed.securityCenter.state === "ok";
  for (const p of parsed.scProducts || []) {
    const key = p.vendor || `sc:${p.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 40)}`;
    if (byKey.has(key)) {
      // Zwei Einträge desselben Herstellers (alt/neu): der aktive gewinnt.
      const prev = byKey.get(key);
      if (prev.active || !p.decoded.enabled) continue;
      list.splice(list.indexOf(prev), 1);
    }
    const d = p.decoded;
    const item = {
      key, label: (parse.VENDORS[key] && parse.VENDORS[key].label) || p.name, name: p.name, source: "sc", registered: true,
      active: d.enabled, state: d.state, rtp: d.state === "snoozed" ? false : d.enabled ? true : null, sigCurrent: d.upToDate,
      version: "", service: "", running: null, productState: p.productState,
    };
    list.push(item);
    byKey.set(key, item);
  }
  const def = parsed.defender || {};
  if (def.present || byKey.has("defender")) {
    const passive = /passive|passiv|edr/i.test(def.mode || "");
    const own = def.present && !def.error && def.service !== false && def.antivirus !== false && !passive;
    const sc = byKey.get("defender");
    const active = sc ? sc.active === true && !passive : own;
    const item = sc || { key: "defender", label: parse.VENDORS.defender.label, name: "Microsoft Defender Antivirus", source: "defender", registered: false, productState: null };
    Object.assign(item, {
      active,
      state: passive ? "passive" : active ? "on" : (sc && sc.state === "expired") ? "expired" : "off",
      rtp: active ? (def.rtp === null || def.rtp === undefined ? item.rtp ?? null : def.rtp) : null,
      sigCurrent: sc ? sc.sigCurrent : null,
      version: def.productVersion || "", service: "WinDefend",
      running: def.serviceState ? def.serviceState === "running" : null,
      note: def.error ? String(def.error).slice(0, 200) : "",
    });
    if (!sc) { list.push(item); byKey.set("defender", item); }
  }
  for (const t of parsed.thirdParty || []) {
    const cur = byKey.get(t.key);
    if (cur) {
      Object.assign(cur, { version: t.version || cur.version, service: t.service, running: t.running });
      continue;
    }
    const item = {
      key: t.key, label: t.label, name: t.name || t.label, source: "service", registered: false,
      active: t.running === true, state: t.running ? "running" : "stopped", rtp: null, sigCurrent: null,
      version: t.version, service: t.service, running: t.running, productState: null, serviceOnly: scOk,
    };
    list.push(item);
    byKey.set(t.key, item);
  }
  return list.slice(0, 20);
}

// Signaturalter des Defenders in Tagen, jetzt (sig_updated_at bzw. Alter zum Abfragezeitpunkt).
function defenderSigAgeDays(row, now) {
  const t = now instanceof Date ? now.getTime() : Number(now);
  const at = ms(row.sig_updated_at);
  if (at !== null) return Math.max(0, (t - at) / DAY);
  const d = row.defender || {};
  if (Number.isFinite(Number(d.sigAgeDays)) && d.sigAgeDays !== null && row.last_result_at) {
    return Number(d.sigAgeDays) + Math.max(0, (t - ms(row.last_result_at)) / DAY);
  }
  return null;
}

// Signaturstand eines Produkts: current | outdated | unknown (+ Alter in Tagen, wo bekannt).
function sigState(p, row, { maxDays, now }) {
  if (p.key === "defender") {
    const age = defenderSigAgeDays(row, now);
    if (age !== null) return { state: age > maxDays ? "outdated" : "current", ageDays: age };
  }
  if (p.sigCurrent === true) return { state: "current", ageDays: null };
  if (p.sigCurrent === false) return { state: "outdated", ageDays: null };
  return { state: "unknown", ageDays: null };
}

function daysText(d) {
  if (d === null || d === undefined || !Number.isFinite(d)) return "";
  const n = Math.floor(d);
  return n < 1 ? "heute aktualisiert" : n === 1 ? "1 Tag alt" : `${n} Tage alt`;
}

function sigText(s) {
  if (s.state === "current") return s.ageDays !== null ? `aktuell (${daysText(s.ageDays)})` : "aktuell";
  if (s.state === "outdated") return s.ageDays !== null ? `veraltet (${daysText(s.ageDays)})` : "veraltet";
  return "nicht prüfbar";
}

function verdict(status, reason, extra = {}) {
  const s = STATUS[status];
  return { status, label: s.label, kind: s.kind, sign: s.sign, reason, alert: null, hold: false, hint: "", ...extra };
}

// Urteil über ein Gerät. row: Zeile aus rmm_av_agents (products, defender, sig_updated_at,
// last_result_at). values: effektive Richtlinie.
//   alert: null | { type: none|rtp_off|outdated, severity }
//   hold: true = kein aktueller Stand — einen offenen Alarm weder öffnen noch schließen.
function evaluate(row, { values = {}, now = new Date() } = {}) {
  const s = settingsFrom(values);
  const t = now instanceof Date ? now.getTime() : Number(now);
  const products = Array.isArray(row && row.products) ? row.products : [];
  const active = products.filter((p) => p.active === true);
  const base = { products: products.length, primary: active[0] ? active[0].label : "", sig: { state: "unknown", ageDays: null } };
  if (s.mode === "off") return verdict("off", "Virenschutz-Überwachung in der Richtlinie ausgeschaltet", base);
  const last = ms(row && row.last_result_at);
  if (last === null) return verdict("unknown", "noch kein Ergebnis vom Gerät", { ...base, hold: true });

  let v;
  if (!active.length) {
    const why = [];
    for (const p of products) {
      if (p.state === "off") why.push(`${p.label} ist ausgeschaltet`);
      else if (p.state === "expired") why.push(`${p.label}: Lizenz oder Abonnement abgelaufen`);
      else if (p.state === "stopped") why.push(`${p.label} installiert, Dienst läuft nicht`);
      else if (p.state === "passive") why.push(`${p.label} nur passiv`);
    }
    v = verdict("none", why.length ? why.slice(0, 3).join("; ") : "kein Virenschutzprogramm gefunden", { ...base, alert: { type: "none", severity: ALERT_OF.none } });
  } else {
    const effective = active.filter((p) => p.rtp !== false);
    if (!effective.length) {
      const names = active.map((p) => `${p.label}${p.state === "snoozed" ? " (pausiert)" : ""}`).join(", ");
      v = verdict("rtp_off", `Echtzeitschutz von ${names} ist aus`, { ...base, alert: { type: "rtp_off", severity: ALERT_OF.rtp_off } });
    } else {
      const sigs = effective.map((p) => ({ p, s: sigState(p, row, { maxDays: s.maxSigAgeDays, now: t }) }));
      const best = sigs.find((x) => x.s.state === "current") || sigs.find((x) => x.s.state === "unknown") || sigs[0];
      base.primary = best.p.label;
      base.sig = best.s;
      if (sigs.every((x) => x.s.state === "outdated")) {
        const x = sigs[0];
        const age = x.s.ageDays !== null ? `, ${daysText(x.s.ageDays)}` : "";
        v = verdict("outdated", `Signaturen von ${x.p.label} veraltet${age} (erlaubt: ${s.maxSigAgeDays} ${s.maxSigAgeDays === 1 ? "Tag" : "Tage"})`,
          { ...base, sig: x.s, alert: { type: "outdated", severity: ALERT_OF.outdated } });
      } else {
        v = verdict("ok", `${best.p.label} aktiv, Echtzeitschutz ${best.p.rtp === true ? "an" : "nicht prüfbar"}, Signaturen ${sigText(best.s)}`, base);
      }
    }
    // Zwei aktive Produkte gleichzeitig: Hinweis, kein Alarm. Ein Drittprodukt, das nur über seinen
    // Dienst bekannt ist, zählt auf Arbeitsplätzen nicht mit (EDR neben dem eigentlichen Virenschutz).
    const counted = active.filter((p) => !p.serviceOnly);
    if (counted.length >= 2) v.hint = `Zwei Virenschutzprogramme gleichzeitig aktiv (${counted.map((p) => p.label).join(", ")}) — sie können sich gegenseitig stören.`;
  }
  // Nicht aktuell: „alles gut" können wir dann nicht mehr sagen. Kein Virenschutz / Echtzeitschutz
  // aus bleiben — der Befund ist belegt, auch wenn das Gerät gerade schweigt.
  if ((v.status === "ok" || v.status === "outdated") && t - last > staleAfterMs(s.intervalMinutes)) {
    return verdict("unknown", `kein aktuelles Ergebnis vom Gerät seit ${hoursText((t - last) / HOUR)}`, { ...base, hold: true });
  }
  return v;
}

function hoursText(h) {
  if (!Number.isFinite(h)) return "?";
  if (h < 1) return `${Math.max(1, Math.round(h * 60))} min`;
  if (h < 48) return `${Math.round(h)} h`;
  return `${Math.round(h / 24)} Tagen`;
}

// Was mit dem Zustandsalarm passiert (wie backups.alarmDecision): open (öffnen oder umstellen),
// resolve, none. Ein von Hand aufgelöster Alarm öffnet erst beim nächsten Zustandswechsel wieder.
function alarmDecision(row, v) {
  const current = String((row && row.alert_state) || "");
  const desired = v.alert ? v.alert.type : v.hold ? current : "";
  if (desired && desired !== current) return { action: "open", state: desired, severity: v.alert.severity };
  if (!desired && current) return { action: "resolve", state: "" };
  return { action: "none", state: current };
}

function alertTitle(type) {
  return `Virenschutz: ${ALERT_TITLES[type] || "Problem"}`;
}

function alertDetail(v, { hostname = "" } = {}) {
  return [`${STATUS[v.status].label}: ${v.reason}.`, hostname ? `Gerät ${hostname}.` : "",
    "Der Alarm schließt sich, sobald das Gerät wieder einen wirksamen Virenschutz meldet."].filter(Boolean).join(" ").slice(0, 2000);
}

// Neue Erkennungen, die einen Alarm verdienen (noch nicht gemeldet; offen oder frisch).
function threatsToAlert(threats, { now = new Date() } = {}) {
  const t = now instanceof Date ? now.getTime() : Number(now);
  return (threats || []).filter((x) => !x.alerted
    && (THREAT_OPEN.has(x.status) || t - ms(x.detected_at ?? x.detectedAt) <= THREAT_FRESH_MS));
}

function threatAlertTitle(list) {
  if (list.length === 1) return `Bedrohung erkannt: ${list[0].name}`.slice(0, 200);
  return `${list.length} Bedrohungen erkannt`;
}

function threatAlertDetail(list, { hostname = "" } = {}) {
  const lines = list.slice(0, 3).map((x) => `${x.name} (${(THREAT_STATUS[x.status] || THREAT_STATUS.unknown).label}${x.path ? `, ${x.path}` : ""})`);
  return [`Microsoft Defender meldet: ${lines.join("; ")}${list.length > 3 ? ` und ${list.length - 3} weitere` : ""}.`,
    hostname ? `Gerät ${hostname}.` : "",
    "Prüfen, ob die Bedrohung beseitigt ist; der Alarm wird von Hand geschlossen."].filter(Boolean).join(" ").slice(0, 2000);
}

// Bedrohungen der letzten 30 Tage: Zahl und schlimmster Status.
function threatSummary(threats, { now = new Date() } = {}) {
  const t = now instanceof Date ? now.getTime() : Number(now);
  const recent = (threats || []).filter((x) => t - ms(x.detected_at ?? x.detectedAt) <= 30 * DAY);
  let worst = null;
  for (const x of recent) {
    const o = (THREAT_STATUS[x.status] || THREAT_STATUS.unknown).order;
    if (worst === null || o < THREAT_STATUS[worst].order) worst = THREAT_STATUS[x.status] ? x.status : "unknown";
  }
  return { count: recent.length, worst, open: recent.filter((x) => THREAT_OPEN.has(x.status)).length };
}

// Die ältere Check-Art „Defender deaktiviert" (checks.js, defender_off) meldet auf Geräten mit
// Drittanbieter-Virenschutz Fehlalarme und doppelt, was diese Überwachung genauer sagt. Wo ein Gerät
// frisch überwacht ist, schweigt sie (rmm-monitor.js) — Urteil „in Ordnung" mit diesem Wert.
const SUPERSEDED_VALUE = "unterdrückt: die Virenschutz-Überwachung (RMM › Virenschutz) prüft dieses Gerät genauer — auch Drittanbieter";
function maySupersede(check) {
  return Boolean(check && check.type === "defender_off");
}
function supersedes(check, deviceId, covered) {
  return maySupersede(check) && Boolean(covered && covered.has(deviceId));
}
function supersededVerdict(now = new Date()) {
  return { failed: false, value: SUPERSEDED_VALUE, sampleAt: now };
}

// Die Ereignis-Checks der Vorlage „Sicherheit" (checks.js CHECK_TEMPLATES.security), die
// Defender-Erkennungen melden (1116 Bedrohung, 1015 Verhalten, 1117 Maßnahme, 1118 nicht entfernt),
// alarmieren weiter — binnen 15 Minuten, schneller als jede Abfrage. Gibt es am Gerät schon einen
// offenen Alarm aus einem dieser Checks, legt die Virenschutz-Überwachung KEINEN zweiten an, sondern
// ergänzt dessen Details (av-engine.evaluateAgent). Die Schlüssel kommen aus der Vorlagendefinition
// (rmm_checks.template_key = Schlüssel des Vorlageneintrags, rmm-routes.js), nicht geraten.
const DEFENDER_DETECTION_EVENTS = new Set([1116, 1015, 1117, 1118]);
const DEFENDER_DETECTION_TEMPLATES = new Set(require("./checks").CHECK_TEMPLATES.security.checks
  .filter((c) => c.type === "eventlog_match" && DEFENDER_DETECTION_EVENTS.has(Number(c.params && c.params.eventId)))
  .map((c) => c.key));

// Kurzfassung der Funde für die Ergänzung am Ereignis-Alarm.
function threatAppendText(list) {
  const lines = list.slice(0, 3).map((x) => `${x.name} (${(THREAT_STATUS[x.status] || THREAT_STATUS.unknown).label}${x.path ? `, ${x.path}` : ""})`);
  return ` — Virenschutz-Überwachung: ${lines.join("; ")}${list.length > 3 ? ` und ${list.length - 3} weitere` : ""}`;
}

module.exports = {
  STATUS, THREAT_STATUS, PRODUCT_STATE_LABELS, SOURCE_LABELS, ALERT_TITLES, THREAT_FRESH_MS,
  settingsFrom, staleAfterMs, mergeProducts, defenderSigAgeDays, sigState, sigText, daysText, evaluate, alarmDecision,
  alertTitle, alertDetail, threatsToAlert, threatAlertTitle, threatAlertDetail, threatSummary, hoursText,
  SUPERSEDED_VALUE, DEFENDER_DETECTION_TEMPLATES, threatAppendText, maySupersede, supersedes, supersededVerdict,
};
