// Chat-Kanäle (P14): aus einer notify-Meldung die Nachricht je Art bauen — Teams (Adaptive Card 1.4),
// Slack (blocks), Mattermost (Markdown + props) und Generisch (JSON). Reine Funktionen, keine DB,
// kein Netz; lib/chat.js stellt zu.
//
// Was in eine Nachricht darf (Sicherheit): der Titel (höchstens 200 Zeichen) und höchstens 200 Zeichen
// Text — nie mehr vom Ticketinhalt —, der Deep-Link (ohne Zugangsdaten in der Adresse), Ereignisname,
// Kunde und Schwere. Vorher läuft jeder Fremdtext durch scrub(): Passwörter, Token, Schlüssel,
// Zugangsdaten in Adressen und lange Zufallsketten werden durch „[entfernt]“ ersetzt (lokale Kopie der
// Muster aus P8, tickets/lib/secret-scrub.js). Massen-Erwähnungen (@channel, @here, @all) und
// Markdown-Links aus Fremdtext werden entschärft, Slack-Sonderzeichen maskiert.
"use strict";
const { getEvent, APP_LABELS } = require("./events");

const TITLE_MAX = 200;
const TEXT_MAX = 200;
const SLACK_HEADER_MAX = 150;
const REDACTED = "[entfernt]";
// Unsichtbares Zeichen, das Erwähnungen und Link-Syntax entschärft, ohne sichtbar zu sein.
const ZWSP = String.fromCharCode(0x200b);
const SEVERITY_LABELS = { info: "Information", warning: "Warnung", critical: "Kritisch" };
const KINDS = ["teams", "slack", "mattermost", "generic", "discord", "ntfy", "email"];

function normalizeSeverity(value) {
  const s = String(value == null ? "" : value).trim().toLowerCase();
  if (s === "warn") return "warning";
  return SEVERITY_LABELS[s] ? s : null;
}

// --- Geheimnis-Scrubber ---------------------------------------------------------------------------------
const KEYWORDS =
  "passwörter|passwort|password|passwd|pwd|pw|kennwort|pin|puk|secret[-_ ]?key|client[-_ ]?secret|private[-_ ]?key|access[-_ ]?key|api[-_ ]?key|secret|token|authorization";
const RE_PEM = /-----BEGIN [A-Z0-9 ]+-----[\s\S]*?(?:-----END [A-Z0-9 ]+-----|$)/g;
const RE_URL_CREDENTIALS = /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]*@/gi;
const RE_BEARER = /\b(bearer)\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const RE_LICENSE = /\b(?:[A-Z0-9]{5}-){4}[A-Z0-9]{5}\b/g;
const RE_KEYWORD_VALUE = new RegExp(`\\b(${KEYWORDS})(\\s*[:=]\\s*)("[^"]*"|'[^']*'|(?:bearer|basic)\\s+[^\\s,;]+|[^\\s,;]+)`, "gi");
const RE_KEYWORD_SPACE = new RegExp(`\\b(${KEYWORDS})(\\s+)([^\\s,;:=]{4,})`, "gi");
const RE_LONG_TOKEN = /[A-Za-z0-9+/_=-]{24,}/g;
const RE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function looksLikeSecretWord(keyword, token) {
  if (token === REDACTED) return false;
  if (/^(pin|puk)$/i.test(keyword) && /^\d{4,10}$/.test(token)) return true;
  return token.length >= 6 && /\d/.test(token) && /[A-Za-z]/.test(token);
}

// Lange Zeichenkette, die nach Zufall aussieht: Hex-Hash/-Schlüssel oder Groß-/Klein-/Ziffern-Mix.
// Ausgenommen: UUIDs, Pfade und Dateinamen aus lauter Wörtern (Monatsbericht_Musterbau_2026-09).
function looksRandom(token) {
  if (RE_UUID.test(token)) return false;
  if (/^[0-9a-f]+$/i.test(token) && /\d/.test(token)) return true;
  const parts = token.split(/[-_]/);
  if (parts.length >= 2 && parts.every((p) => /^(?:[A-Za-z][a-z]*|\d+)$/.test(p))) return false;
  return /[a-z]/.test(token) && /[A-Z]/.test(token) && /\d/.test(token);
}

