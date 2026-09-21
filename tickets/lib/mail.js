// Optionaler E-Mail-Versand an den Melder (Eingangsbestätigung mit Ticketnummer, Lösungsmeldung).
// Nur aktiv, wenn TICKETS_SMTP_HOST, _PORT und _FROM gesetzt sind; sonst ist emailAvailable()
// false und jeder Aufruf von notify() ein stilles Nichts. Absender/Betreff tragen BRAND_NAME.
const nodemailer = require("nodemailer");

function smtpConfig() {
  const { TICKETS_SMTP_HOST, TICKETS_SMTP_PORT, TICKETS_SMTP_USER, TICKETS_SMTP_PASS, TICKETS_SMTP_FROM } = process.env;
  if (!TICKETS_SMTP_HOST || !TICKETS_SMTP_PORT || !TICKETS_SMTP_FROM) return null;
  return {
    host: TICKETS_SMTP_HOST,
    port: Number(TICKETS_SMTP_PORT),
    secure: Number(TICKETS_SMTP_PORT) === 465,
    auth: TICKETS_SMTP_USER ? { user: TICKETS_SMTP_USER, pass: TICKETS_SMTP_PASS || "" } : undefined,
    from: TICKETS_SMTP_FROM,
  };
}

function emailAvailable() {
  return smtpConfig() !== null;
}

function brandName() {
  return process.env.BRAND_NAME || process.env.DOMAIN || "localhost";
}

function ticketLabel(number) {
  return `T-${number}`;
}

function buildMessage(kind, ticket) {
  const brand = brandName();
  const label = ticketLabel(ticket.number);
  if (kind === "created") {
    return {
      subject: `[${label}] Anfrage eingegangen: ${ticket.title}`,
      text: `Guten Tag ${ticket.reporter_name || ""},\n\nIhre Anfrage ist bei ${brand} eingegangen und hat die Ticketnummer ${label} erhalten.\n\nBetreff: ${ticket.title}\n\nBitte geben Sie bei Rückfragen diese Nummer an.\n\n${brand}`,
    };
  }
  if (kind === "resolved") {
    return {
      subject: `[${label}] Gelöst: ${ticket.title}`,
      text: `Guten Tag ${ticket.reporter_name || ""},\n\nIhr Ticket ${label} („${ticket.title}“) wurde als gelöst markiert.\n\nSollte das Problem weiterhin bestehen, antworten Sie bitte unter Angabe der Ticketnummer.\n\n${brand}`,
    };
  }
  return null;
}

// Best-effort: ein Zustellfehler wird protokolliert, aber nie zum Anfragefehler — die
// Ticketaktion selbst ist da schon gespeichert.
async function notify(kind, ticket) {
  const cfg = smtpConfig();
  if (!cfg || !ticket || !ticket.reporter_email) return false;
  const msg = buildMessage(kind, ticket);
  if (!msg) return false;
  try {
    const transporter = nodemailer.createTransport(cfg);
    await transporter.sendMail({ from: cfg.from, to: ticket.reporter_email, subject: msg.subject, text: msg.text });
    return true;
  } catch (err) {
    console.error(`tickets: E-Mail (${kind}) an Melder von ${ticketLabel(ticket.number)} fehlgeschlagen:`, err.message);
    return false;
  }
}

module.exports = { emailAvailable, notify, buildMessage, ticketLabel };
