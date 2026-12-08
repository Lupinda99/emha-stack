// Änderungsprotokoll mit Feld-Diff (Tiefe-Runde 2026-09-26, customers Paket 2).
//
// Jeder Schreibweg protokolliert nur ECHTE Änderungen, je Feld „alt → neu" (changes.detail_json),
// dazu den Bereich (changes.kind) und — bei Ansprechpartnern — die Kontakt-Id (changes.contact_id),
// damit die Kundenakte nach Bereich und Person filtern kann. Das Protokoll ist ein Nachweis, kein
// Datenspeicher: lange Werte werden gekürzt, und beim Anonymisieren eines Kontakts bzw. beim
// endgültigen Löschen eines Kunden werden die Diff-Werte wieder entfernt (scrubContact/scrubCustomer),
// sonst hielte das Protokoll personenbezogene Daten länger fest als der Datensatz selbst.
"use strict";

const KINDS = ["kunde", "kontakt", "abrechnung", "felder", "portal", "automatik", "system"];
const KIND_LABELS = { kunde: "Stammdaten", kontakt: "Ansprechpartner", abrechnung: "Abrechnung", felder: "Weitere Angaben", portal: "Kundenportal", automatik: "Automatik", system: "Sonstiges" };
const MAX_VALUE = 300;
const ANONYMIZED = "Ehemaliger Kontakt";

// Wert fürs Protokoll: null/"" → null, Listen als „a, b", Wahrheitswerte als Ja/Nein, gekürzt.
function show(value) {
  if (value == null || value === "") return null;
  if (Array.isArray(value)) return value.length ? value.join(", ").slice(0, MAX_VALUE) : null;
  if (typeof value === "boolean") return value ? "Ja" : "Nein";
  return String(value).slice(0, MAX_VALUE);
}

// spec: [[apiKey, label, format?]] — `before`/`after` sind flache Objekte mit denselben Schlüsseln.
// Nur Schlüssel, die in `after` stehen (Teil-Update), werden verglichen.
function diffValues(before, after, spec) {
  const out = [];
  for (const [key, label, format] of spec) {
    if (!Object.prototype.hasOwnProperty.call(after, key) || after[key] === undefined) continue;
    const from = format ? format(before[key]) : show(before[key]);
    const to = format ? format(after[key]) : show(after[key]);
    if ((from ?? null) === (to ?? null)) continue;
    out.push({ field: key, label, from: from ?? null, to: to ?? null });
  }
  return out;
}

// Kurzfassung für die Zusammenfassung: „Geändert: Ort, Telefon".
function labelsOf(diff) {
  return diff.map((d) => d.label).join(", ");
}

function parseDiff(json) {
  if (!json) return [];
  try {
    const v = JSON.parse(json);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

function changeOut(row) {
  const out = {
    id: row.id,
    customerId: row.customer_id,
    customerName: row.customer_name,
    ts: row.ts,
    actor: row.actor,
    app: row.app,
    summary: row.summary,
    kind: row.kind || null,
    contactId: row.contact_id || null,
    diff: parseDiff(row.detail_json),
  };
  // Herkunft nach einer Zusammenführung (lib/merge.js): nur für die Sichtprüfung im Server. Nicht aufzählbar, damit
  // sie weder in der Antwort (JSON.stringify) noch in Kopien (Object.assign) landet.
  Object.defineProperty(out, "originCustomerId", { value: row.origin_customer_id || null });
  return out;
}

// Protokoll einer Kundenakte mit Filtern. `kind` "system" deckt auch alte Einträge ohne Bereich ab.
function listChanges(db, customerId, { kind = null, contactId = null, q = null, limit = 200 } = {}) {
  const where = ["customer_id = ?"];
  const params = [customerId];
  if (kind && KINDS.includes(kind)) {
    if (kind === "system") where.push("(kind IS NULL OR kind = 'system')");
    else { where.push("kind = ?"); params.push(kind); }
  }
  if (contactId) { where.push("contact_id = ?"); params.push(String(contactId)); }
  if (q) {
    const like = `%${String(q).slice(0, 100)}%`;
    where.push("(summary LIKE ? OR actor LIKE ? OR detail_json LIKE ?)");
    params.push(like, like, like);
  }
  const n = Math.min(500, Math.max(1, Number(limit) || 200));
  return db.prepare(`SELECT id, customer_id, ts, actor, app, summary, kind, contact_id, detail_json, origin_customer_id FROM changes WHERE ${where.join(" AND ")} ORDER BY id DESC LIMIT ${n}`)
    .all(...params).map(changeOut);
}

// DSGVO: nach dem Anonymisieren eines Kontakts dürfen seine Angaben auch im Protokoll nicht mehr
// stehen. Betroffen sind NUR Einträge dieses Kontakts (contact_id): sie verlieren ihren Diff, und
// sein Name wird in der Zusammenfassung ersetzt — nur als ganzes Wort (Review 2026-09-26: kein
// Teilstring-Ersetzen, „Anna" darf „Johanna" nicht treffen). Einträge ohne contact_id tragen keinen
// Diff dieses Kontakts und bleiben unangetastet.
function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
function replaceWord(text, word, by) {
  const re = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(word)}(?![\\p{L}\\p{N}])`, "gu");
  return String(text).replace(re, by);
}
function scrubContact(db, { contactId, name }) {
  let n = db.prepare("UPDATE changes SET detail_json = NULL WHERE contact_id = ? AND detail_json IS NOT NULL").run(contactId).changes;
  const clean = String(name || "").trim();
  if (clean && clean !== ANONYMIZED) {
    const upd = db.prepare("UPDATE changes SET summary = ? WHERE id = ?");
    for (const r of db.prepare("SELECT id, summary FROM changes WHERE contact_id = ?").all(contactId)) {
      const next = replaceWord(r.summary, clean, ANONYMIZED);
      if (next !== r.summary) {
        upd.run(next, r.id);
        n++;
      }
    }
  }
  return n;
}

// Endgültig gelöschter Kunde: die Diff-Werte (Anschrift, E-Mail, Telefon …) gehen mit — die
// Zusammenfassungen („Geändert: Ort") bleiben als Nachweis, dass etwas geändert wurde.
function scrubCustomer(db, customerId) {
  return db.prepare("UPDATE changes SET detail_json = NULL WHERE customer_id = ? AND detail_json IS NOT NULL").run(customerId).changes;
}

module.exports = { KINDS, KIND_LABELS, ANONYMIZED, show, diffValues, labelsOf, parseDiff, changeOut, listChanges, scrubContact, scrubCustomer, replaceWord };
