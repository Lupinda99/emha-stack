"use strict";
// „Verknüpft" (Paket objektref, 2026-10-01): Wissenseinträge zu einer Objektreferenz für
// GET /api/internal/related (Fan-out des Kundenstamms).
//
//   Kunde (emha:customers:customer:<central_id>) → Einträge mit dieser customer_central_id
//   Gerät (emha:doku:device:…)                   → Einträge DESSELBEN Kunden, deren Titel oder Schlagwort
//                                                  den Gerätenamen (`label`, vom Chip mitgeschickt) als
//                                                  ganzes Wort trägt. „Nur wenn eindeutig": ohne Kunde,
//                                                  mit Namen unter drei Zeichen oder reinen Ziffern
//                                                  (Inventarnummern-Reste) gibt es keine Zuordnung — ein
//                                                  Name ist nur mit Kunde ein Bezug, „PC" ist keiner.
//   Wissenseintrag (emha:know:entry:<id>) → der Kunde des Eintrags als Bezug (Gruppe „Bezüge“, wie tickets
//                                                  sie für ein Ticket liefert). Ohne zentrale Kundenkennung
//                                                  (Freitext-Kunde) oder bei Kunde im Papierkorb nichts. Die
//                                                  verknüpften Tickets nennt tickets selbst (know_entry_id) —
//                                                  hier KEINE zweite Ticket-Gruppe, sonst stünden sie doppelt da.
//                                                  Vorher beantwortete know Einträge gar nicht: der Chip blieb
//                                                  an jedem Eintrag leer und damit unsichtbar.
//
// know kennt keine feinere ACL als „Einträge lesen" (lib/permissions.js); mayRead() ist der zweite
// Rechtefilter neben dem des Kundenstamms. Kunden im zentralen Papierkorb: nichts.

const { plural, deepLinkFor } = require("@emha/stack-core/object-ref");
const { searchEntryUrl, summaryUrl } = require("./customersInternal");

const MAX_ITEMS = 5;

// `permission`: Standard „Einträge lesen“; die internen Pfade für tickets/doku fragen damit auch
// „know.schreiben“ ab (Audit C13/C14, 2026-12-02: Endnutzerrecht statt nur Dienst-Token).
async function mayRead(actor, groups, perms, permission = "know.lesen") {
  if (!actor) return false;
  if (groups.includes("admins")) return true;
  if (!groups.includes("tool-know")) return false;
  try {
    const answer = await perms.permissionsFor(actor);
    return !perms.isLocked(answer) && answer.permissions.has(permission);
  } catch {
    return false;
  }
}

function usableDeviceLabel(label) {
  if (typeof label !== "string") return false;
  const s = label.trim();
  return s.length >= 3 && !/^[0-9]+$/.test(s);
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Ganzes Wort: davor und dahinter weder Buchstabe, Ziffer, Unterstrich noch Bindestrich — so trifft
// „PC-12" nicht „PC-123" und „SRV01" nicht „SRV011". Schlagworte müssen genau passen.
function deviceNameMatches(entry, label) {
  const needle = String(label || "").trim().toLowerCase();
  if (!needle) return false;
  const re = new RegExp(`(^|[^\\p{L}\\p{N}_-])${escapeRegExp(needle)}($|[^\\p{L}\\p{N}_-])`, "iu");
  if (re.test(String(entry.title || ""))) return true;
  return Array.isArray(entry.tags) && entry.tags.some((t) => String(t).trim().toLowerCase() === needle);
}

function escapeLike(s) {
  return s.replace(/[\\%_]/g, "\\$&");
}

function entryItem(r, baseUrl, centralId) {
  return {
    ref: `emha:know:entry:${r.id}`,
    title: r.title,
    url: `${searchEntryUrl(baseUrl, r.id)}&customer=${encodeURIComponent(centralId)}`,
    when: r.updated_at ? new Date(r.updated_at).toISOString() : null,
  };
}

function group(items, count, baseUrl, centralId) {
  return {
    key: "entries",
    title: "Wissenseinträge",
    count,
    summary: plural(count, "Wissenseintrag", "Wissenseinträge"),
    items,
    moreUrl: summaryUrl(baseUrl, centralId),
  };
}

async function relatedGroups(pool, query, { baseUrl, domain = "", trashed = new Set() } = {}) {
  const ref = query.ref;
  if (ref.app === "know" && ref.type === "entry") {
    const id = Number(ref.id);
    if (!Number.isSafeInteger(id) || id <= 0) return [];
    const { rows } = await pool.query("SELECT id, customer, customer_central_id FROM entries WHERE id = $1", [id]);
    const e = rows[0];
    if (!e || !e.customer_central_id || trashed.has(e.customer_central_id)) return [];
    const cref = `emha:customers:customer:${e.customer_central_id}`;
    const item = { ref: cref, title: String(e.customer || "").trim() || "Kunde", url: deepLinkFor(cref, { domain, customer: e.customer_central_id }) };
    return [{ key: "context", title: "Bezüge", count: 1, summary: "Kunde", items: [item] }];
  }
  if (ref.app === "customers" && ref.type === "customer") {
    if (trashed.has(ref.id)) return [];
    const { rows } = await pool.query(
      `SELECT id, title, updated_at, count(*) OVER () AS total
         FROM entries WHERE customer_central_id = $1
        ORDER BY pinned DESC, updated_at DESC LIMIT ${MAX_ITEMS}`,
      [ref.id]
    );
    if (!rows.length) return [];
    return [group(rows.map((r) => entryItem(r, baseUrl, ref.id)), Number(rows[0].total) || rows.length, baseUrl, ref.id)];
  }
  if (ref.app === "doku" && ref.type === "device") {
    const centralId = query.customer;
    if (!centralId || trashed.has(centralId) || !usableDeviceLabel(query.label)) return [];
    const label = query.label.trim();
    const { rows } = await pool.query(
      `SELECT id, title, tags, updated_at FROM entries
        WHERE customer_central_id = $1
          AND (title ILIKE '%' || $2 || '%' ESCAPE '\\' OR EXISTS (SELECT 1 FROM unnest(tags) t WHERE lower(t) = lower($3)))
        ORDER BY updated_at DESC LIMIT 50`,
      [centralId, escapeLike(label), label]
    );
    const hits = rows.filter((r) => deviceNameMatches(r, label));
    if (!hits.length) return [];
    return [group(hits.slice(0, MAX_ITEMS).map((r) => entryItem(r, baseUrl, centralId)), hits.length, baseUrl, centralId)];
  }
  return [];
}

module.exports = { relatedGroups, mayRead, deviceNameMatches, usableDeviceLabel };
