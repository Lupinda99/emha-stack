// Beobachter und Benachrichtigungen. Der Regelfall ist der Eintrag in `notifications` (die
// Glocke im Kopf liest ihn); eine E-Mail geht nur zusätzlich raus, wenn der Nutzer eine Adresse
// hinterlegt hat, SMTP eingerichtet ist und in den letzten 10 Minuten noch keine Mail zu genau
// diesem Ticket an ihn ging. Ohne diese Bremse wird aus einem hektischen Ticket ein Postfach voll.
const { emailAvailable, sendStaffNotice } = require("./mail");

const MAIL_THROTTLE_MS = 10 * 60 * 1000;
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
  if (!emailAvailable() || usernames.length === 0) return [];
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

// Ein Aufruf für beides: Eintrag schreiben, danach (best effort) Mails verschicken.
async function notifyTicket(db, { ticket, kind, text, actor, url, now = Date.now() }) {
  const targets = insertNotifications(db, { ticket, kind, text, actor, now });
  const mails = mailTargets(db, ticket.id, targets, now);
  for (const target of mails) {
    await sendStaffNotice({ to: target.email, ticket, text, url });
  }
  return { notified: targets, mailed: mails.map((m) => m.username) };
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
      // (gelöschtes Ticket) bleibt sichtbar.
      `SELECT n.id, n.ticket_id AS ticketId, n.kind, n.text, n.read, n.created_at AS createdAt, t.number, t.title
         FROM notifications n LEFT JOIN tickets t ON t.id = n.ticket_id
        WHERE n.username = ?
          AND (t.id IS NULL OR EXISTS (SELECT 1 FROM customers vc_ WHERE vc_.id = t.customer_id AND COALESCE(vc_.active, 1) = 1))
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
};
