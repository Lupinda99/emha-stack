// Portal-eigenes Prüfprotokoll (Spec §6.3, §6.4). NIE Adresse, Name oder Inhalt -- nur die
// Kontakt-/Kundenkennung (dieselben zentralen IDs, die customers/tickets auch kennen), eine Art
// und die IP gekürzt auf /24 (IPv4) bzw. /48 (IPv6). Eine gekürzte IP ist genug für "aus welchem
// Netz", aber (anders als die volle Adresse) kein personenbezogenes Datum mehr im engeren Sinn.
"use strict";

function ipPrefix(ip) {
  if (!ip || typeof ip !== "string") return null;
  const v4 = ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.\d{1,3}$/);
  if (v4) return `${v4[1]}.${v4[2]}.${v4[3]}.0/24`;
  if (ip.includes(":")) {
    const parts = ip.split(":").filter((p) => p.length);
    if (parts.length >= 3) return `${parts[0]}:${parts[1]}:${parts[2]}::/48`;
  }
  return null;
}

function record(db, { contactId = null, customerId = null, kind, ip = null, detail = null }, now = Date.now()) {
  db.prepare("INSERT INTO audit (ts, contact_id, customer_id, kind, ip_prefix, detail) VALUES (?, ?, ?, ?, ?, ?)").run(
    now,
    contactId,
    customerId,
    kind,
    ipPrefix(ip),
    detail
  );
}

// Aufbewahrung 180 Tage (Spec §6.4).
function purgeOld(db, now = Date.now(), olderThanMs = 180 * 24 * 60 * 60 * 1000) {
  db.prepare("DELETE FROM audit WHERE ts < ?").run(now - olderThanMs);
}

module.exports = { record, ipPrefix, purgeOld };
