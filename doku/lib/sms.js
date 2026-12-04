// SMS-Kanal der Alarm-Benachrichtigungen (Paket rl-sms-kundengruppen, 2026-10-02).
//
// Providerneutral über ein HTTP-SMS-Gateway, eingestellt NUR über die Umgebung (kein Hostname, kein
// Anbieter im Code):
//   SMS_GATEWAY_URL     https-Adresse, POST mit JSON { to, text, from }
//   SMS_GATEWAY_TOKEN   Zugangsschlüssel des Gateways (nie in Protokoll, Meldung oder Oberfläche)
//   SMS_GATEWAY_FROM    Absenderkennung, höchstens 11 Zeichen (optional)
//   SMS_GATEWAY_FORMAT  json (Vorgabe: Authorization: Bearer <Token>) oder seven (X-Api-Key: <Token>);
//                       derselbe Rumpf { to, text, from }, nur die Kopfzeile unterscheidet sich.
//   SMS_DAILY_CAP       Zustellungen je Regel und Berliner Kalendertag, Vorgabe 50
// Ohne SMS_GATEWAY_URL ist der Kanal „nicht eingerichtet“: Regeln lassen sich anlegen, der Versand
// wird als „übersprungen“ protokolliert.
"use strict";

const SMS_MAX_CHARS = 160;
// Kostenbremse: Erinnerungen (repeat) per SMS höchstens alle 6 Stunden, egal was die Regel sagt —
// jede SMS kostet Geld und eine Erinnerung alle 15 Minuten wäre bei einem hängenden Alarm teuer.
const SMS_REPEAT_MIN_MINUTES = 360;
const DEFAULT_DAILY_CAP = 50;
const MAX_RECIPIENTS = 5;
const SENDER_MAX = 11;
const TIMEOUT_MS = 10000;

// E.164: „+“, dann 8 bis 15 Ziffern, erste Ziffer nicht 0. Leerzeichen, Bindestriche und Punkte zum
// Lesen sind erlaubt und werden entfernt; „0049…“ oder „0151…“ lehnen wir ab (Landesvorwahl fehlt oder
// falsch geschrieben — raten wir nicht).
function normalizePhone(raw) {
  const s = String(raw == null ? "" : raw).trim();
  if (!/^\+[\d\s.\-()]+$/.test(s)) return null;
  const digits = s.slice(1).replace(/[^\d]/g, "");
  if (!/^[1-9]\d{7,14}$/.test(digits)) return null;
  return `+${digits}`;
}

// Mehrere Nummern durch Komma, Semikolon oder Zeilenumbruch getrennt. Ablehnend: eine ungültige
// Nummer lässt die ganze Eingabe scheitern (Bauregel 16).
function parsePhones(raw) {
  const parts = String(raw == null ? "" : raw).split(/[,;\n]+/).map((t) => t.trim()).filter(Boolean);
  if (!parts.length) return { error: "Rufnummer fehlt (Format +491701234567)." };
  if (parts.length > MAX_RECIPIENTS) return { error: `Höchstens ${MAX_RECIPIENTS} Rufnummern.` };
  const numbers = [];
  for (const p of parts) {
    const n = normalizePhone(p);
    if (!n) return { error: `Ungültige Rufnummer: ${p.slice(0, 30)} — erwartet wird das internationale Format, z. B. +491701234567.` };
    if (!numbers.includes(n)) numbers.push(n);
  }
  return { numbers };
}

// Für Protokoll und Anzeige: nur Vorwahl und die letzten drei Ziffern.
function maskPhone(n) {
  const s = String(n || "");
  return s.length <= 7 ? s : `${s.slice(0, 3)}…${s.slice(-3)}`;
}

const SEV_WORD = { info: "hinweis", warning: "warnung", error: "fehler", critical: "kritisch" };
const SEV_GLYPH = { info: "i", warning: "!", error: "✕", critical: "✕" };

function oneLine(v) {
  return String(v == null ? "" : v).replace(/\s+/g, " ").trim();
}

