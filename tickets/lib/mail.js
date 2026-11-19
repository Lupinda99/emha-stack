// Ausgehende E-Mail: Eingangsbestätigung und Lösungsmeldung an den Melder, Antworten aus dem
// Ticket heraus und die Benachrichtigung an Techniker. Absender/Betreff tragen BRAND_NAME.
//
// Versandweg in fester Reihenfolge (Vertrag Einstellungen, Abschnitt 5):
//   1. eigener Umgebungs-SMTP (TICKETS_SMTP_HOST, _PORT, _FROM) — bestehende Installationen
//      bleiben genau so, wie sie sind;
//   2. zentraler Konnektor im Dienst `settings` (lib/stack-mail.js, SETTINGS_INTERNAL_SECRET);
//   3. kein Versand — jeder Versandaufruf ist dann ein stilles Nichts.
// Ob der zentrale Konnektor eingerichtet ist, fragt refreshCentralStatus() ab und merkt es sich,
// weil emailAvailable() synchron an vielen Stellen gefragt wird (Oberfläche, Validierung).
const fs = require("fs");
const nodemailer = require("nodemailer");
const stackMail = require("@emha/stack-core/stack-mail");
const ssrf = require("@emha/stack-core/ssrf-guard");

const CENTRAL_STATUS_INTERVAL_MS = 60 * 1000;
// Summe der Anhänge, die zum zentralen Konnektor gehen dürfen (Vertrag 5.2).
const CENTRAL_ATTACHMENT_BYTES = 10 * 1024 * 1024;
let central = { configured: false, from: null, inbound: false, checkedAt: 0 };

function smtpConfig() {
  const { TICKETS_SMTP_HOST, TICKETS_SMTP_PORT, TICKETS_SMTP_USER, TICKETS_SMTP_PASS, TICKETS_SMTP_FROM } = process.env;
  if (!TICKETS_SMTP_HOST || !TICKETS_SMTP_PORT || !TICKETS_SMTP_FROM) return null;
  return {
    host: TICKETS_SMTP_HOST,
    port: Number(TICKETS_SMTP_PORT),
    secure: Number(TICKETS_SMTP_PORT) === 465,
    auth: TICKETS_SMTP_USER ? { user: TICKETS_SMTP_USER, pass: TICKETS_SMTP_PASS || "" } : undefined,
    // Ohne Grenzen wartet nodemailer bei einem hängenden Server minutenlang (Vorgabe bis 10 min).
    // Ein Mailserver, der nach 20 s nicht grüßt oder 30 s schweigt, ist für uns nicht erreichbar.
    connectionTimeout: 20000,
    greetingTimeout: 20000,
    socketTimeout: 30000,
    from: TICKETS_SMTP_FROM,
  };
}

function envSmtpAvailable() {
  return smtpConfig() !== null;
}

function centralConfigured() {
  return !!process.env.SETTINGS_INTERNAL_SECRET && central.configured;
}

// "umgebung" | "zentral" | null — für Oberfläche, Benachrichtigungen und Tests.
function mailRoute() {
  if (envSmtpAvailable()) return "umgebung";
  if (centralConfigured()) return "zentral";
  return null;
}

function emailAvailable() {
  return mailRoute() !== null;
}

// Absenderadresse des gerade gültigen Weges (Mail-Protokoll, Schleifenschutz im Eingang).
function fromAddress() {
  if (envSmtpAvailable()) return process.env.TICKETS_SMTP_FROM;
  return centralConfigured() ? central.from : null;
}

function centralStatus() {
  return { ...central };
}

// Fragt settings nach dem Konnektor. Ein Fehler (Dienst weg, kein Secret) heißt „nicht
// eingerichtet" — nie eine Ausnahme.
async function refreshCentralStatus() {
  const r = await stackMail.mailStatus();
  central = r.ok
    ? { configured: r.configured, from: r.from, inbound: r.inbound, checkedAt: Date.now() }
    : { configured: false, from: null, inbound: false, checkedAt: Date.now() };
  return centralStatus();
}

