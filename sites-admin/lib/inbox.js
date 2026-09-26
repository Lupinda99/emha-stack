'use strict';
// Kontaktformular-Postfach, Lesesicht (Re-Audit R4/S4). Der Gateway (sites/lib/inbox.js) legt jede
// Einsendung als <INBOX_DIR>/<id>/<msgId>.json ab (der Ordner heißt seit T-S1 nach der `siteId`
// der Website, nicht mehr nach dem Slug -- siehe registry.js ensureSiteIds), hier wird gelesen,
// als gelesen markiert, gelöscht und nach INBOX_RETENTION_MS aufgeräumt. Beide Dateien bei
// Formatänderungen gemeinsam anpassen.
//
// Statusdateien getrennt (Tiefe-Audit T2 Befund 3): Gateway (setMailStatus) und sites-admin
// (markRead) schrieben früher dieselbe `<msgId>.json` gegenseitig ohne Sperre -- ein Markieren als
// gelesen genau in dem Moment, in dem der Versandstatus geschrieben wurde, konnte eines der beiden
// Felder verlieren (Lost Update zwischen zwei Prozessen ohne gemeinsame Sperre). Seither hat jede
// Seite ihre EIGENE Datei (`<msgId>.mail.json` vom Gateway, `<msgId>.read.json` von hier), nie
// beide dieselbe -- ein Lost Update ist damit strukturell ausgeschlossen, nicht nur unwahrscheinlich.
// Ältere Nachrichten (vor dieser Änderung) tragen `mail`/`readAt` noch direkt in der Basisdatei;
// readMessage() liest das als Rückfallebene, ohne Migration.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { isValidSlug, loadRegistry, getEntry } = require('./registry');
const { listTrash } = require('./trash');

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

function readJsonIfExists(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function readMessage(inboxDir, slug, id) {
  if (!isValidSlug(slug) || !MSG_ID_RE.test(String(id || ''))) return null;
  const dir = slugDir(inboxDir, slug);
  const base = readJsonIfExists(path.join(dir, `${id}.json`));
  if (!base || typeof base !== 'object') return null;
  // Rückfallebene auf eingebettete Felder (Altformat) -- siehe Kopfkommentar. Eine vorhandene
  // eigene Statusdatei hat immer Vorrang, weil sie die neuere Schreibung ist.
  const mailStatus = readJsonIfExists(path.join(dir, `${id}.mail.json`));
  const readStatus = readJsonIfExists(path.join(dir, `${id}.read.json`));
  return {
    ...base,
    id,
    mail: (mailStatus && mailStatus.mail) || base.mail || 'ausstehend',
    mailError: mailStatus ? mailStatus.mailError ?? null : base.mailError ?? null,
    readAt: (readStatus && readStatus.readAt) || base.readAt || null,
    readBy: (readStatus && readStatus.readBy) || base.readBy || null,
  };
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
    const readAt = new Date(now).toISOString();
    const readBy = by || null;
    // Nur die EIGENE Statusdatei schreiben (Kopfkommentar Befund 3) -- die Basisdatei und die
    // `.mail.json` des Gateways bleiben unberührt.
    writeAtomic(path.join(slugDir(inboxDir, slug), `${id}.read.json`), { readAt, readBy });
    msg.readAt = readAt;
    msg.readBy = readBy;
  }
  return msg;
}

function deleteMessage(inboxDir, slug, id) {
  if (!readMessage(inboxDir, slug, id)) return false;
  const dir = slugDir(inboxDir, slug);
  for (const suffix of ['.json', '.mail.json', '.read.json']) {
    fs.rmSync(path.join(dir, `${id}${suffix}`), { force: true });
  }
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

// T-S1: bestehende Postfach-Ordner tragen noch den Slug als Namen (vom Gateway/Altformat vor
// dieser Änderung angelegt) -- ab jetzt legt der Gateway sie unter der `siteId` der Website ab
// (siehe sites/lib/app.js, entry.siteId). Einmalig beim Start umbenennen, damit alte Nachrichten
// nicht unter dem alten Ordner "verwaist" liegen bleiben:
//   - Ordner, der einer LEBENDEN Website (registry.json) entspricht -> deren siteId.
//   - sonst, falls der Slug (auch) im Papierkorb liegt -> die siteId des JÜNGSTEN Papierkorb-
//     Eintrags mit diesem Slug (listTrash() liefert neueste zuerst).
//   - Passt beides nicht (unbekannter/schon migrierter Ordner) -> unverändert lassen.
// Best effort pro Ordner: ein Fehler bei einem Ordner darf die anderen nicht verhindern. Ein Ziel-
// ordner, der schon existiert (seltener Sonderfall: zwei alte Ordner sollen auf dieselbe siteId
// zeigen), wird Datei für Datei zusammengeführt statt überschrieben.
function migrateFoldersToSiteIds(dataDir, inboxDir) {
  let names;
  try {
    names = fs.readdirSync(inboxDir);
  } catch {
    return;
  }
  let registry;
  try {
    registry = loadRegistry(dataDir);
  } catch {
    registry = {};
  }
  const trashItems = listTrash(dataDir);
  for (const name of names) {
    if (!isValidSlug(name)) continue; // kein Ordner, den diese Migration je angelegt haben könnte
    const liveEntry = getEntry(registry, name);
    let targetId = liveEntry && liveEntry.siteId ? liveEntry.siteId : null;
    if (!targetId) {
      const trashHit = trashItems.find((t) => t.slug === name && t.entry && t.entry.siteId);
      if (trashHit) targetId = trashHit.entry.siteId;
    }
    if (!targetId || targetId === name) continue;
    const src = path.join(inboxDir, name);
    const dest = path.join(inboxDir, targetId);
    try {
      if (fs.existsSync(dest)) {
        for (const file of fs.readdirSync(src)) fs.renameSync(path.join(src, file), path.join(dest, file));
        fs.rmSync(src, { recursive: true, force: true });
      } else {
        fs.renameSync(src, dest);
      }
    } catch (err) {
      console.error('sites-admin: Postfach-Migration auf siteId fehlgeschlagen', name, '->', targetId, err);
    }
  }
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
  migrateFoldersToSiteIds,
};
