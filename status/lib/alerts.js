const serviceAuth = require("@emha/stack-core/service-auth");
// Alert channel senders. Webhook types need no extra configuration; email becomes usable once
// every STATUS_SMTP_* variable is set OR the central connector in `settings` is configured (see
// mailRoute() below) — with neither this module simply reports email as unavailable rather than
// throwing, so the app starts fine either way and the feature is just hidden in the UI.
//
// Errors thrown here fall into two classes: UserError / BlockedTargetError carry a self-written
// German message a route may show to the admin; everything else (nodemailer, socket, DNS
// internals) is logged by the route and replaced by a fixed message — see lib/errors.js.
const net = require("net");
const nodemailer = require("nodemailer");
const { Agent, fetch: undiciFetch } = require("undici");
const { resolveGuardedTarget, isBlockedIp, isBlockedHostname, BlockedTargetError } = require("./ssrf");
const { UserError } = require("./errors");
const stackMail = require("@emha/stack-core/stack-mail");
const central = require("./central-channels");
const { fmtDateTime } = require("./time");

// STATUS_SMTP_ALLOW_PLAIN=true: opt-out for an internal relay that offers no STARTTLS at all.
// Without it a non-465 port with credentials refuses to send unless the server upgrades to TLS —
// otherwise a relay without STARTTLS (or an attacker stripping the offer) would receive
// STATUS_SMTP_USER/PASS in clear text. Port 465 is implicit TLS and needs no upgrade.
function smtpConfig() {
  const { STATUS_SMTP_HOST, STATUS_SMTP_PORT, STATUS_SMTP_USER, STATUS_SMTP_PASS, STATUS_SMTP_FROM, STATUS_SMTP_ALLOW_PLAIN } = process.env;
  if (!STATUS_SMTP_HOST || !STATUS_SMTP_PORT || !STATUS_SMTP_FROM) return null;
  const port = Number(STATUS_SMTP_PORT);
  const secure = port === 465;
  const allowPlain = String(STATUS_SMTP_ALLOW_PLAIN || "").toLowerCase() === "true";
  return {
    host: STATUS_SMTP_HOST,
    port,
    secure,
    requireTLS: !secure && !!STATUS_SMTP_USER && !allowPlain,
    auth: STATUS_SMTP_USER ? { user: STATUS_SMTP_USER, pass: STATUS_SMTP_PASS || "" } : undefined,
    from: STATUS_SMTP_FROM,
  };
}

// Versandweg für E-Mail-Kanäle in fester Reihenfolge (Vertrag Einstellungen, Abschnitt 5):
// eigener Umgebungs-SMTP (STATUS_SMTP_*) → zentraler Konnektor in `settings`
// (SETTINGS_INTERNAL_SECRET, lib/stack-mail.js) → kein Versand. Ob der Konnektor eingerichtet ist,
// merkt sich refreshCentralStatus() (Minutentakt aus server.js), weil emailAvailable() synchron
// gefragt wird.
let centralConfigured = false;

async function refreshCentralStatus() {
  const r = await stackMail.mailStatus();
  centralConfigured = !!(r.ok && r.configured);
  return centralConfigured;
}

function setCentralConfigured(value) {
  centralConfigured = !!value;
}

function startCentralStatusPolling(intervalMs = 60 * 1000) {
  if (!serviceAuth.canCall("settings") || smtpConfig()) return null;
  const tick = () => refreshCentralStatus().catch(() => {});
  tick();
  const timer = setInterval(tick, intervalMs);
  if (typeof timer.unref === "function") timer.unref();
  return timer;
}

// "umgebung" | "zentral" | null
function mailRoute() {
  if (smtpConfig()) return "umgebung";
  if (serviceAuth.canCall("settings") && centralConfigured) return "zentral";
  return null;
}

function emailAvailable() {
  return mailRoute() !== null;
}

