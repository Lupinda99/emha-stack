// Der zentrale E-Mail-Konnektor: Konfiguration laden/speichern (Geheimnisse verschlüsselt),
// Status, Versand, Verbindungstest und die Eingangsquelle für den Service Desk.
//
// Gespeichert unter kv "mail":
//   { kind: "smtp"|"m365"|null, inboundToTickets,
//     smtp: { host, port, security, allowPlain, user, from, passwordEnc? },
//     imap: { enabled, host, port, security, allowPlain, user, folder, passwordEnc? },
//           (ältere Stände: `tls` statt `security`, siehe validate.imapSecurity)
//     m365: { tenantId, clientId, mailbox, inbound, clientSecretEnc? } }
// Die *Enc-Felder verlassen dieses Modul nie; publicConfig() ersetzt sie durch { set: true }.
"use strict";
const { renderSignature } = require("@emha/stack-core/stack-company");
const { serviceFetch } = require("@emha/stack-core/service-auth");
const { kvGet, kvSet } = require("./db");
const secrets = require("./secrets");
const { keyAvailable } = secrets;
const { createSmtp, createImap } = require("./smtp");
const { createGraph } = require("./graph");

const SEND_TIMEOUT_MS = 30000;

// Feldname der Oberfläche → Pfad der verschlüsselten Ablage. Der Feldname ist zugleich die AAD.
const SECRET_FIELDS = {
  "smtp.password": ["smtp", "passwordEnc"],
  "imap.password": ["imap", "passwordEnc"],
  "m365.clientSecret": ["m365", "clientSecretEnc"],
};
// Für Inventur, Selbsttest und Umschlüsselung (lib/secrets.js).
secrets.registerStore("mail", secrets.kvSecretStore("mail", SECRET_FIELDS, "E-Mail-Konnektor"));

function stored(db) {
  return kvGet(db, "mail", { kind: null }) || { kind: null };
}

// Ist TICKETS_IMAP_* bei tickets gesetzt, ruft tickets sein Postfach selbst ab — der zentrale
// Eingang bleibt dann gesperrt, sonst würden zwei Dienste dasselbe Postfach leeren (Vertrag 3).
// settings kennt tickets' Umgebung nicht; es fragt GET tickets:3000/api/internal/mail/inbound
// → { accepting, reason } (refreshTicketsInbound) und merkt sich die letzte Antwort hier.
// TICKETS_IMAP_HOST in der eigenen Umgebung sperrt zusätzlich (lokale Prüfung, Tests).
let ticketsInbound = { accepting: null, reason: "unbekannt", checkedAt: 0 };

function inboundLockedByEnv() {
  return !!String(process.env.TICKETS_IMAP_HOST || "").trim() || ticketsInbound.reason === "durch-umgebung-belegt";
}

function ticketsInboundState() {
  return { ...ticketsInbound };
}

async function refreshTicketsInbound({ fetch: fetchImpl, ticketsUrl, secret } = {}) {
  const f = fetchImpl || ((...a) => globalThis.fetch(...a));
  const url = `${ticketsUrl || process.env.TICKETS_URL || "http://tickets:3000"}/api/internal/mail/inbound`;
  const key = secret !== undefined ? secret : process.env.TICKETS_INBOUND_SECRET || "";
  try {
    const res = await serviceFetch("tickets", url, { fetch: f, iss: "settings", legacySecret: key, headers: { accept: "application/json" }, signal: AbortSignal.timeout(5000) });
    const data = await res.json().catch(() => ({}));
    if (res.ok && typeof data.accepting === "boolean") {
      ticketsInbound = { accepting: data.accepting, reason: data.reason || null, checkedAt: Date.now() };
    } else {
      ticketsInbound = { accepting: null, reason: `tickets-http-${res.status}`, checkedAt: Date.now() };
    }
  } catch {
    ticketsInbound = { accepting: null, reason: "tickets-nicht-erreichbar", checkedAt: Date.now() };
  }
  return ticketsInboundState();
}

// Nur für Tests.
function setTicketsInbound(state) {
  ticketsInbound = { accepting: null, reason: "unbekannt", checkedAt: 0, ...state };
}

