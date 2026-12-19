// Beobachter und Benachrichtigungen. Der Regelfall ist der Eintrag in `notifications` (die
// Glocke im Kopf liest ihn); eine E-Mail geht nur zusätzlich raus, wenn der Nutzer eine Adresse
// hinterlegt hat, SMTP eingerichtet ist und in den letzten 10 Minuten noch keine Mail zu genau
// diesem Ticket an ihn ging. Ohne diese Bremse wird aus einem hektischen Ticket ein Postfach voll.
//
// Mailweg (Vertrag Einstellungen 4/5): Ist der eigene Umgebungs-SMTP gesetzt, bleibt alles wie
// oben beschrieben. Sonst geht der Hinweis als Ereignis an settings (`notify`), das Empfänger,
// Vorlieben je Nutzer, Selbstausschluss und Dedupe übernimmt — hier wird nur entschieden, WELCHES
// Ereignis es ist und wer grundsätzlich in Frage kommt. Die Glocke bleibt in beiden Fällen gleich.
const { envSmtpAvailable, sendStaffNotice, staffNoticeMessage } = require("./mail");
const stackMail = require("@emha/stack-core/stack-mail");

const MAIL_THROTTLE_MS = 10 * 60 * 1000;

// Kundenkreis der Empfänger (lib/notify-scope.js), von createApp gesetzt. Ohne (Tests, Skripte)
// bleibt alles wie bisher.
let recipientScope = null;
function setRecipientScope(rs) {
  recipientScope = rs || null;
}
const scoped = (ticket) => !!(recipientScope && recipientScope.active() && ticket);
const EVENTS = {
  assigned: "tickets.assigned",
  newUnassigned: "tickets.new_unassigned",
  customerReply: "tickets.customer_reply",
  watchUpdate: "tickets.watch_update",
  slaAtRisk: "tickets.sla_at_risk",
  slaBreached: "tickets.sla_breached",
  // Regression-Fix (Re-Audit R4, D1-Nacharbeit): appointments.js ruft appointmentChanged direkt
  // über sendEvent() auf (kein eigener notifyTicket()-Aufruf dort, siehe dortigen Kommentar);
  // automationMatched setzt server.js explizit als `event`-Override auf notifyTicket(), statt sich
  // auf den Standardzweig (kind unbekannt -> watchUpdate) zu verlassen — beide Ereignisse sollen
  // in settings/„Mein Konto" eigenständig sichtbar und einzeln abschaltbar sein, nicht unter
  // „Beobachtetes Ticket geändert" verschwinden.
  appointmentChanged: "tickets.appointment_changed",
  automationMatched: "tickets.automation_matched",
  // Welle 4: Webhook nach Dauerfehlern abgeschaltet (lib/webhooks.js → server.js notifyOwner).
  webhookDisabled: "tickets.webhook_disabled",
};
const TEXT_MAX = 300;
const LIST_LIMIT = 50;

function watchers(db, ticketId) {
  return db.prepare("SELECT username FROM ticket_watchers WHERE ticket_id = ? ORDER BY username ASC").all(ticketId).map((r) => r.username);
}

function isWatching(db, ticketId, username) {
  if (!username) return false;
  return !!db.prepare("SELECT 1 FROM ticket_watchers WHERE ticket_id = ? AND username = ?").get(ticketId, username);
}

function addWatcher(db, ticketId, username, now = Date.now()) {
  if (!username) return false;
  db.prepare("INSERT OR IGNORE INTO ticket_watchers (ticket_id, username, created_at) VALUES (?, ?, ?)").run(ticketId, username, now);
  return true;
}

function removeWatcher(db, ticketId, username) {
  if (!username) return false;
  db.prepare("DELETE FROM ticket_watchers WHERE ticket_id = ? AND username = ?").run(ticketId, username);
  return true;
}

// Empfänger einer Benachrichtigung: alle Beobachter plus der Zuständige, ohne den Auslöser
// selbst (niemand will über die eigene Eingabe informiert werden).
function recipients(db, ticket, actor) {
  const set = new Set(watchers(db, ticket.id));
  if (ticket.assignee) set.add(ticket.assignee);
  if (actor) set.delete(actor);
  return [...set];
}

function insertNotifications(db, { ticket, kind, text, actor, now = Date.now() }) {
  const targets = recipients(db, ticket, actor);
  if (targets.length === 0) return [];
  const insert = db.prepare("INSERT INTO notifications (username, ticket_id, kind, text, read, created_at) VALUES (?, ?, ?, ?, 0, ?)");
  const tx = db.transaction(() => {
    for (const username of targets) insert.run(username, ticket.id, kind, String(text).slice(0, TEXT_MAX), now);
  });
  tx();
  return targets;
}