// `[Kurzname] ✕ kritisch: <Titel> – <Gerät> (<Kunde>)`, höchstens 160 Zeichen: zuerst wird der Titel
// gekürzt, dann der Kundenname; Zeichen und Wort tragen den Zustand (nie nur ein Symbol).
function smsText(kind, alert, { brand = "" } = {}) {
  const a = alert || {};
  const tag = oneLine(brand).slice(0, 24) || "RMM";
  const sev = a.severity;
  let head;
  if (kind === "resolved") head = "✓ behoben";
  else if (kind === "test") head = "Test";
  else head = `${SEV_GLYPH[sev] || "!"} ${SEV_WORD[sev] || "alarm"}${kind === "repeat" ? " (Erinnerung)" : ""}`;
  const prefix = `[${tag}] ${head}: `;
  const title = oneLine(a.title) || "Alarm";
  const device = oneLine(a.device || a.device_name);
  const customer = oneLine(a.customer || a.customer_name);
  const tailOf = (cust) => `${device ? ` – ${device}` : ""}${cust ? ` (${cust})` : ""}`;
  let text = `${prefix}${title}${tailOf(customer)}`;
  if (text.length <= SMS_MAX_CHARS) return text;
  // 1. Titel kürzen, soviel wie nötig, mindestens 20 Zeichen behalten.
  const room = SMS_MAX_CHARS - prefix.length - tailOf(customer).length;
  if (room >= 20) return `${prefix}${title.slice(0, room - 1).trimEnd()}…${tailOf(customer)}`;
  // 2. Sonst Kunde streichen und den Titel in den Rest setzen.
  const room2 = SMS_MAX_CHARS - prefix.length - tailOf("").length;
  text = room2 >= 20 ? `${prefix}${title.slice(0, Math.max(0, room2 - 1)).trimEnd()}…${tailOf("")}` : text;
  return text.length <= SMS_MAX_CHARS ? text : `${text.slice(0, SMS_MAX_CHARS - 1).trimEnd()}…`;
}

function gatewayConfig(env = process.env) {
  const rawUrl = String((env && env.SMS_GATEWAY_URL) || "").trim();
  if (!rawUrl) return { configured: false, reason: "SMS-Gateway nicht eingerichtet" };
  let u;
  try { u = new URL(rawUrl); } catch { return { configured: false, reason: "SMS-Gateway: Adresse ungültig" }; }
  if (u.protocol !== "https:" || u.username || u.password) return { configured: false, reason: "SMS-Gateway: nur https ohne Zugangsdaten in der Adresse" };
  return {
    configured: true,
    url: rawUrl,
    token: String(env.SMS_GATEWAY_TOKEN || "").trim(),
    from: String(env.SMS_GATEWAY_FROM || "").trim().slice(0, SENDER_MAX),
    format: String(env.SMS_GATEWAY_FORMAT || "").trim().toLowerCase() === "seven" ? "seven" : "json",
  };
}

// Was in keiner Meldung stehen darf (Review rl-w1, Befund 10): der Token und jeder Wert aus der Query
// der Gateway-Adresse — manche Anbieter erwarten den Schlüssel dort (?key=…). Roh, dekodiert und
// URL-kodiert; Werte unter 4 Zeichen (format=1) sind keine Schlüssel und bleiben stehen.
function secretParts(cfg) {
  const out = new Set();
  if (cfg && cfg.token) out.add(cfg.token);
  try {
    const u = new URL(cfg.url);
    for (const [, v] of u.searchParams) if (v) { out.add(v); out.add(encodeURIComponent(v)); }
    for (const part of u.search.slice(1).split("&")) {
      const eq = part.indexOf("=");
      if (eq >= 0) out.add(part.slice(eq + 1));
    }
  } catch { /* Adresse prüft gatewayConfig */ }
  return [...out].filter((s) => s.length >= 4).sort((a, b) => b.length - a.length);
}

// Gateway-Adresse für Anzeige und Protokoll: Query-Werte als ***.
function maskUrl(raw) {
  try {
    const u = new URL(String(raw || ""));
    const keys = [...u.searchParams.keys()];
    return `${u.origin}${u.pathname}${keys.length ? `?${keys.map((k) => `${encodeURIComponent(k)}=***`).join("&")}` : ""}`;
  } catch {
    return "(Adresse ungültig)";
  }
}

// Text für Meldungen und Protokoll: erst schwärzen, dann kürzen (sonst bliebe ein angeschnittener
// Schlüssel stehen, den die Ersetzung nicht mehr findet).
function scrubber(cfg) {
  const parts = secretParts(cfg);
  return (s, max = 120) => {
    let out = oneLine(s);
    if (cfg && cfg.url) out = out.split(cfg.url).join(maskUrl(cfg.url));
    for (const p of parts) out = out.split(p).join("***");
    return out.slice(0, max);
  };
}

