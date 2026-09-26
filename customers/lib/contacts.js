// Ansprechpartner: Schreibwege, Rollen, Papierkorb/Anonymisierung und Zusammenführen
// (Tiefe-Runde 2026-09-26, customers Pakete 3, 6, 9). Alles synchron auf der SQLite-Instanz; die
// asynchronen Nebenwirkungen im Kundenportal (Sitzungen beenden, Spuren entfernen) löst server.js
// NACH dem Commit aus — oder, beim Anonymisieren, die Warteschlange lib/portal-purge-queue.js.
//
// Lebenslauf eines Kontakts:
//   aktiv ──Entfernen──▶ Papierkorb (deleted_at) ──Frist──▶ anonymisiert (purged_at)
//                          │  ▲ Wiederherstellen            Name „Ehemaliger Kontakt", alle
//                          └──┘                             Kontaktdaten NULL, Zeile bleibt stehen
//   aktiv ──Zusammenführen──▶ merged_into = Ziel, Papierkorb; nach der Frist anonymisiert
// Die Zeile wird NIE hart gelöscht (außer mit dem endgültigen Löschen ihres Kunden): Tickets,
// Portal-Antworten und Wissensartikel verweisen per zentraler Id auf sie und sollen „ehemaliger
// Kontakt" bzw. das Ziel der Zusammenführung anzeigen können (resolveContact) statt ins Leere.
"use strict";

const { nextVersion, newId, logChange } = require("./db");
const V = require("./validate");
const C = require("./changes");
const purgeQueue = require("./portal-purge-queue");
const ticketScrub = require("./ticket-scrub-queue");

const DAY_MS = 24 * 60 * 60 * 1000;
const CONTACT_COLUMNS = {
  name: "name", role: "role", email: "email", phone: "phone", mobile: "mobile", notes: "notes",
  portalAccess: "portal_access", preferredChannel: "preferred_channel", availability: "availability",
};
const ACCESS_RANK = { none: 0, own: 1, all: 2 };

function parseList(json) {
  try {
    const v = JSON.parse(json || "[]");
    return Array.isArray(v) ? v.filter((x) => V.CONTACT_ROLES.includes(x)) : [];
  } catch {
    return [];
  }
}

function state(row) {
  if (row.merged_into) return "zusammengefuehrt";
  if (row.purged_at) return "anonymisiert";
  if (row.deleted_at) return "papierkorb";
  return "aktiv";
}

function contactOut(row) {
  if (!row) return null;
  return {
    id: row.id,
    customerId: row.customer_id,
    name: row.name,
    role: row.role,
    email: row.email,
    phone: row.phone,
    mobile: row.mobile,
    portalAccess: row.portal_access || "none",
    // Tiefe-Runde portal-inhalte: vom Kontakt selbst im Portal abgeschaltete Mail-Benachrichtigungen
    // (tickets liest das über den Sync, lib/customers-sync.js listContacts()).
    portalNotify: row.portal_notify !== 0,
    isPrimary: !!row.is_primary,
    notes: row.notes,
    roles: parseList(row.roles_json),
    mainRoles: parseList(row.main_roles_json),
    preferredChannel: row.preferred_channel || null,
    availability: row.availability || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
    purgedAt: row.purged_at || null,
    mergedInto: row.merged_into || null,
    state: state(row),
    version: row.version,
  };
}

// Werte in API-Form für den Diff (Bezeichnungen statt Schlüssel, damit das Protokoll lesbar ist).
const roleLabels = (list) => (list || []).map((r) => V.CONTACT_ROLE_LABELS[r] || r);
const DIFF_SPEC = [
  ["name", "Name"],
  ["role", "Funktion"],
  ["email", "E-Mail"],
  ["phone", "Telefon"],
  ["mobile", "Mobil"],
  ["notes", "Notiz"],
  ["isPrimary", "Hauptkontakt", (v) => (v == null ? null : v ? "Ja" : "Nein")],
  ["roles", "Rollen", (v) => C.show(roleLabels(v))],
  ["mainRoles", "Hauptkontakt für", (v) => C.show(roleLabels(v))],
  ["preferredChannel", "Bevorzugter Kanal", (v) => (v ? V.CONTACT_CHANNEL_LABELS[v] || v : null)],
  ["availability", "Erreichbarkeit"],
  ["portalAccess", "Portalzugang", (v) => V.PORTAL_ACCESS_LABELS[v || "none"] || v],
];
function snapshot(row) {
  return contactOut(row);
}

