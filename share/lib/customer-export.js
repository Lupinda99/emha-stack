// Export-Paket der Kundenakte (Paket P13 on-offboarding): Liste der AKTIVEN Freigaben eines Kunden.
// Route GET /api/internal/export in server.js, Vertrag in lib/customer-export-kit.js.
// Keine Dateiinhalte, kein Token (Link), kein Passwort-Hash, keine Nachricht an den Empfänger —
// nur, was eine Übergabeliste braucht. share hat keine Kundentabelle: gefiltert wird über
// customerCentralId der Freigabe; kennt share den Kunden gar nicht, ist das Ergebnis found=false.
"use strict";
const { plural } = require("@emha/stack-core/plural");

const iso = (ts) => (ts ? new Date(Number(ts)).toISOString() : null);

function statusOf(entry, now) {
  if (entry.deletedAt) return "trash";
  if (entry.disabled) return "disabled";
  if (entry.expiresAt <= now) return "expired";
  return "active";
}

function buildShareExport(entries, centralId, envelope, { now = Date.now() } = {}) {
  const mine = (entries || []).filter((s) => s && s.customerCentralId === centralId && !s.deletedAt);
  if (!mine.length) {
    envelope.notFound();
    return;
  }
  const active = mine.filter((s) => statusOf(s, now) === "active");
  const list = active.map((s) => ({
    titel: s.title || "",
    art: s.kind === "upload" ? "Upload-Link" : s.portalInbox ? "Kundenportal-Eingang" : "Download-Link",
    angelegt: iso(s.createdAt),
    gueltigBis: iso(s.expiresAt),
    angelegtVon: s.createdBy || null,
    ticket: s.ticketNumber || null,
    passwortgeschuetzt: !!s.passwordHash,
    downloads: s.downloadCount || 0,
    maxDownloads: s.maxDownloads || null,
    dateien: (s.files || []).map((f) => ({ name: f.filename, bytes: f.size })),
  }));
  envelope.addJson("freigaben.json", list);
  envelope.addCsv("freigaben.csv", list, [
    ["titel", "Titel"], ["art", "Art"], ["angelegt", "Angelegt"], ["gueltigBis", "Gültig bis"], ["angelegtVon", "Angelegt von"],
    ["ticket", "Ticket"], ["passwortgeschuetzt", "Passwortgeschützt"], ["downloads", "Downloads"], [(r) => r.dateien.length, "Dateien"],
  ]);
  const inactive = mine.length - active.length;
  if (inactive) envelope.note(`${plural(inactive, "weitere Freigabe ist", "weitere Freigaben sind")} abgelaufen oder deaktiviert — nicht aufgeführt.`);
  envelope.note("Nur die Liste der aktiven Freigaben; Dateiinhalte und Links sind nicht im Paket. Vor der Übergabe die Freigaben deaktivieren.");
}

module.exports = { buildShareExport };
