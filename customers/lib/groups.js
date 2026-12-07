// Kundengruppen (Paket rl-sms-kundengruppen, Migration 20): frei benennbare Gruppen wie „Wartungsvertrag
// Gold“ oder „Region Süd“, ein Kunde kann in mehreren sein. Der Kundenstamm ist die Quelle; doku
// spiegelt Katalog und Zugehörigkeit über den Sync (`groups` am Kunden und im Katalog der Antwort).
//
// ZENTRALE REGEL: Jede Änderung, die einen Kunden betrifft, erhöht dessen `version` (nextVersion).
// Nur so kommt sie in `GET /api/internal/customers?since=`. Das gilt für die Zuordnung selbst, aber
// auch für Umbenennen, Umfärben und Löschen einer Gruppe — dann bekommen ALLE Mitglieder eine neue
// Version, sonst blieben Namen und Farben in den Apps veraltet.
"use strict";

const { nextVersion, newId, logChange } = require("./db");
const { normalizeName } = require("./normalize");

// Derselbe feste Satz wie bei den Tags (validate.js TAG_COLORS, Test prüft Gleichheit): Farben sind
// Token-Namen, keine Hex-Werte — die Oberfläche löst sie über die Chip-Klassen tag-<farbe> auf.
const COLORS = ["grau", "blau", "gruen", "gelb", "rot"];
const NAME_MAX = 60;
const MAX_PER_CUSTOMER = 50;

// Prüfen und normalisieren (Bauregel 16: eigener, ablehnender Schritt vor dem Speichern).
// partial: nur die vorhandenen Felder prüfen (PATCH).
function validateGroup(body, { partial = false } = {}) {
  const b = body && typeof body === "object" ? body : {};
  const has = (k) => Object.prototype.hasOwnProperty.call(b, k) && b[k] !== undefined;
  const value = {};
  if (!partial || has("name")) {
    const name = String(b.name == null ? "" : b.name).replace(/\s+/g, " ").trim();
    if (!name) return { error: "Name fehlt." };
    if (name.length > NAME_MAX) return { error: `Name ist zu lang (höchstens ${NAME_MAX} Zeichen).` };
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f\u007f]/.test(name)) return { error: "Name enthält unzulässige Zeichen." };
    value.name = name;
  }
  if (!partial || has("color")) {
    const color = has("color") ? String(b.color) : "grau";
    if (!COLORS.includes(color)) return { error: `Farbe muss eine von ${COLORS.join(", ")} sein.` };
    value.color = color;
  }
  if (has("sort")) {
    const n = b.sort;
    if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > 9999) return { error: "Sortierung muss eine ganze Zahl von 0 bis 9999 sein." };
    value.sort = n;
  }
  return { value };
}

function groupOut(row, count) {
  const out = { id: row.id, name: row.name, color: row.color, sort: row.sort };
  if (count !== undefined) out.count = count;
  return out;
}

const ORDER = "g.sort ASC, g.name_norm ASC, g.id ASC";

// Katalog für den Sync: alle Gruppen, ohne Zähler.
function catalog(db) {
  return db.prepare(`SELECT g.* FROM customer_groups g ORDER BY ${ORDER}`).all().map((r) => groupOut(r));
}

// Katalog für die Oberfläche mit der Zahl lebender Kunden je Gruppe. `scope` (req.scope, Rechte je Kunde) ist
// Pflicht: der Katalog selbst ist für alle lesbar, die Zähler zählen nur Kunden im Kundenkreis.
function listGroups(db, scope) {
  if (!scope || typeof scope.sql !== "function") throw new TypeError("listGroups: scope (Kundenkreis) fehlt");
  return db.prepare(
    `SELECT g.*, (SELECT COUNT(*) FROM customer_group_members m JOIN customers c ON c.id = m.customer_id
                   WHERE m.group_id = g.id AND c.deleted_at IS NULL AND c.merged_into IS NULL AND c.purged_at IS NULL AND ${scope.sql("c.id")}) AS n
       FROM customer_groups g ORDER BY ${ORDER}`).all().map((r) => groupOut(r, r.n));
}

function getGroup(db, id) {
  return db.prepare("SELECT * FROM customer_groups WHERE id = ?").get(String(id || "")) || null;
}