function dailyCap(env = process.env) {
  const n = Number.parseInt(env && env.SMS_DAILY_CAP, 10);
  return Number.isInteger(n) && n >= 1 && n <= 100000 ? n : DEFAULT_DAILY_CAP;
}

// Versand an alle Nummern, je Nummer ein Aufruf. Wirft, wenn mindestens einer scheitert (nach dem
// Versuch an alle). Die Meldung enthält nie den Token und nie die volle Rufnummer.
async function sendSms(numbers, text, { env = process.env, fetchImpl = (...a) => globalThis.fetch(...a) } = {}) {
  const cfg = gatewayConfig(env);
  if (!cfg.configured) throw new SmsSkip(cfg.reason);
  const headers = { "Content-Type": "application/json", "User-Agent": "emha-doku-alerts" };
  if (cfg.token) {
    if (cfg.format === "seven") headers["X-Api-Key"] = cfg.token;
    else headers.Authorization = `Bearer ${cfg.token}`;
  }
  const scrub = scrubber(cfg);
  let ok = 0;
  const failures = [];
  for (const to of numbers) {
    try {
      const body = { to, text, ...(cfg.from ? { from: cfg.from } : {}) };
      const res = await fetchImpl(cfg.url, { method: "POST", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (res && res.ok) { ok++; continue; }
      let snippet = "";
      try { snippet = scrub(await res.text()); } catch { snippet = ""; }
      failures.push(`${maskPhone(to)}: HTTP ${res && res.status}${snippet ? ` ${snippet}` : ""}`);
    } catch (err) {
      failures.push(`${maskPhone(to)}: ${scrub((err && err.message) || "Verbindung fehlgeschlagen")}`);
    }
  }
  if (failures.length) {
    const err = new Error(scrub(`SMS: ${failures.length} von ${numbers.length} fehlgeschlagen (${failures.join("; ")})`, 300));
    // Teilerfolg: wer wiederholt, schickt den schon Erreichten dieselbe SMS noch einmal (lib/escalation.js).
    err.delivered = ok;
    throw err;
  }
  return `SMS an ${ok} Nummer${ok === 1 ? "" : "n"} (${numbers.map(maskPhone).join(", ")})`;
}

// Kein Fehler, sondern ein Grund, nicht zu senden (Gateway fehlt, Tagesdeckel): wird als
// „übersprungen“ protokolliert und nicht wiederholt.
class SmsSkip extends Error {
  constructor(reason) {
    super(reason);
    this.name = "SmsSkip";
    this.skipped = true;
  }
}

// Berliner Kalendertag als SQL: ab Mitternacht Europe/Berlin (CI läuft in UTC — nie Date#setHours).
const TODAY_BERLIN_SQL = `(date_trunc('day', now() AT TIME ZONE 'Europe/Berlin') AT TIME ZONE 'Europe/Berlin')`;

// SMS-Zustellungen dieser Regel heute (ok = wirklich versandt; übersprungene zählen nicht). Gezählt wird
// nach dem Kanal der einzelnen Zustellung: eine E-Mail-Regel mit SMS-Stufe verbraucht den Deckel nicht mit
// ihren E-Mails. Zeilen ohne Kanal (vor 2026-12-04) zählen wie bisher für jede Regel.
async function sentToday(db, ruleId) {
  const { rows } = await db.query(
    `SELECT count(*)::int AS n FROM rmm_notification_log WHERE rule_id = $1 AND ok AND channel IN ('sms', '') AND created_at >= ${TODAY_BERLIN_SQL}`, [ruleId]);
  return rows[0] ? rows[0].n : 0;
}

// Grund, warum für diese Regel jetzt NICHT gesendet wird — oder null. db: pool/client mit query().
async function skipReason(db, rule, { env = process.env } = {}) {
  const cfg = gatewayConfig(env);
  if (!cfg.configured) return cfg.reason;
  const cap = dailyCap(env);
  const n = await sentToday(db, rule.id);
  if (n >= cap) return `Tagesdeckel erreicht (${cap} SMS-Zustellungen je Regel und Tag)`;
  return null;
}

module.exports = {
  SMS_MAX_CHARS, SMS_REPEAT_MIN_MINUTES, DEFAULT_DAILY_CAP, MAX_RECIPIENTS,
  normalizePhone, parsePhones, maskPhone, smsText, gatewayConfig, dailyCap, sendSms, SmsSkip, skipReason, sentToday, TODAY_BERLIN_SQL,
  maskUrl, scrubber,
};
