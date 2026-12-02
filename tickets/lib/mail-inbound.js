// E-Mail-Eingang: holt ungelesene Nachrichten aus einem IMAP-Postfach und macht daraus Tickets
// bzw. Kommentare. Die Konfiguration kommt ausschließlich aus der Umgebung
// (TICKETS_IMAP_HOST/PORT/USER/PASS/SECURE/FOLDER); ohne Host ist die Funktion still aus. Das
// Passwort verlässt diese Datei nie — die Verwaltung zeigt nur „eingerichtet / nicht eingerichtet".
//
// Aufteilung mit Absicht: `handleMail()` ist reine Verarbeitung einer bereits geparsten Nachricht
// und wird in den Tests direkt gefüttert; `startPolling()` ist nur die Schleife drumherum
// (imapflow + mailparser). So ist der ganze Regelteil ohne Postfach prüfbar.
const crypto = require("crypto");
// checkMagicBytes() ist eine reine Pufferprüfung ohne Datenbank/Dateisystem-Zugriff (anders als
// der Rest von lib/attachments.js) -- direkt eingebunden statt über einen weiteren Haken, aus
// demselben Grund, aus dem lib/portal-internal.js sie schon direkt aufruft.
const { checkMagicBytes } = require("./attachments");
const { splitMail, splitHtml } = require("./mail-quote");

const POLL_INTERVAL_MS = 60 * 1000;
// Mails darüber werden übersprungen (Datenbank und Platte sollen nicht an einem Versehen hängen).
const MAX_MAIL_BYTES = 20 * 1024 * 1024;
const MAX_ATTACHMENTS_PER_MAIL = 5;
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const MAX_BODY_CHARS = 20000;
const MAX_SUBJECT_CHARS = 200;

function imapConfig() {
  const { TICKETS_IMAP_HOST, TICKETS_IMAP_PORT, TICKETS_IMAP_USER, TICKETS_IMAP_PASS, TICKETS_IMAP_SECURE, TICKETS_IMAP_FOLDER } = process.env;
  if (!TICKETS_IMAP_HOST) return null;
  const port = Number(TICKETS_IMAP_PORT) || 993;
  return {
    host: TICKETS_IMAP_HOST,
    port,
    // Ohne ausdrückliche Angabe gilt: 993 ist TLS, alles andere STARTTLS.
    secure: TICKETS_IMAP_SECURE == null || TICKETS_IMAP_SECURE === "" ? port === 993 : /^(1|true|yes|on)$/i.test(String(TICKETS_IMAP_SECURE)),
    auth: { user: TICKETS_IMAP_USER || "", pass: TICKETS_IMAP_PASS || "" },
    folder: TICKETS_IMAP_FOLDER || "INBOX",
  };
}

function imapConfigured() {
  const cfg = imapConfig();
  return !!(cfg && cfg.host && cfg.auth.user && cfg.auth.pass);
}

// Was die Verwaltung anzeigen darf: kein Passwort, nie.
function imapStatus() {
  const cfg = imapConfig();
  if (!cfg) return { configured: false };
  return {
    configured: imapConfigured(),
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
    user: cfg.auth.user || null,
    folder: cfg.folder,
    passwordSet: !!cfg.auth.pass,
  };
}

// Eigene Adressen, an die nie geantwortet und deren Mails nie verarbeitet werden (Schleifenschutz).
// `extra`: die Adressen der eingerichteten Postfächer (lib/mailboxes.js ownAddresses()).
function ownAddresses(extra) {
  const out = new Set();
  for (const raw of extra || []) {
    const addr = extractAddress(raw);
    if (addr) out.add(addr);
  }
  // Dazu die Absenderadresse des zentralen Konnektors (settings), sobald tickets über ihn sendet.
  // Spät geladen: mail.js braucht diese Datei nicht, ein Kreis entsteht so nicht.
  const central = require("./mail").centralStatus().from;
  for (const raw of [process.env.TICKETS_SMTP_FROM, process.env.TICKETS_IMAP_USER, central]) {
    const addr = extractAddress(raw);
    if (addr) out.add(addr);
  }
  return out;
}