function scrub(input) {
  let s = String(input == null ? "" : input);
  s = s.replace(RE_PEM, REDACTED);
  s = s.replace(RE_URL_CREDENTIALS, `$1${REDACTED}@`);
  s = s.replace(RE_BEARER, `$1 ${REDACTED}`);
  s = s.replace(RE_LICENSE, REDACTED);
  s = s.replace(RE_KEYWORD_VALUE, `$1$2${REDACTED}`);
  s = s.replace(RE_KEYWORD_SPACE, (m, keyword, space, token) => (looksLikeSecretWord(keyword, token) ? `${keyword}${space}${REDACTED}` : m));
  s = s.replace(RE_LONG_TOKEN, (token) => (looksRandom(token) ? REDACTED : token));
  return s;
}

// Einzeilig, höchstens max Zeichen; Kürzung mit „…“.
function clip(input, max) {
  const s = String(input == null ? "" : input).replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}

// Adresse ohne Zugangsdaten und ohne Geheimnis-Parameter (?token=…), sonst null.
function safeUrl(input) {
  if (!input) return null;
  try {
    const u = new URL(String(input));
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    u.username = "";
    u.password = "";
    for (const name of [...u.searchParams.keys()]) {
      if (/(token|secret|passw|pwd|key|sig|auth)/i.test(name)) u.searchParams.delete(name);
    }
    return u.toString().slice(0, 1000);
  } catch {
    return null;
  }
}

