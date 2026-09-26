'use strict';
// Kontaktformular-Postfach, Lesesicht (Re-Audit R4/S4). Der Gateway (sites/lib/inbox.js) legt jede
// Einsendung als <INBOX_DIR>/<slug>/<id>.json ab, hier wird gelesen, als gelesen markiert, gelöscht
// und nach INBOX_RETENTION_MS aufgeräumt. Beide Dateien bei Formatänderungen gemeinsam anpassen.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { isValidSlug } = require('./registry');

const INBOX_DIRNAME = '.inbox';
const INBOX_RETENTION_MS = 90 * 24 * 3600 * 1000;
const MSG_ID_RE = /^\d{13}-[0-9a-f]{12}$/;

function slugDir(inboxDir, slug) {
  return path.join(inboxDir, slug);
}

function writeAtomic(file, data) {
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o640 });
  fs.renameSync(tmp, file);
}

function readMessage(inboxDir, slug, id) {
  if (!isValidSlug(slug) || !MSG_ID_RE.test(String(id || ''))) return null;
  try {
    const msg = JSON.parse(fs.readFileSync(path.join(slugDir(inboxDir, slug), `${id}.json`), 'utf8'));
    return msg && typeof msg === 'object' ? { ...msg, id } : null;
  } catch {
    return null;
  }
}

function listMessages(inboxDir, slug, { limit = 200 } = {}) {
  if (!isValidSlug(slug)) return [];
  let names;
  try {
    names = fs.readdirSync(slugDir(inboxDir, slug));
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  return names
    .filter((n) => n.endsWith('.json') && MSG_ID_RE.test(n.slice(0, -5)))
    .sort()
    .reverse()
    .slice(0, limit)
    .map((n) => readMessage(inboxDir, slug, n.slice(0, -5)))
    .filter(Boolean);
}

function summarize(inboxDir, slug) {
  const all = listMessages(inboxDir, slug, { limit: 1000 });
  return {
    total: all.length,
    unread: all.filter((m) => !m.readAt).length,
    failed: all.filter((m) => m.mail === 'fehlgeschlagen').length,
  };
}

function markRead(inboxDir, slug, id, by, now = Date.now()) {
  const msg = readMessage(inboxDir, slug, id);
  if (!msg) return null;
  if (!msg.readAt) {
    msg.readAt = new Date(now).toISOString();
    msg.readBy = by || null;
    writeAtomic(path.join(slugDir(inboxDir, slug), `${id}.json`), msg);
  }
  return msg;
}

function deleteMessage(inboxDir, slug, id) {
  if (!readMessage(inboxDir, slug, id)) return false;
  fs.rmSync(path.join(slugDir(inboxDir, slug), `${id}.json`), { force: true });
  return true;
}

function deleteAllForSlug(inboxDir, slug) {
  if (!isValidSlug(slug)) return;
  fs.rmSync(slugDir(inboxDir, slug), { recursive: true, force: true });
}

// Die ID beginnt mit dem Eingangszeitpunkt in ms -- kein Öffnen jeder Datei nötig.
function purgeExpiredMessages(inboxDir, now = Date.now()) {
  let removed = 0;
  let slugs;
  try {
    slugs = fs.readdirSync(inboxDir);
  } catch {
    return 0;
  }
  for (const slug of slugs.filter(isValidSlug)) {
    let names;
    try {
      names = fs.readdirSync(slugDir(inboxDir, slug));
    } catch {
      continue;
    }
    for (const n of names) {
      const ts = Number(n.slice(0, 13));
      if (n.endsWith('.json') && Number.isFinite(ts) && ts + INBOX_RETENTION_MS <= now) {
        fs.rmSync(path.join(slugDir(inboxDir, slug), n), { force: true });
        removed++;
      }
    }
  }
  return removed;
}

module.exports = {
  INBOX_DIRNAME,
  INBOX_RETENTION_MS,
  listMessages,
  readMessage,
  summarize,
  markRead,
  deleteMessage,
  deleteAllForSlug,
  purgeExpiredMessages,
};
