// Client für den EINEN engen Endpunkt, den das Portal in `settings` benutzen darf (Review
// 2026-09-24, Befund 3): POST /api/internal/portal/login-mail — Rumpf NUR {to, link}. Betreff und
// Text baut settings selbst aus festem Text (vormals hier in lib/mail-content.js, jetzt
// settings/lib/portal-login-mail.js) -- das Portal kann also niemals einen eigenen Betreff/Text
// oder einen zweiten Empfänger unterschieben, selbst wenn es kompromittiert wäre.
//
// Dienst-Token von portal (dasselbe wie für customers/tickets). Das Portal darf in settings
// nur die eigenen, engen Pfade aufrufen (settings/lib/internal-callers.js), nie den allgemeinen
// Mailversand: der öffnet den ganzen Mailversand (beliebiger Betreff/Text/Empfänger) und den Benachrichtigungsversand an
// jede Gruppe.
//
// Grundsatz wie customers-client.js/tickets-client.js: NIE werfen. Ein Fehler ergibt {ok:false,
// reason} mit einer GROBEN Fehlerklasse -- nie den rohen Text der Gegenstelle (Review, Befund 11:
// der könnte von einem SMTP-Server/einer Bounce-Nachricht stammen und gehört nicht ins Protokoll).
"use strict";
const { serviceFetch } = require("@emha/stack-core/service-auth");
const serviceAuth = require("@emha/stack-core/service-auth");

function config() {
  return {
    baseUrl: String(process.env.SETTINGS_URL || "http://settings:3000").replace(/\/+$/, ""),
  };
}

// Bildet jede Antwort auf eine grobe, unverfängliche Klasse ab -- nie auf den Antworttext.
function reasonFor(status) {
  if (status === 400) return "ungueltig";
  if (status === 429) return "zu-viele-anfragen";
  if (status >= 500 || status === undefined) return "dienst-fehler";
  return `http-${status}`;
}

// {to, link}: `link` muss die vom Aufrufer bereits fertig gebaute Anmelde-URL sein (ein Kontakt mit
// Zugang zu mehreren Kunden bekommt mehrere separate Mails, eine je Link -- siehe lib/login-flow.js).
// `code` (Nahtstellen R3): 6-stelliger Code für den Browser, in dem die Anmeldung angefordert
// wurde — settings baut ihn in den Text ein (prüft das Format selbst).
async function sendLoginMail({ to, link, code = null }, { timeoutMs = 10000 } = {}) {
  const { baseUrl } = config();
  if (!serviceAuth.canCall("settings")) return { ok: false, reason: "kein-secret" };
  try {
    const res = await serviceFetch("settings", `${baseUrl}/api/internal/portal/login-mail`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(code ? { to, link, code } : { to, link }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status >= 200 && res.status < 300) return { ok: true };
    return { ok: false, status: res.status, reason: reasonFor(res.status) };
  } catch (err) {
    const timedOut = err && (err.name === "TimeoutError" || err.name === "AbortError");
    return { ok: false, reason: timedOut ? "zeitueberschreitung" : "nicht-erreichbar" };
  }
}

module.exports = { sendLoginMail };
