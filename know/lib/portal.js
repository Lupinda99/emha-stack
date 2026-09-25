// Wissensportal (Nutzerwunsch 2026-09-25): eine Startseite aus Bereichen, die jeder selbst aufbaut.
// Ein Bereich ist entweder GLOBAL („mit allen Kollegen geteilt“: alle sehen ihn) oder PERSÖNLICH
// (nur der Besitzer sieht und ändert ihn). Welches von beiden, wählt jeder schon beim Anlegen
// (Nutzerwunsch 2026-09-25, Nachtrag). Einen geteilten Bereich ändert, wer ihn angelegt hat, und wer
// das Recht „know.portal-global“ aus den Rollen der Einstellungen hat (Admins immer) — nur diese
// ordnen auch die gemeinsame Reihenfolge. Jeder kann einen geteilten Bereich für sich ausblenden und
// kopieren; der Ersteller kann ihn wieder auf „nur ich“ zurücknehmen.
//
// Inhalt eines Bereichs (portal_items.kind):
//   entry   Verweis auf einen Wissenseintrag (Titel kommt live aus entries)
//   link    Adresse mit Beschriftung (http/https)
//   note    kurze Notiz (Markdown wie in den Einträgen)
//   search  gespeicherte Suche — die Oberfläche zeigt die ersten Treffer live
//
// Die reine Prüf- und Ordnungslogik steht oben ohne Datenbank (test/portal.test.js), die
// SQL-Zugriffe unten in createPortalStore(pool).
"use strict";

const SCOPES = ["global", "personal"];
const KINDS = ["entry", "link", "note", "search"];
const LIMITS = { title: 80, label: 120, url: 2000, body: 4000, sectionsPerUser: 50, itemsPerSection: 100 };

function clean(v, max) {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}

// Validierung als eigener, ablehnender Schritt (Bauregel 16).
function validateSection(body, { partial = false } = {}) {
  const b = body || {};
  const out = {};
  if (!partial || b.title !== undefined) {
    const title = clean(b.title, LIMITS.title + 1);
    if (!title) return { error: "Bitte einen Namen für den Bereich angeben." };
    if (title.length > LIMITS.title) return { error: `Der Name ist zu lang (höchstens ${LIMITS.title} Zeichen).` };
    out.title = title;
  }
  if (!partial || b.scope !== undefined) {
    if (!SCOPES.includes(b.scope)) return { error: "Bereich ist entweder global oder persönlich." };
    out.scope = b.scope;
  }
  return { value: out };
}

function safeUrl(v) {
  const s = clean(v, LIMITS.url + 1);
  if (!s || s.length > LIMITS.url) return null;
  try {
    const u = new URL(s);
    return u.protocol === "http:" || u.protocol === "https:" ? u.toString() : null;
  } catch {
    return null;
  }
}

function validateItem(body, { partial = false, kind: fixedKind = null } = {}) {
  const b = body || {};
  const kind = fixedKind || b.kind;
  if (!KINDS.includes(kind)) return { error: "Unbekannte Art (Eintrag, Link, Notiz oder Suche)." };
  const out = partial ? {} : { kind };
  const has = (k) => !partial || b[k] !== undefined;
  if (kind === "entry" && !partial) {
    const id = Number(b.entryId);
    if (!Number.isInteger(id) || id <= 0) return { error: "Welcher Eintrag? (entryId fehlt)" };
    out.entryId = id;
  }
  if (has("label")) {
    const label = clean(b.label, LIMITS.label + 1);
    if (label.length > LIMITS.label) return { error: `Die Beschriftung ist zu lang (höchstens ${LIMITS.label} Zeichen).` };
    if ((kind === "link" || kind === "search") && !label && !partial) return { error: "Bitte eine Beschriftung angeben." };
    out.label = label;
  }
  if (kind === "link" && has("url")) {
    const url = safeUrl(b.url);
    if (!url) return { error: "Bitte eine vollständige Adresse mit http:// oder https:// angeben." };
    out.url = url;
  }
  if ((kind === "note" || kind === "search") && has("body")) {
    const text = clean(b.body, LIMITS.body + 1);
    if (!text) return { error: kind === "note" ? "Die Notiz ist leer." : "Bitte einen Suchbegriff angeben." };
    if (text.length > LIMITS.body) return { error: `Zu lang (höchstens ${LIMITS.body} Zeichen).` };
    out.body = text;
  }
  return { value: out };
}