// Die Gruppen eines Kunden als [{ id, name, color }] (Payload des Syncs).
function groupsOf(db, customerId) {
  return db.prepare(
    `SELECT g.id, g.name, g.color FROM customer_group_members m JOIN customer_groups g ON g.id = m.group_id
      WHERE m.customer_id = ? ORDER BY ${ORDER}`).all(customerId);
}

function memberIds(db, groupId) {
  return db.prepare("SELECT customer_id FROM customer_group_members WHERE group_id = ?").all(groupId).map((r) => r.customer_id);
}

// Alle Mitglieder einer Gruppe bekommen eine neue Version (siehe Kopf). Ruft der Aufrufer INNERHALB seiner Transaktion.
function bumpMembers(db, ids, now) {
  const stmt = db.prepare("UPDATE customers SET updated_at = ?, version = ? WHERE id = ?");
  for (const id of ids) stmt.run(now, nextVersion(db), id);
}

function nameTaken(db, norm, exceptId = null) {
  const row = db.prepare("SELECT id FROM customer_groups WHERE name_norm = ?").get(norm);
  return !!row && row.id !== exceptId;
}

function createGroup(db, value, { actor = null, app = null, now = Date.now() } = {}) {
  const norm = normalizeName(value.name);
  return db.transaction(() => {
    if (nameTaken(db, norm)) return { error: "Eine Gruppe mit diesem Namen gibt es schon.", status: 409 };
    const sort = value.sort !== undefined ? value.sort : (db.prepare("SELECT COALESCE(MAX(sort), 0) AS m FROM customer_groups").get().m + 10);
    const id = newId();
    db.prepare("INSERT INTO customer_groups (id, name, name_norm, color, sort, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(id, value.name, norm, value.color || "grau", Math.min(sort, 9999), now);
    logChange(db, null, { actor, app, ts: now, kind: "system", summary: `Kundengruppe „${value.name}“ angelegt` });
    return { group: groupOut(getGroup(db, id), 0) };
  })();
}

function updateGroup(db, id, patch, { actor = null, app = null, now = Date.now() } = {}) {
  return db.transaction(() => {
    const old = getGroup(db, id);
    if (!old) return { error: "Nicht gefunden", status: 404 };
    const next = { name: old.name, color: old.color, sort: old.sort, ...patch };
    const norm = normalizeName(next.name);
    if (nameTaken(db, norm, old.id)) return { error: "Eine Gruppe mit diesem Namen gibt es schon.", status: 409 };
    const changed = next.name !== old.name || next.color !== old.color || next.sort !== old.sort;
    if (changed) {
      db.prepare("UPDATE customer_groups SET name = ?, name_norm = ?, color = ?, sort = ? WHERE id = ?").run(next.name, norm, next.color, next.sort, old.id);
      bumpMembers(db, memberIds(db, old.id), now);
      const what = [];
      if (next.name !== old.name) what.push(`Name „${old.name}“ → „${next.name}“`);
      if (next.color !== old.color) what.push(`Farbe ${old.color} → ${next.color}`);
      if (next.sort !== old.sort) what.push("Reihenfolge geändert");
      logChange(db, null, { actor, app, ts: now, kind: "system", summary: `Kundengruppe „${old.name}“ geändert: ${what.join(", ")}` });
    }
    return { group: groupOut(getGroup(db, old.id)) };
  })();
}

function deleteGroup(db, id, { actor = null, app = null, now = Date.now() } = {}) {
  return db.transaction(() => {
    const old = getGroup(db, id);
    if (!old) return { error: "Nicht gefunden", status: 404 };
    const ids = memberIds(db, old.id);
    db.prepare("DELETE FROM customer_group_members WHERE group_id = ?").run(old.id);
    db.prepare("DELETE FROM customer_groups WHERE id = ?").run(old.id);
    bumpMembers(db, ids, now);
    logChange(db, null, { actor, app, ts: now, kind: "system", summary: `Kundengruppe „${old.name}“ gelöscht (${ids.length} Zuordnung${ids.length === 1 ? "" : "en"})` });
    return { ok: true, members: ids.length };
  })();
}

// Zuordnung eines Kunden ersetzen. Prüft ALLES vor dem ersten Schreiben (nichts halb gespeichert).
// customer: Zeile aus customers. Ändert sich die Menge nicht, bleibt die Version stehen.
function setCustomerGroups(db, customer, groupIds, { actor = null, app = null, now = Date.now() } = {}) {
  if (!Array.isArray(groupIds)) return { error: "groupIds muss eine Liste sein.", status: 400 };
  if (groupIds.length > MAX_PER_CUSTOMER) return { error: `Höchstens ${MAX_PER_CUSTOMER} Gruppen je Kunde.`, status: 400 };
  const wanted = [];
  for (const raw of groupIds) {
    if (typeof raw !== "string" || !raw || raw.length > 64) return { error: "Gruppenkennung ungültig.", status: 400 };
    if (!wanted.includes(raw)) wanted.push(raw);
  }
  for (const id of wanted) if (!getGroup(db, id)) return { error: "Gruppe nicht gefunden.", status: 400 };
  return db.transaction(() => {
    const before = groupsOf(db, customer.id);
    const beforeIds = before.map((g) => g.id);
    const same = beforeIds.length === wanted.length && wanted.every((id) => beforeIds.includes(id));
    if (!same) {
      db.prepare("DELETE FROM customer_group_members WHERE customer_id = ?").run(customer.id);
      const ins = db.prepare("INSERT INTO customer_group_members (customer_id, group_id) VALUES (?, ?)");
      for (const id of wanted) ins.run(customer.id, id);
      db.prepare("UPDATE customers SET updated_at = ?, version = ? WHERE id = ?").run(now, nextVersion(db), customer.id);
      const after = groupsOf(db, customer.id);
      const txt = (list) => (list.length ? list.map((g) => g.name).join(", ") : "keine");
      logChange(db, customer.id, {
        actor, app, ts: now, kind: "kunde", summary: `Kundengruppen: ${txt(before)} → ${txt(after)}`,
        diff: [{ field: "groups", label: "Kundengruppen", from: before.length ? txt(before) : null, to: after.length ? txt(after) : null }],
      });
    }
    return { groups: groupsOf(db, customer.id), changed: !same };
  })();
}

// Zusammenführen: die Gruppen der Quelle gehen als Vereinigung an das Ziel, die Quelle verliert sie.
// Läuft in der Transaktion des Merge; die neue Version des Ziels setzt der Merge selbst.
function mergeInto(db, sourceId, targetId) {
  db.prepare("INSERT OR IGNORE INTO customer_group_members (customer_id, group_id) SELECT ?, group_id FROM customer_group_members WHERE customer_id = ?").run(targetId, sourceId);
  db.prepare("DELETE FROM customer_group_members WHERE customer_id = ?").run(sourceId);
}

// Endgültig gelöscht: keine Zuordnung bleibt am Grabstein.
function forget(db, customerId) {
  db.prepare("DELETE FROM customer_group_members WHERE customer_id = ?").run(customerId);
}

// WHERE-Teil für den Listenfilter: Gruppenkennungen durch Komma, „-“ = ohne Gruppe. Unbekannte
// Kennungen treffen einfach nichts (kein Fehler, der Filter kommt aus einer Adresse).
function listFilter(value) {
  const parts = String(value || "").split(",").map((s) => s.trim()).filter(Boolean).slice(0, 20);
  if (!parts.length) return null;
  const ids = parts.filter((p) => p !== "-");
  const none = parts.includes("-");
  const conds = [];
  const params = [];
  if (ids.length) {
    conds.push(`c.id IN (SELECT customer_id FROM customer_group_members WHERE group_id IN (${ids.map(() => "?").join(",")}))`);
    params.push(...ids);
  }
  if (none) conds.push("NOT EXISTS (SELECT 1 FROM customer_group_members m WHERE m.customer_id = c.id)");
  return { sql: `(${conds.join(" OR ")})`, params };
}

module.exports = {
  COLORS, NAME_MAX, MAX_PER_CUSTOMER, validateGroup, groupOut, catalog, listGroups, getGroup, groupsOf,
  createGroup, updateGroup, deleteGroup, setCustomerGroups, mergeInto, forget, listFilter,
};
