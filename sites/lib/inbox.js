'use strict';
// Kontaktformular-Postfach (Re-Audit R4/S4, sites P3→P2): jede gültige Einsendung wird VOR dem
// Mailversand als eigene JSON-Datei abgelegt -- fällt der Mail-Konnektor aus, ist die Nachricht
// trotzdem da und in sites-admin sichtbar (vorher: Verlust). Eine Datei je Nachricht statt einer
// gemeinsamen Liste: der Gateway (schreibt) und sites-admin (liest, markiert, löscht) sind zwei
// Prozesse ohne gemeinsame Sperre, und jede Datei wird per tmp+rename atomar ersetzt.
//
// Ablage: <INBOX_DIR>/<slug>/<zeitstempel>-<zufall>.json. Im Gateway ist INBOX_DIR ein eigener,
// beschreibbarer Mount (/opt/client-sites/.inbox), der Rest von /opt/client-sites bleibt read-only.
// Dasselbe Format liest sites-admin/lib/inbox.js -- beide Dateien bei Änderungen gemeinsam anpassen.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,62}$/;

function writeAtomic(file, data) {
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o640 });
  fs.renameSync(tmp, file);
}

// Liefert die Nachrichten-ID oder null, wenn nicht gespeichert werden konnte (kein INBOX_DIR,
// Rechte, volle Platte). Wirft nie -- das Formular darf am Postfach nicht scheitern.
function storeMessage(inboxDir, slug, fields, now = Date.now()) {
  if (!inboxDir || !SLUG_RE.test(String(slug || ''))) return null;
  try {
    const dir = path.join(inboxDir, slug);
    fs.mkdirSync(dir, { recursive: true });
    const id = `${now}-${crypto.randomBytes(6).toString('hex')}`;
    writeAtomic(path.join(dir, `${id}.json`), {
      id,
      slug,
      receivedAt: new Date(now).toISOString(),
      name: fields.name || '',
      email: fields.email || '',
      subject: fields.subject || '',
      message: fields.message || '',
      mail: 'ausstehend',
      mailError: null,
      readAt: null,
    });
    return id;
  } catch (err) {
    console.error('sites: Kontaktformular konnte nicht im Postfach abgelegt werden', slug, err.code || err.message);
    return null;
  }
}

function setMailStatus(inboxDir, slug, id, ok) {
  if (!inboxDir || !id) return;
  const file = path.join(inboxDir, slug, `${id}.json`);
  try {
    const msg = JSON.parse(fs.readFileSync(file, 'utf8'));
    msg.mail = ok ? 'gesendet' : 'fehlgeschlagen';
    // Fester Text -- Konnektor-Details stehen nur im Log, nicht in einer Datei, die sites-admin anzeigt.
    msg.mailError = ok ? null : 'Versand über den Mail-Konnektor fehlgeschlagen';
    writeAtomic(file, msg);
  } catch (err) {
    console.error('sites: Postfach-Status nicht aktualisiert', slug, id, err.code || err.message);
  }
}

module.exports = { storeMessage, setMailStatus };