// Für Tests: Zustand direkt setzen, ohne settings zu fragen.
function setCentralStatus(next) {
  central = { configured: false, from: null, inbound: false, checkedAt: Date.now(), ...(next || {}) };
}

// Takt für den Abgleich (unref'd, hält den Prozess nicht am Leben). Ohne Secret gar nicht erst.
function startCentralStatusPolling(intervalMs = CENTRAL_STATUS_INTERVAL_MS) {
  if (!process.env.SETTINGS_INTERNAL_SECRET) return null;
  const tick = () => refreshCentralStatus().catch(() => {});
  tick();
  const timer = setInterval(tick, intervalMs);
  if (typeof timer.unref === "function") timer.unref();
  return timer;
}

// Der Transport ist austauschbar, damit die Tests den Versand prüfen können, ohne dass je eine
// Verbindung aufgebaut wird. Im Betrieb ist das immer nodemailer.
let transportFactory = (cfg) => nodemailer.createTransport(cfg);
function setTransportFactory(fn) {
  transportFactory = fn || ((cfg) => nodemailer.createTransport(cfg));
}
// Für „Verbindung prüfen" (lib/mailboxes.js): derselbe austauschbare Transport wie beim Versand.
function createTransport(cfg) {
  return transportFactory(cfg);
}

function brandName() {
  return process.env.BRAND_NAME || process.env.DOMAIN || "localhost";
}

function ticketLabel(number) {
  return `T-${number}`;
}

// Betreffzeile einer Antwort: die Nummer in eckigen Klammern ist der Anker, an dem der
// E-Mail-Eingang die Antwort des Kunden wieder dem Ticket zuordnet.
function replySubject(ticket) {
  return `[${ticketLabel(ticket.number)}] ${ticket.title}`;
}

function withSignature(text, signature) {
  const sig = String(signature || "").trim();
  return sig ? `${text}\n\n-- \n${sig}` : text;
}

// `statusUrl` ist der Link zum Nachschauen -- entweder der öffentliche Statuslink (server.js,
// /t/:token) oder, wenn der Melder ein Portal-Kontakt mit Zugang ist, der Kundenportal-Link
// (server.js contactLinkFor()). Fehlt er (ältere Tickets, kein PUBLIC_BASE_URL), bleibt die Mail
// einfach ohne Zeile. Gemeinsam für die Vorlagenmails (angelegt/gelöst) unten UND für sendReply().
function statusLine(url) {
  return url ? `\n\nStand jederzeit nachsehen und antworten:\n${url}` : "";
}

function buildMessage(kind, ticket, options = {}) {
  const brand = brandName();
  const label = ticketLabel(ticket.number);
  const statusLineText = statusLine(options.statusUrl);
  if (kind === "created") {
    return {
      subject: `[${label}] Anfrage eingegangen: ${ticket.title}`,
      text: `Guten Tag ${ticket.reporter_name || ""},\n\nIhre Anfrage ist bei ${brand} eingegangen und hat die Ticketnummer ${label} erhalten.\n\nBetreff: ${ticket.title}\n\nBitte geben Sie bei Rückfragen diese Nummer an.${statusLineText}\n\n${brand}`,
    };
  }
  if (kind === "resolved") {
    return {
      subject: `[${label}] Gelöst: ${ticket.title}`,
      text: `Guten Tag ${ticket.reporter_name || ""},\n\nIhr Ticket ${label} („${ticket.title}“) wurde als gelöst markiert.\n\nSollte das Problem weiterhin bestehen, antworten Sie bitte unter Angabe der Ticketnummer.${statusLineText}\n\n${brand}`,
    };
  }
  return null;
}

