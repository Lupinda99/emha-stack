// Erinnerungen an fällige und überfällige Durchläufe (Tiefe-Runde runbooks-tiefe, Audit A5/S3 R7).
//
// Ereignis „runbooks.run_due“ im Katalog der Einstellungen (settings/lib/events.js), Vorgabe AUS für
// Mail und Posteingang — wer es will, schaltet es in Einstellungen → Benachrichtigungen ein. Je
// Durchlauf höchstens EINE Erinnerung „morgen fällig“ und EINE „überfällig“ (Tabelle run_reminders,
// UNIQUE(run_id, kind, due_at)): verschiebt jemand die Frist, gilt die neue Frist als neuer Termin.
// Die Erinnerung wird zuerst beansprucht (INSERT OR IGNORE) und dann verschickt; settings entscheidet
// anhand der Einstellungen, ob wirklich etwas rausgeht. Wirft nie (der Zeitplan-Job läuft weiter).
"use strict";

const EVENT = "runbooks.run_due";
const DUE_SOON_MS = 24 * 60 * 60 * 1000;

function candidates(db, now) {
  return db
    .prepare(
      `SELECT r.id, r.title, r.due_at, r.assignee, r.assignee_group, c.name AS customer_name, c.central_id AS customer_central_id,
              CASE WHEN r.due_at < ? THEN 'overdue' ELSE 'due_soon' END AS kind
         FROM runs r LEFT JOIN customers c ON c.id = r.customer_id
        WHERE r.status IN ('offen','in_arbeit') AND r.due_at IS NOT NULL AND r.due_at <= ?
          AND (r.customer_id IS NULL OR c.active = 1)
          AND NOT EXISTS (SELECT 1 FROM run_reminders m WHERE m.run_id = r.id AND m.due_at = r.due_at
                          AND m.kind = CASE WHEN r.due_at < ? THEN 'overdue' ELSE 'due_soon' END)
        ORDER BY r.due_at ASC LIMIT 200`
    )
    .all(now, now + DUE_SOON_MS, now);
}

function recipientsFor(run) {
  if (run.assignee) return { users: [run.assignee] };
  if (run.assignee_group) return { groups: [run.assignee_group] };
  return { groups: ["tool-runbooks"] };
}

function message(run) {
  const day = new Date(run.due_at).toLocaleDateString("de-DE", { timeZone: "Europe/Berlin" });
  const who = run.customer_name ? ` für ${run.customer_name}` : "";
  return run.kind === "overdue"
    ? { subject: `Durchlauf überfällig: ${run.title}`, text: `Der Durchlauf „${run.title}“${who} war am ${day} fällig und ist noch nicht abgeschlossen.` }
    : { subject: `Durchlauf fällig am ${day}: ${run.title}`, text: `Der Durchlauf „${run.title}“${who} ist am ${day} fällig.` };
}

// notify: (payload) => Promise — lib/stack-mail.js notify. runUrl: (id, centralId) => URL.
async function sendReminders(db, { now = Date.now(), notify, runUrl, enabled = true } = {}) {
  if (!enabled || typeof notify !== "function") return { sent: 0 };
  const claim = db.prepare("INSERT OR IGNORE INTO run_reminders (run_id, kind, due_at, sent_at) VALUES (?, ?, ?, ?)");
  let sent = 0;
  for (const run of candidates(db, now)) {
    if (claim.run(run.id, run.kind, run.due_at, now).changes === 0) continue;
    const { subject, text } = message(run);
    try {
      await notify({
        app: "runbooks", event: EVENT, recipients: recipientsFor(run), subject, text,
        url: runUrl(run.id, run.customer_central_id), dedupeKey: `${EVENT}:${run.id}:${run.kind}:${run.due_at}`,
      });
      sent++;
    } catch (err) {
      console.error("runbooks: Erinnerung fehlgeschlagen:", (err && err.message) || err);
    }
  }
  return { sent };
}

module.exports = { sendReminders, candidates, recipientsFor, message, EVENT, DUE_SOON_MS };
