'use strict';
// Kontaktformular-Postfach (Re-Audit R4/S4, sites P3→P2): jede gültige Einsendung wird VOR dem
// Mailversand als eigene JSON-Datei abgelegt -- fällt der Mail-Konnektor aus, ist die Nachricht
// trotzdem da und in sites-admin sichtbar (vorher: Verlust). Eine Datei je Nachricht statt einer
// gemeinsamen Liste: der Gateway (schreibt) und sites-admin (liest, markiert, löscht) sind zwei
// Prozesse ohne gemeinsame Sperre, und jede Datei wird per tmp+rename atomar ersetzt.
//
// Ablage: <INBOX_DIR>/<id>/<zeitstempel>-<zufall>.json. `id` ist seit T-S1 (Tiefe-Audit T2) die
// `siteId` der Website (sites-admin/lib/registry.js), NICHT mehr ihr Slug -- der Slug kann
// innerhalb der Papierkorb-Frist neu vergeben werden, die siteId nie. Der Aufrufer (lib/app.js)
// reicht `entry.siteId || slug` herein; hier ist es nur ein Ordnername. Im Gateway ist INBOX_DIR
// ein eigener, beschreibbarer Mount (/opt/client-sites/.inbox), der Rest von /opt/client-sites
// bleibt read-only. Dasselbe Format liest sites-admin/lib/inbox.js -- beide Dateien bei
// Änderungen gemeinsam anpassen.
//
// Statusdatei getrennt (Tiefe-Audit T2, Befund 3): der Versandstatus steht seit dieser Änderung
// NICHT mehr in der Basisdatei, sondern in einer eigenen `<id>.mail.json`, die AUSSCHLIESSLICH
// dieser Gateway beschreibt (sites-admin schreibt nur `<id>.read.json`, nie diese Datei) -- ein
// Lost Update zwischen den beiden Prozessen ist damit strukturell ausgeschlossen: setMailStatus()
// liest die Basisdatei seither gar nicht mehr, sondern ersetzt nur die eigene Statusdatei.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// Gleiches Zeichenset für Slug UND siteId (UUID: Hex-Ziffern und Bindestriche) -- ein Slug-Muster
// reicht für beide, siehe Kopfkommentar.
const DIR_KEY_RE = /^[a-z0-9][a-z0-9-]{1,62}$/;

function writeAtomic(file, data) {
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o640 });
  fs.renameSync(tmp, file);
}

// Liefert die Nachrichten-ID oder null, wenn nicht gespeichert werden konnte (kein INBOX_DIR,
// Rechte, volle Platte). Wirft nie -- das Formular darf am Postfach nicht scheitern.
function storeMessage(inboxDir, siteId, fields, now = Date.now()) {
  if (!inboxDir || !DIR_KEY_RE.test(String(siteId || ''))) return null;
  try {
    const dir = path.join(inboxDir, siteId);
    fs.mkdirSync(dir, { recursive: true });
    const id = `${now}-${crypto.randomBytes(6).toString('hex')}`;
    writeAtomic(path.join(dir, `${id}.json`), {
      id,
      slug: siteId,
      receivedAt: new Date(now).toISOString(),
      name: fields.name || '',
      email: fields.email || '',
      subject: fields.subject || '',
      message: fields.message || '',
    });
    // Eigene Statusdatei von Anfang an (Kopfkommentar Befund 3) -- setMailStatus() muss die
    // Basisdatei danach nie wieder lesen oder schreiben.
    writeAtomic(path.join(dir, `${id}.mail.json`), { mail: 'ausstehend', mailError: null });
    return id;
  } catch (err) {
    console.error('sites: Kontaktformular konnte nicht im Postfach abgelegt werden', siteId, err.code || err.message);
    return null;
  }
}

function setMailStatus(inboxDir, siteId, id, ok) {
  if (!inboxDir || !id) return;
  try {
    writeAtomic(path.join(inboxDir, siteId, `${id}.mail.json`), {
      mail: ok ? 'gesendet' : 'fehlgeschlagen',
      // Fester Text -- Konnektor-Details stehen nur im Log, nicht in einer Datei, die sites-admin anzeigt.
      mailError: ok ? null : 'Versand über den Mail-Konnektor fehlgeschlagen',
    });
  } catch (err) {
    console.error('sites: Postfach-Status nicht aktualisiert', siteId, id, err.code || err.message);
  }
}

module.exports = { storeMessage, setMailStatus };
