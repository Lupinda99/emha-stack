// Ausgehende E-Mail: Eingangsbestätigung und Lösungsmeldung an den Melder, Antworten aus dem
// Ticket heraus und die Benachrichtigung an Techniker. Nur aktiv, wenn TICKETS_SMTP_HOST, _PORT
// und _FROM gesetzt sind; sonst ist emailAvailable() false und jeder Versandaufruf ein stilles
// Nichts. Absender/Betreff tragen BRAND_NAME.
const nodemailer = require("nodemailer");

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

function emailAvailable() {
  return smtpConfig() !== null;
}

// Der Transport ist austauschbar, damit die Tests den Versand prüfen können, ohne dass je eine
// Verbindung aufgebaut wird. Im Betrieb ist das immer nodemailer.
let transportFactory = (cfg) => nodemailer.createTransport(cfg);
function setTransportFactory(fn) {
  transportFactory = fn || ((cfg) => nodemailer.createTransport(cfg));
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

// `statusUrl` ist der öffentliche Statuslink (siehe server.js, /t/:token). Er steht nur in der
// Eingangsbestätigung und in der Lösungsmeldung — dort, wo der Melder ihn zum Nachschauen
// braucht. Fehlt er (ältere Tickets, kein PUBLIC_BASE_URL), bleibt die Mail einfach ohne Zeile.
function buildMessage(kind, ticket, options = {}) {
  const brand = brandName();
  const label = ticketLabel(ticket.number);
  const statusLine = options.statusUrl ? `\n\nStand jederzeit nachsehen und antworten:\n${options.statusUrl}` : "";
  if (kind === "created") {
    return {
      subject: `[${label}] Anfrage eingegangen: ${ticket.title}`,
      text: `Guten Tag ${ticket.reporter_name || ""},\n\nIhre Anfrage ist bei ${brand} eingegangen und hat die Ticketnummer ${label} erhalten.\n\nBetreff: ${ticket.title}\n\nBitte geben Sie bei Rückfragen diese Nummer an.${statusLine}\n\n${brand}`,
    };
  }
  if (kind === "resolved") {
    return {
      subject: `[${label}] Gelöst: ${ticket.title}`,
      text: `Guten Tag ${ticket.reporter_name || ""},\n\nIhr Ticket ${label} („${ticket.title}“) wurde als gelöst markiert.\n\nSollte das Problem weiterhin bestehen, antworten Sie bitte unter Angabe der Ticketnummer.${statusLine}\n\n${brand}`,
    };
  }
  return null;
}

// Best-effort: ein Zustellfehler wird protokolliert, aber nie zum Anfragefehler — die
// Ticketaktion selbst ist da schon gespeichert.
async function sendMail(message, context) {
  const cfg = smtpConfig();
  if (!cfg) return null;
  try {
    const transporter = transportFactory(cfg);
    const info = await transporter.sendMail({ from: cfg.from, ...message });
    return info || {};
  } catch (err) {
    console.error(`tickets: E-Mail-Versand (${context}) fehlgeschlagen:`, err.message);
    return null;
  }
}

async function notify(kind, ticket, options = {}) {
  const cfg = smtpConfig();
  if (!cfg || !ticket || !ticket.reporter_email) return false;
  const msg = buildMessage(kind, ticket, options);
  if (!msg) return false;
  const info = await sendMail({ to: ticket.reporter_email, subject: msg.subject, text: withSignature(msg.text, options.signature) }, `${kind} an Melder von ${ticketLabel(ticket.number)}`);
  return info ? { messageId: info.messageId || null } : false;
}

// Antwort aus dem Ticket an den Melder. `attachments` sind bereits geprüfte Dateien
// ({ filename, path }); `inReplyTo`/`references` stammen aus der letzten Mail des Threads, damit
// der Mailclient des Kunden die Antwort einsortiert.
async function sendReply({ ticket, body, signature, attachments = [], inReplyTo = null, references = [], replyTo = null }) {
  const cfg = smtpConfig();
  if (!cfg || !ticket || !ticket.reporter_email) return false;
  const message = {
    to: ticket.reporter_email,
    subject: replySubject(ticket),
    text: withSignature(body, signature),
    attachments: attachments.map((a) => ({ filename: a.filename, path: a.path })),
  };
  if (replyTo) message.replyTo = replyTo;
  if (inReplyTo) message.inReplyTo = inReplyTo;
  if (references.length) message.references = references;
  const info = await sendMail(message, `Antwort zu ${ticketLabel(ticket.number)}`);
  return info ? { messageId: info.messageId || null } : false;
}

// Hinweis an einen Techniker (Beobachter/Zuständiger). Enthält nie Kundendaten über Titel und
// Nummer hinaus — die Mail geht an ein Postfach, der Inhalt steht im Service Desk.
async function sendStaffNotice({ to, ticket, text, url }) {
  const cfg = smtpConfig();
  if (!cfg || !to) return false;
  const label = ticketLabel(ticket.number);
  const lines = [text, "", `Ticket: ${label} — ${ticket.title}`];
  if (url) lines.push("", url);
  lines.push("", brandName());
  const info = await sendMail({ to, subject: `[${label}] ${text}`, text: lines.join("\n") }, `Hinweis zu ${label}`);
  return info ? { messageId: info.messageId || null } : false;
}

module.exports = {
  emailAvailable, notify, buildMessage, ticketLabel, replySubject, withSignature,
  sendReply, sendStaffNotice, sendMail, setTransportFactory, smtpConfig,
};
