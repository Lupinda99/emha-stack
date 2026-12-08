// Endgültiges Löschen der Freigaben eines Kunden, den der Kundenstamm endgültig gelöscht hat
// (`purgedAt`, Audit E6, 2026-12-02). Vorher blieben Freigabe-Einträge, Download-/Eingangsprotokoll
// und alle Dateien (auch eingegangene Uploads des Kunden) dauerhaft im Volume.
//
// „Gehört dem Kunden" heißt in share genau: der Index-Eintrag trägt `customerCentralId` = eine
// Kennung aus purgedIds() (lib/customersProxy.js, purgedIdsOf aus @emha/stack-core/customers-sync)
// — egal ob aktiv, abgelaufen oder im Papierkorb von share. Freigaben ohne Kennung (nur Freitext-
// Kunde oder gar keiner) bleiben unangetastet.
//
// Wie „Endgültig löschen" von Hand (DELETE /api/shares/:id/purge): Eintrag aus dem Index (über
// store.mutate, also nicht parallel zu einem Upload), danach die Dateien in files/ und das Logo in
// branding/ — nur reine Dateinamen. Idempotent: ein zweiter Lauf findet nichts und schreibt nicht.
"use strict";
const path = require("path");
const { plural } = require("@emha/stack-core/plural");
const fsDefault = require("fs");

function safeName(name) {
  const s = String(name || "");
  if (!s || s !== path.basename(s) || s === "." || s === ".." || s.includes("/") || s.includes("\\")) return null;
  return s;
}

async function purgeCustomerShares({ store, purged, fs = fsDefault, log = console } = {}) {
  const ids = new Set([...(purged || [])].map(String).filter(Boolean));
  const total = { customers: 0, shares: 0, files: 0, removedShareIds: [] };
  if (ids.size === 0) return total;
  const removed = await store.mutate((shares) => {
    const out = [];
    for (let i = shares.length - 1; i >= 0; i--) {
      const s = shares[i];
      if (s && s.customerCentralId && ids.has(String(s.customerCentralId))) out.push(...shares.splice(i, 1));
    }
    return out.length ? out : store.UNCHANGED;
  });
  if (!removed || removed.length === 0) return total;

  const perCustomer = new Map();
  for (const s of removed) {
    const key = String(s.customerCentralId);
    perCustomer.set(key, (perCustomer.get(key) || 0) + 1);
    total.removedShareIds.push(s.id);
    const targets = (s.files || []).map((f) => [store.FILES_DIR, f && f.storedName]);
    if (s.brandingLogo) targets.push([store.BRANDING_DIR, s.brandingLogo]);
    for (const [dir, raw] of targets) {
      const name = safeName(raw);
      if (!name) {
        if (raw) log.error(`share: Kunden-Purge: unzulässiger Dateiname nicht gelöscht: ${raw}`);
        continue;
      }
      try {
        fs.unlinkSync(path.join(dir, name));
        total.files += 1;
      } catch (err) {
        if (err && err.code !== "ENOENT") log.error(`share: Kunden-Purge konnte Datei nicht löschen: ${name}`, err.message);
      }
    }
  }
  total.shares = removed.length;
  total.customers = perCustomer.size;
  for (const [id, n] of perCustomer) log.log(`share: ${plural(n, "Freigabe", "Freigaben")} des endgültig gelöschten Kunden ${id} entfernt`);
  log.log(`share: Kunden-Purge: ${plural(total.shares, "Freigabe", "Freigaben")}, ${plural(total.files, "Datei", "Dateien")} gelöscht`);
  return total;
}

module.exports = { purgeCustomerShares, safeName };