async function sendEmail(to, subject, text) {
  const cfg = smtpConfig();
  if (cfg) {
    const transporter = nodemailer.createTransport(cfg);
    await transporter.sendMail({ from: cfg.from, to, subject, text });
    return;
  }
  if (!serviceAuth.canCall("settings")) throw new UserError("E-Mail-Versand ist nicht eingerichtet (STATUS_SMTP_* fehlt, kein zentraler Konnektor)");
  const r = await stackMail.sendMail({ app: "status", to: [to], subject, text });
  if (r.ok) return;
  if (r.reason === "kein-konnektor") {
    centralConfigured = false;
    throw new UserError("E-Mail-Versand ist nicht eingerichtet (kein zentraler Konnektor in den Einstellungen)");
  }
  // Der Grund aus settings ist ein Kurzwort ohne Geheimnisse (Vertrag 5.2) und darf in das
  // Alarmprotokoll bzw. an den Admin.
  throw new UserError(`E-Mail-Versand über den zentralen Konnektor fehlgeschlagen (${r.reason})`, 502);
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

// --- Webhook target validation ------------------------------------------------------------------
// An admin-entered webhook URL is an outbound target chosen by a user, exactly like a monitor
// target, so it goes through the same guard as the checkers (lib/ssrf.js): only http(s), no
// private/loopback/link-local/internal destinations. Applied twice — once as a rejecting step
// before the channel is stored, and again on every send, because a public name can be re-pointed
// at an internal address later (DNS rebinding); the send then pins the socket to the address that
// was just validated.
const WEBHOOK_TIMEOUT_MS = 10000;

function hostnameOf(url) {
  // URL.hostname keeps the brackets of an IPv6 literal; net.isIP and the resolver want them gone.
  return url.hostname.replace(/^\[|\]$/g, "");
}

// Parses and validates the URL shape. Throws UserError; returns the trimmed string to store.
function parseWebhookUrl(raw) {
  const value = String(raw || "").trim();
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new UserError("Webhook-URL ist ungültig");
  }
  if (!/^https?:$/.test(url.protocol)) throw new UserError("Webhook-URL muss mit http:// oder https:// beginnen");
  if (!url.hostname) throw new UserError("Webhook-URL enthält keinen Hostnamen");
  return { value, url };
}

// Full check for the save path: shape + guarded resolution. Throws UserError or BlockedTargetError
// (both exposable) so the route can answer 400 with the message; returns the URL string to store.
async function validateWebhookTarget(raw, deps = {}) {
  const resolveTarget = deps.resolveTarget || resolveGuardedTarget;
  const { value, url } = parseWebhookUrl(raw);
  await resolveWebhookHost(hostnameOf(url), resolveTarget);
  return value;
}

// IP literals and the hostname denylist are checked here, before any resolver runs, so the guard
// holds regardless of what resolves the name; the resolver then re-checks whatever it looks up.
async function resolveWebhookHost(host, resolveTarget) {
  if (net.isIP(host)) {
    if (isBlockedIp(host)) throw new BlockedTargetError();
    return host;
  }
  if (isBlockedHostname(host)) throw new BlockedTargetError();
  try {
    return await resolveTarget(host);
  } catch (err) {
    if (err instanceof BlockedTargetError) throw err;
    if (err && err.code === "EUNRESOLVED") throw new UserError("Webhook-Ziel ist nicht auflösbar");
    throw err;
  }
}

async function postWebhook(rawUrl, body, deps = {}) {
  const resolveTarget = deps.resolveTarget || resolveGuardedTarget;
  const fetchImpl = deps.fetchImpl || undiciFetch;
  const { url } = parseWebhookUrl(rawUrl);
  const pinnedIp = await resolveWebhookHost(hostnameOf(url), resolveTarget);
  const pinnedFamily = net.isIPv6(pinnedIp) ? 6 : 4;
  // Same pinned lookup as checkHttp in lib/checkers.js: the socket dials the validated address
  // while Host header and TLS SNI keep the original name. Happy Eyeballs calls lookup with
  // { all: true } and expects an array — see the note there.
  const agent = new Agent({
    connect: {
      lookup: (_hostname, opts, cb) =>
        opts && opts.all ? cb(null, [{ address: pinnedIp, family: pinnedFamily }]) : cb(null, pinnedIp, pinnedFamily),
    },
    bodyTimeout: WEBHOOK_TIMEOUT_MS,
    headersTimeout: WEBHOOK_TIMEOUT_MS,
  });
  try {
    let res;
    try {
      res = await fetchImpl(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        // Never follow: a redirect would leave the pinned address and could point anywhere.
        redirect: "manual",
        dispatcher: agent,
        signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
      });
    } catch (err) {
      if (err && (err.name === "TimeoutError" || err.name === "AbortError")) {
        throw new UserError("Zeitüberschreitung: Webhook hat nicht innerhalb von 10 s geantwortet", 502);
      }
      throw err;
    }
    if (res.status >= 300 && res.status < 400) throw new UserError(`Webhook antwortet mit einer Weiterleitung (HTTP ${res.status}); Weiterleitungen werden nicht gefolgt`, 502);
    if (!res.ok) throw new UserError(`Webhook antwortet mit HTTP ${res.status}`, 502);
  } finally {
    agent.close().catch(() => {});
  }
}

