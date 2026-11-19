// Benachrichtigung bei automatisch (per Zeitplan) gestarteten Durchläufen: eine Mail an die
// zuständige Person oder Gruppe des Zeitplans, sonst an alle Mitglieder von tool-runbooks
// (Vertrag Einstellungen 5.3, Katalog settings/lib/events.js: runbooks.run_auto_started).
//
// Läuft über den zentralen Weg (lib/stack-mail.js, Kopie von settings/client/): ohne
// SETTINGS_INTERNAL_SECRET (Dienst nicht angebunden) bleibt es still — ein Zeitplan darf nie
// daran scheitern, dass der Mail-Konnektor fehlt. Wirft nie, damit der Zeitplan-Job weiterläuft.
"use strict";
const serviceAuth = require("@emha/stack-core/service-auth");
const stackMail = require("@emha/stack-core/stack-mail");

const EVENT = "runbooks.run_auto_started";

function centralEnabled() {
  return serviceAuth.canCall("settings");
}

// trigger: "schedule" (Vorgabe) oder "new_customer" (Regel „Neuer Kunde → Vorlage“, 2026-09-29).
async function notifyAutoStart({ templateName, customerName, runId, runUrl, assignee, assigneeKind, trigger = "schedule" }) {
  if (!centralEnabled()) return { ok: false, reason: "kein-secret" };
  const recipients =
    assignee && assigneeKind === "group"
      ? { groups: [assignee] }
      : assignee
        ? { users: [assignee] }
        : { groups: ["tool-runbooks"] };
  const subject = `Durchlauf automatisch gestartet: ${templateName}`;
  const text =
    trigger === "new_customer"
      ? `Für den neuen Kunden ${customerName || "(ohne Namen)"} wurde automatisch der Durchlauf „${templateName}“ angelegt. Er steht beim Kunden als offen, bis er erledigt ist.`
      : `Der Zeitplan hat einen neuen Durchlauf angelegt: „${templateName}“${customerName ? ` für ${customerName}` : ""}.`;
  try {
    return await stackMail.notify({ app: "runbooks", event: EVENT, recipients, subject, text, url: runUrl, dedupeKey: `${EVENT}:${runId}` });
  } catch (err) {
    return { ok: false, reason: (err && err.message) || "fehler" };
  }
}

module.exports = { notifyAutoStart, centralEnabled, EVENT };
