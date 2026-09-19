// Alert channel senders. Webhook types need no extra configuration; email only becomes usable
// once every STATUS_SMTP_* variable is set (see server.js env-var line for the operator) — with
// any of them missing this module simply reports email as unavailable rather than throwing, so
// the app starts fine either way and the feature is just hidden in the UI.
const nodemailer = require("nodemailer");

function smtpConfig() {
  const { STATUS_SMTP_HOST, STATUS_SMTP_PORT, STATUS_SMTP_USER, STATUS_SMTP_PASS, STATUS_SMTP_FROM } = process.env;
  if (!STATUS_SMTP_HOST || !STATUS_SMTP_PORT || !STATUS_SMTP_FROM) return null;
  return {
    host: STATUS_SMTP_HOST,
    port: Number(STATUS_SMTP_PORT),
    secure: Number(STATUS_SMTP_PORT) === 465,
    auth: STATUS_SMTP_USER ? { user: STATUS_SMTP_USER, pass: STATUS_SMTP_PASS || "" } : undefined,
    from: STATUS_SMTP_FROM,
  };
}

function emailAvailable() {
  return smtpConfig() !== null;
}

async function sendEmail(to, subject, text) {
  const cfg = smtpConfig();
  if (!cfg) throw new Error("E-Mail-Versand ist nicht eingerichtet (STATUS_SMTP_* fehlt)");
  const transporter = nodemailer.createTransport(cfg);
  await transporter.sendMail({ from: cfg.from, to, subject, text });
}

function teamsPayload(title, text, color) {
  return { "@type": "MessageCard", "@context": "http://schema.org/extensions", themeColor: color, summary: title, title, text };
}
function slackPayload(text) {
  return { text };
}
function discordPayload(text) {
  return { content: text };
}
function genericPayload(fields) {
  return fields;
}

async function postWebhook(url, body) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
  } finally {
    clearTimeout(timeout);
  }
}

// event: { kind: 'down'|'up'|'warn'|'escalation'|'test', monitorName, customerName, detail, ts }
// 'warn' = der Monitor ist erreichbar, meldet aber etwas, das bald zum Ausfall wird (Zertifikat
// läuft ab, Domain läuft ab, DNSBL antwortet nicht, DMARC nur p=none).
const STATE_WORDS = { down: "GESTÖRT", up: "WIEDER ERREICHBAR", warn: "WARNUNG", escalation: "WEITERHIN GESTÖRT" };
function buildMessage(event) {
  const stateWord = STATE_WORDS[event.kind] || "TEST";
  const who = event.customerName ? `${event.customerName} — ${event.monitorName}` : event.monitorName;
  const title = `${stateWord}: ${who}`;
  const text = `${title}\n${event.detail || ""}\n${new Date(event.ts).toLocaleString("de-DE")}`;
  return { title, text };
}

async function sendToChannel(channel, event) {
  const { title, text } = buildMessage(event);
  const color = event.kind === "down" ? "d9534f" : event.kind === "up" ? "5cb85c" : "f0ad4e";
  const config = JSON.parse(channel.config || "{}");
  switch (channel.type) {
    case "webhook_teams":
      return postWebhook(config.url, teamsPayload(title, text, color));
    case "webhook_slack":
      return postWebhook(config.url, slackPayload(text));
    case "webhook_discord":
      return postWebhook(config.url, discordPayload(text));
    case "webhook_generic":
      return postWebhook(config.url, genericPayload({ event: event.kind, monitor: event.monitorName, customer: event.customerName || null, detail: event.detail, ts: event.ts }));
    case "email":
      return sendEmail(config.to, title, text);
    default:
      throw new Error("Unbekannter Kanaltyp");
  }
}

module.exports = { sendToChannel, emailAvailable, buildMessage };
