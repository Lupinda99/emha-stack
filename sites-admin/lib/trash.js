'use strict';
// Papierkorb für Kundenwebsites (Re-Audit R4/S4, sites P1): "Löschen" entfernte vorher den
// Site-Ordner samt aller Versionen per rmSync -- unwiderruflich und ohne Protokoll. Jetzt wandert
// der Ordner nach DATA_DIR/.trash/<slug>-<ms>/site, daneben meta.json mit dem vollständigen
// Registry-Eintrag (Passwort-Hash, Domain, Kontaktformular, Versionen), damit "Wiederherstellen"
// den alten Zustand 1:1 zurückbringt. Nach TRASH_RETENTION_MS räumt purgeExpiredTrash() endgültig ab.
//
// `.trash` ist syntaktisch kein Slug (Punkt am Anfang) -- weder Registry noch Gateway können ihn
// je als Kundenwebsite auflösen, und der Ordner liegt im selben Dateisystem wie die Sites
// (rename statt Kopie, auch für große Sites sofort).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { isValidSlug } = require('./registry');

const TRASH_DIRNAME = '.trash';
const TRASH_RETENTION_MS = 30 * 24 * 3600 * 1000;
const TRASH_ID_RE = /^([a-z0-9][a-z0-9-]{1,62})-(\d{13})$/;

function trashRoot(dataDir) {
  return path.join(dataDir, TRASH_DIRNAME);
}

function isValidTrashId(id) {
  return typeof id === 'string' && TRASH_ID_RE.test(id) && isValidSlug(id.match(TRASH_ID_RE)[1]);
}

function writeJsonAtomic(file, data) {
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

// Verschiebt DATA_DIR/<slug> (falls vorhanden) in den Papierkorb und legt meta.json an. Wirft bei
// einem Dateisystemfehler, BEVOR der Aufrufer den Registry-Eintrag entfernt -- dann bleibt alles,
// wie es war (der halb angelegte Papierkorb-Ordner wird wieder entfernt).
function moveToTrash(dataDir, slug, entry, { by, now = Date.now() } = {}) {
  if (!isValidSlug(slug)) throw new Error('ungültiger Slug');
  const id = `${slug}-${now}`;
  const dir = path.join(trashRoot(dataDir), id);
  fs.mkdirSync(dir, { recursive: true });
  const src = path.join(dataDir, slug);
  let moved = false;
  try {
    if (fs.existsSync(src)) {
      fs.renameSync(src, path.join(dir, 'site'));
      moved = true;
    }
    writeJsonAtomic(path.join(dir, 'meta.json'), {
      slug,
      entry,
      deletedAt: new Date(now).toISOString(),
      deletedBy: by || null,
      purgeAfter: new Date(now + TRASH_RETENTION_MS).toISOString(),
    });
  } catch (err) {
    if (moved) {
      try { fs.renameSync(path.join(dir, 'site'), src); } catch { /* bleibt im Papierkorb liegen */ }
    }
    fs.rmSync(dir, { recursive: true, force: true });
    throw err;
  }
  return id;
}

function readTrashItem(dataDir, id) {
  if (!isValidTrashId(id)) return null;
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(trashRoot(dataDir), id, 'meta.json'), 'utf8'));
    if (!meta || typeof meta !== 'object' || meta.slug !== id.match(TRASH_ID_RE)[1]) return null;
    return { id, ...meta };
  } catch {
    return null;
  }
}

function listTrash(dataDir) {
  let names;
  try {
    names = fs.readdirSync(trashRoot(dataDir));
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  return names
    .map((n) => readTrashItem(dataDir, n))
    .filter(Boolean)
    .sort((a, b) => String(b.deletedAt).localeCompare(String(a.deletedAt)));
}

// Holt den Ordner zurück nach DATA_DIR/<slug>. Der Aufrufer prüft vorher (unter der Registry-
// Sperre), dass Slug und Domain frei sind; ein trotzdem vorhandener Ordner ist ein Konflikt (409).
function restoreFolder(dataDir, id) {
  const item = readTrashItem(dataDir, id);
  if (!item) {
    const err = new Error('Nicht im Papierkorb.');
    err.status = 404;
    throw err;
  }
  const dest = path.join(dataDir, item.slug);
  if (fs.existsSync(dest)) {
    const err = new Error('Unter dieser Adresse liegt inzwischen ein anderer Ordner -- Wiederherstellen nicht möglich.');
    err.status = 409;
    throw err;
  }
  const siteDir = path.join(trashRoot(dataDir), id, 'site');
  if (fs.existsSync(siteDir)) fs.renameSync(siteDir, dest);
  else fs.mkdirSync(dest, { recursive: true });
  fs.rmSync(path.join(trashRoot(dataDir), id), { recursive: true, force: true });
  return item;
}

function purgeTrashItem(dataDir, id) {
  if (!isValidTrashId(id)) return false;
  const dir = path.join(trashRoot(dataDir), id);
  if (!fs.existsSync(dir)) return false;
  fs.rmSync(dir, { recursive: true, force: true });
  return true;
}

// T-S1 (Postfach an Website-ID binden, siehe registry.js ensureSiteIds): Papierkorb-Einträge, die
// VOR dieser Änderung angelegt wurden, tragen im gespeicherten `entry` noch keine `siteId`. Ohne
// sie könnte purgeExpiredTrash() beim endgültigen Löschen kein Postfach zuordnen. Einmalig beim
// Start nachtragen und meta.json neu schreiben (additiv -- alle anderen Felder bleiben gleich).
function ensureSiteIds(dataDir) {
  for (const item of listTrash(dataDir)) {
    if (!item.entry || item.entry.siteId) continue;
    item.entry.siteId = crypto.randomUUID();
    try {
      writeJsonAtomic(path.join(trashRoot(dataDir), item.id, 'meta.json'), {
        slug: item.slug,
        entry: item.entry,
        deletedAt: item.deletedAt,
        deletedBy: item.deletedBy,
        purgeAfter: item.purgeAfter,
      });
    } catch (err) {
      console.error('sites-admin: siteId im Papierkorb-Eintrag konnte nicht nachgetragen werden', item.id, err);
    }
  }
}

// Liefert die endgültig gelöschten Einträge (für das Protokoll).
function purgeExpiredTrash(dataDir, now = Date.now()) {
  const purged = [];
  for (const item of listTrash(dataDir)) {
    const deletedAt = Date.parse(item.deletedAt);
    if (Number.isFinite(deletedAt) && deletedAt + TRASH_RETENTION_MS <= now) {
      if (purgeTrashItem(dataDir, item.id)) purged.push(item);
    }
  }
  return purged;
}

module.exports = {
  TRASH_DIRNAME,
  TRASH_RETENTION_MS,
  isValidTrashId,
  moveToTrash,
  readTrashItem,
  listTrash,
  restoreFolder,
  purgeTrashItem,
  purgeExpiredTrash,
  ensureSiteIds,
};