// Nachricht im nodemailer-Format → Vertrag 5.2. Anhänge liegen als Pfad vor und werden erst hier
// gelesen; was über die 10-MB-Grenze ginge, bleibt weg (der Aufrufer hat ohnehin schon gekürzt).
function toCentralMessage(message) {
  const out = {
    app: "tickets",
    to: (Array.isArray(message.to) ? message.to : [message.to]).filter(Boolean),
    subject: message.subject,
    text: message.text,
  };
  if (message.replyTo) out.replyTo = message.replyTo;
  if (message.inReplyTo) out.inReplyTo = message.inReplyTo;
  if (message.references && message.references.length) out.references = message.references;
  const attachments = [];
  let budget = CENTRAL_ATTACHMENT_BYTES;
  for (const a of message.attachments || []) {
    let content;
    try {
      content = a.content ? Buffer.from(a.content) : fs.readFileSync(a.path);
    } catch (err) {
      console.error(`tickets: Anhang ${a.filename} konnte nicht gelesen werden:`, err.message);
      continue;
    }
    if (content.length > budget) continue;
    budget -= content.length;
    attachments.push({ filename: a.filename, contentType: a.contentType || "application/octet-stream", contentBase64: content.toString("base64") });
  }
  if (attachments.length) out.attachments = attachments;
  return out;
}

// Best-effort: ein Zustellfehler wird protokolliert, aber nie zum Anfragefehler — die
// Ticketaktion selbst ist da schon gespeichert. Liefert {messageId} bzw. das nodemailer-Ergebnis
// oder null.
//
// `mailbox` (lib/mailboxes.js outboundFor()): das Postfach, über das das Ticket einging. Hat es einen
// eigenen SMTP-Zugang, geht die Mail von seiner Adresse raus; sonst über den allgemeinen Weg mit
// der Postfach-Adresse als Antwortadresse (Reply-To), damit die Antwort des Kunden dort ankommt.
async function sendMail(message, context, { mailbox = null } = {}) {
  if (mailbox && mailbox.smtp) {
    try {
      // Ziel festnageln wie beim Abruf (lib/mailboxes.js pinSmtpConfig): keine internen Adressen.
      const ip = await ssrf.resolveTarget(mailbox.smtp.host);
      const transporter = transportFactory({ ...mailbox.smtp, host: ip, tls: { servername: mailbox.smtp.host } });
      const info = await transporter.sendMail({ from: { name: mailbox.name || "", address: mailbox.address }, ...message });
      return info || {};
    } catch (err) {
      console.error(`tickets: E-Mail-Versand (${context}) über das Postfach „${mailbox.name}“ fehlgeschlagen:`, err.message);
      return null;
    }
  }
  if (mailbox && mailbox.address && !message.replyTo) message = { ...message, replyTo: mailbox.address };
  const cfg = smtpConfig();
  if (cfg) {
    try {
      const transporter = transportFactory(cfg);
      const info = await transporter.sendMail({ from: cfg.from, ...message });
      return info || {};
    } catch (err) {
      console.error(`tickets: E-Mail-Versand (${context}) fehlgeschlagen:`, err.message);
      return null;
    }
  }
  if (!process.env.SETTINGS_INTERNAL_SECRET) return null;
  const r = await stackMail.sendMail(toCentralMessage(message));
  if (!r.ok) {
    // „kein-konnektor" ist der Normalfall einer Installation ohne Mail — kein Fehlerlärm im Log.
    if (r.reason !== "kein-konnektor") console.error(`tickets: E-Mail-Versand über den zentralen Konnektor (${context}) fehlgeschlagen: ${r.reason}`);
    if (r.status === 503) central = { ...central, configured: false };
    return null;
  }
  return { messageId: r.messageId };
}

// Automatische Mails tragen die Kennzeichnung, an der andere Systeme (und unser eigener Eingang)
// Auto-Antworten erkennen — so entsteht keine Mail-Schleife (RFC 3834). Der zentrale Konnektor
// kennt keine freien Kopfzeilen; dort schützt der Eingang über Absenderadresse und Betreff.
const AUTO_HEADERS = { "Auto-Submitted": "auto-generated", "X-Auto-Response-Suppress": "All" };

function canSend(mailbox) {
  return emailAvailable() || !!(mailbox && mailbox.smtp);
}

