// Client für die zwei engen Endpunkte, die customers in `settings` benutzen darf (Kundenportal
// Schritt 4, "Einladung senden"): POST /api/internal/portal/invite-mail — Rumpf NUR {to, link};
// seit dem Tiefe-Audit A4 außerdem POST /api/internal/portal/address-changed-mail — Rumpf NUR {to}.
// Betreff und Text baut settings selbst (settings/lib/portal-invite-mail.js); customers kann
// darüber nie einen eigenen Betreff/Text unterschieben.
//
// Auth: Dienst-Token (iss customers); settings lässt nur diese zwei Pfade für customers zu
// (settings/lib/internal-callers.js). Ohne eigenen Dienst-Schlüssel kein Aufruf ("kein-secret").
//
// Grundsatz wie die übrigen internen Clients: NIE werfen.
"use strict";

const { serviceFetch, canCall } = require("@emha/stack-core/service-auth");
function config() {
  return {
    baseUrl: String(process.env.SETTINGS_URL || "http://settings:3000").replace(/\/+$/, ""),
  };
}

function reasonFor(status) {
  if (status === 400) return "ungueltig";
  if (status === 429) return "zu-viele-anfragen";
  if (status >= 500 || status === undefined) return "dienst-fehler";
  return `http-${status}`;
}

async function post(path, body, { timeoutMs = 8000 } = {}) {
  const { baseUrl } = config();
  if (!canCall("settings")) return { ok: false, reason: "kein-secret" };
  try {
    const res = await serviceFetch("settings", `${baseUrl}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status >= 200 && res.status < 300) return { ok: true };
    return { ok: false, status: res.status, reason: reasonFor(res.status) };
  } catch (err) {
    const timedOut = err && (err.name === "TimeoutError" || err.name === "AbortError");
    return { ok: false, reason: timedOut ? "zeitueberschreitung" : "nicht-erreichbar" };
  }
}

function sendInviteMail({ to, link }, opts) {
  return post("/api/internal/portal/invite-mail", { to, link }, opts);
}

// Tiefe-Audit A4 (customers, Befund 2): Hinweis an die BISHERIGE Adresse eines Portal-Kontakts,
// nachdem sie in der Kundenakte geändert wurde. Rumpf NUR {to} -- Betreff und Text baut settings
// (lib/portal-address-mail.js); die neue Adresse verrät die Mail nicht.
function sendAddressChangedMail({ to }, opts) {
  return post("/api/internal/portal/address-changed-mail", { to }, opts);
}

module.exports = { sendInviteMail, sendAddressChangedMail };