// Wer darf jetzt eine Mail bekommen? Prüft Adresse und Bremse und schreibt den Zeitstempel
// gleich fort, damit zwei gleichzeitige Anfragen nicht beide durchkommen.
function mailTargets(db, ticketId, usernames, now = Date.now()) {
  if (!envSmtpAvailable() || usernames.length === 0) return [];
  const out = [];
  const seen = db.prepare("SELECT username, name, email FROM users_seen WHERE username = ?");
  const throttle = db.prepare("SELECT last_mail_at FROM notify_throttle WHERE username = ? AND ticket_id = ?");
  const touch = db.prepare(
    `INSERT INTO notify_throttle (username, ticket_id, last_mail_at) VALUES (?, ?, ?)
     ON CONFLICT(username, ticket_id) DO UPDATE SET last_mail_at = excluded.last_mail_at`
  );
  for (const username of usernames) {
    const user = seen.get(username);
    if (!user || !user.email) continue;
    const last = throttle.get(username, ticketId);
    if (last && now - last.last_mail_at < MAIL_THROTTLE_MS) continue;
    touch.run(username, ticketId, now);
    out.push({ username, email: user.email, name: user.name || username });
  }
  return out;
}

// --- Zentraler Weg über settings -------------------------------------------------------------------
// Laufende notify-Aufrufe. Sie blockieren nie die Anfrage (settings versendet bis 5 Empfänger
// synchron, das kann dauern); settle() wartet für Tests und geordnetes Beenden auf sie.
const pending = new Set();
function track(promise) {
  const p = promise
    .catch((err) => {
      console.error("tickets: Benachrichtigung an settings fehlgeschlagen:", (err && err.message) || err);
      return { ok: false, reason: "fehler" };
    })
    .finally(() => pending.delete(p));
  pending.add(p);
  return p;
}
function settle() {
  return Promise.all([...pending]);
}

// Der zentrale Posteingang (Glocke im Kopf, seit shell-ux die einzige) wird über settings gefüllt.
// Erreichbar, sobald das Geheimnis gesetzt ist — unabhängig vom Mailweg (Nahtstellen R3, S2-Audit
// Bug 7): mit eigenem Umgebungs-SMTP verschickt tickets die Mails weiter selbst und meldet an
// settings nur channels ["inapp"], sonst landete keine Meldung im Posteingang.
function inboxReachable() {
  return require("@emha/stack-core/service-auth").canCall("settings");
}
// Mail UND Posteingang über settings.
function centralEnabled() {
  return !envSmtpAvailable() && inboxReachable();
}

function uniqueUsers(list, actor) {
  return [...new Set(list.filter(Boolean))].filter((u) => u !== actor);
}

// Zeitfenster für den Dedupe-Schlüssel: wie die Bremse oben höchstens eine Mail je Ticket und
// Ereignis in 10 Minuten, auch wenn gerade fünf Kommentare hintereinander kommen.
function bucket(now) {
  return Math.floor(now / MAIL_THROTTLE_MS);
}

// Welches Ereignis ist ein Glocken-Eintrag, und wer kommt in Frage? `event` kann der Aufrufer
// ausdrücklich setzen (Antwort über den Statuslink); sonst entscheidet `kind`:
//   assignee + Zuständiger gesetzt → tickets.assigned an den neuen Zuständigen
//   mail (Antwort per E-Mail)       → tickets.customer_reply an Zuständigen + Beobachter
//   alles andere                    → tickets.watch_update an die Beobachter
function centralPlan(db, { ticket, kind, event, actor, now = Date.now() }) {
  if (!ticket) return null;
  let ev = event;
  if (!ev) {
    if (kind === "assignee" && ticket.assignee) ev = EVENTS.assigned;
    else if (kind === "mail") ev = EVENTS.customerReply;
    else ev = EVENTS.watchUpdate;
  }
  let users;
  let dedupeKey;
  if (ev === EVENTS.assigned) {
    users = uniqueUsers([ticket.assignee], actor);
    dedupeKey = `${ev}:${ticket.id}:${ticket.assignee}:${now}`;
  } else if (ev === EVENTS.customerReply) {
    users = uniqueUsers([ticket.assignee, ...watchers(db, ticket.id)], actor);
    dedupeKey = `${ev}:${ticket.id}:${bucket(now)}`;
  } else {
    users = uniqueUsers(watchers(db, ticket.id), actor);
    dedupeKey = `${ev}:${ticket.id}:${bucket(now)}`;
  }
  if (users.length === 0) return null;
  return { event: ev, recipients: { users }, dedupeKey };
}