// event: { kind: 'down'|'up'|'warn'|'escalation'|'test', monitorName, customerName, detail, ts,
//          monitorId?, customerCentralId?, url? }
// 'warn' = der Monitor ist erreichbar, meldet aber etwas, das bald zum Ausfall wird (Zertifikat
// läuft ab, Domain läuft ab, DNSBL antwortet nicht, DMARC nur p=none).
// `url` ist der Deep-Link auf den Monitor — jede Nachricht trägt ihn, damit man aus Teams, Slack
// oder der Mail direkt in die Bearbeitung springt. Zeit immer in Europe/Berlin (lib/time.js).
const STATE_WORDS = { down: "GESTÖRT", up: "WIEDER ERREICHBAR", warn: "WARNUNG", escalation: "WEITERHIN GESTÖRT" };
const SEVERITY = { down: "critical", escalation: "critical", warn: "warning", up: "ok", test: "info" };
function buildMessage(event) {
  const stateWord = STATE_WORDS[event.kind] || "TEST";
  const who = event.customerName ? `${event.customerName} — ${event.monitorName}` : event.monitorName;
  const title = `${stateWord}: ${who}`;
  const lines = [title, event.detail || "", fmtDateTime(event.ts)];
  if (event.url) lines.push(`Öffnen: ${event.url}`);
  return { title, text: lines.join("\n") };
}

function genericEvent(event) {
  return {
    event: event.kind,
    severity: SEVERITY[event.kind] || "info",
    monitor: event.monitorName,
    monitorId: event.monitorId ?? null,
    customer: event.customerName || null,
    customerCentralId: event.customerCentralId || null,
    detail: event.detail,
    url: event.url || null,
    ts: event.ts,
  };
}

// deps ({ resolveTarget, fetchImpl }) is filled by tests only; production always takes the defaults.
async function sendToChannel(channel, event, deps = {}) {
  const { title, text } = buildMessage(event);
  // Kanäle aus Einstellungen › Kanäle (Welle 2 Vereinfachung): Zustellung macht settings.
  if (channel.settings_channel_id) return central.sendCentral(channel.settings_channel_id, { title, text }, event, deps);
  const color = event.kind === "down" ? "d9534f" : event.kind === "up" ? "5cb85c" : "f0ad4e";
  const config = JSON.parse(channel.config || "{}");
  switch (channel.type) {
    case "webhook_teams":
      return postWebhook(config.url, teamsPayload(title, text, color), deps);
    case "webhook_slack":
      return postWebhook(config.url, slackPayload(text), deps);
    case "webhook_discord":
      return postWebhook(config.url, discordPayload(text), deps);
    case "webhook_generic":
      return postWebhook(config.url, genericPayload(genericEvent(event)), deps);
    case "email":
      return sendEmail(config.to, title, text);
    default:
      throw new UserError("Unbekannter Kanaltyp");
  }
}

module.exports = {
  sendToChannel, emailAvailable, buildMessage, genericEvent, smtpConfig, validateWebhookTarget, postWebhook, WEBHOOK_TIMEOUT_MS,
  mailRoute, sendEmail, refreshCentralStatus, setCentralConfigured, startCentralStatusPolling,
};