async function notify(kind, ticket, options = {}) {
  if (!canSend(options.mailbox) || !ticket || !ticket.reporter_email) return false;
  const msg = buildMessage(kind, ticket, options);
  if (!msg) return false;
  const info = await sendMail({ to: ticket.reporter_email, subject: msg.subject, text: withSignature(msg.text, options.signature), headers: AUTO_HEADERS }, `${kind} an Melder von ${ticketLabel(ticket.number)}`, { mailbox: options.mailbox || null });
  return info ? { messageId: info.messageId || null } : false;
}

// Antwort aus dem Ticket an den Melder. `attachments` sind bereits geprüfte Dateien
// ({ filename, path, contentType? }); `inReplyTo`/`references` stammen aus der letzten Mail des
// Threads, damit der Mailclient des Kunden die Antwort einsortiert.
//
// `statusUrl` (Bugfix "keine doppelte Mail", Nutzerentscheidung 2026-09-24): server.js übergibt
// hier denselben Link, den contactLinkFor() für die Vorlagenmails (angelegt/gelöst) schon liefert
// -- bei einem Melder mit Portalzugang der Kundenportal-Link statt des öffentlichen Statuslinks.
// Damit trägt die klassische Antwortmail den Link selbst, und der separate Portal-Hinweis
// (notifyPortalContactOfReply() in server.js) entfällt für genau diesen Fall.
async function sendReply({ ticket, body, signature, attachments = [], inReplyTo = null, references = [], replyTo = null, statusUrl = null, mailbox = null }) {
  if (!canSend(mailbox) || !ticket || !ticket.reporter_email) return false;
  const message = {
    to: ticket.reporter_email,
    subject: replySubject(ticket),
    text: withSignature(`${body}${statusLine(statusUrl)}`, signature),
    attachments: attachments.map((a) => (a.contentType ? { filename: a.filename, path: a.path, contentType: a.contentType } : { filename: a.filename, path: a.path })),
  };
  if (replyTo) message.replyTo = replyTo;
  if (inReplyTo) message.inReplyTo = inReplyTo;
  if (references.length) message.references = references;
  const info = await sendMail(message, `Antwort zu ${ticketLabel(ticket.number)}`, { mailbox });
  return info ? { messageId: info.messageId || null } : false;
}

// Betreff und Text eines Hinweises an einen Techniker. Enthält nie Kundendaten über Titel und
// Nummer hinaus — die Mail geht an ein Postfach, der Inhalt steht im Service Desk.
function staffNoticeMessage({ ticket, text, url }) {
  const label = ticketLabel(ticket.number);
  const lines = [text, "", `Ticket: ${label} — ${ticket.title}`];
  if (url) lines.push("", `Zum Ticket: ${url}`);
  lines.push("", brandName());
  return { subject: `[${label}] ${text}`, text: lines.join("\n") };
}

// Hinweis an einen Techniker über den UMGEBUNGS-SMTP. Der Weg über den zentralen Konnektor läuft
// nicht hier, sondern über notify() in settings (lib/notify.js): dort löst settings Empfänger,
// Vorlieben und Selbstausschluss auf.
async function sendStaffNotice({ to, ticket, text, url }) {
  const cfg = smtpConfig();
  if (!cfg || !to) return false;
  const msg = staffNoticeMessage({ ticket, text, url });
  const info = await sendMail({ to, subject: msg.subject, text: msg.text }, `Hinweis zu ${ticketLabel(ticket.number)}`);
  return info ? { messageId: info.messageId || null } : false;
}

module.exports = {
  emailAvailable, envSmtpAvailable, mailRoute, fromAddress, notify, buildMessage, ticketLabel, replySubject,
  withSignature, sendReply, sendStaffNotice, staffNoticeMessage, sendMail, setTransportFactory, createTransport, smtpConfig,
  brandName, refreshCentralStatus, setCentralStatus, centralStatus, startCentralStatusPolling, toCentralMessage,
};