// Ein Ereignis an settings schicken. Liefert das Versprechen (für Tests), wirft nie. Ohne
// Posteingang (kein Secret) passiert nichts; mit eigenem SMTP nur der Posteingang (channels inapp).
function sendEvent({ event, ticket, text, url, actor, recipients, dedupeKey }) {
  if (!inboxReachable()) return null;
  const hasUsers = recipients && Array.isArray(recipients.users) && recipients.users.length > 0;
  const hasGroups = recipients && Array.isArray(recipients.groups) && recipients.groups.length > 0;
  if (!hasUsers && !hasGroups) return null;
  const msg = staffNoticeMessage({ ticket, text, url });
  const payload = { app: "tickets", event, recipients, subject: msg.subject, text: msg.text };
  if (actor) payload.actor = actor;
  if (url) payload.url = url;
  if (dedupeKey) payload.dedupeKey = dedupeKey;
  if (envSmtpAvailable()) payload.channels = ["inapp"];
  // Kundenkreis: einzelne Empfänger filtert tickets, Gruppen filtert settings über customerId.
  if (scoped(ticket)) {
    return track(recipientScope.scopePayload(payload, ticket.customer_id)
      .then((p) => (p ? stackMail.notify(p) : { ok: false, reason: "kein-empfaenger" })));
  }
  return track(stackMail.notify(payload));
}

// Ein Aufruf für beides: Eintrag schreiben, danach (best effort) Mails verschicken.
async function notifyTicket(db, { ticket, kind, text, actor, url, event, now = Date.now() }) {
  const targets = insertNotifications(db, { ticket, kind, text, actor, now });
  const plan = inboxReachable() ? centralPlan(db, { ticket, kind, event, actor, now }) : null;
  if (plan) sendEvent({ ...plan, ticket, text, url, actor });
  if (centralEnabled()) return { notified: targets, mailed: [], event: plan ? plan.event : null };
  const mailable = scoped(ticket) ? await recipientScope.filterUsers(targets, ticket.customer_id) : targets;
  const mails = mailTargets(db, ticket.id, mailable, now);
  for (const target of mails) {
    await sendStaffNotice({ to: target.email, ticket, text, url });
  }
  return { notified: targets, mailed: mails.map((m) => m.username), event: plan ? plan.event : null };
}

function unreadCount(db, username) {
  if (!username) return 0;
  return db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE username = ? AND read = 0").get(username).n;
}

function list(db, username, { limit = LIST_LIMIT } = {}) {
  if (!username) return [];
  return db
    .prepare(
      // Papierkorb: Meldungen zu Tickets eines gelöschten Kunden fallen aus der Glocke — der Link
      // führte ohnehin auf eine 404 (siehe lib/visibility.js). Eine Meldung ohne Ticket
      // (endgültig gelöschtes Ticket) bleibt sichtbar; Meldungen zu Tickets im Papierkorb fallen heraus.
      `SELECT n.id, n.ticket_id AS ticketId, n.kind, n.text, n.read, n.created_at AS createdAt, t.number, t.title
         FROM notifications n LEFT JOIN tickets t ON t.id = n.ticket_id
        WHERE n.username = ?
          AND (t.id IS NULL OR (t.deleted_at IS NULL AND EXISTS (SELECT 1 FROM customers vc_ WHERE vc_.id = t.customer_id AND COALESCE(vc_.active, 1) = 1)))
        ORDER BY n.created_at DESC, n.id DESC LIMIT ?`
    )
    .all(username, Math.min(Number(limit) || LIST_LIMIT, 200))
    .map((r) => ({ ...r, read: !!r.read }));
}

function markRead(db, username, ids) {
  if (!username) return 0;
  if (Array.isArray(ids) && ids.length > 0) {
    const clean = ids.map((i) => Number(i)).filter((i) => Number.isInteger(i) && i > 0).slice(0, 200);
    if (clean.length === 0) return 0;
    const info = db.prepare(`UPDATE notifications SET read = 1 WHERE username = ? AND id IN (${clean.map(() => "?").join(",")})`).run(username, ...clean);
    return info.changes;
  }
  return db.prepare("UPDATE notifications SET read = 1 WHERE username = ? AND read = 0").run(username).changes;
}

module.exports = {
  MAIL_THROTTLE_MS, watchers, isWatching, addWatcher, removeWatcher, recipients,
  insertNotifications, mailTargets, notifyTicket, unreadCount, list, markRead,
  EVENTS, centralEnabled, inboxReachable, centralPlan, sendEvent, settle, setRecipientScope,
};