function clearPrimary(db, customerId, now, exceptId = null) {
  const others = db.prepare("SELECT id FROM contacts WHERE customer_id = ? AND is_primary = 1 AND deleted_at IS NULL AND id IS NOT ?").all(customerId, exceptId);
  const stmt = db.prepare("UPDATE contacts SET is_primary = 0, updated_at = ?, version = ? WHERE id = ?");
  for (const o of others) stmt.run(now, nextVersion(db), o.id);
}

// Je Kunde und Rolle höchstens EIN Hauptkontakt: wer eine Rolle als Hauptkontakt übernimmt, nimmt
// sie den anderen Kontakten desselben Kunden ab. Liefert, wem was abgenommen wurde (fürs Protokoll).
function claimMainRoles(db, customerId, contactId, roles, now) {
  if (!roles || !roles.length) return [];
  const taken = [];
  const rows = db.prepare("SELECT id, name, main_roles_json FROM contacts WHERE customer_id = ? AND id != ? AND deleted_at IS NULL").all(customerId, contactId);
  const upd = db.prepare("UPDATE contacts SET main_roles_json = ?, updated_at = ?, version = ? WHERE id = ?");
  for (const r of rows) {
    const cur = parseList(r.main_roles_json);
    const next = cur.filter((x) => !roles.includes(x));
    if (next.length === cur.length) continue;
    upd.run(JSON.stringify(next), now, nextVersion(db), r.id);
    taken.push({ id: r.id, name: r.name, roles: cur.filter((x) => roles.includes(x)) });
  }
  return taken;
}

function logTakenRoles(db, customerId, taken, { actor, app, now }) {
  for (const t of taken) {
    logChange(db, customerId, {
      actor, app, ts: now, kind: "kontakt", contactId: t.id,
      summary: `Hauptkontakt für ${roleLabels(t.roles).join(", ")} wechselt weg von ${t.name}`,
      diff: [{ field: "mainRoles", label: "Hauptkontakt für", from: C.show(roleLabels(t.roles)), to: null }],
    });
  }
}

