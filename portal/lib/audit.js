// Portal-eigenes Prüfprotokoll (Spec §6.3, §6.4). NIE Adresse, Name oder Inhalt -- nur die
// Kontakt-/Kundenkennung (dieselben zentralen IDs, die customers/tickets auch kennen), eine Art
// und die IP gekürzt auf /24 (IPv4) bzw. /48 (IPv6). Eine gekürzte IP ist genug für "aus welchem
// Netz", aber (anders als die volle Adresse) kein personenbezogenes Datum mehr im engeren Sinn.
"use strict";
const { ipv6Prefix } = require("./net");

function ipPrefix(ip) {
  if (!ip || typeof ip !== "string") return null;
  const v4 = ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.\d{1,3}$/);
  if (v4) return `${v4[1]}.${v4[2]}.${v4[3]}.0/24`;
  // Review 2026-09-24, Befund 10: die Adresse muss ERST auf 8 Gruppen ausgeschrieben werden (siehe
  // lib/net.js) -- ein naiver Split an ":" nahm bei "::" (verkürzte Nullgruppen) die falschen
  // Gruppen, z. B. wurde aus "2001:db8::1" fälschlich "2001:db8:1::/48" statt "2001:db8::/48".
  if (ip.includes(":")) return ipv6Prefix(ip, 48);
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