function secret(cfg, field) {
  const [section, key] = SECRET_FIELDS[field];
  const enc = cfg[section] && cfg[section][key];
  if (!enc) return "";
  try {
    return secrets.open(enc, field);
  } catch {
    // Falscher Schlüssel oder manipulierter Wert: wie „nicht gesetzt" behandeln, nie werfen.
    return null;
  }
}

// Ohne Geheimnisse, für Browser und Protokoll.
function publicConfig(db) {
  const cfg = stored(db);
  const out = { kind: cfg.kind || null, inboundToTickets: !!cfg.inboundToTickets };
  if (cfg.smtp) {
    const { passwordEnc, ...rest } = cfg.smtp;
    out.smtp = { ...rest, password: { set: !!passwordEnc } };
  }
  if (cfg.imap) {
    const { passwordEnc, ...rest } = cfg.imap;
    out.imap = { ...rest, password: { set: !!passwordEnc } };
  }
  if (cfg.m365) {
    const { clientSecretEnc, ...rest } = cfg.m365;
    out.m365 = { ...rest, clientSecret: { set: !!clientSecretEnc } };
  }
  return out;
}

// `value` kommt ausschließlich aus validateMailConfig(). Neue Geheimnisse werden hier
// verschlüsselt; nicht genannte bleiben, wie sie sind (auch beim Wechsel der Art — wer von SMTP
// auf M365 und zurück schaltet, muss das Passwort nicht neu eingeben).
function saveConfig(db, value, actor) {
  const prev = stored(db);
  const next = { kind: value.kind, inboundToTickets: !!value.inboundToTickets };
  for (const section of ["smtp", "imap", "m365"]) {
    const keep = prev[section] || null;
    if (value[section]) {
      const { passwordSet, secretSet, ...fields } = value[section];
      next[section] = { ...fields };
      const encKey = section === "m365" ? "clientSecretEnc" : "passwordEnc";
      if (keep && keep[encKey]) next[section][encKey] = keep[encKey];
    } else if (keep) {
      next[section] = keep;
    }
  }
  for (const [field, plain] of Object.entries(value.secrets || {})) {
    const [section, key] = SECRET_FIELDS[field];
    next[section] = next[section] || {};
    if (plain === null) delete next[section][key];
    else next[section][key] = secrets.seal(plain, field);
  }
  kvSet(db, "mail", next, actor);
  return publicConfig(db);
}

// Kopie der gespeicherten Konfiguration ohne die genannten Geheimnisse (Feldnamen wie in
// SECRET_FIELDS) — für die Prüfung einer Eingabe, bevor unlesbare Werte verworfen werden.
function withoutSecrets(cfg, fields) {
  const out = JSON.parse(JSON.stringify(cfg || {}));
  for (const field of fields || []) {
    const [section, key] = SECRET_FIELDS[field] || [];
    if (section && out[section]) delete out[section][key];
  }
  return out;
}

function senderAddress(cfg) {
  if (cfg.kind === "smtp" && cfg.smtp) return cfg.smtp.from || null;
  if (cfg.kind === "m365" && cfg.m365) return cfg.m365.mailbox || null;
  return null;
}

// Vollständig eingerichtet heißt: Art gewählt, Pflichtfelder da, Geheimnis entschlüsselbar.
function isConfigured(cfg) {
  if (cfg.kind === "smtp" && cfg.smtp && cfg.smtp.host && cfg.smtp.from) {
    return !cfg.smtp.user || !!secret(cfg, "smtp.password");
  }
  if (cfg.kind === "m365" && cfg.m365 && cfg.m365.tenantId && cfg.m365.clientId && cfg.m365.mailbox) {
    return !!secret(cfg, "m365.clientSecret");
  }
  return false;
}

function inboundSourceConfigured(cfg) {
  if (cfg.kind === "smtp") return !!(cfg.imap && cfg.imap.enabled && cfg.imap.host && secret(cfg, "imap.password"));
  if (cfg.kind === "m365") return !!(cfg.m365 && cfg.m365.inbound && isConfigured(cfg));
  return false;
}

function inboundActive(cfg) {
  return !!cfg.inboundToTickets && !inboundLockedByEnv() && inboundSourceConfigured(cfg);
}

function status(db) {
  const cfg = stored(db);
  const configured = isConfigured(cfg);
  return {
    configured,
    kind: configured ? cfg.kind : null,
    from: configured ? senderAddress(cfg) : null,
    inbound: configured && inboundActive(cfg),
  };
}