function extractAddress(raw) {
  if (!raw) return "";
  const s = String(raw);
  const angle = s.match(/<([^>]+)>/);
  const candidate = (angle ? angle[1] : s).trim().toLowerCase();
  return candidate.includes("@") ? candidate : "";
}

// Fallback, wenn mailparser keinen Text liefert: Tags strippen. Kein zusätzliches Paket — für die
// Ticketbeschreibung reicht ein lesbarer Fließtext, Formatierung ist hier nicht die Aufgabe.
function htmlToText(html) {
  if (!html) return "";
  return String(html)
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|li|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// Header lesen, egal ob mailparser eine Map, ein Objekt oder nur headerLines geliefert hat.
function headerValue(mail, name) {
  const key = name.toLowerCase();
  const h = mail && mail.headers;
  if (h && typeof h.get === "function") {
    const v = h.get(key);
    if (v != null) return typeof v === "string" ? v : String(v.value || v.text || JSON.stringify(v));
  }
  if (h && typeof h === "object" && h[key] != null) return String(h[key]);
  if (Array.isArray(mail && mail.headerLines)) {
    const line = mail.headerLines.find((l) => String(l.key).toLowerCase() === key);
    if (line) return String(line.line).slice(String(line.line).indexOf(":") + 1).trim();
  }
  return "";
}

const AUTO_SUBJECT_RE = /^\s*(automatische antwort|automatic reply|auto(matische)?[- ]?reply|abwesenheits?notiz|out of office|undeliverable|unzustellbar|delivery status notification|mail delivery failed)/i;

// Auto-Antworten, Verteilerpost und Bounces werden nicht zu Tickets. Liefert den Grund als Text
// (für das Protokoll) oder null.
function autoReplyReason(mail) {
  const autoSubmitted = headerValue(mail, "auto-submitted").trim().toLowerCase();
  if (autoSubmitted && autoSubmitted !== "no") return `Auto-Submitted: ${autoSubmitted}`;
  const precedence = headerValue(mail, "precedence").trim().toLowerCase();
  if (["bulk", "list", "junk", "auto_reply"].includes(precedence)) return `Precedence: ${precedence}`;
  if (headerValue(mail, "x-auto-response-suppress")) return "X-Auto-Response-Suppress";
  if (headerValue(mail, "x-autoreply") || headerValue(mail, "x-autorespond") || headerValue(mail, "x-autoreply-from")) return "X-Autoreply";
  if (headerValue(mail, "list-id") || headerValue(mail, "list-unsubscribe")) return "Verteilerliste";
  const returnPath = headerValue(mail, "return-path").trim();
  if (returnPath === "<>") return "Bounce (leerer Return-Path)";
  const from = senderAddress(mail);
  const local = from.split("@")[0];
  if (["mailer-daemon", "postmaster", "bounce", "bounces"].includes(local)) return `Absender ${local}`;
  if (AUTO_SUBJECT_RE.test(String(mail.subject || ""))) return "Betreff einer Auto-Antwort";
  return null;
}

function senderAddress(mail) {
  if (!mail) return "";
  if (mail.from && typeof mail.from === "object") {
    if (Array.isArray(mail.from.value) && mail.from.value[0]) return String(mail.from.value[0].address || "").toLowerCase();
    if (mail.from.address) return String(mail.from.address).toLowerCase();
    if (mail.from.text) return extractAddress(mail.from.text);
  }
  return extractAddress(mail && mail.from);
}

function senderName(mail) {
  if (!mail || !mail.from || typeof mail.from !== "object") return "";
  if (Array.isArray(mail.from.value) && mail.from.value[0] && mail.from.value[0].name) return String(mail.from.value[0].name).slice(0, 200);
  if (mail.from.name) return String(mail.from.name).slice(0, 200);
  return "";
}

// "[T-1234] Re: Drucker" → 1234. Nur die erste Fundstelle zählt; eine Nummer irgendwo im Text
// reicht ausdrücklich nicht, sonst hängt sich jedes zitierte Ticket an.
function parseTicketNumber(subject) {
  const m = String(subject || "").match(/\[\s*T-(\d{1,9})\s*\]/i);
  return m ? Number(m[1]) : null;
}

// Ohne Message-ID (kommt vor) wird eine stabile Ersatz-ID aus Absender, Betreff und Datum
// gebildet: dieselbe Mail zweimal gelesen ergibt denselben Wert und damit keine Dublette.
function messageIdOf(mail) {
  const raw = String((mail && mail.messageId) || "").trim();
  if (raw) return raw.slice(0, 500);
  // Grundlage: Absender, Betreff, Datum und Anfang des Textes (ersatzweise des HTML-Teils) — so
  // ergibt auch eine erneut gelieferte Mail ohne Message-ID (zentraler Eingang nach Zeitüberschreitung)
  // kein zweites Ticket.
  const body = mail && mail.text ? String(mail.text) : mail && mail.html ? String(mail.html) : "";
  const date = mail && mail.date ? new Date(mail.date).getTime() : NaN;
  const basis = `${senderAddress(mail)}|${(mail && mail.subject) || ""}|${Number.isFinite(date) ? date : ""}|${body.slice(0, 500)}`;
  return `<sha256-${crypto.createHash("sha256").update(basis).digest("hex").slice(0, 32)}@tickets.local>`;
}

function bodyText(mail) {
  const text = mail && mail.text ? String(mail.text).trim() : "";
  const fromHtml = text ? "" : htmlToText(mail && mail.html);
  return (text || fromHtml || "(kein Text)").slice(0, MAX_BODY_CHARS);
}

// Weitergeleitete Mails (Betreff „Fwd:“/„WG:“) behalten ihren Text ungekürzt: dort IST das Zitat der
// eigentliche Inhalt.
const FORWARD_SUBJECT_RE = /^\s*(fwd?|wg|weiterleitung|tr|rv)\s*:/i;

// Sichtbarer Text, abgetrennter Rest (Zitat, Signatur) und — nur wenn etwas abgetrennt wurde — der
// unveränderte Originaltext. Kürzen darf nie etwas kosten: der Originaltext bleibt am Ticket.
function bodyParts(mail, { fold = true } = {}) {
  const text = mail && mail.text ? String(mail.text).trim() : "";
  let full = "";
  let visible = "";
  let folded = "";
  if (text) {
    full = text;
    const r = fold ? splitMail(text) : { visible: text, folded: "" };
    ({ visible, folded } = r);
  } else if (mail && mail.html) {
    const r = fold ? splitHtml(mail.html, htmlToText) : { full: htmlToText(mail.html), visible: htmlToText(mail.html), folded: "" };
    ({ full, visible, folded } = r);
  }
  full = full.slice(0, MAX_BODY_CHARS);
  visible = visible.slice(0, MAX_BODY_CHARS);
  folded = folded.slice(0, MAX_BODY_CHARS);
  const body = visible || full || "(kein Text)";
  return { body, folded: folded || null, full: folded ? full : null };
}

// An/Cc/Delivered-To — worüber ein Postfach als Ziel der Mail erkannt wird.
function recipientAddresses(mail) {
  const out = new Set();
  for (const field of [mail && mail.to, mail && mail.cc]) {
    const groups = Array.isArray(field) ? field : field ? [field] : [];
    for (const g of groups) {
      for (const v of (g && g.value) || []) if (v && v.address) out.add(String(v.address).toLowerCase());
    }
  }
  for (const name of ["delivered-to", "x-original-to", "envelope-to"]) {
    const a = extractAddress(headerValue(mail, name));
    if (a) out.add(a);
  }
  return [...out];
}

function mailSize(mail) {
  if (mail && Number.isFinite(mail.size)) return mail.size;
  const attachments = (mail && mail.attachments) || [];
  const attachmentBytes = attachments.reduce((sum, a) => sum + (Number(a.size) || (a.content ? a.content.length : 0)), 0);
  return String((mail && mail.text) || "").length + String((mail && mail.html) || "").length + attachmentBytes;
}

// Anhänge einer Mail, gefiltert auf dieselben Grenzen wie beim Upload über die Oberfläche.
// `rejected` (Nutzerentscheidung 2026-09-24, Inhaltsprüfung): Namen der Anhänge, deren Bytes
// nicht zur behaupteten Endung passen (checkMagicBytes()) -- die MAIL selbst wird deswegen nicht
// verworfen, nur dieser eine Anhang; handleMail() unten trägt dafür einen Hinweis in den
// Ticketverlauf ein. Endungs-/MIME-Fehlschläge (verdict.error) bleiben wie bisher ohne Hinweis
// still weg -- das ist die schon bestehende Whitelist-Prüfung, kein neues Verhalten.
function usableAttachments(mail, check) {
  const out = [];
  const rejected = [];
  for (const a of (mail && mail.attachments) || []) {
    if (out.length >= MAX_ATTACHMENTS_PER_MAIL) break;
    if (a.contentDisposition === "inline" && a.related) continue;
    const content = a.content && Buffer.isBuffer(a.content) ? a.content : a.content ? Buffer.from(a.content) : null;
    if (!content || content.length === 0 || content.length > MAX_ATTACHMENT_BYTES) continue;
    const verdict = check({ filename: a.filename, mime: a.contentType, size: content.length });
    if (verdict.error) continue;
    if (!checkMagicBytes(content, verdict.extension)) { rejected.push(verdict.filename); continue; }
    out.push({ filename: verdict.filename, mime: verdict.mime, size: content.length, content });
  }
  return { attachments: out, rejected };
}

// Review 2026-09-24, Befund 3 (Mail-Eingang/Spoofing): contact_central_id ("dieser Ansprechpartner
// hat gemeldet", steuert u. a. die Portal-Sichtweite "own") darf nur automatisch gesetzt werden,
// wenn der EIGENE Mail-Eingang die Echtheit des Absenders bestätigt hat -- sonst könnte jeder mit
// einer gefälschten Absenderadresse sich als Kontakt eines Kunden ausgeben. Verlässlich heißt: ein
// `Authentication-Results`-Header mit `dmarc=pass`, ODER `dkim=pass` UND eine zur Absenderdomain
// passende `header.d=`. OHNE einen solchen Header wird NIE automatisch zugeordnet (ein Techniker
// ordnet dann manuell zu, siehe docs/module/tickets.md).
//
// Audit 2026-12-02 (K10/K11): Gewertet wird NUR der oberste Authentication-Results-Header — den
// setzt der eigene Eingangs-MTA zuletzt, also ganz oben. Weiter unten stehende Header kann der
// Absender selbst in die Mail schreiben. Und dkim=pass zählt nur, wenn header.d= IM SELBEN
// Ergebnis-Eintrag genau die Absenderdomain ist (nicht irgendein anderer Eintrag, nicht
// „kunde.tld.evil.test“).
function topAuthResults(mail) {
  if (Array.isArray(mail && mail.headerLines)) {
    const line = mail.headerLines.find((l) => String(l && l.key).toLowerCase() === "authentication-results");
    if (line) return String(line.line).slice(String(line.line).indexOf(":") + 1);
  }
  const h = mail && mail.headers;
  let raw = h && typeof h.get === "function" ? h.get("authentication-results") : null;
  if (Array.isArray(raw)) raw = raw[0]; // mailparser: mehrere Header als Liste, oberster zuerst
  if (raw == null) return "";
  return String(typeof raw === "string" ? raw : (raw.text || raw.value || ""));
}
// Ergebnis-Einträge (RFC 8601: authserv-id; methode=ergebnis eigenschaft=wert …; …) ohne Kommentare.
function authResultEntries(value) {
  const parts = String(value || "").replace(/\([^()]*\)/g, " ").toLowerCase().split(";");
  return parts.slice(1).map((part) => {
    const tokens = part.trim().split(/\s+/).filter(Boolean);
    const [method, result] = (tokens[0] || "").split("=");
    const props = {};
    for (const t of tokens.slice(1)) {
      const i = t.indexOf("=");
      if (i > 0) props[t.slice(0, i)] = t.slice(i + 1).replace(/^"|"$/g, "");
    }
    return { method, result, props };
  });
}
function mxAuthenticated(mail, fromAddress) {
  const domain = (String(fromAddress || "").split("@")[1] || "").trim().toLowerCase();
  if (!domain) return false;
  for (const e of authResultEntries(topAuthResults(mail))) {
    if (e.result !== "pass") continue;
    if (e.method === "dmarc" && (!e.props["header.from"] || e.props["header.from"] === domain)) return true;
    if (e.method === "dkim" && e.props["header.d"] === domain) return true;
  }
  return false;
}

// Verarbeitet eine geparste Nachricht. `hooks` kapselt alles, was Datenbank oder Dateisystem
// anfasst — damit ist diese Funktion ohne Postfach und ohne Server testbar:
//   recordMessage({ messageId, ticketId, commentId, from, subject, outcome })
//   findMessage(messageId) -> row | null
//   findTicketByNumber(number) -> ticket | null
//   senderBelongsToTicket(ticket, fromAddress) -> boolean (Review 2026-09-24, Befund 3)
//   createTicketFromMail({ customerId, title, description, reporterName, reporterEmail, lookupSource, mxAuthenticated, mismatchedNumber })
//   addComment({ ticketId, body, author, verified }) -> { id, ticketId? }  (ticketId: wo die Antwort hängt;
//     verified=false: Absender nicht authentifiziert -> nur markierter Kommentar, keine Statuswirkung)
//   saveAttachment({ ticketId, commentId, filename, mime, size, content })
//   noteAttachmentRejected({ ticketId, filename }) -- Nutzerentscheidung 2026-09-24 (Inhaltsprüfung):
//     ein Anhang, dessen Bytes nicht zur Endung passen, fällt weg, ohne die Mail zu verwerfen; das
//     hier trägt einen Hinweis in den Ticketverlauf ein, damit es nicht unbemerkt bleibt.
//   lookupCustomer(email) -> Promise<{ customerId, source }> | { customerId, source } | null
//   unassignedCustomerId() -> number
//   confirm(ticket) -> Promise
async function handleMail(mail, hooks, opts = {}) {
  const messageId = messageIdOf(mail);
  const from = senderAddress(mail);
  const subject = String((mail && mail.subject) || "").replace(/[\r\n\t]+/g, " ").trim().slice(0, MAX_SUBJECT_CHARS);

  if (hooks.findMessage(messageId)) return { action: "dublette", messageId };

  // Postfach: das, aus dem die Mail abgerufen wurde (opts.mailbox), sonst das über die
  // Empfängeradresse erkannte. Ohne Treffer (oder ohne Postfächer) gilt der bisherige Eingang.
  let mailbox = opts.mailbox || null;
  if (!mailbox && hooks.findMailboxByRecipients) {
    try { mailbox = hooks.findMailboxByRecipients(recipientAddresses(mail)) || null; } catch (err) { console.error("tickets: Postfach-Zuordnung fehlgeschlagen:", (err && err.message) || err); }
  }

  const record = (outcome, extra = {}) => {
    hooks.recordMessage({ messageId, ticketId: extra.ticketId || null, commentId: extra.commentId || null, from, subject, outcome, mailboxId: mailbox ? mailbox.id : null });
    return { action: outcome, messageId, ...extra };
  };

  if (ownAddresses(hooks.ownMailboxAddresses ? hooks.ownMailboxAddresses() : []).has(from)) return record("schleife");
  const size = mailSize(mail);
  if (size > MAX_MAIL_BYTES) return record("zu_gross");
  const auto = autoReplyReason(mail);
  if (auto) return record("auto_antwort", { reason: auto });
  if (!from) return record("ohne_absender");

  const parts = bodyParts(mail, { fold: !FORWARD_SUBJECT_RE.test(subject) });
  const body = parts.body;
  const { attachments, rejected } = usableAttachments(mail, hooks.checkFile);
  const noteRejected = (ticketId) => {
    if (!hooks.noteAttachmentRejected) return;
    for (const filename of rejected) {
      try { hooks.noteAttachmentRejected({ ticketId, filename }); } catch (err) { console.error("tickets: Hinweis zu abgelehntem Anhang fehlgeschlagen:", (err && err.message) || err); }
    }
  };

  // Fall 1: Betreff trägt eine Ticketnummer → öffentlicher Kommentar am bestehenden Ticket -- ABER
  // NUR, wenn der Absender zu diesem Ticket/Kunden gehört (Review 2026-09-24, Befund 3): sonst
  // könnte jeder mit einer geratenen oder aus einer weitergeleiteten Mail abgelesenen Ticketnummer
  // im Betreff einem FREMDEN Kunden eine Nachricht "unterschieben", die dort als öffentlicher
  // Kommentar sichtbar wird (Statuslink /t/, Kundenportal). "Gehört dazu" heißt: Absender ist
  // `reporter_email`, ODER ein Kontakt des Ticket-Kunden, ODER dieselbe Domain wie ein Kontakt des
  // Kunden (hooks.senderBelongsToTicket()). Gehört der Absender nicht dazu, entsteht stattdessen
  // ein neues, nicht zugeordnetes Ticket -- die genannte Nummer bleibt als Hinweis im Verlauf.
  const number = parseTicketNumber(subject);
  let mismatchedNumber = null;
  if (number != null) {
    const ticket = hooks.findTicketByNumber(number);
    if (ticket) {
      if (hooks.senderBelongsToTicket(ticket, from)) {
        // Opus-Review portal-rechte: auch der Kommentarpfad prüft die Absender-Authentifizierung.
        // Ohne bestandene Prüfung hängt die Mail nur als "nicht verifiziert" markierter Kommentar
        // an -- ohne Statuswechsel, Wiedereröffnung, Folgevorgang oder Friständerung (server.js).
        const verified = mxAuthenticated(mail, from);
        const comment = hooks.addComment({ ticketId: ticket.id, body, author: from, verified, folded: parts.folded, full: parts.full });
        // Die Antwort kann an einem Folgevorgang hängen (server.js onCustomerReply, Tiefe-Audit A3
        // Paket 4) -- Anhänge und Protokoll folgen dem Ticket, das der Haken zurückgibt.
        const target = comment.ticketId || ticket.id;
        for (const a of attachments) hooks.saveAttachment({ ticketId: target, commentId: comment.id, ...a });
        noteRejected(target);
        return record("kommentar", { ticketId: target, commentId: comment.id, attachments: attachments.length });
      }
      mismatchedNumber = number;
    }
    // Nummer unbekannt (gelöscht oder erfunden) oder Absender gehört nicht dazu: als neues Ticket
    // aufnehmen, nichts verwerfen.
  }

  // Fall 2: neues Ticket. Kunde über die gekapselte Zuordnung, sonst der Sammelkunde. `await`,
  // weil die Zuordnung seit dem Kundenstamm-Anschluss erst zentral, dann lokal sucht (Netzaufruf).
  let match = await hooks.lookupCustomer(from);
  // Routing (Regeln + Vorgaben des Postfachs). Der bestehende Kundenabgleich (Kontakt, Domain) hat
  // Vorrang; erst wenn er nichts findet, kann eine Regel „Absender-Domain → Kunde" greifen.
  let route = null;
  if (hooks.routeMail) {
    try { route = hooks.routeMail({ mailbox, from, subject }) || null; } catch (err) { console.error("tickets: Routing fehlgeschlagen:", (err && err.message) || err); }
  }
  if (!match && route && route.customerId) match = { customerId: route.customerId, source: "regel" };
  const customerId = match ? match.customerId : hooks.unassignedCustomerId();
  const ticket = hooks.createTicketFromMail({
    customerId,
    title: subject || "(kein Betreff)",
    description: body,
    reporterName: senderName(mail) || from,
    reporterEmail: from,
    lookupSource: match ? match.source : "unzugeordnet",
    mxAuthenticated: mxAuthenticated(mail, from),
    mismatchedNumber,
    mailbox,
    route,
    folded: parts.folded,
    full: parts.full,
  });
  if (!ticket) return record("fehler");
  for (const a of attachments) hooks.saveAttachment({ ticketId: ticket.id, commentId: null, ...a });
  noteRejected(ticket.id);
  const result = record("ticket", { ticketId: ticket.id, attachments: attachments.length, assigned: !!match });
  // Eingangsbestätigung NICHT abwarten: die Weitergabe (settings, IMAP-Abruf) soll sofort ihr
  // Ergebnis bekommen und nicht am Mailversand hängen. Ein Fehler landet im Log.
  if (hooks.confirm) {
    try {
      Promise.resolve(hooks.confirm(ticket)).catch((err) => console.error("tickets: Eingangsbestätigung fehlgeschlagen:", (err && err.message) || err));
    } catch (err) {
      console.error("tickets: Eingangsbestätigung fehlgeschlagen:", err.message);
    }
  }
  return result;
}

// Nachricht aus dem zentralen Eingang (settings, Vertrag Einstellungen 5.5) in die Form bringen,
// die handleMail() von mailparser kennt. Geprüft wird nur die FORM (Typen, Base64, Anzahl) — eine
// formal kaputte Nachricht ist dauerhaft kaputt (4xx). Inhaltliche Regeln (Größe, Auto-Antwort,
// ohne Absender, Anhang-Whitelist) bleiben bei handleMail() und gelten als „verarbeitet".
// `headers` ({name: wert}) ist optional; ohne sie greift die Auto-Antwort-Erkennung nur über
// Betreff und Absender.
const MAX_CONTRACT_ATTACHMENTS = 50;
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

function contractAddress(raw, field) {
  if (raw == null) return { value: null };
  if (typeof raw === "string") return { value: { address: raw.trim(), name: "" } };
  if (typeof raw !== "object" || Array.isArray(raw)) return { error: `${field}: Adresse erwartet` };
  if (raw.address != null && typeof raw.address !== "string") return { error: `${field}.address: Text erwartet` };
  if (raw.name != null && typeof raw.name !== "string") return { error: `${field}.name: Text erwartet` };
  return { value: { address: String(raw.address || "").trim(), name: String(raw.name || "").slice(0, 200) } };
}

function contractAddressList(raw, field) {
  if (raw == null) return { value: [] };
  if (!Array.isArray(raw)) return { error: `${field}: Liste erwartet` };
  const out = [];
  for (const entry of raw.slice(0, 200)) {
    const a = contractAddress(entry, field);
    if (a.error) return a;
    if (a.value) out.push(a.value);
  }
  return { value: out };
}

function fromContract(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { error: "Nachricht erwartet" };
  for (const key of ["messageId", "subject", "text", "html", "inReplyTo", "date"]) {
    if (body[key] != null && typeof body[key] !== "string") return { error: `${key}: Text erwartet` };
  }
  if (body.date && Number.isNaN(new Date(body.date).getTime())) return { error: "date: kein gültiges Datum" };
  if (body.references != null && (!Array.isArray(body.references) || body.references.some((r) => typeof r !== "string"))) {
    return { error: "references: Liste von Texten erwartet" };
  }
  if (body.headers != null && (typeof body.headers !== "object" || Array.isArray(body.headers))) return { error: "headers: Objekt erwartet" };
  const from = contractAddress(body.from, "from");
  if (from.error) return from;
  const to = contractAddressList(body.to, "to");
  if (to.error) return to;
  const cc = contractAddressList(body.cc, "cc");
  if (cc.error) return cc;
  const attachments = [];
  if (body.attachments != null) {
    if (!Array.isArray(body.attachments)) return { error: "attachments: Liste erwartet" };
    if (body.attachments.length > MAX_CONTRACT_ATTACHMENTS) return { error: "attachments: zu viele Anhänge" };
    for (const a of body.attachments) {
      if (!a || typeof a !== "object") return { error: "attachments: Objekt erwartet" };
      if (typeof a.contentBase64 !== "string" || !BASE64_RE.test(a.contentBase64.replace(/\s+/g, ""))) return { error: "attachments: contentBase64 ungültig" };
      if (a.filename != null && typeof a.filename !== "string") return { error: "attachments: filename Text erwartet" };
      if (a.contentType != null && typeof a.contentType !== "string") return { error: "attachments: contentType Text erwartet" };
      const content = Buffer.from(a.contentBase64, "base64");
      attachments.push({ filename: a.filename || "anhang", contentType: a.contentType || "application/octet-stream", content, size: content.length });
    }
  }
  const headers = new Map();
  for (const [k, v] of Object.entries(body.headers || {})) {
    if (v != null) headers.set(String(k).toLowerCase(), String(v));
  }
  const mail = {
    messageId: body.messageId || "",
    from: from.value ? { value: [from.value] } : null,
    to: { value: to.value },
    cc: { value: cc.value },
    subject: body.subject || "",
    date: body.date ? new Date(body.date) : null,
    text: body.text || "",
    html: body.html || "",
    inReplyTo: body.inReplyTo || "",
    references: body.references || [],
    headers,
    attachments,
  };
  return { mail };
}

// Ein Durchlauf über das Postfach: nur UNSEEN, danach \Seen setzen (nie löschen). Fehler landen
// im Log und beenden nur diesen Durchlauf — der nächste versucht es in 60 s wieder.
// `target` ({ cfg, mailbox }) ruft statt des Umgebungskontos ein Postfach aus lib/mailboxes.js ab.
async function pollOnce(hooks, deps = {}, target = {}) {
  const cfg = target.cfg || imapConfig();
  const usable = target.cfg ? !!(cfg.host && cfg.auth.user && cfg.auth.pass) : imapConfigured();
  if (!usable) return { skipped: "nicht eingerichtet" };
  const { ImapFlow } = deps.imapflow || require("imapflow");
  const { simpleParser } = deps.mailparser || require("mailparser");
  const client = new ImapFlow({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
    auth: cfg.auth,
    ...(cfg.tls ? { tls: cfg.tls } : {}),
    logger: false,
    // Der Dienst läuft weiter, wenn das Postfach klemmt — kein Warten über den Takt hinaus.
    socketTimeout: 45000,
  });
  const summary = { processed: 0, results: [] };
  await client.connect();
  try {
    const lock = await client.getMailboxLock(cfg.folder);
    try {
      for await (const message of client.fetch({ seen: false }, { source: true, uid: true, size: true })) {
        if (!message.source) continue;
        if (Number(message.size) > MAX_MAIL_BYTES) {
          await client.messageFlagsAdd({ uid: String(message.uid) }, ["\\Seen"], { uid: true });
          continue;
        }
        try {
          const parsed = await simpleParser(message.source);
          parsed.size = Number(message.size) || message.source.length;
          summary.results.push(await handleMail(parsed, hooks, { mailbox: target.mailbox || null }));
          summary.processed += 1;
        } catch (err) {
          console.error("tickets: E-Mail konnte nicht verarbeitet werden:", err.message);
        }
        // Auch eine nicht verwertbare Mail wird gelesen markiert, sonst läuft sie in jeder Runde
        // erneut auf. Gelöscht wird nie — das Postfach bleibt die Quelle der Wahrheit.
        await client.messageFlagsAdd({ uid: String(message.uid) }, ["\\Seen"], { uid: true });
      }
    } finally {
      lock.release();
    }
  } finally {
    await client.logout().catch(() => {});
  }
  return summary;
}

// Takt alle 60 s, unref() — ein laufender Timer darf den Prozess nicht am Beenden hindern
// (Tests, `docker stop`). Läuft nie zwei Durchläufe parallel.
function startPolling(hooks, { intervalMs = POLL_INTERVAL_MS, deps, ready } = {}) {
  if (!imapConfigured()) return null;
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      if (ready) await ready();
      await pollOnce(hooks, deps);
    } catch (err) {
      console.error("tickets: E-Mail-Abruf fehlgeschlagen:", err.message);
    } finally {
      running = false;
    }
  };
  const timer = setInterval(tick, intervalMs);
  if (typeof timer.unref === "function") timer.unref();
  setTimeout(tick, 2000).unref();
  return timer;
}

module.exports = {
  POLL_INTERVAL_MS, MAX_MAIL_BYTES, MAX_ATTACHMENTS_PER_MAIL,
  imapConfig, imapConfigured, imapStatus, htmlToText, headerValue, autoReplyReason,
  senderAddress, senderName, parseTicketNumber, messageIdOf, bodyText, bodyParts, recipientAddresses, usableAttachments,
  handleMail, pollOnce, startPolling, extractAddress, ownAddresses, fromContract, mxAuthenticated,
};
