// Einstellungen je Nutzer: Favoriten, zuletzt geöffnete Kunden und Module, gespeicherte Filter,
// Startansicht und der AKTIVE KUNDE.
//
// Der aktive Kunde liegt bewusst hier und NICHT in einem Cookie auf der Basisdomain
// (Sicherheitsbericht 3.5): `sites.<domain>` und `*.sites.<domain>` sind Subdomains derselben
// Basisdomain — ein Cookie dort ginge an jede Kundenwebsite mit und verriete, an welchem Kunden
// gerade gearbeitet wird.
//
// INVARIANTE: der aktive Kunde ist niemals eine Autorisierungsquelle. Er ist ein Anzeige-Zustand.
// Jede serverseitige Prüfung leitet den Kunden aus dem eigenen Pfad- oder Query-Parameter ab.
"use strict";

const { bySlug, isAllowed } = require("./modules");

const MAX_RECENT = 8;
const MAX_FAVORITES = 12;
const MAX_FILTERS_PER_MODULE = 12;

const EMPTY = {
  favorites: [],
  recentCustomers: [],
  recentModules: [],
  savedFilters: {},
  startView: null,
  activeCustomer: null,
};

function line(value, max) {
  if (value == null) return null;
  const s = String(value).replace(/\s+/g, " ").trim().slice(0, max);
  return s || null;
}

function slugList(raw, max) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const entry of raw) {
    const slug = line(entry, 40);
    if (!slug || !bySlug(slug) || out.includes(slug)) continue;
    out.push(slug);
    if (out.length >= max) break;
  }
  return out;
}

function customerRef(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const id = line(raw.id, 64);
  if (!id) return null;
  return { id, name: line(raw.name, 160) || id, number: line(raw.number, 40) };
}

function recentCustomers(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const entry of raw) {
    const c = customerRef(entry);
    if (!c || out.some((x) => x.id === c.id)) continue;
    const at = Number(entry && entry.at);
    out.push({ ...c, at: Number.isFinite(at) && at > 0 ? at : Date.now() });
    if (out.length >= MAX_RECENT) break;
  }
  return out;
}

function savedFilters(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out = {};
  for (const [slug, list] of Object.entries(raw).slice(0, 20)) {
    if (!bySlug(slug) || !Array.isArray(list)) continue;
    const filters = [];
    for (const f of list.slice(0, MAX_FILTERS_PER_MODULE)) {
      if (!f || typeof f !== "object") continue;
      const name = line(f.name, 60);
      const query = line(f.query, 300);
      if (!name) continue;
      filters.push({ name, query: query || "" });
    }
    if (filters.length) out[slug] = filters;
  }
  return out;
}

// Jedes Feld wird einzeln geprüft; unbekannte Felder werden verworfen. Fremde Eingaben landen
// sonst über Jahre in einer JSON-Spalte, die niemand mehr versteht.
function sanitizePrefs(raw) {
  const p = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  return {
    favorites: slugList(p.favorites, MAX_FAVORITES),
    recentCustomers: recentCustomers(p.recentCustomers),
    recentModules: slugList(p.recentModules, MAX_RECENT),
    savedFilters: savedFilters(p.savedFilters),
    startView: line(p.startView, 80),
    activeCustomer: customerRef(p.activeCustomer),
  };
}

function readPrefs(db, username) {
  if (!username) return { ...EMPTY };
  let row;
  try {
    row = db.prepare("SELECT json FROM console_prefs WHERE username = ?").get(username);
  } catch {
    return { ...EMPTY };
  }
  if (!row) return { ...EMPTY };
  try {
    return sanitizePrefs(JSON.parse(row.json));
  } catch {
    return { ...EMPTY };
  }
}

function writePrefs(db, username, prefs) {
  const clean = sanitizePrefs(prefs);
  db.prepare(
    `INSERT INTO console_prefs (username, json, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(username) DO UPDATE SET json = excluded.json, updated_at = excluded.updated_at`
  ).run(username, JSON.stringify(clean), Date.now());
  return clean;
}

// PUT merged FLACH: nur die mitgeschickten Felder ersetzen ihr Gegenstück. Wer nur die
// Startansicht ändert, verliert seine Favoriten nicht.
function mergePrefs(db, username, patch) {
  const current = readPrefs(db, username);
  const body = patch && typeof patch === "object" && !Array.isArray(patch) ? patch : {};
  const next = { ...current };
  for (const key of Object.keys(EMPTY)) {
    if (!Object.prototype.hasOwnProperty.call(body, key)) continue;
    // savedFilters ist je Modul geschachtelt ({ tickets:[…], know:[…] }): tickets schickt nur
    // seinen eigenen Schlüssel und darf dabei die gespeicherten Suchen von know nicht löschen —
    // eine Ebene tiefer mergen, ein explizites null je Modul löscht dessen Liste.
    if (key === "savedFilters" && body.savedFilters && typeof body.savedFilters === "object" && !Array.isArray(body.savedFilters)) {
      const merged = { ...(current.savedFilters || {}) };
      for (const [mod, list] of Object.entries(body.savedFilters)) {
        if (list === null) delete merged[mod];
        else merged[mod] = list;
      }
      next.savedFilters = merged;
      continue;
    }
    next[key] = body[key];
  }
  return writePrefs(db, username, next);
}

// „Zuletzt": ein Kunde oder ein Modul wandert nach vorn, Duplikate fallen weg, die Liste bleibt
// bei MAX_RECENT. Ein Modul, das der Nutzer nicht sehen darf, wird nicht gemerkt.
function pushRecent(db, username, { customer, module: moduleSlug, groups = [] } = {}) {
  const current = readPrefs(db, username);
  if (customer) {
    const c = customerRef(customer);
    if (!c) return { error: "Kunde fehlt oder ist unvollständig" };
    current.recentCustomers = [{ ...c, at: Date.now() }, ...current.recentCustomers.filter((x) => x.id !== c.id)].slice(0, MAX_RECENT);
  }
  if (moduleSlug) {
    const slug = line(moduleSlug, 40);
    const mod = slug ? bySlug(slug) : null;
    if (!mod) return { error: "Unbekanntes Modul" };
    if (!isAllowed(mod, groups)) return { error: "Kein Zugriff auf dieses Modul" };
    current.recentModules = [slug, ...current.recentModules.filter((x) => x !== slug)].slice(0, MAX_RECENT);
  }
  if (!customer && !moduleSlug) return { error: "customer oder module erforderlich" };
  return { value: writePrefs(db, username, current) };
}

module.exports = { readPrefs, writePrefs, mergePrefs, pushRecent, sanitizePrefs, EMPTY, MAX_RECENT };