// Laufzeitstatus für die Oberfläche: zuletzt erfolgreich, letzter Fehler (Klartext ohne Geheimnisse).
function runtimeStatus(db) {
  return kvGet(db, "mail.status", {}) || {};
}
function recordRuntime(db, patch) {
  const cur = runtimeStatus(db);
  kvSet(db, "mail.status", { ...cur, ...patch }, "system");
}
// Fehlermeldungen können Servernamen, aber nie Passwörter enthalten — zur Sicherheit trotzdem
// jede bekannte Geheimnis-Zeichenkette ausblenden, bevor etwas gespeichert oder gezeigt wird.
function scrub(cfg, message) {
  let msg = String(message || "Unbekannter Fehler").slice(0, 500);
  for (const field of Object.keys(SECRET_FIELDS)) {
    const s = secret(cfg, field);
    if (s && s.length >= 4) msg = msg.split(s).join("***");
  }
  return msg;
}

function withTimeout(promise, ms, label) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label}: keine Antwort nach ${Math.round(ms / 1000)} s`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

function fromHeader(cfg, company) {
  const addr = senderAddress(cfg);
  const name = (company && company.senderName) || (company && company.name) || process.env.BRAND_NAME || "";
  return name ? { name: name.replace(/["\r\n]/g, ""), address: addr } : addr;
}

// Die Signatur aus Unternehmen kann Techniker-Platzhalter tragen (tickets füllt sie selbst). Wer hier
// signature:true schickt, kennt keinen Techniker: Zeilen nur aus Platzhaltern fallen weg.
function withSignature(text, company) {
  const sig = renderSignature(String((company && company.signature) || ""), {}).trim();
  return sig ? `${text}\n\n-- \n${sig}` : text;
}

// Nachricht im nodemailer-Format aus einer validierten Sendeanfrage (validateSend().value).
function buildMessage(cfg, company, msg) {
  const m = {
    from: fromHeader(cfg, company),
    to: msg.to,
    subject: msg.subject,
    text: msg.signature ? withSignature(msg.text || "", company) : msg.text || undefined,
    headers: { "X-Stack-App": msg.app || "settings" },
  };
  if (msg.cc && msg.cc.length) m.cc = msg.cc;
  if (msg.html) m.html = msg.html;
  if (msg.replyTo) m.replyTo = msg.replyTo;
  if (msg.inReplyTo) m.inReplyTo = msg.inReplyTo;
  if (msg.references && msg.references.length) m.references = msg.references;
  if (msg.attachments && msg.attachments.length) {
    m.attachments = msg.attachments.map((a) => ({ filename: a.filename, contentType: a.contentType, content: a.content }));
  }
  return m;
}

// Immer das echte nodemailer: der Stream-Transport baut nur die Nachricht, er verbindet nichts.
async function buildMime(message) {
  const nodemailer = require("nodemailer");
  const info = await nodemailer.createTransport({ streamTransport: true, buffer: true }).sendMail(message);
  return { mime: info.message, messageId: info.messageId || null };
}

function adapters(cfg, deps) {
  if (cfg.kind === "smtp") {
    return {
      out: createSmtp(cfg.smtp, secret(cfg, "smtp.password"), deps),
      in: cfg.imap && cfg.imap.enabled ? createImap(cfg.imap, secret(cfg, "imap.password"), deps) : null,
    };
  }
  if (cfg.kind === "m365") {
    const g = createGraph({ ...cfg.m365, clientSecret: secret(cfg, "m365.clientSecret") }, deps);
    return { out: g, in: cfg.m365.inbound ? g : null, graph: g };
  }
  return { out: null, in: null };
}

// Versand. Liefert { ok:true, messageId } | { ok:false, status:503, error:"kein-konnektor" } |
// { ok:false, status:502, error }. Wirft nie.
async function send(db, msg, { company = {}, deps = {}, timeoutMs = SEND_TIMEOUT_MS } = {}) {
  const cfg = stored(db);
  if (!isConfigured(cfg)) return { ok: false, status: 503, error: "kein-konnektor" };
  const message = buildMessage(cfg, company, msg);
  try {
    const a = adapters(cfg, deps);
    let messageId;
    if (cfg.kind === "smtp") {
      messageId = (await withTimeout(a.out.send(message), timeoutMs, "SMTP")).messageId;
    } else {
      const built = await buildMime(message);
      await withTimeout(a.graph.sendMime(built.mime), timeoutMs, "Microsoft 365");
      messageId = built.messageId;
    }
    recordRuntime(db, { lastSentAt: Date.now(), lastSendError: null });
    return { ok: true, messageId };
  } catch (err) {
    const error = scrub(cfg, err && err.message);
    recordRuntime(db, { lastSendError: error, lastSendErrorAt: Date.now() });
    return { ok: false, status: 502, error };
  }
}

// „Verbindung testen": Anmeldung am Ausgang (und Eingang, falls eingeschaltet).
async function verify(db, { deps = {}, timeoutMs = SEND_TIMEOUT_MS } = {}) {
  const cfg = stored(db);
  if (!isConfigured(cfg)) return { ok: false, error: "Der Konnektor ist nicht vollständig eingerichtet." };
  const a = adapters(cfg, deps);
  const results = [];
  try {
    if (cfg.kind === "smtp") {
      results.push((await withTimeout(a.out.verify(), timeoutMs, "SMTP")).detail);
      if (a.in) results.push((await withTimeout(a.in.verify(), timeoutMs, "IMAP")).detail);
    } else {
      // Mail.ReadWrite wird für den Posteingang UND für den DMARC-Ordner gebraucht (beides liest im
      // selben Postfach) — „Verbindung testen" prüft die Berechtigung also auch dann, wenn nur der
      // DMARC-Ordner eingerichtet ist, nicht der Service-Desk-Eingang.
      results.push((await withTimeout(a.graph.verify({ inbound: !!(cfg.m365.inbound || cfg.m365.dmarcFolder) }), timeoutMs, "Microsoft 365")).detail);
    }
    recordRuntime(db, { lastVerifiedAt: Date.now(), lastVerifyError: null });
    return { ok: true, detail: results.join(" ") };
  } catch (err) {
    const error = scrub(cfg, err && err.message);
    recordRuntime(db, { lastVerifyError: error, lastVerifyErrorAt: Date.now() });
    return { ok: false, error, detail: results.join(" ") };
  }
}

// Eingangsquelle für lib/inbound.js, oder null, wenn der zentrale Eingang nicht aktiv ist.
// DMARC-Sammelberichte (lib/dmarc.js): derselbe Postfach-Zugang, aber der eigene Ordner —
// unabhängig davon, ob der Service-Desk-Eingang an ist. Zwei Wege: SMTP/IMAP (eigener Ordner per
// Name, siehe smtp.js) oder Microsoft 365 über Graph (Ordner ebenfalls per Anzeigename, siehe
// graph.js' `folderSegment`). Beide liefern dieselbe Schnittstelle nach draußen (`source.fetchUnread`),
// lib/dmarc.js unterscheidet die Quelle nicht.
function dmarcSource(db, deps = {}) {
  const cfg = stored(db);
  if (cfg.kind === "smtp") {
    if (!inboundSourceConfigured(cfg) || !cfg.imap.dmarcFolder) return null;
    const imap = { ...cfg.imap, folder: cfg.imap.dmarcFolder };
    return { source: createImap(imap, secret(cfg, "imap.password"), deps), scrub: (m) => scrub(cfg, m), folder: imap.folder };
  }
  if (cfg.kind === "m365") {
    if (!cfg.m365 || !cfg.m365.dmarcFolder || !isConfigured(cfg)) return null;
    const g = createGraph({ ...cfg.m365, clientSecret: secret(cfg, "m365.clientSecret"), folder: cfg.m365.dmarcFolder }, deps);
    return { source: g, scrub: (m) => scrub(cfg, m), folder: cfg.m365.dmarcFolder };
  }
  return null;
}

function inboundSource(db, deps = {}) {
  const cfg = stored(db);
  if (!inboundActive(cfg)) return null;
  return { kind: cfg.kind, source: adapters(cfg, deps).in, scrub: (m) => scrub(cfg, m), ownAddress: senderAddress(cfg) };
}

module.exports = {
  SECRET_FIELDS, stored, publicConfig, saveConfig, withoutSecrets, status, runtimeStatus, recordRuntime,
  send, verify, inboundSource, dmarcSource, inboundLockedByEnv, isConfigured, buildMessage, keyAvailable,
  ticketsInboundState, refreshTicketsInbound, setTicketsInbound,
};
