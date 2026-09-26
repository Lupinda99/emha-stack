'use strict';
// Attention Queue (Ops-Console-Vertrag, siehe customers/lib/console/attention.js): sites war
// bislang gar nicht an "Heute" angebunden (capabilities: [] in customers/lib/console/modules.js).
// Tiefe-Audit T2, T-S2: ein gescheiterter Kontaktformular-Versand zeigte bis jetzt nur ein Badge
// in der zugeklappten "Verwalten"-Zeile von sites-admin -- unbemerkt, bis jemand die Seite
// ohnehin öffnet. Der Endpunkt liegt HIER im Gateway (sites/lib/app.js), nicht in sites-admin,
// weil der Kundenstamm das Modul "sites" über den Docker-Dienst `sites-gateway` anspricht
// (`containerName` in customers/lib/console/modules.js) -- der Gateway hat ohnehin lesenden
// Zugriff auf die Registry und schreibenden/lesenden Zugriff auf INBOX_DIR (er legt die
// Nachrichten selbst ab, siehe lib/inbox.js).
//
// Absichtlich ohne die volle Lesesicht aus sites-admin/lib/inbox.js (readMessage/markRead/…) --
// hier zählt nur, wie viele Nachrichten je Website als "fehlgeschlagen" markiert sind und seit
// wann die älteste davon offen ist. Gleiche Duplizierung-statt-Querruf-Philosophie wie sonst im
// Stack (siehe profile/lib/app.js zur vCard, go's eigener MAC-Vendor-Lookup): sites-admin und
// sites sind getrennte Images ohne gemeinsames Dateisystem im Code, nur derselbe Host-Ordner.
const fs = require('fs');
const path = require('path');

// Versandstatus steht seit T-S1/Befund 3 in einer eigenen `<msgId>.mail.json` (vom Gateway selbst
// geschrieben, siehe lib/inbox.js setMailStatus) -- Rückfallebene auf ein eingebettetes `mail`-
// Feld in der Basisdatei für Nachrichten aus der Zeit davor.
function mailStatusOf(dir, msgId) {
  try {
    const own = JSON.parse(fs.readFileSync(path.join(dir, `${msgId}.mail.json`), 'utf8'));
    if (own && own.mail) return own.mail;
  } catch { /* keine eigene Statusdatei -- Altformat oder noch kein Status */ }
  try {
    const base = JSON.parse(fs.readFileSync(path.join(dir, `${msgId}.json`), 'utf8'));
    return (base && base.mail) || null;
  } catch {
    return null;
  }
}

// { failedCount, oldestFailedAt } für eine siteId (Ordnername unter INBOX_DIR).
function scanFailed(inboxDir, id) {
  const dir = path.join(inboxDir, id);
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return { failedCount: 0, oldestFailedAt: null };
  }
  let failedCount = 0;
  let oldest = null;
  for (const n of names) {
    if (!n.endsWith('.json') || n.endsWith('.mail.json') || n.endsWith('.read.json')) continue;
    const msgId = n.slice(0, -5);
    if (mailStatusOf(dir, msgId) !== 'fehlgeschlagen') continue;
    failedCount++;
    try {
      const base = JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8'));
      if (base && base.receivedAt && (!oldest || base.receivedAt < oldest)) oldest = base.receivedAt;
    } catch { /* Zeitpunkt bleibt unbekannt -- zählt trotzdem als Fehlversuch */ }
  }
  return { failedCount, oldestFailedAt: oldest };
}

// Eine Karte je Website mit mindestens einer NICHT gemailten Anfrage (nicht eine je Nachricht --
// sonst würde die Queue bei mehreren Fehlversuchen zumüllen).
function buildAttentionItems(clients, { baseUrl } = {}) {
  const items = [];
  for (const c of clients || []) {
    const failed = c && c.failedCount ? Number(c.failedCount) : 0;
    if (!failed) continue;
    items.push({
      id: `sites:inbox-failed-${c.slug}`,
      severity: 'warning',
      module: 'sites',
      customer: null,
      object: { type: 'website', label: c.label || c.slug, url: baseUrl },
      problem: `${failed} Kontaktanfrage${failed === 1 ? '' : 'n'} nicht gemailt`,
      since: c.oldestFailedAt || null,
      impact: null,
      owner: null,
      ownerName: null,
      action: { label: 'Postfach öffnen', url: baseUrl },
      dueAt: null,
      kind: 'alarm',
    });
  }
  return items;
}

module.exports = { scanFailed, buildAttentionItems };
