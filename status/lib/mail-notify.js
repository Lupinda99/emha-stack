const serviceAuth = require("@emha/stack-core/service-auth");
const { monitorDisplayName } = require("./display-name");
const { scopeEnforce } = require("@emha/stack-core/stack-perms");
// Mail-Benachrichtigungen über den zentralen Dienst `settings` (Vertrag Einstellungen, Abschnitt 4):
// `status.outage` / `status.recovered` an die Mitglieder der Gruppe tool-status. settings löst die
// Gruppe auf, prüft die Vorlieben je Nutzer (Vorgabe: Störung an, Entwarnung aus) und versendet.
//
// Unabhängig von den Alarmkanälen (alert_channels/alert_rules): die bleiben, wie sie sind. Dies
// hier ist die persönliche Mail je Mitarbeiter, die jeder in den Einstellungen abschalten kann.
// Ohne Dienst-Schlüssel passiert nichts; ohne eingerichteten Konnektor antwortet settings
// mit „kein-konnektor", und es passiert ebenfalls nichts.
//
// Der Aufruf blockiert die Prüfschleife nicht: das Versprechen läuft im Hintergrund, settle()
// wartet (Tests, geordnetes Beenden) auf alle offenen.
const stackMail = require("@emha/stack-core/stack-mail");

const EVENTS = { outage: "status.outage", recovered: "status.recovered" };
const pending = new Set();

function track(promise) {
  const p = promise
    .catch((err) => ({ ok: false, reason: (err && err.message) || "fehler" }))
    .finally(() => pending.delete(p));
  pending.add(p);
  return p;
}

function settle() {
  return Promise.all([...pending]);
}

function shortDetail(detail) {
  const text = String(detail == null ? "" : detail).replace(/\s+/g, " ").trim();
  if (!text) return "";
  return text.length > 300 ? `${text.slice(0, 297)}…` : text;
}

function formatDuration(ms) {
  const min = Math.max(1, Math.round(ms / 60000));
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const rest = min % 60;
  if (h < 48) return rest ? `${h} h ${rest} min` : `${h} h`;
  return `${Math.round(h / 24)} Tage`;
}

function formatTime(ts) {
  return new Date(ts).toLocaleString("de-DE", { timeZone: "Europe/Berlin", dateStyle: "short", timeStyle: "short" });
}

// Betreff und Text. Kurz, deutsch, mit Link zum Monitor. Kunde und Monitorname stehen ohnehin in
// jeder Alarmmail; weitere Daten (Konfiguration, Ziele mit Zugangsdaten) nie.
function buildMessage({ transition, monitorName, customerName, detail, now, since, brandName, url }) {
  const who = customerName ? `${customerName} — ${monitorName}` : monitorName;
  const lines = [];
  let subject;
  if (transition === "down") {
    subject = `Störung: ${who}`;
    lines.push(`„${who}“ ist gestört (seit ${formatTime(now)}).`);
    const d = shortDetail(detail);
    if (d) lines.push(`Grund: ${d}`);
  } else {
    subject = `Wieder erreichbar: ${who}`;
    lines.push(`„${who}“ ist wieder erreichbar (${formatTime(now)}).`);
    if (since) lines.push(`Dauer der Störung: ${formatDuration(now - since)}`);
  }
  if (url) lines.push("", `Zum Monitor: ${url}`);
  if (brandName) lines.push("", brandName);
  return { subject, text: lines.join("\n") };
}

// transition: "down" | "up". `since` = Beginn des gerade beendeten Vorfalls (nur bei "up").
// customerCentralId: zentrale Kundenkennung (Vertrag /api/internal/notify, Review N4). settings filtert
// damit die Gruppe tool-status nach Kundenkreis; ohne Kunden (Stack-Monitor) bekommen Beschränkte nichts.
function notifyTransition({ monitor, transition, detail, customerName, customerCentralId = null, now, since, baseUrl, brandName }) {
  if (!serviceAuth.canCall("settings")) return null;
  if (transition !== "down" && transition !== "up") return null;
  const event = transition === "down" ? EVENTS.outage : EVENTS.recovered;
  const url = baseUrl ? `${baseUrl}/#/monitors?monitor=${monitor.id}` : null;
  const msg = buildMessage({ transition, monitorName: monitorDisplayName(monitor.kind, monitor.name), customerName, detail, now, since, brandName, url });
  const payload = {
    app: "status",
    event,
    recipients: { groups: ["tool-status"] },
    subject: msg.subject,
    text: msg.text,
    dedupeKey: `${event}:${monitor.id}:${now}`,
  };
  if (url) payload.url = url;
  // Nur wenn der Kundenkreis gerechnet wird: customerId wirkt in settings auch auf die Kundenfilter der
  // Chat-Kanäle, und bei SCOPE_ENFORCE=off soll sich am Versand nichts ändern.
  if (customerCentralId && scopeEnforce() !== "off") {
    payload.customerId = String(customerCentralId);
    if (customerName) payload.customerName = customerName;
  }
  return track(stackMail.notify(payload));
}

module.exports = { EVENTS, notifyTransition, buildMessage, formatDuration, settle };