// --- Entschärfung je Zielsprache --------------------------------------------------------------------------
function neutralizeMentions(s) {
  return s.replace(/@(channel|here|all|everyone)\b/gi, `@${ZWSP}$1`);
}
function mdSafe(s) {
  return neutralizeMentions(s).replace(/\]\(/g, `]${ZWSP}(`);
}
function slackEscape(s) {
  return neutralizeMentions(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// --- Aufbau der Meldung -----------------------------------------------------------------------------------
const TIME_FORMAT = { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false };

// n: validateNotify().value (app, event, subject, text, url, customerId, customerName, severity).
function build(n, { brandName = "", now = Date.now() } = {}) {
  const ev = getEvent(n.event);
  const app = String(n.app || (ev && ev.app) || "");
  const customerId = clip(n.customerId, 80);
  const customerName = clip(scrub(n.customerName), 150);
  const severity = normalizeSeverity(n.severity);
  const at = new Date(now);
  return {
    event: String(n.event || ""),
    app,
    label: ev ? ev.label : String(n.event || ""),
    appLabel: APP_LABELS[app] || app,
    title: clip(scrub(n.subject), TITLE_MAX),
    text: clip(scrub(n.text), TEXT_MAX),
    url: safeUrl(n.url),
    customer: customerId || customerName ? { id: customerId || null, name: customerName || null } : null,
    severity,
    severityLabel: severity ? SEVERITY_LABELS[severity] : null,
    at: at.toISOString(),
    atText: at.toLocaleString("de-DE", TIME_FORMAT),
    brand: String(brandName || ""),
  };
}

function facts(m) {
  const list = [["Ereignis", m.label]];
  if (m.customer && (m.customer.name || m.customer.id)) list.push(["Kunde", m.customer.name || m.customer.id]);
  if (m.severityLabel) list.push(["Schwere", m.severityLabel]);
  list.push(["Zeit", m.atText]);
  return list;
}

function footer(m) {
  return m.brand ? `${m.brand} · ${m.appLabel}` : m.appLabel;
}

// --- Die vier Arten ---------------------------------------------------------------------------------------
function formatTeams(m) {
  const body = [{ type: "TextBlock", text: mdSafe(m.title), weight: "Bolder", size: "Medium", wrap: true }];
  if (m.text) body.push({ type: "TextBlock", text: mdSafe(m.text), wrap: true, spacing: "Small" });
  body.push({ type: "FactSet", facts: facts(m).map(([title, value]) => ({ title, value: mdSafe(value) })) });
  body.push({ type: "TextBlock", text: mdSafe(footer(m)), isSubtle: true, size: "Small", spacing: "Medium", wrap: true });
  const content = { $schema: "http://adaptivecards.io/schemas/adaptive-card.json", type: "AdaptiveCard", version: "1.4", msteams: { width: "Full" }, body };
  if (m.url) content.actions = [{ type: "Action.OpenUrl", title: "Öffnen", url: m.url }];
  return { type: "message", attachments: [{ contentType: "application/vnd.microsoft.card.adaptive", contentUrl: null, content }] };
}

// Slack lehnt eine Kopfzeile über 150 Zeichen ab: erst kürzen, dann maskieren — und so lange weiter
// kürzen, bis auch die maskierte Fassung (&amp; …) in die Grenze passt.
function slackHeader(title) {
  let len = Math.min(title.length, SLACK_HEADER_MAX);
  let out = slackEscape(clip(title, len));
  while (out.length > SLACK_HEADER_MAX && len > 1) {
    len -= 1;
    out = slackEscape(clip(title, len));
  }
  return out;
}

function formatSlack(m) {
  const section = { type: "section" };
  if (m.text) section.text = { type: "mrkdwn", text: slackEscape(m.text) };
  section.fields = facts(m).map(([title, value]) => ({ type: "mrkdwn", text: `*${title}*\n${slackEscape(value)}` }));
  const blocks = [
    { type: "header", text: { type: "plain_text", text: slackHeader(m.title), emoji: false } },
    section,
    { type: "context", elements: [{ type: "mrkdwn", text: slackEscape(footer(m)) }] },
  ];
  if (m.url) blocks.push({ type: "actions", elements: [{ type: "button", text: { type: "plain_text", text: "Öffnen" }, url: m.url }] });
  return { text: slackEscape(m.title), blocks };
}

function formatMattermost(m) {
  const line = facts(m).map(([title, value]) => `**${title}:** ${mdSafe(value)}`).join(" · ");
  const parts = [`#### ${mdSafe(m.title)}`];
  if (m.text) parts.push(mdSafe(m.text));
  const text = [parts.join("\n"), line, ...(m.url ? [`[Öffnen](${m.url})`] : [])].join("\n\n");
  const rows = facts(m).map(([title, value]) => `| ${title} | ${mdSafe(value)} |`);
  return { text, props: { card: [`**${mdSafe(footer(m))}**`, "| | |\n|:--|:--|\n" + rows.join("\n")].join("\n\n") } };
}

function formatGeneric(m) {
  return { event: m.event, title: m.title, text: m.text, url: m.url, customer: m.customer, severity: m.severity || "info", at: m.at };
}

// Seit Welle 2 der Vereinfachung (2026-11-18) sind das die Kanäle des ganzen Stacks (vorher auch in
// status und doku): Discord, ntfy (Push aufs Handy; lib/chat.js ergänzt das Thema) und E-Mail.
function plainLines(m) {
  return [m.title, m.text, facts(m).map(([title, value]) => `${title}: ${value}`).join(" · "), m.url ? `Öffnen: ${m.url}` : ""].filter(Boolean);
}
function formatDiscord(m) {
  return { content: neutralizeMentions(plainLines(m).join("\n")).slice(0, 1900), allowed_mentions: { parse: [] } };
}
const NTFY_PRIORITY = { critical: 5, warning: 4, info: 3 };
function formatNtfy(m) {
  const out = { title: m.title, message: [m.text, footer(m)].filter(Boolean).join("\n"), priority: NTFY_PRIORITY[m.severity] || 3 };
  if (m.url) out.click = m.url;
  return out;
}
function formatEmail(m) {
  return { subject: m.title, text: plainLines(m).concat([footer(m)]).join("\n\n") };
}
const FORMATTERS = { teams: formatTeams, slack: formatSlack, mattermost: formatMattermost, generic: formatGeneric, discord: formatDiscord, ntfy: formatNtfy, email: formatEmail };

function format(kind, message) {
  const f = FORMATTERS[kind];
  if (!f) throw new Error(`Unbekannte Art: ${String(kind).slice(0, 30)}`);
  return f(message);
}

module.exports = { KINDS, TITLE_MAX, TEXT_MAX, SEVERITY_LABELS, scrub, clip, safeUrl, build, format, formatTeams, formatSlack, formatMattermost, formatGeneric, normalizeSeverity };
