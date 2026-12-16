// Validierung — ein eigener, ablehnender Schritt VOR jedem Speichern oder Versenden (Bauregel 16).
// Jede Funktion liefert { value } (bereinigt) oder { errors: { feld: "Klartext" } }; gespeichert
// wird nur `value`, nie die Eingabe selbst.
"use strict";

const EMAIL_RE = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:"]+$/;
const HOST_RE = /^(?=.{1,253}$)([a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$|^\d{1,3}(\.\d{1,3}){3}$|^\[?[0-9a-fA-F:]+\]?$/;
const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TENANT_DOMAIN_RE = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const BC = require("@emha/stack-core/business-calendar");
const MAX_FREE_DAYS = 200;

const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const WEEKDAY_LABELS = { mon: "Montag", tue: "Dienstag", wed: "Mittwoch", thu: "Donnerstag", fri: "Freitag", sat: "Samstag", sun: "Sonntag" };

const MAX_ATTACHMENT_TOTAL = 10 * 1024 * 1024;
// Empfänger je Versand (to + cc zusammen). Kein Dienst des Stacks schreibt an mehr als eine
// Handvoll Adressen (Ticketantwort an Melder + CC, Einladung, Testmail); Rundschreiben gehen über
// notify an einzelne Nutzer. 20 bremst einen Missbrauch als Massenversender (Sicherheitsreview).
const MAX_RECIPIENTS = 20;
const MAX_SUBJECT = 300;
const MAX_TEXT = 200000;

function str(v, max) {
  if (v === undefined || v === null) return "";
  return String(v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").trim().slice(0, max);
}
// Zeilenumbrüche raus: für alles, was in einen Mail-Header wandert.
function line(v, max) {
  return str(v, max).replace(/[\r\n]+/g, " ");
}
function isEmail(v) {
  return typeof v === "string" && v.length <= 254 && EMAIL_RE.test(v);
}
function result(value, errors) {
  return Object.keys(errors).length ? { errors } : { value };
}

// --- Unternehmen ------------------------------------------------------------------------------
function defaultHours() {
  const out = {};
  for (const d of WEEKDAYS) out[d] = d === "sat" || d === "sun" ? { closed: true, from: "", to: "" } : { closed: false, from: "08:00", to: "17:00" };
  return out;
}

function validateCompany(input) {
  const src = input && typeof input === "object" ? input : {};
  const errors = {};
  const value = {
    name: line(src.name, 200),
    street: line(src.street, 200),
    zip: line(src.zip, 20),
    city: line(src.city, 120),
    country: line(src.country, 80),
    phone: line(src.phone, 60),
    email: line(src.email, 254).toLowerCase(),
    website: line(src.website, 300),
    privacyUrl: line(src.privacyUrl, 300),
    imprintUrl: line(src.imprintUrl, 300),
    vatId: line(src.vatId, 40).toUpperCase().replace(/\s+/g, ""),
    timezone: "Europe/Berlin",
    senderName: line(src.senderName, 120),
    signature: str(src.signature, 2000).replace(/\r\n/g, "\n"),
    hours: {},
  };
  if (!value.name) errors.name = "Bitte den Firmennamen angeben.";
  if (value.email && !isEmail(value.email)) errors.email = "Keine gültige E-Mail-Adresse.";
  if (value.website) {
    const w = /^https?:\/\//i.test(value.website) ? value.website : `https://${value.website}`;
    try {
      const u = new URL(w);
      if (!u.hostname.includes(".")) throw new Error("x");
      value.website = w;
    } catch {
      errors.website = "Keine gültige Adresse (z. B. https://www.beispiel.de).";
    }
  }
  // Datenschutz und Impressum (Audit TK-02): beide erscheinen im Fuß des Kundenportals, nur http/https.
  // Zu lange Adressen ablehnen statt still abschneiden (Bauregel 16): eine gekürzte URL führte im
  // Portal-Fuß auf eine falsche Seite. Geprüft wird der Rohwert und die Adresse nach dem Ergänzen
  // von https://, damit auch das Portal (höchstens 300 Zeichen) sie unverändert ausgibt.
  for (const [key, example] of [["privacyUrl", "datenschutz"], ["imprintUrl", "impressum"]]) {
    if (str(src[key], Infinity).length > 300) {
      errors[key] = "Adresse zu lang (höchstens 300 Zeichen).";
      continue;
    }
    if (!value[key]) continue;
    const u = /^https?:\/\//i.test(value[key]) ? value[key] : `https://${value[key]}`;
    if (u.length > 300) {
      errors[key] = "Adresse zu lang (höchstens 300 Zeichen).";
      continue;
    }
    try {
      const parsed = new URL(u);
      if (!/^https?:$/.test(parsed.protocol) || !parsed.hostname.includes(".")) throw new Error("x");
      value[key] = u;
    } catch {
      errors[key] = `Keine gültige Adresse (z. B. https://www.beispiel.de/${example}).`;
    }
  }
  if (value.vatId && !/^[A-Z]{2}[0-9A-Z]{2,13}$/.test(value.vatId)) errors.vatId = "USt-ID beginnt mit dem Länderkürzel, z. B. DE123456789.";
  if (value.phone && !/^[0-9+()\/\s.-]{3,60}$/.test(value.phone)) errors.phone = "Nur Ziffern, Leerzeichen und + ( ) / - .";
  const hours = src.hours && typeof src.hours === "object" ? src.hours : defaultHours();
  for (const d of WEEKDAYS) {
    const h = hours[d] && typeof hours[d] === "object" ? hours[d] : { closed: true };
    const closed = h.closed === true || h.closed === "true";
    const from = line(h.from, 5);
    const to = line(h.to, 5);
    if (closed) {
      value.hours[d] = { closed: true, from: "", to: "" };
      continue;
    }
    // Zweiter Block (z. B. nach der Mittagspause) ist freiwillig; beide Felder oder keins.
    const from2 = line(h.from2, 5);
    const to2 = line(h.to2, 5);
    if (!TIME_RE.test(from) || !TIME_RE.test(to)) {
      errors[`hours.${d}`] = `${WEEKDAY_LABELS[d]}: Zeiten im Format HH:MM oder „geschlossen“.`;
    } else if (from >= to) {
      errors[`hours.${d}`] = `${WEEKDAY_LABELS[d]}: „bis“ muss nach „von“ liegen.`;
    } else if (from2 || to2) {
      if (!TIME_RE.test(from2) || !TIME_RE.test(to2)) errors[`hours.${d}`] = `${WEEKDAY_LABELS[d]}: zweiter Block braucht „von“ und „bis“ im Format HH:MM.`;
      else if (from2 >= to2) errors[`hours.${d}`] = `${WEEKDAY_LABELS[d]}: im zweiten Block muss „bis“ nach „von“ liegen.`;
      else if (from2 < to) errors[`hours.${d}`] = `${WEEKDAY_LABELS[d]}: der zweite Block beginnt erst nach dem Ende des ersten.`;
    }
    value.hours[d] = from2 || to2 ? { closed: false, from, to, from2, to2 } : { closed: false, from, to };
  }
  // Feiertage: Bundesland (gesetzliche Feiertage werden berechnet) und eigene freie Tage.
  const state = String(src.holidayState || BC.DEFAULT_STATE).toUpperCase();
  if (!BC.STATES[state]) errors.holidayState = "Unbekanntes Bundesland.";
  value.holidayState = BC.STATES[state] ? state : BC.DEFAULT_STATE;
  value.freeDays = [];
  if (src.freeDays != null && !Array.isArray(src.freeDays)) errors.freeDays = "Eigene freie Tage müssen eine Liste sein.";
  else if (Array.isArray(src.freeDays)) {
    if (src.freeDays.length > MAX_FREE_DAYS) errors.freeDays = `Höchstens ${MAX_FREE_DAYS} eigene freie Tage.`;
    for (const fd of src.freeDays.slice(0, MAX_FREE_DAYS)) {
      const fromDay = line(fd && fd.from, 10);
      const toDay = line(fd && fd.to, 10) || fromDay;
      if (!BC.validIsoDay(fromDay) || !BC.validIsoDay(toDay)) { errors.freeDays = "Freie Tage brauchen ein gültiges Datum (JJJJ-MM-TT)."; break; }
      if (toDay < fromDay) { errors.freeDays = `Freier Tag: das Ende ${toDay} liegt vor dem Beginn ${fromDay}.`; break; }
      value.freeDays.push({ from: fromDay, to: toDay, label: line(fd.label, 80) });
    }
    value.freeDays.sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
  }
  return result(value, errors);
}

// --- E-Mail-Konnektor ---------------------------------------------------------------------------
// `existing` ist die gespeicherte Konfiguration (mit *Enc-Feldern). Ein leeres Passwortfeld heißt
// „unverändert" — ausdrücklich gelöscht wird nur mit clearPassword/clearSecret.
function port(v, fallback) {
  if (v === undefined || v === null || v === "") return fallback;
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : NaN;
}

// Mailserver dürfen im LAN liegen (interne Relays sind legitim), aber nie auf einen Dienst dieses
// Stacks, Loopback oder Link-Local zeigen: sonst ließe sich das gespeicherte Passwort per
// „Verbindung testen" an einen Nachbarcontainer schicken bzw. dieser vom Konnektor ansprechen.
const STACK_SERVICES = new Set([
  "caddy", "postgresql", "authentik-server", "authentik-worker", "dashboard", "pass", "authbrand", "shared",
  "know", "doku", "convert", "lookup", "speak", "share", "go", "profile", "status", "labels", "sites-gateway",
  "sites-admin", "customers", "tickets", "runbooks", "emergency", "settings",
]);
function forbiddenHost(host) {
  const h = String(host || "").toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (!h) return false;
  if (h === "localhost" || h.endsWith(".localhost")) return true;
  const bare = h.replace(/^(stack|staging)[-_]/, "").replace(/[-_]\d+$/, "");
  if (STACK_SERVICES.has(h) || STACK_SERVICES.has(bare)) return true;
  // Rein numerische Namen löst getaddrinfo als IPv4 in Kurz-/Oktal-/Hex-Schreibweise auf
  // („127.1“, „2130706433“, „0x7f.1“, „0177.0.0.1“ → 127.0.0.1) — die Loopback-Prüfung unten
  // sähe sie nicht. Nur die kanonische Form (vier Dezimal-Oktette ohne führende Null) ist erlaubt.
  const labels = h.split(".");
  if (labels.every((l) => /^(0x[0-9a-f]*|\d+)$/.test(l))) {
    const canonical = labels.length === 4 && labels.every((l) => /^(0|[1-9]\d{0,2})$/.test(l) && Number(l) <= 255);
    if (!canonical) return true;
  }
  const v4 = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if (a === 127 || a === 0 || (a === 169 && b === 254)) return true;
  }
  if (h === "::1" || h === "::" || /^fe[89ab][0-9a-f]:/.test(h) || /^::ffff:(127\.|169\.254\.)/.test(h)) return true;
  return false;
}
function hostError(host) {
  if (!host || !HOST_RE.test(host)) return "Bitte einen gültigen Servernamen angeben.";
  if (forbiddenHost(host)) return "Dieser Server ist nicht erlaubt (Dienst dieses Stacks, localhost oder Link-Local).";
  return null;
}

// Verschlüsselung des IMAP-Eingangs: "tls" (SSL/TLS, 993), "starttls" (erzwungen, 143) oder "none".
// Stände vor 2026-09-24 kennen nur das Häkchen `tls` — true = SSL/TLS, false = ohne (mit Pflicht-Häkchen).
function imapSecurity(imap) {
  const i = imap || {};
  if (["tls", "starttls", "none"].includes(i.security)) return i.security;
  if (i.tls === true) return "tls";
  if (i.tls === false) return "none";
  return null;
}

// Geheimnis eines Abschnitts übernehmen. Ändert sich eines der „bindenden" Felder (Server, Port,
// Benutzer, Sicherheit bzw. Tenant/Client-ID) gegenüber dem gespeicherten Stand, wird das
// gespeicherte Geheimnis verworfen und muss neu eingegeben werden — sonst könnte ein Admin es per
// Serverwechsel und „Verbindung testen" an einen eigenen Server schicken (Sicherheitsreview).
function takeSecret({ input, clear, prevEnc, prevSection, next, bound, field, max, value, errors }) {
  const changed = !!prevEnc && !!prevSection && bound.some((k) => String(prevSection[k] ?? "") !== String(next[k] ?? ""));
  let set = !!prevEnc;
  if (clear === true || (changed && !(typeof input === "string" && input !== ""))) {
    if (prevEnc) value.secrets[field] = null;
    set = false;
  }
  if (typeof input === "string" && input !== "") {
    if (input.length > max) errors[field] = "Zu lang.";
    else {
      value.secrets[field] = input;
      set = true;
    }
  }
  return { set, invalidated: changed && !(typeof input === "string" && input !== "") };
}

function validateMailConfig(input, existing = {}) {
  const src = input && typeof input === "object" ? input : {};
  const prev = existing && typeof existing === "object" ? existing : {};
  const errors = {};
  const kind = src.kind === "smtp" || src.kind === "m365" ? src.kind : null;
  if (src.kind && !kind && src.kind !== "none") errors.kind = "Unbekannte Art des Konnektors.";
  const value = { kind, inboundToTickets: src.inboundToTickets === true, secrets: {} };
  // secrets: { "smtp.password": "neu" | null (löschen) } — verschlüsselt wird erst beim Speichern.

  if (kind === "smtp") {
    const s = src.smtp || {};
    const p = prev.smtp || {};
    const security = ["starttls", "tls", "none"].includes(s.security) ? s.security : null;
    const smtp = {
      host: line(s.host, 253),
      port: port(s.port, security === "tls" ? 465 : 587),
      security: security || "starttls",
      allowPlain: s.allowPlain === true,
      user: line(s.user, 254),
      from: line(s.from, 254).toLowerCase(),
      passwordSet: !!p.passwordEnc,
    };
    if (!s.security) errors["smtp.security"] = "Bitte die Verschlüsselung wählen.";
    else if (!security) errors["smtp.security"] = "Unbekannte Verschlüsselung.";
    const smtpHostErr = hostError(smtp.host);
    if (smtpHostErr) errors["smtp.host"] = smtpHostErr;
    if (Number.isNaN(smtp.port)) errors["smtp.port"] = "Port zwischen 1 und 65535.";
    if (smtp.security === "none" && !smtp.allowPlain) {
      errors["smtp.allowPlain"] = "Ohne Verschlüsselung nur mit dem Häkchen „internes Relay ohne Verschlüsselung“.";
    }
    if (!isEmail(smtp.from)) errors["smtp.from"] = "Bitte die Absenderadresse angeben.";
    const sp = takeSecret({ input: s.password, clear: s.clearPassword, prevEnc: p.passwordEnc, prevSection: prev.smtp, next: smtp, bound: ["host", "port", "user", "security"], field: "smtp.password", max: 1000, value, errors });
    smtp.passwordSet = sp.set;
    if (smtp.user && !smtp.passwordSet) {
      errors["smtp.password"] = sp.invalidated
        ? "Server, Port, Benutzer oder Verschlüsselung geändert — bitte das Passwort neu eingeben."
        : "Mit Benutzername wird auch ein Passwort gebraucht.";
    }
    value.smtp = smtp;

    const i = src.imap || {};
    const pi = prev.imap || {};
    const imapSec = i.security === undefined && i.tls === undefined ? "tls" : imapSecurity(i);
    const imap = {
      enabled: i.enabled === true,
      host: line(i.host, 253),
      port: port(i.port, imapSec === "tls" || !imapSec ? 993 : 143),
      security: imapSec || "tls",
      allowPlain: i.allowPlain === true,
      user: line(i.user, 254),
      folder: line(i.folder, 200) || "INBOX",
      // Optionaler zweiter Ordner mit DMARC-Sammelberichten (lib/dmarc.js); leer = aus.
      dmarcFolder: line(i.dmarcFolder, 200),
      passwordSet: !!pi.passwordEnc,
    };
    if (!imapSec) errors["imap.security"] = "Unbekannte Verschlüsselung.";
    // Alte Stände auf `security` abbilden, sonst verwirft der Vergleich das gespeicherte Passwort.
    const prevImap = prev.imap ? { ...prev.imap, security: imapSecurity(prev.imap) || "tls" } : prev.imap;
    const ip = takeSecret({ input: i.password, clear: i.clearPassword, prevEnc: pi.passwordEnc, prevSection: prevImap, next: imap, bound: ["host", "port", "user", "security"], field: "imap.password", max: 1000, value, errors });
    imap.passwordSet = ip.set;
    if (imap.enabled) {
      const imapHostErr = hostError(imap.host);
      if (imapHostErr) errors["imap.host"] = imapHostErr;
      if (Number.isNaN(imap.port)) errors["imap.port"] = "Port zwischen 1 und 65535.";
      if (!imap.user) errors["imap.user"] = "Bitte den Benutzernamen angeben.";
      if (imap.dmarcFolder && value.inboundToTickets && imap.dmarcFolder.toLowerCase() === imap.folder.toLowerCase()) {
        errors["imap.dmarcFolder"] = "Nicht derselbe Ordner wie der Service-Desk-Eingang — sonst holen zwei Abrufe dieselben Mails.";
      }
      if (imap.security === "none" && !imap.allowPlain) errors["imap.allowPlain"] = "Ohne Verschlüsselung nur mit dem Häkchen „internes Postfach ohne Verschlüsselung“.";
      if (!imap.passwordSet) {
        errors["imap.password"] = ip.invalidated
          ? "Server, Port, Benutzer oder Verschlüsselung geändert — bitte das Passwort neu eingeben."
          : "Bitte das Passwort angeben.";
      }
    }
    value.imap = imap;
  }

  if (kind === "m365") {
    const m = src.m365 || {};
    const pm = prev.m365 || {};
    const m365 = {
      tenantId: line(m.tenantId, 120).toLowerCase(),
      clientId: line(m.clientId, 60).toLowerCase(),
      mailbox: line(m.mailbox, 254).toLowerCase(),
      inbound: m.inbound === true,
      // Optionaler zweiter Ordner mit DMARC-Sammelberichten (lib/dmarc.js), über Microsoft Graph —
      // dasselbe Feld wie `imap.dmarcFolder`, nur für den anderen Konnektor-Typ.
      dmarcFolder: line(m.dmarcFolder, 200),
      secretSet: !!pm.clientSecretEnc,
    };
    if (!GUID_RE.test(m365.tenantId) && !TENANT_DOMAIN_RE.test(m365.tenantId)) {
      errors["m365.tenantId"] = "Verzeichnis-ID (GUID) oder Domäne wie firma.onmicrosoft.com.";
    }
    if (!GUID_RE.test(m365.clientId)) errors["m365.clientId"] = "Anwendungs-ID als GUID (aus der App-Registrierung).";
    if (!isEmail(m365.mailbox)) errors["m365.mailbox"] = "Postfach als E-Mail-Adresse (UPN oder freigegebenes Postfach).";
    // Der Service-Desk-Eingang liest bei M365 immer den literalen Ordner "inbox" (lib/connector.js'
    // `adapters()`, kein `folder` übergeben) — derselbe Name für den DMARC-Ordner würde zwei Abrufe
    // dieselben Mails holen lassen, genau wie bei IMAP.
    if (m365.dmarcFolder && m365.dmarcFolder.toLowerCase() === "inbox") {
      errors["m365.dmarcFolder"] = "Nicht der Posteingang selbst — der Service-Desk-Eingang liest dort bereits.";
    }
    const ms = takeSecret({ input: m.clientSecret, clear: m.clearSecret, prevEnc: pm.clientSecretEnc, prevSection: prev.m365, next: m365, bound: ["tenantId", "clientId"], field: "m365.clientSecret", max: 500, value, errors });
    m365.secretSet = ms.set;
    if (!m365.secretSet) {
      errors["m365.clientSecret"] = ms.invalidated
        ? "Verzeichnis- oder Anwendungs-ID geändert — bitte den geheimen Clientschlüssel neu eingeben."
        : "Bitte den geheimen Clientschlüssel angeben.";
    }
    value.m365 = m365;
  }

  if (value.inboundToTickets) {
    const inboundPossible = (kind === "smtp" && value.imap && value.imap.enabled) || (kind === "m365" && value.m365 && value.m365.inbound);
    if (!inboundPossible) errors.inboundToTickets = "Dafür muss der Eingang (IMAP bzw. Posteingang lesen) eingeschaltet sein.";
  }
  return result(value, errors);
}

// --- interne API: Versand --------------------------------------------------------------------
function addressList(v, field, errors, { required = false } = {}) {
  const list = v === undefined || v === null || v === "" ? [] : Array.isArray(v) ? v : [v];
  const out = [];
  for (const raw of list) {
    const a = line(raw, 254).toLowerCase();
    if (!isEmail(a)) {
      errors[field] = `Ungültige Adresse: ${String(raw).slice(0, 80)}`;
      return [];
    }
    if (!out.includes(a)) out.push(a);
  }
  if (required && out.length === 0) errors[field] = "Mindestens ein Empfänger.";
  if (out.length > MAX_RECIPIENTS) errors[field] = `Höchstens ${MAX_RECIPIENTS} Empfänger.`;
  return out;
}

function messageIdList(v) {
  const list = Array.isArray(v) ? v : v ? String(v).split(/\s+/) : [];
  return list.map((x) => line(x, 500)).filter((x) => /^<[^<>\s]+>$/.test(x)).slice(0, 50);
}

// Anhänge aus base64 (Vertrag 5.2/5.3) — geteilt zwischen validateSend (Aufrufer schickt fertige
// Anhänge) und validateNotify (Aufrufer wie doku/lib/rmm-monthly-report-routes.js hängt ein PDF an
// eine Benachrichtigung). Schreibt `out.attachments`/`errors.attachments`, liefert die Gesamtgröße.
function parseAttachments(src, out, errors) {
  out.attachments = [];
  if (src.attachments !== undefined && !Array.isArray(src.attachments)) {
    errors.attachments = "attachments muss eine Liste sein.";
    return 0;
  }
  let total = 0;
  for (const a of Array.isArray(src.attachments) ? src.attachments.slice(0, 20) : []) {
    const filename = line(a && a.filename, 200).replace(/[\\/]/g, "_");
    const contentType = line(a && a.contentType, 100) || "application/octet-stream";
    const b64 = typeof (a && a.contentBase64) === "string" ? a.contentBase64.replace(/\s+/g, "") : "";
    if (!filename || !b64 || !/^[A-Za-z0-9+/]*={0,2}$/.test(b64)) {
      errors.attachments = "Anhang ohne Dateinamen oder mit ungültigem Inhalt.";
      break;
    }
    if (!/^[\w.+-]+\/[\w.+-]+$/.test(contentType)) {
      errors.attachments = `Ungültiger Inhaltstyp bei ${filename}.`;
      break;
    }
    const content = Buffer.from(b64, "base64");
    total += content.length;
    out.attachments.push({ filename, contentType, content });
  }
  if (Array.isArray(src.attachments) && src.attachments.length > 20) errors.attachments = "Höchstens 20 Anhänge.";
  if (total > MAX_ATTACHMENT_TOTAL) errors.attachments = "Anhänge zusammen höchstens 10 MB.";
  return total;
}

function validateSend(input) {
  const src = input && typeof input === "object" ? input : {};
  const errors = {};
  const value = {
    app: line(src.app, 40).toLowerCase(),
    to: addressList(src.to, "to", errors, { required: true }),
    cc: addressList(src.cc, "cc", errors),
    subject: line(src.subject, MAX_SUBJECT),
    text: str(src.text, MAX_TEXT).replace(/\r\n/g, "\n"),
    html: src.html ? String(src.html).slice(0, MAX_TEXT) : null,
    replyTo: null,
    inReplyTo: null,
    references: messageIdList(src.references),
    signature: src.signature === true,
    attachments: [],
  };
  if (!/^[a-z][a-z0-9-]{0,39}$/.test(value.app)) errors.app = "app fehlt.";
  if (!value.subject) errors.subject = "Betreff fehlt.";
  if (!value.text && !value.html) errors.text = "Text fehlt.";
  if (value.to.length + value.cc.length > MAX_RECIPIENTS) errors.to = `Höchstens ${MAX_RECIPIENTS} Empfänger (An und Cc zusammen).`;
  if (src.replyTo) {
    const r = line(src.replyTo, 254).toLowerCase();
    if (isEmail(r)) value.replyTo = r;
    else errors.replyTo = "Ungültige Antwortadresse.";
  }
  if (src.inReplyTo) {
    const ids = messageIdList([src.inReplyTo]);
    if (ids.length) value.inReplyTo = ids[0];
    else errors.inReplyTo = "In-Reply-To muss eine Message-ID in <…> sein.";
  }
  parseAttachments(src, value, errors);
  return result(value, errors);
}

// --- interne API: notify ----------------------------------------------------------------------
const CHAT_SEVERITIES = { info: "info", warning: "warning", warn: "warning", critical: "critical" };
function validateNotify(input, getEvent) {
  const src = input && typeof input === "object" ? input : {};
  const errors = {};
  const rec = src.recipients && typeof src.recipients === "object" ? src.recipients : {};
  const users = (Array.isArray(rec.users) ? rec.users : []).map((u) => line(u, 150)).filter(Boolean);
  const groups = (Array.isArray(rec.groups) ? rec.groups : []).map((g) => line(g, 150)).filter(Boolean);
  const value = {
    app: line(src.app, 40).toLowerCase(),
    event: line(src.event, 80),
    actor: line(src.actor, 150) || null,
    users: [...new Set(users)].slice(0, 500),
    groups: [...new Set(groups)].slice(0, 20),
    subject: line(src.subject, MAX_SUBJECT),
    text: str(src.text, 20000).replace(/\r\n/g, "\n"),
    url: null,
    dedupeKey: line(src.dedupeKey, 200) || null,
    // Nahtstellen R3: eine App mit eigenem Mailweg (tickets mit TICKETS_SMTP_HOST) will nur den
    // Posteingang füllen — channels: ["inapp"]. Ohne Angabe: Mail und In-App wie bisher.
    inappOnly: false,
    // P14 chat-kanaele: optionale Zusatzangaben für den dritten Kanal „Chat" (Kundenfilter, Schwere).
    // Kaputte Werte entfallen (null), statt die Meldung zu kippen — Mail und Glocke laufen weiter.
    customerId: null,
    customerName: line(src.customerName, 150) || null,
    severity: CHAT_SEVERITIES[String(src.severity == null ? "" : src.severity).trim().toLowerCase()] || null,
  };
  const customerId = line(src.customerId, 80);
  // Erstes Zeichen Buchstabe oder Ziffer: dieselbe Form, die der Kundenkreis (stack-scope) und der
  // Posteingang im Kundenstamm annehmen — sonst lehnte der die Meldung für die Glocke ab.
  if (/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(customerId)) value.customerId = customerId;
  // Kundenkreis (Spec 4.5): die App versichert ausdrücklich, dass Betreff und Text keinen Kunden nennen
  // (z. B. „Wartung des Stacks heute Abend"). Nur dann gehen Meldungen ohne Kundenkennung auch an
  // Gruppenmitglieder mit beschränktem Kundenkreis. Nur `true` zählt; mit Kunde (Kennung oder Name) nie.
  value.noCustomer = src.noCustomer === true && !value.customerId && !value.customerName;
  if (src.channels !== undefined) {
    const ch = Array.isArray(src.channels) ? [...new Set(src.channels.map((c) => String(c)))] : null;
    if (!ch || !ch.length || ch.some((c) => c !== "inapp" && c !== "mail")) errors.channels = "channels: Liste aus \"mail\" und/oder \"inapp\".";
    else value.inappOnly = !ch.includes("mail");
  }
  if (!/^[a-z][a-z0-9-]{0,39}$/.test(value.app)) errors.app = "app fehlt.";
  if (!getEvent(value.event)) errors.event = "Unbekanntes Ereignis.";
  if (!value.users.length && !value.groups.length) errors.recipients = "Keine Empfänger (users oder groups).";
  if (!value.subject) errors.subject = "Betreff fehlt.";
  if (!value.text) errors.text = "Text fehlt.";
  if (src.url) {
    try {
      const u = new URL(String(src.url));
      if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error("x");
      value.url = u.toString().slice(0, 1000);
    } catch {
      errors.url = "url muss mit http(s):// beginnen.";
    }
  }
  // Optionaler Anhang (Vertrag 5.3, z. B. doku's RMM-Monatsbericht): dieselbe Prüfung wie beim
  // direkten Versand, hier optional — die meisten notify()-Aufrufer schicken keinen.
  parseAttachments(src, value, errors);
  return result(value, errors);
}

module.exports = {
  WEEKDAYS, WEEKDAY_LABELS, MAX_ATTACHMENT_TOTAL,
  isEmail, defaultHours, validateCompany, validateMailConfig, validateSend, validateNotify, forbiddenHost, imapSecurity, STACK_SERVICES,
};
