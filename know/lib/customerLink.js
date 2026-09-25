"use strict";
// K1 (Tiefe-Runde 2026-09-26): Kundeneinträge ohne zentrale Kennung nachträglich verknüpfen.
//
// Einträge mit Sichtbarkeit "kunde" tragen den Kunden als Namen (Stand beim Anlegen). Solange
// `customer_central_id` fehlt, verlieren sie nach einem Umbenennen oder Zusammenführen im
// Kundenstamm ihren Kunden: Filter, Assistent, Papierkorb und Cockpit greifen nicht. Diese reine
// Planungsfunktion gleicht die Namen gegen das Kundenverzeichnis (lib/customersProxy.js
// directoryOf: aktuelle UND frühere Namen, zusammengeführte Quellen) ab:
//   - genau ein Endkunde passt → Verknüpfung;
//   - mehrere passen → "mehrdeutig", nichts wird geschrieben (Unklares melden statt raten);
//   - keiner passt → "unbekannt" (z. B. Tippfehler, Kunde nie im Kundenstamm angelegt).
// Nur ein erreichbares Verzeichnis (dir.available) darf etwas entscheiden — ohne Kundenstamm
// würde sonst jeder Eintrag als "unbekannt" gemeldet.
const { normalizeCustomerName } = require("./customersProxy");

function planCustomerLinks(rows, dir) {
  const links = [];
  const issues = [];
  if (!dir || !dir.available || !dir.byName) return { links, issues, skipped: true };
  for (const r of rows || []) {
    const key = normalizeCustomerName(r.customer);
    if (!key) continue;
    const finals = dir.byName.get(key);
    const inTrash = !!(dir.trashedNames && dir.trashedNames.has(key));
    if (finals && finals.size === 1 && !inTrash) {
      links.push({ id: r.id, centralId: [...finals][0] });
    } else if (finals && (finals.size > 1 || inTrash)) {
      const candidates = [...finals].map((id) => ({ id, name: ((dir.names && dir.names.get(id)) || {}).name || "" }));
      if (inTrash) candidates.push({ id: null, name: `${r.customer.trim()} (im Papierkorb)` });
      issues.push({ id: r.id, customer: r.customer, reason: "mehrdeutig", candidates });
    } else {
      issues.push({ id: r.id, customer: r.customer, reason: "unbekannt", candidates: [] });
    }
  }
  return { links, issues, skipped: false };
}

// Für einzelne Speichervorgänge (Anlegen, Bearbeiten, Import): Name → Kennung nur bei eindeutigem
// Treffer, sonst null (der Eintrag bleibt dann wie bisher ein Freitext-Kunde).
function centralIdForName(name, dir) {
  if (!dir || !dir.byName) return null;
  const key = normalizeCustomerName(name);
  if (dir.trashedNames && dir.trashedNames.has(key)) return null;
  const finals = dir.byName.get(key);
  return finals && finals.size === 1 ? [...finals][0] : null;
}

module.exports = { planCustomerLinks, centralIdForName };