// Wer darf einen Bereich ändern? Persönlich: nur der Besitzer. Global: der Ersteller und wer das
// Recht hat.
function canModify(section, user, canGlobal) {
  if (!section) return false;
  if (section.scope === "personal") return !!user && section.owner === user;
  return !!canGlobal || (!!user && section.createdBy === user);
}
// Die Reihenfolge der geteilten Bereiche gilt für alle — die ordnet nur, wer das Recht hat.
function canReorder(section, user, canGlobal) {
  if (!canModify(section, user, canGlobal)) return false;
  return section.scope === "personal" || !!canGlobal;
}
// Wer sieht ihn? Global: alle. Persönlich: nur der Besitzer.
function canSee(section, user) {
  if (!section) return false;
  return section.scope === "global" || (!!user && section.owner === user);
}

// Neue Reihenfolge nach „nach oben/unten": vertauscht mit dem Nachbarn, Positionen danach 0..n-1.
// rows: [{ id, position }] in aktueller Reihenfolge; liefert [{ id, position }] oder null.
function moveInOrder(rows, id, direction) {
  const list = [...rows].sort((a, b) => a.position - b.position || a.id - b.id);
  const i = list.findIndex((r) => r.id === id);
  if (i < 0) return null;
  const j = direction === "up" ? i - 1 : direction === "down" ? i + 1 : -1;
  if (j < 0 || j >= list.length) return list.map((r, k) => ({ id: r.id, position: k }));
  [list[i], list[j]] = [list[j], list[i]];
  return list.map((r, k) => ({ id: r.id, position: k }));
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS portal_sections (
  id SERIAL PRIMARY KEY,
  scope TEXT NOT NULL CHECK (scope IN ('global', 'personal')),
  owner TEXT,
  title TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_portal_sections_owner ON portal_sections (scope, owner);
CREATE TABLE IF NOT EXISTS portal_items (
  id SERIAL PRIMARY KEY,
  section_id INTEGER NOT NULL REFERENCES portal_sections(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('entry', 'link', 'note', 'search')),
  entry_id INTEGER REFERENCES entries(id) ON DELETE CASCADE,
  label TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  position INTEGER NOT NULL DEFAULT 0,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_portal_items_section ON portal_items (section_id, position);
CREATE TABLE IF NOT EXISTS portal_hidden (
  username TEXT NOT NULL,
  section_id INTEGER NOT NULL REFERENCES portal_sections(id) ON DELETE CASCADE,
  PRIMARY KEY (username, section_id)
);
`;

function sectionRow(r) {
  return { id: r.id, scope: r.scope, owner: r.owner, title: r.title, position: r.position, createdBy: r.created_by };
}
function itemRow(r) {
  return {
    id: r.id,
    sectionId: r.section_id,
    kind: r.kind,
    entryId: r.entry_id,
    entryTitle: r.entry_title || null,
    entryCategory: r.entry_category || null,
    label: r.label,
    url: r.url,
    body: r.body,
    position: r.position,
  };
}

function createPortalStore(pool) {
  async function ensureSchema() {
    await pool.query(SCHEMA);
  }

  async function getSection(id) {
    const { rows } = await pool.query(`SELECT * FROM portal_sections WHERE id = $1`, [Number(id)]);
    return rows[0] ? sectionRow(rows[0]) : null;
  }

  // Alles, was der Nutzer sieht: globale Bereiche zuerst, dann die eigenen; mit Inhalt.
  // `trashed`: Kennungen der Kunden im zentralen Papierkorb — deren Einträge fallen aus dem Portal
  // (vorher blieb wenigstens der Titel sichtbar).
  async function load(user, { trashed } = {}) {
    const { rows: secRows } = await pool.query(
      `SELECT s.*, (h.username IS NOT NULL) AS hidden
         FROM portal_sections s
         LEFT JOIN portal_hidden h ON h.section_id = s.id AND h.username = $1
        WHERE s.scope = 'global' OR s.owner = $1
        ORDER BY (s.scope = 'global') DESC, s.position, s.id`,
      [user]
    );
    const ids = secRows.map((r) => r.id);
    const { rows: itemRows } = ids.length
      ? await pool.query(
          `SELECT i.*, e.title AS entry_title, e.category AS entry_category, e.customer_central_id AS entry_customer_central_id
             FROM portal_items i LEFT JOIN entries e ON e.id = i.entry_id
            WHERE i.section_id = ANY($1::int[])
            ORDER BY i.position, i.id`,
          [ids]
        )
      : { rows: [] };
    const bySection = new Map(ids.map((id) => [id, []]));
    for (const r of itemRows) {
      if (r.entry_customer_central_id && trashed && trashed.has(String(r.entry_customer_central_id))) continue;
      bySection.get(r.section_id).push(itemRow(r));
    }
    return secRows.map((r) => ({ ...sectionRow(r), hidden: !!r.hidden, items: bySection.get(r.id) || [] }));
  }

  // Eigene Bereiche: persönliche und selbst angelegte geteilte (gemeinsame Obergrenze).
  async function countOwn(user) {
    const { rows } = await pool.query(
      `SELECT count(*)::int AS n FROM portal_sections WHERE (scope = 'personal' AND owner = $1) OR (scope = 'global' AND created_by = $1)`,
      [user]
    );
    return rows[0].n;
  }

  async function nextPosition(scope, user) {
    const { rows } = await pool.query(
      scope === "global"
        ? `SELECT COALESCE(MAX(position), -1) + 1 AS p FROM portal_sections WHERE scope = 'global'`
        : `SELECT COALESCE(MAX(position), -1) + 1 AS p FROM portal_sections WHERE scope = 'personal' AND owner = $1`,
      scope === "global" ? [] : [user]
    );
    return rows[0].p;
  }

  async function createSection({ title, scope }, user) {
    const position = await nextPosition(scope, user);
    const { rows } = await pool.query(
      `INSERT INTO portal_sections (scope, owner, title, position, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [scope, scope === "personal" ? user : null, title, position, user]
    );
    return sectionRow(rows[0]);
  }

  async function renameSection(id, title) {
    await pool.query(`UPDATE portal_sections SET title = $1, updated_at = now() WHERE id = $2`, [title, Number(id)]);
  }

  async function moveSection(section, direction, user) {
    const { rows } = await pool.query(
      section.scope === "global"
        ? `SELECT id, position FROM portal_sections WHERE scope = 'global'`
        : `SELECT id, position FROM portal_sections WHERE scope = 'personal' AND owner = $1`,
      section.scope === "global" ? [] : [user]
    );
    const order = moveInOrder(rows, section.id, direction);
    if (!order) return;
    for (const r of order) await pool.query(`UPDATE portal_sections SET position = $1 WHERE id = $2`, [r.position, r.id]);
  }

  async function deleteSection(id) {
    await pool.query(`DELETE FROM portal_sections WHERE id = $1`, [Number(id)]);
  }

  // Persönlich → global (für alle freigeben): derselbe Bereich, derselbe Inhalt, kein Besitzer mehr.
  async function makeGlobal(section, user) {
    const position = await nextPosition("global", user);
    await pool.query(`UPDATE portal_sections SET scope = 'global', owner = NULL, position = $1, updated_at = now() WHERE id = $2`, [position, section.id]);
  }

  // Geteilt → nur ich (nur der Ersteller): gehört danach wieder ihm allein.
  async function makePersonal(section) {
    const position = await nextPosition("personal", section.createdBy);
    await pool.query(`UPDATE portal_sections SET scope = 'personal', owner = created_by, position = $1, updated_at = now() WHERE id = $2`, [position, section.id]);
    await pool.query(`DELETE FROM portal_hidden WHERE section_id = $1`, [section.id]);
  }

  // Kopie als persönlicher Bereich (auch von einem globalen) — mit allen Inhalten.
  async function copyToPersonal(section, user) {
    const copy = await createSection({ title: section.title, scope: "personal" }, user);
    await pool.query(
      `INSERT INTO portal_items (section_id, kind, entry_id, label, url, body, position, created_by)
       SELECT $1, kind, entry_id, label, url, body, position, $2 FROM portal_items WHERE section_id = $3`,
      [copy.id, user, section.id]
    );
    return copy;
  }

  async function setHidden(sectionId, user, hidden) {
    if (hidden) await pool.query(`INSERT INTO portal_hidden (username, section_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [user, Number(sectionId)]);
    else await pool.query(`DELETE FROM portal_hidden WHERE username = $1 AND section_id = $2`, [user, Number(sectionId)]);
  }

  async function countItems(sectionId) {
    const { rows } = await pool.query(`SELECT count(*)::int AS n FROM portal_items WHERE section_id = $1`, [Number(sectionId)]);
    return rows[0].n;
  }

  async function entryExists(id) {
    const { rows } = await pool.query(`SELECT 1 FROM entries WHERE id = $1`, [Number(id)]);
    return rows.length > 0;
  }

  async function addItem(sectionId, v, user) {
    const { rows: p } = await pool.query(`SELECT COALESCE(MAX(position), -1) + 1 AS p FROM portal_items WHERE section_id = $1`, [Number(sectionId)]);
    const { rows } = await pool.query(
      `INSERT INTO portal_items (section_id, kind, entry_id, label, url, body, position, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
      [Number(sectionId), v.kind, v.kind === "entry" ? v.entryId : null, v.label || "", v.url || "", v.body || "", p[0].p, user]
    );
    return itemRow(rows[0]);
  }

  async function getItem(id) {
    const { rows } = await pool.query(`SELECT * FROM portal_items WHERE id = $1`, [Number(id)]);
    return rows[0] ? itemRow(rows[0]) : null;
  }

  async function updateItem(id, v) {
    const sets = [];
    const vals = [];
    for (const [k, col] of [["label", "label"], ["url", "url"], ["body", "body"]]) {
      if (v[k] !== undefined) {
        vals.push(v[k]);
        sets.push(`${col} = $${vals.length}`);
      }
    }
    if (!sets.length) return;
    vals.push(Number(id));
    await pool.query(`UPDATE portal_items SET ${sets.join(", ")} WHERE id = $${vals.length}`, vals);
  }

  async function moveItem(item, direction) {
    const { rows } = await pool.query(`SELECT id, position FROM portal_items WHERE section_id = $1`, [item.sectionId]);
    const order = moveInOrder(rows, item.id, direction);
    if (!order) return;
    for (const r of order) await pool.query(`UPDATE portal_items SET position = $1 WHERE id = $2`, [r.position, r.id]);
  }

  async function deleteItem(id) {
    await pool.query(`DELETE FROM portal_items WHERE id = $1`, [Number(id)]);
  }

  return {
    ensureSchema, getSection, load, countOwn, createSection, renameSection, moveSection, deleteSection,
    makeGlobal, makePersonal, copyToPersonal, setHidden, countItems, entryExists, addItem, getItem, updateItem, moveItem, deleteItem,
  };
}

module.exports = { validateSection, validateItem, canModify, canReorder, canSee, moveInOrder, safeUrl, createPortalStore, LIMITS, KINDS, SCOPES };