function insertContact(db, customerId, value, { actor = null, app = null } = {}) {
  const now = Date.now();
  const id = newId();
  const roles = value.roles || [];
  const mainRoles = (value.mainRoles || []).filter((r) => roles.includes(r));
  return db.transaction(() => {
    if (value.isPrimary) clearPrimary(db, customerId, now);
    const taken = claimMainRoles(db, customerId, id, mainRoles, now);
    db.prepare(
      `INSERT INTO contacts (id, customer_id, name, role, email, phone, mobile, is_primary, notes, roles_json, main_roles_json,
         preferred_channel, availability, created_at, updated_at, version)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(id, customerId, value.name, value.role ?? null, value.email ?? null, value.phone ?? null, value.mobile ?? null,
      value.isPrimary ? 1 : 0, value.notes ?? null, JSON.stringify(roles), JSON.stringify(mainRoles),
      value.preferredChannel ?? null, value.availability ?? null, now, now, nextVersion(db));
    const row = db.prepare("SELECT * FROM contacts WHERE id = ?").get(id);
    // Beim Anlegen nur die gesetzten Angaben — „Hauptkontakt: Nein" und „kein Zugang" sind kein Inhalt.
    const diff = C.diffValues({}, snapshot(row), DIFF_SPEC).filter((d) => d.to !== null && d.to !== "Nein" && !(d.field === "portalAccess" && row.portal_access === "none"));
    logChange(db, customerId, { actor, app, ts: now, kind: "kontakt", contactId: id, summary: `Ansprechpartner angelegt: ${value.name}`, diff });
    logTakenRoles(db, customerId, taken, { actor, app, now });
    return row;
  })();
}

// Teil-Update. Liefert { contact, diff } — diff ist leer, wenn sich nichts geändert hat (dann gibt
// es auch keinen Protokolleintrag und keine neue Version).
function updateContact(db, row, value, { actor = null, app = null } = {}) {
  const now = Date.now();
  return db.transaction(() => {
    const before = snapshot(row);
    const roles = value.roles !== undefined ? value.roles : before.roles;
    let mainRoles = value.mainRoles !== undefined ? value.mainRoles : before.mainRoles;
    // Rolle weggenommen → auch nicht mehr Hauptkontakt dafür.
    mainRoles = mainRoles.filter((r) => roles.includes(r));
    const after = { ...value };
    if (value.roles !== undefined || value.mainRoles !== undefined) {
      after.roles = roles;
      after.mainRoles = mainRoles;
    }
    if (value.isPrimary !== undefined) after.isPrimary = !!value.isPrimary;
    const diff = C.diffValues(before, after, DIFF_SPEC);
    if (!diff.length) return { contact: row, diff };

    const sets = [];
    const params = [];
    for (const [key, column] of Object.entries(CONTACT_COLUMNS)) {
      if (value[key] === undefined) continue;
      sets.push(`${column} = ?`);
      params.push(value[key] ?? null);
    }
    if (after.roles !== undefined) {
      sets.push("roles_json = ?", "main_roles_json = ?");
      params.push(JSON.stringify(roles), JSON.stringify(mainRoles));
    }
    if (value.isPrimary !== undefined) {
      if (value.isPrimary) clearPrimary(db, row.customer_id, now, row.id);
      sets.push("is_primary = ?");
      params.push(value.isPrimary ? 1 : 0);
    }
    const newMain = mainRoles.filter((r) => !before.mainRoles.includes(r));
    const taken = claimMainRoles(db, row.customer_id, row.id, newMain, now);
    sets.push("updated_at = ?", "version = ?");
    params.push(now, nextVersion(db), row.id);
    db.prepare(`UPDATE contacts SET ${sets.join(", ")} WHERE id = ?`).run(...params);

    // Tiefe-Audit A4 (customers, Befund 3): Portalzugang und Adresse eines Portal-Kontakts stehen
    // zusätzlich ausdrücklich in der Zusammenfassung — wer wann „alle Tickets" vergeben oder den
    // Zugang an ein anderes Postfach gelegt hat, muss auch ohne Aufklappen erkennbar sein.
    const name = value.name || row.name;
    const details = [];
    const oldAccess = row.portal_access || "none";
    if (value.portalAccess !== undefined && value.portalAccess !== oldAccess) {
      details.push(`Portalzugang ${V.PORTAL_ACCESS_LABELS[oldAccess] || oldAccess} → ${V.PORTAL_ACCESS_LABELS[value.portalAccess] || value.portalAccess}`);
    }
    const portalContact = !!row.portal_access && row.portal_access !== "none";
    const emailChanged = value.email !== undefined && String(value.email || "").trim().toLowerCase() !== String(row.email || "").trim().toLowerCase();
    if (portalContact && emailChanged) details.push("E-Mail-Adresse eines Portal-Kontakts geändert, Portal-Sitzungen beendet");
    const onlyPortal = diff.every((d) => d.field === "portalAccess");
    logChange(db, row.customer_id, {
      actor, app, ts: now, kind: onlyPortal ? "portal" : "kontakt", contactId: row.id, diff,
      summary: `Ansprechpartner geändert: ${name}${details.length ? ` (${details.join("; ")})` : ` (${C.labelsOf(diff)})`}`,
    });
    logTakenRoles(db, row.customer_id, taken, { actor, app, now });
    return { contact: db.prepare("SELECT * FROM contacts WHERE id = ?").get(row.id), diff };
  })();
}

// In den Papierkorb. Portalzugang und Hauptkontakt-Merker fallen sofort weg (ein gelöschter
// Kontakt soll nirgends mehr als Ansprechpartner auftauchen); der alte Zugang steht im Diff.
function softDeleteContact(db, row, { actor = null, app = null } = {}) {
  const now = Date.now();
  return db.transaction(() => {
    const diff = [];
    if (row.is_primary) diff.push({ field: "isPrimary", label: "Hauptkontakt", from: "Ja", to: "Nein" });
    if (row.portal_access && row.portal_access !== "none") diff.push({ field: "portalAccess", label: "Portalzugang", from: V.PORTAL_ACCESS_LABELS[row.portal_access], to: V.PORTAL_ACCESS_LABELS.none });
    const main = parseList(row.main_roles_json);
    if (main.length) diff.push({ field: "mainRoles", label: "Hauptkontakt für", from: C.show(roleLabels(main)), to: null });
    db.prepare("UPDATE contacts SET deleted_at = ?, is_primary = 0, portal_access = 'none', main_roles_json = '[]', updated_at = ?, version = ? WHERE id = ?")
      .run(now, now, nextVersion(db), row.id);
    logChange(db, row.customer_id, { actor, app, ts: now, kind: "kontakt", contactId: row.id, diff, summary: `Ansprechpartner entfernt (Papierkorb): ${row.name}` });
    return db.prepare("SELECT * FROM contacts WHERE id = ?").get(row.id);
  })();
}

// Aus dem Papierkorb zurück — ohne Portalzugang (der wurde beim Entfernen entzogen, die
// Portal-Sitzungen sind gelöscht) und ohne Hauptkontakt-Merker; beides vergibt ein Mensch neu.
function restoreContact(db, row, { actor = null, app = null } = {}) {
  const now = Date.now();
  return db.transaction(() => {
    db.prepare("UPDATE contacts SET deleted_at = NULL, updated_at = ?, version = ? WHERE id = ?").run(now, nextVersion(db), row.id);
    logChange(db, row.customer_id, { actor, app, ts: now, kind: "kontakt", contactId: row.id, summary: `Ansprechpartner wiederhergestellt: ${row.name}` });
    return db.prepare("SELECT * FROM contacts WHERE id = ?").get(row.id);
  })();
}

// DSGVO: personenbezogene Felder leeren, Zeile als Verweis behalten. Läuft NICHT selbst in einer
// Transaktion (Aufrufer: purgeExpiredContacts, die Route „Jetzt anonymisieren", mergeContacts).
// Die Portal-Spuren (Sitzungen, Token, Prüfprotokoll) räumt die Warteschlange ab.
function anonymizeContactRow(db, row, { actor = null, app = null, now = Date.now(), reason = "Frist abgelaufen" } = {}) {
  const name = row.name;
  db.prepare(
    `UPDATE contacts SET name = ?, role = NULL, email = NULL, phone = NULL, mobile = NULL, notes = NULL,
       roles_json = '[]', main_roles_json = '[]', preferred_channel = NULL, availability = NULL,
       portal_access = 'none', is_primary = 0, deleted_at = COALESCE(deleted_at, ?), purged_at = ?, updated_at = ?, version = ?
     WHERE id = ?`
  ).run(C.ANONYMIZED, now, now, now, nextVersion(db), row.id);
  C.scrubContact(db, { contactId: row.id, name });
  // Dubletten-Befunde nennen Namen und Kunden des Kontakts — sie gehen mit.
  try {
    db.prepare("DELETE FROM reconcile_findings WHERE kind = 'kontakt-dublette' AND instr(detail_json, ?) > 0").run(row.id);
  } catch { /* Tabelle noch nicht migriert */ }
  purgeQueue.queue(db, row.id);
  // Re-Audit R2, Paket R-T3: auch der Service Desk entfernt den Namen (Melder, Portal-Antworten,
  // Bewertungen, Ereignisse). Nicht bei einer Zusammenführung: dort lebt die Person im Ziel weiter.
  if (!row.merged_into) ticketScrub.queue(db, row.id, row.email);
  logChange(db, row.customer_id, { actor, app, ts: now, kind: "kontakt", contactId: row.id, summary: `Ansprechpartner anonymisiert (${reason})` });
  return db.prepare("SELECT * FROM contacts WHERE id = ?").get(row.id);
}

// Täglicher Lauf (lib/trash.js): Kontakte, die länger als die Papierkorb-Frist entfernt sind.
// Kontakte eines endgültig gelöschten Kunden gibt es nicht mehr (hart gelöscht), zusammengeführte
// sind schon anonymisiert.
function purgeExpiredContacts(db, { now = Date.now(), days }) {
  const cutoff = now - days * DAY_MS;
  const due = db.prepare("SELECT * FROM contacts WHERE deleted_at IS NOT NULL AND deleted_at < ? AND purged_at IS NULL").all(cutoff);
  for (const row of due) anonymizeContactRow(db, row, { app: "customers", now });
  return due.length;
}

// Verweis auflösen (interne API für tickets/portal/know): folgt merged_into bis zum lebenden Ziel.
function resolveContact(db, id) {
  let row = db.prepare("SELECT * FROM contacts WHERE id = ?").get(String(id || ""));
  if (!row) return null;
  const original = row;
  const seen = new Set([row.id]);
  while (row.merged_into && !seen.has(row.merged_into)) {
    const next = db.prepare("SELECT * FROM contacts WHERE id = ?").get(row.merged_into);
    if (!next) break;
    seen.add(next.id);
    row = next;
  }
  const s = state(row);
  const label = s === "aktiv" ? row.name : s === "papierkorb" ? `${row.name} (ehemaliger Kontakt)` : C.ANONYMIZED;
  return { requested: original.id, state: state(original), resolved: contactOut(row), resolvedState: s, label };
}

// --- Kontakt-Zusammenführung (Paket 9) --------------------------------------------------------------
// Nur innerhalb EINES Kunden: dieselbe Adresse bei zwei Kunden kann legitim sein (Steuerbüro,
// Hausverwaltung) und bleibt ein Hinweis. Das Ziel behält seine Werte; leere Felder füllt die
// Quelle, Rollen werden vereinigt, der Portalzugang wird der ENGERE der beiden (ein Fehl-Merge darf
// nie mehr Tickets sichtbar machen als vorher).
const MERGE_FIELDS = [["role", "Funktion"], ["email", "E-Mail"], ["phone", "Telefon"], ["mobile", "Mobil"], ["notes", "Notiz"], ["preferred_channel", "Bevorzugter Kanal"], ["availability", "Erreichbarkeit"]];

function contactMergePreview(db, sourceId, targetId) {
  if (!sourceId || !targetId || sourceId === targetId) return { error: "Quelle und Ziel müssen zwei verschiedene Ansprechpartner sein" };
  const source = db.prepare("SELECT * FROM contacts WHERE id = ?").get(sourceId);
  const target = db.prepare("SELECT * FROM contacts WHERE id = ?").get(targetId);
  if (!source || !target || source.deleted_at || target.deleted_at) return { error: "Ansprechpartner nicht gefunden" };
  if (source.customer_id !== target.customer_id) return { error: "Nur Ansprechpartner desselben Kunden lassen sich zusammenführen" };
  const empty = (v) => v == null || String(v).trim() === "";
  const fieldsFilled = MERGE_FIELDS.filter(([col]) => empty(target[col]) && !empty(source[col])).map(([col, label]) => ({ field: col, label, value: source[col] }));
  const conflicts = MERGE_FIELDS.filter(([col]) => !empty(target[col]) && !empty(source[col]) && String(target[col]).trim().toLowerCase() !== String(source[col]).trim().toLowerCase())
    .map(([col, label]) => ({ field: col, label, kept: target[col], dropped: source[col] }));
  const tRoles = parseList(target.roles_json);
  const rolesAdded = parseList(source.roles_json).filter((r) => !tRoles.includes(r));
  const tMain = parseList(target.main_roles_json);
  const mainRolesAdded = parseList(source.main_roles_json).filter((r) => !tMain.includes(r));
  const sa = source.portal_access || "none";
  const ta = target.portal_access || "none";
  const portalAccess = ACCESS_RANK[sa] < ACCESS_RANK[ta] ? sa : ta;
  return {
    value: {
      source: { id: source.id, name: source.name, email: source.email },
      target: { id: target.id, name: target.name, email: target.email },
      fieldsFilled, conflicts, rolesAdded, mainRolesAdded,
      primary: !!(source.is_primary || target.is_primary),
      portalAccess: { source: sa, target: ta, result: portalAccess },
    },
  };
}

function mergeContacts(db, { sourceId, targetId, actor = null, app = null } = {}) {
  const preview = contactMergePreview(db, sourceId, targetId);
  if (preview.error) return preview;
  const p = preview.value;
  const now = Date.now();
  const result = db.transaction(() => {
    const source = db.prepare("SELECT * FROM contacts WHERE id = ?").get(sourceId);
    const target = db.prepare("SELECT * FROM contacts WHERE id = ?").get(targetId);
    const before = snapshot(target);
    const sets = [];
    const params = [];
    for (const f of p.fieldsFilled) { sets.push(`${f.field} = ?`); params.push(f.value); }
    const roles = parseList(target.roles_json).concat(p.rolesAdded);
    const main = parseList(target.main_roles_json).concat(p.mainRolesAdded).filter((r) => roles.includes(r));
    sets.push("roles_json = ?", "main_roles_json = ?", "portal_access = ?", "is_primary = ?", "updated_at = ?", "version = ?");
    params.push(JSON.stringify(roles), JSON.stringify(main), p.portalAccess.result, p.primary ? 1 : 0, now, nextVersion(db), target.id);
    // Quelle zuerst als Tombstone markieren, damit ihr Hauptkontakt-Merker nicht mit dem Ziel kollidiert.
    db.prepare("UPDATE contacts SET merged_into = ?, is_primary = 0, main_roles_json = '[]', portal_access = 'none', updated_at = ?, version = ? WHERE id = ?")
      .run(target.id, now, nextVersion(db), source.id);
    db.prepare(`UPDATE contacts SET ${sets.join(", ")} WHERE id = ?`).run(...params);
    const after = snapshot(db.prepare("SELECT * FROM contacts WHERE id = ?").get(target.id));
    const diff = C.diffValues(before, after, DIFF_SPEC);
    logChange(db, target.customer_id, {
      actor, app, ts: now, kind: "kontakt", contactId: target.id, diff,
      summary: `Ansprechpartner „${source.name}“ mit „${target.name}“ zusammengeführt${p.portalAccess.source !== p.portalAccess.result || p.portalAccess.target !== p.portalAccess.result ? `; Portalzugang jetzt ${V.PORTAL_ACCESS_LABELS[p.portalAccess.result]}` : ""}`,
    });
    // Werte der Quelle, die das Ziel NICHT übernommen hat (abweichend), stehen im Protokoll des
    // Ziels — sonst wären sie nach der Anonymisierung der Quelle spurlos weg.
    if (p.conflicts.length) {
      logChange(db, target.customer_id, {
        actor, app, ts: now, kind: "kontakt", contactId: target.id,
        summary: `Beim Zusammenführen nicht übernommen (abweichende Werte aus „${source.name}“): ${p.conflicts.map((c) => c.label).join(", ")}`,
        diff: p.conflicts.map((c) => ({ field: c.field, label: `${c.label} (Quelle, verworfen)`, from: C.show(c.dropped), to: C.show(c.kept) })),
      });
    }
    // Die Quelle wandert in den Papierkorb (merged_into zeigt aufs Ziel, Verweise lösen dorthin
    // auf) und wird wie jeder entfernte Kontakt erst nach der Frist anonymisiert. Portalzugang ist
    // schon weg; offene Portal-Sitzungen der Quelle räumt die Warteschlange ab.
    db.prepare("UPDATE contacts SET deleted_at = ? WHERE id = ?").run(now, source.id);
    logChange(db, target.customer_id, { actor, app, ts: now, kind: "kontakt", contactId: source.id, summary: `Ansprechpartner ${source.name} in ${target.name} aufgegangen (Papierkorb, Anonymisierung nach Frist)` });
    if (source.portal_access && source.portal_access !== "none") purgeQueue.queue(db, source.id);
    return db.prepare("SELECT * FROM contacts WHERE id = ?").get(target.id);
  })();
  return { value: { target: result, plan: p } };
}

module.exports = {
  CONTACT_COLUMNS, DIFF_SPEC, parseList, contactOut, snapshot, clearPrimary, claimMainRoles,
  insertContact, updateContact, softDeleteContact, restoreContact, anonymizeContactRow, purgeExpiredContacts,
  resolveContact, contactMergePreview, mergeContacts,
};
